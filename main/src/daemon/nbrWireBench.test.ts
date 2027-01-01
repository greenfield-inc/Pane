import fs from 'fs';
import http from 'http';
import net from 'net';
import path from 'path';
import zlib from 'zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createDefaultRemoteDaemonConfig,
  type RemoteDaemonConfig,
} from '../../../shared/types/remoteDaemon';
import { PaneCommandRegistry } from './commandRegistry';
import { hashRemoteDaemonToken } from './auth';
import { PaneRemoteHttpApiServer } from './httpApiServer';
import { terminalPanelManager } from '../services/terminalPanelManager';

interface TcpByteCounter {
  port: number;
  reset(): void;
  totals(): { txBytes: number; rxBytes: number; totalBytes: number; connections: number };
  close(): Promise<void>;
}

/**
 * Transparent loopback TCP proxy that counts every raw wire byte sent to (TX)
 * and received from (RX) PaneRemoteHttpApiServer — HTTP headers, chunk framing,
 * compression, and SSE bytes alike.
 */
async function startByteCountingProxy(targetHost: string, targetPort: number): Promise<TcpByteCounter> {
  let txBytes = 0;
  let rxBytes = 0;
  let connections = 0;
  const openSockets = new Set<net.Socket>();

  const server = net.createServer((clientSocket) => {
    connections += 1;
    const upstream = net.connect(targetPort, targetHost);
    openSockets.add(clientSocket);
    openSockets.add(upstream);

    clientSocket.on('data', (chunk) => {
      txBytes += chunk.byteLength;
      if (!upstream.destroyed) upstream.write(chunk);
    });
    upstream.on('data', (chunk) => {
      rxBytes += chunk.byteLength;
      if (!clientSocket.destroyed) clientSocket.write(chunk);
    });

    const cleanup = () => {
      openSockets.delete(clientSocket);
      openSockets.delete(upstream);
      if (!clientSocket.destroyed) clientSocket.destroy();
      if (!upstream.destroyed) upstream.destroy();
    };
    clientSocket.on('close', cleanup);
    clientSocket.on('error', cleanup);
    upstream.on('close', cleanup);
    upstream.on('error', cleanup);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  if (!addr || !('port' in Object(addr))) {
    throw new Error('Byte counting proxy did not bind a TCP port');
  }
  // SAFETY: Checked `'port' in Object(addr)` above, so `addr` is `net.AddressInfo`.
  const tcpAddr = addr as net.AddressInfo;

  return {
    port: tcpAddr.port,
    reset() {
      txBytes = 0;
      rxBytes = 0;
      connections = 0;
    },
    totals() {
      return { txBytes, rxBytes, totalBytes: txBytes + rxBytes, connections };
    },
    async close() {
      for (const socket of openSockets) socket.destroy();
      openSockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function decompressBuffer(encoding: string | undefined, raw: Buffer): Buffer {
  const normalized = (encoding ?? '').trim().toLowerCase();
  if (normalized === 'br') return zlib.brotliDecompressSync(raw);
  if (normalized === 'zstd') return zlib.zstdDecompressSync(raw);
  if (normalized === 'gzip') return zlib.gunzipSync(raw);
  if (normalized === 'deflate') return zlib.inflateSync(raw);
  return raw;
}

async function rawRequest(
  port: number,
  method: 'GET' | 'POST',
  reqPath: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; rawBytes: number; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: reqPath,
      headers: body !== undefined
        ? { 'Content-Length': String(Buffer.byteLength(body)), ...headers }
        : headers,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        try {
          const decoded = raw.length > 0 ? decompressBuffer(res.headers['content-encoding'], raw) : raw;
          resolve({ statusCode: res.statusCode ?? 0, headers: res.headers, rawBytes: raw.byteLength, body: decoded });
        } catch (err) {
          reject(err);
        }
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function buildRealisticProjects(projectCount: number, panesPerProject: number) {
  const iso = '2026-12-09T18:00:00.000Z';
  return Array.from({ length: projectCount }, (_, pIdx) => ({
    id: pIdx + 1,
    name: `org/repo-${pIdx + 1}`,
    path: `/Users/dev/repos/org/repo-${pIdx + 1}`,
    active: pIdx === 0,
    repository: `github.com/org/repo-${pIdx + 1}`,
    created_at: iso,
    updated_at: iso,
    folders: [
      { id: pIdx * 10 + 1, name: 'Active', projectId: pIdx + 1, displayOrder: 0 },
      { id: pIdx * 10 + 2, name: 'Review', projectId: pIdx + 1, displayOrder: 1 },
    ],
    sessions: Array.from({ length: panesPerProject }, (__, sIdx) => ({
      id: `pane-${pIdx}-${sIdx}`,
      name: `feature-${pIdx}-${sIdx}-wire-latency-optimization`,
      worktreePath: `/Users/dev/repos/org/repo-${pIdx + 1}/worktrees/feature-${pIdx}-${sIdx}`,
      prompt: `Implement and verify feature ${pIdx}-${sIdx} with comprehensive test coverage and zero regressions.`,
      status: sIdx === 0 ? 'running' : 'stopped',
      statusMessage: null,
      pid: sIdx === 0 ? 40000 + pIdx * 10 + sIdx : null,
      createdAt: iso,
      lastActivity: iso,
      output: [],
      jsonMessages: [],
      isRunning: sIdx === 0,
      permissionMode: 'approve',
      projectId: pIdx + 1,
      folderId: pIdx * 10 + 1,
      displayOrder: sIdx,
      isFavorite: sIdx === 0,
      toolType: 'claude',
      archived: false,
      isHidden: false,
      baseCommit: '29f49ab83284120f2520fb318c1d289a32609638',
      baseBranch: 'origin/main',
      gitStatus: {
        state: 'modified',
        ahead: 3,
        behind: 0,
        hasUncommittedChanges: true,
        hasUntrackedFiles: false,
        filesChanged: 12,
        additions: 420,
        deletions: 185,
        totalCommits: 4,
        prNumber: 1900 + pIdx * 10 + sIdx,
        prState: 'OPEN',
        prTitle: `Improve module ${pIdx}-${sIdx} throughput and reliability`,
      },
    })),
  }));
}

function buildRealisticOrchestrationSessions(count: number) {
  const iso = '2026-12-09T18:00:00.000Z';
  // Distinct prose near the preview's 160 characters, so gzip can't fold the Sessions together.
  const messages = [
    'QA passed on both machines. Before I merge #2012 I need three decisions from you: the empty state, the drop target and whether pasted folders count as files at ',
    'Merging the approvals stack bottom-up; #2016 is green on CI result. Next is #2018, which still waits for one review thread about how Undo behaves after a restar',
    'Round 1 is ready: three directions side by side, with my pick pinned first. Contrast holds at 4.5:1 in light and dark, and every label fits on the smallest phon',
    'Dry run copied 41 of 44 tables. Three column types need a mapping from you: interval, numeric arrays and the old enum that billing writes but nobody ever reads.',
    'Gemini CLI starts with the farm profile now; testing resume after a restart. One odd thing: it drops its model choice when the worktree path contains a space.',
    "Drafted the weekly update and moved three to-dos to Done. Friday's customer call clashes with the release window, so I proposed Monday morning to both of them.",
    'Plan attached. The build starts once you pick a picker style. Keyboard works in all four options, but only the second keeps your place when the list reorders.',
    'The flaky relay test was a real bug: a reconnect could replay the last chunk twice. Fixed with a sequence check, and 400 runs in a loop came back without failur',
    'Startup is 310 ms faster after deferring the skill scan. Memory is flat. I left the icon cache alone because the gain was under 5 ms and it made hover look wors',
    'Nothing new since your last visit: both workers are idle, the preview is still up, and the security review found no issues beyond the two notes you already acce',
    'I can reproduce the Windows crash now. It needs a junction inside node_modules and a trailing dot in the folder name; the patch resolves the path before compari',
    'Docs are rewritten around what people ask first: install, pair a phone, start an agent. Old anchors redirect, and the search index went from 900 to 340 entries.',
  ];
  return {
    sessions: Array.from({ length: count }, (_, idx) => ({
      id: `orch-session-${idx}`,
      name: `Optimization workstream ${idx + 1}`,
      goal: `Coordinate benchmarks, PRs, and verification for workstream ${idx + 1}.`,
      agent: 'claude',
      isPinned: idx < 2,
      archived: false,
      createdAt: iso,
      updatedAt: iso,
      paneIds: [`pane-${idx % 8}-0`, `pane-${idx % 8}-1`],
      latestMessage: { text: messages[idx % messages.length], at: iso },
    })),
  };
}

function buildRealisticTerminalBuffers(seed: number) {
  const line = (i: number) => `\x1b[32m✓\x1b[0m [pane-${seed}] src/module-${i % 20}.ts: compiled 148 statements in 12.${i % 10}ms (hash=${(seed * 997 + i * 31).toString(16)})\r\n`;
  const scrollback = Array.from({ length: 420 }, (_, i) => line(i)).join('');
  const serialized = `\x1b[?1049h\x1b[2J\x1b[H\x1b[1;36mClaude Code · pane-${seed}\x1b[0m\r\n` + Array.from({ length: 42 }, (_, i) => `│ ${i.toString().padStart(2, '0')} │ running vitest target_${i} · 128 passed · 0 failed │\r\n`).join('');
  const altBuffer = serialized + Array.from({ length: 60 }, (_, i) => `\x1b[H\x1b[2Kframe-${i} updating spinner ⠋ ⠙ ⠹\r\n`).join('');
  return { scrollback, serialized, altBuffer };
}

function buildRealisticPanels(paneId: string) {
  const iso = '2026-12-09T18:00:00.000Z';
  return [
    { id: `${paneId}-term-0`, sessionId: paneId, type: 'terminal', title: 'claude', state: { isActive: true, hasBeenViewed: true, customState: { isInitialized: true, isCliPanel: true, agentType: 'claude', cwd: `/Users/dev/repos/${paneId}` } }, metadata: { createdAt: iso, lastActiveAt: iso, position: 0, permanent: true } },
    { id: `${paneId}-term-1`, sessionId: paneId, type: 'terminal', title: 'shell', state: { isActive: false, hasBeenViewed: true, customState: { isInitialized: true, cwd: `/Users/dev/repos/${paneId}` } }, metadata: { createdAt: iso, lastActiveAt: iso, position: 1, permanent: false } },
    { id: `${paneId}-chat-0`, sessionId: paneId, type: 'chat', title: 'Chat', state: { isActive: false, hasBeenViewed: true, customState: { agent: 'claude' } }, metadata: { createdAt: iso, lastActiveAt: iso, position: 2, permanent: false } },
    { id: `${paneId}-diff-0`, sessionId: paneId, type: 'diff', title: 'Changes', state: { isActive: false, hasBeenViewed: false }, metadata: { createdAt: iso, lastActiveAt: iso, position: 3, permanent: true } },
  ];
}

function resolveRemotePwaEntryPaths(distRoot: string): string[] {
  const htmlPath = path.join(distRoot, 'remote.html');
  if (!fs.existsSync(htmlPath)) return [];
  const html = fs.readFileSync(htmlPath, 'utf8');
  const paths = new Set<string>(['/app/', '/app/remote-manifest.webmanifest']);
  for (const match of html.matchAll(/(?:src|href)="\.\/([^"]+)"/g)) {
    paths.add(`/app/${match[1]}`);
  }
  const assetsDir = path.join(distRoot, 'assets');
  if (fs.existsSync(assetsDir)) {
    for (const file of fs.readdirSync(assetsDir)) {
      if ((file.startsWith('bootstrap-') || file.startsWith('remote-') || file.startsWith('index-')) && (file.endsWith('.js') || file.endsWith('.css'))) {
        paths.add(`/app/assets/${file}`);
      }
    }
  }
  return [...paths].sort().slice(0, 8);
}

// Wire bytes (sent plus received) measured on main at v2.4.281, without the
// PWA's files. #1999 brought pane switch down from 32,922 and active streaming
// from 6,436. Session load and pane switch are the same every run; active
// streaming moves by about 2% with how gzip flushes land (3,655 to 3,720 over
// 16 runs), so its baseline is the largest seen. Session load was 7,263 before each
// Session carried its latest message.
const WIRE_BASELINE_BYTES = {
  sessionLoad: 8_427,
  paneSwitch: 23_347,
  activeStreaming: 3_720,
  total: 35_494,
};
// A bucket may grow this far past its baseline before the test fails: room for
// a few new fields, not for undoing #1999 (pane switch +41%, streaming +73%)
// or losing compression (237,497 bytes in total, 6.9 times the baseline).
const WIRE_HEADROOM = 0.2;
// Under this share of its baseline a bucket is either a real win to lock in or
// a benchmark that stopped exercising its path.
const WIRE_FLOOR = 0.5;

type WireBucket = keyof typeof WIRE_BASELINE_BYTES;

/** One line per bucket outside its budget; empty when every bucket is inside. */
function wireBudgetProblems(actual: Record<WireBucket, number>): string[] {
  const problems: string[] = [];
  for (const [bucket, baseline] of Object.entries(WIRE_BASELINE_BYTES)) {
    // SAFETY: `bucket` comes from the keys of WIRE_BASELINE_BYTES.
    const bytes = actual[bucket as WireBucket];
    const budget = Math.round(baseline * (1 + WIRE_HEADROOM));
    const floor = Math.round(baseline * WIRE_FLOOR);
    const delta = `${bytes >= baseline ? '+' : ''}${(((bytes - baseline) / baseline) * 100).toFixed(1)}% against the baseline of ${baseline}`;
    if (bytes > budget) {
      problems.push(`${bucket}: ${bytes} bytes is over its budget of ${budget} (${delta}; ${bytes - budget} bytes over).`);
    } else if (bytes < floor) {
      problems.push(`${bucket}: ${bytes} bytes is under its floor of ${floor} (${delta}).`);
    }
  }
  return problems;
}

const WIRE_BUDGET_HELP = [
  'Remote access (the phone and another computer) pays for every one of these bytes on a mobile link.',
  'To see the numbers: pnpm --filter main exec vitest run src/daemon/nbrWireBench.test.ts, then read the NBR_WIRE_BENCH_JSON line',
  '(PANE_NBR_OUT=<file> also writes it as JSON). Compare the per-bucket bytes with main to find what grew:',
  'sessionLoad is the first RPCs after connecting, paneSwitch is panels:list and terminal:getState, activeStreaming is the /events stream.',
  'If the change is intended (or a bucket fell under its floor because it got smaller), set WIRE_BASELINE_BYTES in',
  'main/src/daemon/nbrWireBench.test.ts to the new numbers in the same pull request and give the before and after in its description.',
].join('\n');

describe('NBR Wire-Byte Benchmark (locked loopback TCP measurement)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn();
    }
  });

  it('keeps session load, pane switch and active agent streaming within their wire-byte budgets', async () => {
    const token = 'nbr-bench-secret-token';
    const remoteConfig: RemoteDaemonConfig = createDefaultRemoteDaemonConfig();
    remoteConfig.host.config = {
      ...remoteConfig.host.config,
      enabled: true,
      listenHost: '127.0.0.1',
      listenPort: 0,
    };
    remoteConfig.host.clients = [{
      id: 'nbr-client-1',
      label: 'iPhone 16 Pro',
      createdAt: '2026-12-09T18:00:00.000Z',
      tokenHash: hashRemoteDaemonToken(token),
    }];

    const projects = buildRealisticProjects(8, 6);
    const orchSessions = buildRealisticOrchestrationSessions(12);
    const registry = new PaneCommandRegistry();

    // Register synthetic live terminals on real terminalPanelManager so getTerminalState executes the real code path.
    interface BenchTerminalRecord {
      panelId: string;
      sessionId: string;
      pty: { cols: number; rows: number };
      isVisible: boolean;
      isAlternateScreen: boolean;
      scrollbackBuffer: string;
      alternateScreenBuffer: string;
      outputBuffer: string;
      outputFlushTimer: NodeJS.Timeout | null;
      lastActivity: Date;
      screenEmulator: { restoreSnapshot: () => Promise<{ isAlternateScreen: boolean; serialized: string }> };
    }
    interface BenchTerminalStore {
      terminals: Map<string, BenchTerminalRecord>;
    }
    const readTerminalStore = <Access,>(manager: typeof terminalPanelManager): Access => {
      // SAFETY: Mirrors the private `terminals` map on `TerminalPanelManager` for this benchmark fixture.
      return manager as Access;
    };
    const terminalStore = readTerminalStore<BenchTerminalStore>(terminalPanelManager).terminals;
    const benchPanelIds: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const panelId = `pane-0-${i}-term-0`;
      const isAlt = i < 3; // 3 TUI alternate-screen (Claude Code), 2 normal shells
      const bufs = buildRealisticTerminalBuffers(i);
      benchPanelIds.push(panelId);
      terminalStore.set(panelId, {
        panelId,
        sessionId: `pane-0-${i}`,
        pty: { cols: 120, rows: 40 },
        isVisible: true,
        isAlternateScreen: isAlt,
        scrollbackBuffer: bufs.scrollback,
        alternateScreenBuffer: isAlt ? bufs.altBuffer : '',
        outputBuffer: '',
        outputFlushTimer: null,
        lastActivity: new Date('2026-12-09T18:00:00.000Z'),
        screenEmulator: {
          restoreSnapshot: async () => ({
            isAlternateScreen: isAlt,
            serialized: isAlt ? bufs.serialized : bufs.scrollback,
          }),
        },
      });
    }
    cleanups.push(async () => {
      for (const id of benchPanelIds) terminalStore.delete(id);
    });

    registry.register('sessions:get-all-with-projects', async () => ({ success: true, data: projects }));
    registry.register('orchestration-sessions:list', async () => orchSessions);
    registry.register('remote:pwa-affordances', async () => ({
      terminalShortcuts: [
        { id: 's1', key: 'ctrl+c', label: 'Interrupt', text: '\u0003' },
        { id: 's2', key: 'tab', label: 'Tab', text: '\t' },
      ],
      customCommands: [],
      chatTabsEnabled: true,
      voiceTranscription: { availableModes: ['streaming'], defaultMode: 'streaming', configured: { cleanup: false, recorded: false, streaming: true, fal: false, deepgram: true, openRouter: false }, modes: {} },
    }));
    registry.register('panels:list', async (sessionId: string) => ({ success: true, data: buildRealisticPanels(sessionId) }));
    registry.register('panels:getActive', async (sessionId: string) => buildRealisticPanels(sessionId)[0]);
    registry.register('terminal:getState', async (panelId: string) => terminalPanelManager.getTerminalState(panelId));
    registry.register('terminal:setVisibility', async () => true);
    registry.register('terminal:ack', async () => true);

    const server = new PaneRemoteHttpApiServer(
      registry,
      { getConfig: () => ({ remoteDaemon: remoteConfig, machineId: 'nbr-bench-host' }) },
      { heartbeatIntervalMs: 60_000, paneVersion: '2.4.279' },
    );
    await server.start();
    cleanups.push(() => server.stop());

    const address = server.getAddress()!;
    const proxy = await startByteCountingProxy(address.host, address.port);
    cleanups.push(() => proxy.close());

    // Standard browser header (Chrome/Safari) — already exercises Pane's existing gzip on /invoke and /events!
    const browserAcceptEncoding = 'gzip, deflate, br, zstd';
    const invoke = async (channel: string, args: unknown[]) => {
      const res = await rawRequest(
        proxy.port,
        'POST',
        '/invoke',
        {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Accept-Encoding': browserAcceptEncoding,
          'X-Pane-Remote-Runtime-Id': 'nbr-runtime-1',
        },
        JSON.stringify({ channel, args, runtimeId: 'nbr-runtime-1', clientLabel: 'Pane PWA on iPhone' }),
      );
      expect(res.statusCode).toBe(200);
      // SAFETY: HTTP 200 `/invoke` always returns `{ ok, result }` JSON payload.
      return JSON.parse(res.body.toString('utf8')) as { ok: boolean; result: unknown };
    };

    // === BUCKET 1: SESSION LOAD (PWA assets + warm ETag reload + initial hydration RPCs) ===
    const distRoot = path.resolve(__dirname, '../../../frontend/dist');
    const prevDistEnv = process.env.PANE_REMOTE_PWA_DIST;
    process.env.PANE_REMOTE_PWA_DIST = distRoot;
    cleanups.push(async () => {
      if (prevDistEnv === undefined) delete process.env.PANE_REMOTE_PWA_DIST;
      else process.env.PANE_REMOTE_PWA_DIST = prevDistEnv;
    });

    proxy.reset();
    const assetPaths = resolveRemotePwaEntryPaths(distRoot);
    let htmlEtag: string | undefined;
    for (const assetPath of assetPaths) {
      const res = await rawRequest(proxy.port, 'GET', assetPath, { 'Accept-Encoding': browserAcceptEncoding });
      expect(res.statusCode).toBe(200);
      if (assetPath === '/app/' && res.headers.etag && !Array.isArray(res.headers.etag)) {
        htmlEtag = res.headers.etag;
      }
    }
    // Warm reload of /app/ using ETag if supported
    if (assetPaths.length > 0) {
      const warmHeaders = htmlEtag
        ? { 'Accept-Encoding': browserAcceptEncoding, 'If-None-Match': htmlEtag }
        : { 'Accept-Encoding': browserAcceptEncoding };
      const warmRes = await rawRequest(proxy.port, 'GET', '/app/', warmHeaders);
      expect([200, 304]).toContain(warmRes.statusCode);
    }
    // The PWA's files are there only after a frontend build, and their size is
    // the bundle's, so the budget leaves them out.
    const assetBytes = proxy.totals().totalBytes;

    await invoke('sessions:get-all-with-projects', []);
    await invoke('orchestration-sessions:list', [{ summary: true }]);
    await invoke('remote:pwa-affordances', []);
    await invoke('panels:list', ['pane-0-0', { chatTabs: true, chatAgents: true }]);
    await invoke('terminal:getState', ['pane-0-0-term-0']);
    const sessionLoad = proxy.totals();

    // === BUCKET 2: PANE SWITCH (x5 across 3 TUI alt-screen + 2 normal terminals) ===
    proxy.reset();
    for (let i = 0; i < 5; i += 1) {
      const paneId = `pane-0-${i}`;
      const panelId = `${paneId}-term-0`;
      if (i > 0) {
        await invoke('terminal:setVisibility', [`pane-0-${i - 1}-term-0`, false, 'viewer-1']);
      }
      await invoke('panels:list', [paneId, { chatTabs: true, chatAgents: true }]);
      const stateRes = await invoke('terminal:getState', [panelId]);
      expect(stateRes.ok).toBe(true);
      await invoke('terminal:setVisibility', [panelId, true, 'viewer-1']);
    }
    const paneSwitch = proxy.totals();

    // === BUCKET 3: ACTIVE AGENT STREAMING (SSE stream with 1 visible + 4 background panels) ===
    proxy.reset();
    const sseReq = http.request({
      host: '127.0.0.1',
      port: proxy.port,
      method: 'GET',
      path: `/events?runtime_id=nbr-runtime-1&client_label=PWA`,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'text/event-stream',
        'Accept-Encoding': browserAcceptEncoding,
      },
    });
    const sseRes = await new Promise<http.IncomingMessage>((resolve, reject) => {
      sseReq.once('response', resolve);
      sseReq.once('error', reject);
      sseReq.end();
    });
    expect(sseRes.statusCode).toBe(200);
    const contentEnc = String(sseRes.headers['content-encoding'] ?? '').trim().toLowerCase();
    const decodedSse = contentEnc === 'br'
      ? sseRes.pipe(zlib.createBrotliDecompress())
      : contentEnc === 'gzip'
        ? sseRes.pipe(zlib.createGunzip())
        : sseRes;
    let sseText = '';
    decodedSse.on('data', (chunk) => {
      sseText += chunk.toString('utf8');
    });

    // Wait for initial ready event
    await new Promise<void>((resolve) => {
      const check = () => {
        if (sseText.includes('event: ready')) resolve();
        else setTimeout(check, 5);
      };
      check();
    });

    // Mark only pane-0-0-term-0 visible for this client
    await invoke('terminal:setVisibility', ['pane-0-0-term-0', true, 'viewer-1']);
    const sink = server.getEventSink();

    const makeChunk = (label: string, idx: number) =>
      `\x1b[36m[${label}]\x1b[0m step ${idx}: compiling workspace packages and running incremental verification checks...\r\n`.repeat(4);

    // Emit 60 visible terminal chunks + 60 background terminal chunks (4 background panels) + 30 chat tokens + 6 session updates
    for (let i = 0; i < 60; i += 1) {
      sink.send('terminal:output', { sessionId: 'pane-0-0', panelId: 'pane-0-0-term-0', output: makeChunk('visible', i) });
      const bgIndex = (i % 4) + 1;
      sink.send('terminal:output', { sessionId: `pane-0-${bgIndex}`, panelId: `pane-0-${bgIndex}-term-0`, output: makeChunk(`bg-${bgIndex}`, i) });
      if (i % 2 === 0) {
        sink.send('chat-tab:event', {
          panelId: 'pane-0-0-chat-0',
          generation: 1,
          type: 'delta',
          messageId: 'msg-1',
          text: `Optimizing wire framing chunk ${i} across HTTP+SSE and React render paths. `,
        });
      }
      if (i % 10 === 0) {
        sink.send('session:updated', projects[0].sessions[0]);
      }
    }

    // Wait for final visible marker to arrive on SSE stream
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const check = () => {
        if (sseText.includes('step 59:')) resolve();
        else if (Date.now() > deadline) reject(new Error('Timed out waiting for final SSE chunk'));
        else setTimeout(check, 10);
      };
      check();
    });

    sseReq.destroy();
    await new Promise((r) => setTimeout(r, 30));
    const activeStreaming = proxy.totals();

    const summary = {
      sessionLoad,
      paneSwitch,
      activeStreaming,
      totalWireBytes: sessionLoad.totalBytes + paneSwitch.totalBytes + activeStreaming.totalBytes,
      assetCount: assetPaths.length,
      assetBytes,
      sseEncoding: contentEnc || 'identity',
    };

    const json = JSON.stringify(summary);
    if (process.env.PANE_NBR_OUT) {
      fs.mkdirSync(path.dirname(process.env.PANE_NBR_OUT), { recursive: true });
      fs.writeFileSync(process.env.PANE_NBR_OUT, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    }
    process.stdout.write(`\nNBR_WIRE_BENCH_JSON=${json}\n`);

    const problems = wireBudgetProblems({
      sessionLoad: sessionLoad.totalBytes - assetBytes,
      paneSwitch: paneSwitch.totalBytes,
      activeStreaming: activeStreaming.totalBytes,
      total: summary.totalWireBytes - assetBytes,
    });
    if (summary.sseEncoding === 'identity') {
      problems.unshift("sseEncoding: /events answered a browser's Accept-Encoding without compression.");
    }
    if (problems.length > 0) {
      expect.fail(`Wire bytes are outside their budget:\n  ${problems.join('\n  ')}\n${WIRE_BUDGET_HELP}`);
    }
  });
});
