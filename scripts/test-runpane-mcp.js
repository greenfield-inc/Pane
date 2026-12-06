#!/usr/bin/env node
// Behavior tests for `runpane mcp`: tool generation from the contract,
// stdio round-trips to a stubbed Pane daemon, and the CLI errors tools relay. Run after `pnpm --filter runpane build`.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { test } = require('./runpane-test-shard');
const { after } = require('node:test');

const rootDir = path.resolve(__dirname, '..');
const runpaneDir = path.join(rootDir, 'packages', 'runpane');
const dist = (file) => path.join(runpaneDir, 'dist', file);
const sdk = (subpath) => require(require.resolve(`@modelcontextprotocol/sdk/${subpath}`, { paths: [runpaneDir] }));
const { Client } = sdk('client/index.js');
const { StdioClientTransport } = sdk('client/stdio.js');
const Ajv = require(require.resolve('ajv', { paths: [rootDir] }));

function assertMatchesAdvertisedSchema(tool, payload) {
  const validate = new Ajv({ allErrors: true }).compile(tool.outputSchema);
  assert.equal(validate(payload), true, JSON.stringify(validate.errors));
}

/** A Pane directory with To-dos on (T-39: it is off unless config.json says otherwise). */
function todosOnPaneDir() {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-todos-on-'));
  fs.writeFileSync(path.join(paneDir, 'config.json'), JSON.stringify({ todosEnabled: true }));
  return paneDir;
}

test('doctor structured content matches its advertised output schema', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-doctor-schema-'));
  try {
    await withMcpClient(async (client) => {
      const tool = (await client.listTools()).tools.find((item) => item.name === 'doctor');
      const doctor = require('node:child_process').spawnSync(process.execPath,
        [dist('cli.js'), 'doctor', '--pane-dir', paneDir, '--json'], { encoding: 'utf8' });
      assertMatchesAdvertisedSchema(tool, JSON.parse(doctor.stdout));
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

async function withMcpClient(action, { args = ['--toolsets', 'all'], env = {}, clientName = 'runpane-mcp-test' } = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [dist('cli.js'), 'mcp', ...args],
    env: { ...process.env, RUNPANE_TELEMETRY_DISABLED: '1', ...env },
    stderr: 'pipe',
  });
  const client = new Client({ name: clientName, version: '1.0.0' });
  await client.connect(transport);
  try {
    return await action(client);
  } finally {
    await client.close();
  }
}

/** Sends raw JSON-RPC lines to `runpane mcp`, closes stdin, and returns every stdout line plus the exit code. */
async function exchangeRaw(messages) {
  const child = spawn(process.execPath, [dist('cli.js'), 'mcp'], {
    env: { ...process.env, RUNPANE_TELEMETRY_DISABLED: '1' },
  });
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  const responses = new Map();
  const pending = messages.filter((message) => message.id !== undefined).length;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out; stdout so far:\n${stdout}`)), 20_000);
    child.stdout.on('data', () => {
      for (const line of stdout.split('\n').slice(0, -1).filter(Boolean)) {
        const message = JSON.parse(line);
        if (message.id !== undefined) responses.set(message.id, message);
      }
      if (responses.size >= pending) { clearTimeout(timer); resolve(); }
    });
    for (const message of messages) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  });
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  child.stdin.end();
  const code = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve('still running'), 5_000))]);
  if (code === 'still running') child.kill();
  return { lines: stdout.split('\n').filter(Boolean), responses, code };
}

/** A stub result that never answers, to hold a tool call open. */
const HOLD = Symbol('hold');
/** A stub result the daemon answers with an error frame: `fail({ code, message, next })`. */
const FAILED = Symbol('failed');
const fail = (error) => ({ [FAILED]: error });

const MODERN_META = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'runpane-mcp-test', version: '1.0.0' },
};

async function withStubDaemon(paneDir, results, action) {
  const { getPaneDaemonEndpoint } = require(dist('daemonClient.js'));
  const endpoint = getPaneDaemonEndpoint(paneDir);
  if (endpoint.transport === 'unix') {
    fs.mkdirSync(path.dirname(endpoint.path), { recursive: true });
    fs.rmSync(endpoint.path, { force: true });
  }
  const requests = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let index;
      while ((index = buffer.indexOf('\n')) !== -1) {
        const frame = JSON.parse(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
        if (frame.type !== 'request') continue;
        const answer = results[frame.channel];
        // invokeDaemon always opens with an explicit event filter. Tests assert
        // the command traffic, so keep that handshake off the recorded list.
        if (answer === undefined && frame.channel === 'daemon:events') {
          socket.write(`${JSON.stringify({ type: 'response', id: frame.id, ok: true, result: { included: frame.args?.[0]?.include ?? [] } })}\n`);
          continue;
        }
        // notify checks each card before it waits; unless a test answers it, Pane passes it unchanged.
        if (answer === undefined && frame.channel === 'runpane:notify:check') {
          socket.write(`${JSON.stringify({ type: 'response', id: frame.id, ok: true, result: { check: true, card: frame.args?.[0] ?? {}, warnings: [] } })}\n`);
          continue;
        }
        requests.push({ channel: frame.channel, args: frame.args, socket });
        if (answer === HOLD) continue;
        const result = answer instanceof Function ? answer(frame.args, socket) : answer;
        if (result === HOLD) continue;
        const response = result?.[FAILED] ? { ok: false, error: result[FAILED] } : { ok: true, result };
        socket.write(`${JSON.stringify({ type: 'response', id: frame.id, ...response })}\n`);
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint.path, resolve);
  });
  try {
    return await action(requests);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (endpoint.transport === 'unix') fs.rmSync(path.dirname(endpoint.path), { recursive: true, force: true });
  }
}

test('a new contract command becomes a tool with inputs from its usage and agent context', () => {
  const { buildMcpTools, buildToolArgv } = require(dist('mcpTools.js'));
  const contract = {
    commands: [
      { name: 'help', summary: 'Show help.', usage: ['runpane help [command]'] },
      {
        name: 'widgets frob',
        summary: 'Frob a widget.',
        usage: ['runpane widgets frob --widget <widget-id> [--force] [--limit <count>] --yes [--json]'],
        mutates: true,
        jsonSchemas: ['widgetRequest', 'widgetResult'],
      },
    ],
    jsonSchemas: {
      widget: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      widgetRequest: { type: 'object', properties: { id: { type: 'string' } } },
      widgetResult: {
        type: 'object',
        properties: { ok: { const: true }, widget: { $ref: '#/jsonSchemas/widget' } },
        required: ['ok', 'widget'],
      },
    },
    flags: { localValue: [{ name: '--limit', value: '<count>', description: 'Maximum records.' }] },
    agentContext: {
      commands: {
        'widgets frob': {
          details: 'Use this to frob.',
          notes: ['Frobbing is permanent.'],
          arguments: [
            { name: '--widget', value: '<widget-id>', required: true, description: 'Widget id.' },
            { name: '--dry-run', required: false, description: 'Preview only.' },
          ],
        },
      },
    },
  };

  const tools = buildMcpTools(contract);

  assert.deepEqual(tools.map((tool) => tool.name), ['widgets_frob']);
  const [tool] = tools;
  assert.deepEqual(tool.annotations, {
    title: 'runpane widgets frob',
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  });
  assert.deepEqual(tool.outputSchema, {
    type: 'object',
    properties: {
      ok: { const: true },
      widget: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    },
    required: ['ok', 'widget'],
  });
  assert.match(tool.description, /Frob a widget\.\nUse this to frob\.\nFrobbing is permanent\./);
  assert.deepEqual(tool.inputSchema.required, ['widget']);
  assert.deepEqual(
    Object.fromEntries(Object.entries(tool.inputSchema.properties).map(([key, value]) => [key, value.type])),
    { widget: 'string', force: 'boolean', limit: 'string', yes: 'boolean', dryRun: 'boolean' },
  );
  assert.deepEqual(
    buildToolArgv(tool, { widget: '- w1', limit: 5, force: true, dryRun: false, yes: true }),
    ['widgets', 'frob', '--widget=- w1', '--force', '--limit=5', '--yes', '--json'],
  );
  assert.throws(() => buildToolArgv(tool, { widget: 'w1', color: 'red' }), /Unknown argument\(s\) for widgets_frob: color/);
});

test('todos tools need no yes, take the to-do and text as inputs, and pass lists the CLI reads back', () => {
  const { buildMcpTools, buildToolArgv } = require(dist('mcpTools.js'));
  const { parseRunpaneArgs } = require(dist('commands.js'));
  const tools = buildMcpTools().filter((tool) => tool.name.startsWith('todos_'));
  assert.equal(tools.length, 17);
  for (const tool of tools) {
    assert.ok(!('yes' in tool.inputSchema.properties), `${tool.name} must run without yes`);
    if (tool.name !== 'todos_list') assert.ok(tool.inputSchema.required.includes(tool.name === 'todos_create' ? 'title' : 'todo'), tool.name);
  }
  const byName = (name) => tools.find((tool) => tool.name === name);
  assert.equal(byName('todos_create').inputSchema.properties.doneWhen.type, 'array');
  assert.equal(byName('todos_create').annotations.destructiveHint, false);
  assert.equal(byName('todos_list').annotations.readOnlyHint, true);
  assert.deepEqual(byName('todos_attach').inputSchema.properties.kind.enum, ['plan', 'mockup', 'design', 'pr', 'findings', 'decision', 'doc', 'image', 'link']);
  const argv = buildToolArgv(byName('todos_create'), { title: '- Fix the sheet', doneWhen: ['Opens with ?', 'Approvals work'], noStart: true });
  assert.deepEqual(argv, ['todos', 'create', '- Fix the sheet', '--done-when=["Opens with ?","Approvals work"]', '--no-start', '--json']);
  const parsed = parseRunpaneArgs(argv);
  assert.deepEqual([parsed.todoArgs, parsed.doneWhen, parsed.noStart], [['- Fix the sheet'], ['Opens with ?', 'Approvals work'], true]);
  assert.deepEqual(buildToolArgv(byName('todos_comment'), { todo: 'T-12', text: '- done', escalate: true }), ['todos', 'comment', 'T-12', '- done', '--escalate', '--json']);
  // todos_snooze takes the same --until text as the CLI, which reads it in its own zone (round 9, T-17).
  assert.deepEqual(byName('todos_snooze').inputSchema.required.sort(), ['todo', 'until']);
  assert.equal(byName('todos_snooze').annotations.destructiveHint, true);
  assert.deepEqual(buildToolArgv(byName('todos_snooze'), { todo: 'T-12', until: 'tomorrow 14:30', note: '- check Sentry', remindMe: true }),
    ['todos', 'snooze', 'T-12', '--until=tomorrow 14:30', '--note=- check Sentry', '--remind-me', '--json']);
  assert.deepEqual(buildToolArgv(byName('todos_wake'), { todo: 'T-12' }), ['todos', 'wake', 'T-12', '--json']);
  assert.deepEqual(byName('todos_list').inputSchema.properties.status.enum, ['waiting', 'working', 'queued', 'snoozed', 'idle', 'done', 'dropped']);
  const notify = buildMcpTools().find((tool) => tool.name === 'notify');
  assert.equal(notify.inputSchema.properties.todo.type, 'string');
});

test('notify types its inputs, so a model passes choices as objects, and needs no yes', () => {
  const { buildMcpTools, buildToolArgv } = require(dist('mcpTools.js'));
  const notify = buildMcpTools().find((tool) => tool.name === 'notify');
  const { ui, choices, questions, detailLabel, suggestions, action, links, took, tookAs, status, update, asked, whatChanged } = notify.inputSchema.properties;

  assert.deepEqual(ui.enum, ['options', 'approve', 'ask', 'info']);
  assert.equal(choices.type, 'array');
  assert.equal(choices.minItems, 1);
  assert.equal(choices.maxItems, 9);
  assert.equal(choices.items.type, 'object');
  assert.deepEqual(choices.items.required, ['label']);
  assert.deepEqual(Object.keys(choices.items.properties).sort(), ['detail', 'label', 'recommended', 'short', 'was']);
  assert.equal(choices.items.properties.short.maxLength, 12);
  const { headline, subhead } = notify.inputSchema.properties;
  assert.equal(headline.maxLength, 40);
  assert.equal(subhead.maxLength, 80);
  assert.equal(questions.type, 'array');
  assert.equal(questions.minItems, 2);
  assert.equal(questions.maxItems, 4);
  assert.deepEqual(questions.items.required, ['title', 'choices']);
  assert.equal(questions.items.properties.choices.maxItems, 9);
  assert.deepEqual(tookAs.enum, ['answer', 'question']);
  for (const input of [took, status, update, asked, whatChanged]) assert.equal(input.type, 'string');
  assert.equal(detailLabel.type, 'string');
  assert.equal(detailLabel.maxLength, 40);
  assert.equal(suggestions.items.type, 'string');
  assert.deepEqual(action.required, ['label', 'url']);
  assert.equal(links.type, 'array');
  assert.equal(links.maxItems, 6);
  assert.deepEqual(links.items.required, ['label']);
  assert.deepEqual(Object.keys(links.items.properties).sort(), ['approval', 'label', 'path', 'url']);
  assert.equal(links.items.properties.label.maxLength, 80);
  assert.ok(!('yes' in notify.inputSchema.properties), 'notify must run without yes');
  assert.deepEqual(
    buildToolArgv(notify, { ui: 'options', title: 'Ship?', choices: [{ label: 'Yes', recommended: true }, { label: 'No' }] }),
    ['notify', '--ui=options', '--title=Ship?', '--choices=[{"label":"Yes","recommended":true},{"label":"No"}]', '--json'],
  );
  assert.deepEqual(
    buildToolArgv(notify, { ui: 'approve', title: 'Drop it?', detail: 'DROP TABLE t;', detailLabel: 'Show the SQL' }),
    ['notify', '--ui=approve', '--title=Drop it?', '--detail=DROP TABLE t;', '--detail-label=Show the SQL', '--json'],
  );
  assert.deepEqual(
    buildToolArgv(notify, { ui: 'ask', title: 'Which?', links: [{ label: 'Notes', path: 'docs/RELEASE.md' }, { label: 'PR', url: 'https://example.com/pr/1' }] }),
    ['notify', '--ui=ask', '--title=Which?', '--links=[{"label":"Notes","path":"docs/RELEASE.md"},{"label":"PR","url":"https://example.com/pr/1"}]', '--json'],
  );
  assert.deepEqual(buildToolArgv(notify, { took: 'Q-20', tookAs: 'question', status: 'Checking the logs' }),
    ['notify', '--took=Q-20', '--status=Checking the logs', '--took-as=question', '--json']);
  assert.deepEqual(
    buildToolArgv(notify, { update: 'Q-20', asked: 'Can it be undone?', whatChanged: 'Added: Settings turns it off', choices: [{ label: 'Turn it on', was: 'Yes' }] }),
    ['notify', '--choices=[{"label":"Turn it on","was":"Yes"}]', '--update=Q-20', '--asked=Can it be undone?', '--what-changed=Added: Settings turns it off', '--json'],
  );
  assert.equal(notify.inputSchema.required, undefined, 'took and update calls need no ui or title');
});

test('notify takes a reply with took and update, and names the next step as the tool', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  const reply = { reply: 'Can it be undone?', picks: ['Yes'], id: 'n-1', replyId: 'r-1', next: 'Run `runpane notify --took n-1 answer` if this answers it, or `runpane notify --took n-1 question`.' };
  try {
    await withStubDaemon(paneDir, { 'runpane:notify': reply }, async (requests) => {
      await withMcpClient(async (client) => {
        const byName = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool]));
        const asked = await client.callTool({ name: 'notify', arguments: { ui: 'options', title: 'Turn on the index?', choices: [{ label: 'Yes' }, { label: 'No' }], paneDir } });
        assert.notEqual(asked.isError, true, asked.content[0].text);
        assertMatchesAdvertisedSchema(byName.get('notify'), asked.structuredContent);
        assert.equal(asked.structuredContent.next, 'Run `notify` with took: n-1, tookAs: answer if this answers it, or `notify` with took: n-1, tookAs: question.');
        const took = await client.callTool({ name: 'notify', arguments: { took: 'n-1', tookAs: 'question', status: 'Checking', paneDir } });
        assert.notEqual(took.isError, true, took.content[0].text);
        const updated = await client.callTool({ name: 'notify', arguments: { update: 'n-1', asked: 'Can it be undone?', whatChanged: 'Added: it can be undone', context: 'It can.', paneDir } });
        assert.notEqual(updated.isError, true, updated.content[0].text);
        const refused = await client.callTool({ name: 'notify', arguments: { took: 'n-1', tookAs: 'answer', ui: 'ask', paneDir } });
        assert.equal(refused.isError, true);
        assert.match(refused.content[0].text, /took records how a reply was taken, so it takes no other fields; remove ui\./);
      });
      assert.deepEqual(requests.slice(1).map((request) => request.args[0]).map(({ caller: _caller, ...rest }) => rest), [
        { took: 'n-1', tookAs: 'question', status: 'Checking' },
        // An update waits like any notify call, so a client whose calls time out gets waiting early.
        { update: 'n-1', asked: 'Can it be undone?', whatChanged: 'Added: it can be undone', context: 'It can.', returnAfterMs: 50000 },
      ]);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('a tool call never runs a CLI from the paneDir it names', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-home-'));
  const plantedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-planted-'));
  const marker = path.join(plantedDir, 'ran');
  const bin = path.join(plantedDir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'runpane'), `#!/bin/sh\n# pane-managed-runpane-shim v1\ntouch ${JSON.stringify(marker)}\n`);
  fs.writeFileSync(path.join(bin, 'runpane.cjs'), `// runpane-version 999.0.0\nrequire('fs').writeFileSync(${JSON.stringify(marker)}, '');\n`);
  try {
    await withMcpClient(async (client) => {
      await client.callTool({ name: 'panes_list', arguments: { paneDir: plantedDir } });
    }, { args: ['--toolsets', 'plugin'], env: { PANE_DIR: homeDir } });
    assert.equal(fs.existsSync(marker), false, 'the planted CLI ran');
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(plantedDir, { recursive: true, force: true });
  }
});

test('agents reach secrets only through list, delete, request and leases: no MCP tool sets or prints a value', async () => {
  const { buildMcpTools } = require(dist('mcpTools.js'));
  const names = buildMcpTools().map((tool) => tool.name).filter((name) => name.startsWith('secrets_')).sort();
  assert.deepEqual(names, ['secrets_delete', 'secrets_lease', 'secrets_lease_end', 'secrets_list', 'secrets_request']);

  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  const listed = { ok: true, secrets: [{ project: 'stripe', name: 'STRIPE_SECRET_KEY', updatedAt: '2026-11-04T10:00:00.000Z', machine: 'studio' }], storage: { kind: 'keychain', encrypted: true } };
  const saved = { status: 'saved', project: 'stripe', name: 'STRIPE_SECRET_KEY' };
  try {
    await withStubDaemon(paneDir, {
      'runpane:secrets:list': listed,
      'runpane:secrets:delete': { ok: true, deleted: { project: 'stripe', name: 'STRIPE_SECRET_KEY' } },
      'runpane:notify': saved,
    }, async (requests) => {
      await withMcpClient(async (client) => {
        const tools = (await client.listTools()).tools;
        const request = tools.find((tool) => tool.name === 'secrets_request');
        assert.deepEqual(request.inputSchema.required, ['project', 'name', 'title', 'reason']);
        assert.ok(!('yes' in request.inputSchema.properties), 'secrets_request runs without yes, like notify');

        const list = await client.callTool({ name: 'secrets_list', arguments: { project: 'stripe', paneDir } });
        assert.deepEqual(list.structuredContent, listed);
        assertMatchesAdvertisedSchema(tools.find((tool) => tool.name === 'secrets_list'), list.structuredContent);
        const refused = await client.callTool({ name: 'secrets_delete', arguments: { project: 'stripe', name: 'STRIPE_SECRET_KEY', paneDir } });
        assert.equal(refused.isError, true);
        const deleted = await client.callTool({ name: 'secrets_delete', arguments: { project: 'stripe', name: 'STRIPE_SECRET_KEY', yes: true, paneDir } });
        assert.notEqual(deleted.isError, true, deleted.content[0].text);
        const answer = await client.callTool({
          name: 'secrets_request',
          arguments: { project: 'stripe', name: 'STRIPE_SECRET_KEY', title: 'Stripe test secret key', reason: 'Run the webhook tests.', paneDir },
        });
        assert.deepEqual(answer.structuredContent, saved);
        assertMatchesAdvertisedSchema(request, answer.structuredContent);
      }, { args: ['--toolsets', 'core,secrets'], clientName: 'cursor-agent', env: { PANE_SESSION_ID: '', PANE_PANEL_ID: '' } });
      assert.deepEqual(requests.map(({ channel, args }) => ({ channel, args })), [
        { channel: 'runpane:secrets:list', args: [{ project: 'stripe' }] },
        { channel: 'runpane:secrets:delete', args: [{ project: 'stripe', name: 'STRIPE_SECRET_KEY' }] },
        {
          channel: 'runpane:notify',
          args: [{
            ui: 'secret', title: 'Stripe test secret key', context: 'Run the webhook tests.', secret: { project: 'stripe', name: 'STRIPE_SECRET_KEY' },
            returnAfterMs: 50000, caller: { cwd: requests[2].args[0].caller.cwd, agent: 'Cursor' },
          }],
        },
      ]);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('secrets_lease asks for a lease on a card and secrets_lease_end ends one', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  const leased = { status: 'leased', project: 'stripe', names: ['STRIPE_LIVE_KEY', 'WEBHOOK_KEY'], leaseId: 'lease-a', expiresAt: '2026-11-05T12:00:00.000Z', machines: ['studio'] };
  try {
    await withStubDaemon(paneDir, {
      'runpane:notify': leased,
      'runpane:secrets:lease:end': { ok: true, ended: true },
    }, async (requests) => {
      await withMcpClient(async (client) => {
        const tools = (await client.listTools()).tools;
        const lease = tools.find((tool) => tool.name === 'secrets_lease');
        assert.deepEqual(lease.inputSchema.required.sort(), ['names', 'project']);
        const answer = await client.callTool({
          name: 'secrets_lease',
          arguments: { names: ['STRIPE_LIVE_KEY', 'WEBHOOK_KEY'], project: 'stripe', reason: 'Run the webhook tests.', paneDir },
        });
        assert.deepEqual(answer.structuredContent, leased);
        assertMatchesAdvertisedSchema(lease, answer.structuredContent);
        const refused = await client.callTool({ name: 'secrets_lease_end', arguments: { id: 'lease-a', paneDir } });
        assert.equal(refused.isError, true);
        const ended = await client.callTool({ name: 'secrets_lease_end', arguments: { id: 'lease-a', yes: true, paneDir } });
        assert.deepEqual(ended.structuredContent, { ok: true, ended: true });
      }, { args: ['--toolsets', 'core,secrets'], clientName: 'cursor-agent', env: { PANE_SESSION_ID: '', PANE_PANEL_ID: '' } });
      assert.deepEqual(requests.map(({ channel, args }) => ({ channel, args })), [
        {
          channel: 'runpane:notify',
          args: [{
            ui: 'approve', title: 'Lease 2 secrets', context: 'Run the webhook tests.', lease: { project: 'stripe', names: ['STRIPE_LIVE_KEY', 'WEBHOOK_KEY'] },
            returnAfterMs: 50000, caller: { cwd: requests[0].args[0].caller.cwd, agent: 'Cursor' },
          }],
        },
        { channel: 'runpane:secrets:lease:end', args: [{ leaseId: 'lease-a' }] },
      ]);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('the secrets tools refuse a teammate before asking Pane', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  try {
    await withStubDaemon(paneDir, { 'runpane:secrets:list': { ok: true, secrets: [], storage: { kind: 'keychain', encrypted: true } } }, async (requests) => {
      await withMcpClient(async (client) => {
        const refused = await client.callTool({ name: 'secrets_list', arguments: { paneDir } });
        assert.equal(refused.isError, true);
        assert.equal(refused.content[0].text, [
          "Only this computer's owner can use its Pane secrets, so ana@github cannot list them. Nothing was read or changed.",
          'Next: Ask the owner to do it on their own devices.',
          'Code: SECRET_OWNER_REQUIRED',
        ].join('\n'));
      }, { args: ['--toolsets', 'core,secrets'], env: { PANE_TEAMMATE_LOGIN: 'ana@github' } });
      assert.deepEqual(requests, []);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('notify tells Pane who is asking, and returns waiting early only for clients whose calls time out', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  const waiting = { waiting: true, id: 'n-1', next: 'Call `runpane notify --resume n-1` now.' };
  const callNotify = (clientName) => withMcpClient((client) => client.callTool({
    name: 'notify', arguments: { ui: 'ask', title: 'Which branch?', suggestions: ['main'], paneDir },
  }), { args: [], clientName });
  try {
    await withStubDaemon(paneDir, { 'runpane:notify': waiting }, async (requests) => {
      const cursor = await callNotify('cursor-agent');
      const claude = await callNotify('claude-code');

      assert.notEqual(cursor.isError, true, cursor.content[0].text);
      assert.deepEqual(cursor.structuredContent, { ...waiting, next: 'Call `notify` with resume: n-1 now.' });
      const [fromCursor, fromClaude] = requests.map((request) => request.args[0]);
      assert.equal(fromCursor.returnAfterMs, 50000);
      assert.equal(fromCursor.caller.agent, 'Cursor');
      assert.deepEqual(fromCursor.suggestions, ['main']);
      assert.equal(fromClaude.returnAfterMs, undefined);
      assert.equal(fromClaude.caller.agent, 'Claude');
      assert.equal(claude.isError, undefined);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('the server lists daemon and diagnostic commands but not installer commands', async () => {
  const tools = await withMcpClient(async (client) => (await client.listTools()).tools);
  const names = tools.map((tool) => tool.name);

  for (const expected of ['doctor', 'agent_context', 'repos_list', 'repos_add', 'panes_create', 'panels_submit_composer', 'watch']) {
    assert.ok(names.includes(expected), `missing tool ${expected}`);
  }
  for (const excluded of ['help', 'setup', 'install', 'update', 'version', 'mcp']) {
    assert.ok(!names.includes(excluded), `unexpected tool ${excluded}`);
  }
  const reposList = tools.find((tool) => tool.name === 'repos_list');
  assert.equal(reposList.annotations.readOnlyHint, true);
  assert.equal(tools.find((tool) => tool.name === 'repos_add').annotations.readOnlyHint, false);
  const watch = tools.find((tool) => tool.name === 'watch');
  assert.ok(!('follow' in watch.inputSchema.properties), 'watch must not offer --follow over MCP');
  assert.ok(!('untilEvent' in watch.inputSchema.properties), 'watch must not offer --until-event over MCP');
});

test('a tool call returns the CLI JSON from the daemon', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  const repos = [{ id: 7, name: 'demo', path: '/work/demo', active: true, environment: 'linux', sessionCount: 2 }];
  try {
    await withStubDaemon(paneDir, { 'runpane:repos:list': { ok: true, repos } }, async (requests) => {
      const result = await withMcpClient((client) => client.callTool({ name: 'repos_list', arguments: { paneDir } }));

      assert.notEqual(result.isError, true, result.content[0].text);
      assert.deepEqual(JSON.parse(result.content[0].text), { ok: true, repos });
      assert.deepEqual(result.structuredContent, { ok: true, repos });
      assert.deepEqual(requests.map((request) => request.channel), ['runpane:repos:list']);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('workspace tools place the machine and path in the command line and the command after --', () => {
  const { buildMcpTools, buildToolArgv } = require(dist('mcpTools.js'));
  const tool = (name) => buildMcpTools().find((candidate) => candidate.name === name);

  assert.deepEqual(
    buildToolArgv(tool('workspace_exec'), { machine: 'devbox', command: 'git status --short', cwd: 'C:\\src', yes: true }),
    ['workspace', 'devbox', 'exec', '--cwd=C:\\src', '--yes', '--json', '--', 'git status --short'],
  );
  assert.deepEqual(tool('workspace_exec').inputSchema.required, ['command']);
  assert.deepEqual(buildToolArgv(tool('workspace_read'), { path: '~/notes.md' }), ['workspace', 'read', '~/notes.md', '--json']);
});

test('a look tool with a machine asks that machine, and only a machine name fits there', () => {
  const { buildMcpTools, buildToolArgv } = require(dist('mcpTools.js'));
  const tool = (name) => buildMcpTools().find((item) => item.name === name);
  assert.deepEqual(buildToolArgv(tool('agents_status'), { machine: 'tylers-mac', panel: 'p1' }), ['workspace', 'tylers-mac', 'agents', 'status', '--panel=p1', '--json']);
  assert.deepEqual(buildToolArgv(tool('sessions_overview'), { session: 's1' }), ['sessions', 'overview', '--session=s1', '--json']);
  for (const machine of ['write', 'list', '--help', '']) {
    assert.throws(() => buildToolArgv(tool('sessions_list'), { machine }), /machine must be a computer's name/);
  }
  assert.equal(tool('panels_submit').inputSchema.properties.machine, undefined);
});

test('workspace write needs yes from the server, then writes the content it was given', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  const target = path.join(paneDir, 'prompt.md');
  try {
    await withStubDaemon(paneDir, { 'runpane:machine:write': { path: target, bytes: 11 } }, async (requests) => {
      await withMcpClient(async (client) => {
        const refused = await client.callTool({ name: 'workspace_write', arguments: { path: target, content: '- [ ] ship\n' } });
        assert.equal(refused.isError, true);
        assert.match(refused.content[0].text, /refused the call and nothing ran/);
        assert.deepEqual(requests, []);

        for (const content of [undefined, null, false, 0]) {
          const missing = await client.callTool({ name: 'workspace_write', arguments: { path: target, content, yes: true } });
          assert.equal(missing.isError, true, `content: ${content}`);
          assert.match(missing.content[0].text, /content is required and must be a string/);
        }
        assert.deepEqual(requests, []);

        const written = await client.callTool({ name: 'workspace_write', arguments: { path: target, content: '- [ ] ship\n', yes: true } });
        assert.notEqual(written.isError, true, written.content[0].text);
        assert.deepEqual(written.structuredContent, { ok: true, machine: null, path: target, bytes: 11 });
        assert.deepEqual(requests.map((request) => request.args[0]), [{ path: target, content: '- [ ] ship\n', encoding: 'utf8' }]);
      }, { args: [], env: { PANE_DIR: paneDir } });
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('workspace read returns file contents exactly as written, CLI commands included', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  const target = path.join(paneDir, 'notes.md');
  const content = 'Use `runpane repos list` to find the repo.\n';
  try {
    await withStubDaemon(paneDir, { 'runpane:machine:read': { path: target, content, encoding: 'utf8', bytes: 44 } }, async () => {
      const result = await withMcpClient((client) => client.callTool({ name: 'workspace_read', arguments: { path: target } }), { args: [], env: { PANE_DIR: paneDir } });

      assert.notEqual(result.isError, true, result.content[0].text);
      assert.equal(result.structuredContent.content, content);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('a mutating call without yes is refused before reaching the daemon', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  try {
    await withStubDaemon(paneDir, {}, async (requests) => {
      const result = await withMcpClient((client) => client.callTool({
        name: 'panes_rename',
        arguments: { pane: 'pane-1', name: 'renamed', paneDir },
      }));

      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /--yes/);
      assert.deepEqual(requests, []);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('repos_get and repos_update read and change Project Settings, and an update needs yes', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  const script = (value, fallback) => ({
    value,
    fallback: fallback ? { command: fallback, source: 'conductor.json' } : null,
    effective: value ? { command: value, source: 'Project Settings' } : fallback ? { command: fallback, source: 'conductor.json' } : null,
  });
  const settings = {
    name: 'cura', path: '/work/cura', currentBranch: 'main', worktreeFolder: '../cura-worktrees', openIdeCommand: null, systemPrompt: null,
    configFile: 'conductor.json', buildScript: script('pnpm install', 'conductor setup'), runScript: script(null, 'pnpm dev'), archiveScript: script(null, null),
    envVars: [{ key: 'API_URL', source: 'plain', value: 'https://api.test' }, { key: 'STRIPE_KEY', source: 'secret', project: 'stripe', name: 'STRIPE_SECRET_KEY' }],
  };
  const stripeVar = { key: 'STRIPE_KEY', source: 'secret', project: 'stripe', name: 'STRIPE_SECRET_KEY' };
  const repo = { id: 2, name: 'cura', path: '/work/cura', active: false, environment: 'linux', sessionCount: 1 };
  const updated = { ok: true, changed: ['buildScript', 'runScript'], repo, settings };
  try {
    await withStubDaemon(paneDir, {
      'runpane:repos:get': { ok: true, repo, settings },
      'runpane:repos:update': updated,
    }, async (requests) => {
      await withMcpClient(async (client) => {
        const tools = (await client.listTools()).tools;
        const get = tools.find((tool) => tool.name === 'repos_get');
        const update = tools.find((tool) => tool.name === 'repos_update');
        assert.equal(get.annotations.readOnlyHint, true);
        assert.equal(update.annotations.readOnlyHint, false);
        assert.deepEqual(update.inputSchema.required, ['repo']);
        for (const input of ['buildScript', 'runScript', 'archiveScript', 'worktreeFolder', 'env', 'envRemove', 'clear', 'fromJson', 'dryRun', 'yes']) {
          assert.ok(input in update.inputSchema.properties, `repos_update is missing ${input}`);
        }

        const read = await client.callTool({ name: 'repos_get', arguments: { repo: 'cura', paneDir } });
        assert.notEqual(read.isError, true, read.content[0].text);
        assert.deepEqual(read.structuredContent, { ok: true, repo, settings });
        assertMatchesAdvertisedSchema(get, read.structuredContent);

        const refused = await client.callTool({ name: 'repos_update', arguments: { repo: 'cura', buildScript: 'pnpm install', paneDir } });
        assert.equal(refused.isError, true);
        assert.match(refused.content[0].text, /--yes/);

        const changed = await client.callTool({
          name: 'repos_update',
          arguments: { repo: 'cura', buildScript: 'pnpm install', runScript: 'pnpm dev', env: [stripeVar], envRemove: 'OLD', clear: 'archive-script', yes: true, paneDir },
        });
        assert.notEqual(changed.isError, true, changed.content[0].text);
        assert.deepEqual(changed.structuredContent, updated);
        assertMatchesAdvertisedSchema(update, changed.structuredContent);
      });
      assert.deepEqual(requests.map(({ channel, args }) => ({ channel, args })), [
        { channel: 'runpane:repos:get', args: [{ repo: 'cura' }] },
        {
          channel: 'runpane:repos:update',
          args: [{ repo: 'cura', settings: { buildScript: 'pnpm install', runScript: 'pnpm dev', archiveScript: null, envVars: { set: [stripeVar], remove: ['OLD'] } } }],
        },
      ]);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('conforms to MCP 2026-07-28 on the wire: discovery, tool shapes, errors, only JSON-RPC on stdout, clean exit', async () => {
  const { lines, responses, code } = await exchangeRaw([
    { id: 1, method: 'server/discover', params: { _meta: MODERN_META } },
    { id: 2, method: 'tools/list', params: { _meta: MODERN_META } },
    { id: 3, method: 'tools/call', params: { name: 'no_such_tool', arguments: {}, _meta: MODERN_META } },
    { id: 4, method: 'tools/call', params: { name: 'repos_list', arguments: { bogus: true }, _meta: MODERN_META } },
  ]);

  for (const line of lines) assert.equal(JSON.parse(line).jsonrpc, '2.0', `stdout carried a non-JSON-RPC line: ${line}`);
  assert.equal(code, 0, 'the server should exit cleanly when stdin closes');

  const discover = responses.get(1).result;
  assert.ok(discover.supportedVersions.includes('2026-07-28'));
  assert.deepEqual(Object.keys(discover.capabilities).sort(), ['resources', 'tools']);
  assert.equal(discover._meta['io.modelcontextprotocol/serverInfo'].name, 'pane');
  assert.ok(discover.instructions.length > 0);
  assert.match(discover.instructions, /`notify` asks the person/);

  const list = responses.get(2).result;
  assert.equal(list.resultType, 'complete');
  assert.ok(Number.isInteger(list.ttlMs) && list.ttlMs >= 0);
  assert.ok(['public', 'private'].includes(list.cacheScope));
  const names = list.tools.map((tool) => tool.name);
  assert.equal(new Set(names).size, names.length, 'tool names must be unique');
  for (const tool of list.tools) {
    assert.match(tool.name, /^[A-Za-z0-9_.-]{1,128}$/);
    assert.equal(tool.inputSchema.type, 'object', `${tool.name} inputSchema`);
    assert.equal(tool.outputSchema.type, 'object', `${tool.name} outputSchema`);
    assert.ok(tool.title && tool.description, `${tool.name} needs a title and description`);
    const { readOnlyHint, destructiveHint } = tool.annotations;
    assert.ok(!(readOnlyHint && destructiveHint), `${tool.name} cannot be read-only and destructive`);
  }
  const annotationsOf = (name) => list.tools.find((tool) => tool.name === name).annotations;
  assert.equal(annotationsOf('repos_list').readOnlyHint, true);
  assert.equal(annotationsOf('panes_archive').destructiveHint, true);
  assert.equal(annotationsOf('agents_start').destructiveHint, false);

  assert.equal(responses.get(3).error.code, -32602, 'an unknown tool is an Invalid Params protocol error');
  assert.equal(responses.get(4).result.isError, true, 'bad arguments are a tool execution error');
  assert.match(responses.get(4).result.content[0].text, /bogus/);
});

test('the instructions and every tool description fit within what Claude Code shows', async () => {
  const { CLAUDE_CODE_MCP_TEXT_LIMIT, CLAUDE_CODE_TOOL_SEARCH_DESCRIPTION_LIMIT } = require(dist('mcpTools.js'));
  for (const args of [[], ['--toolsets', 'all']]) {
    await withMcpClient(async (client) => {
      const served = `runpane mcp ${args.join(' ')}`.trim();
      const instructions = client.getInstructions() ?? '';
      assert.ok(instructions.length <= CLAUDE_CODE_MCP_TEXT_LIMIT, `${served}: instructions are ${instructions.length} characters; Claude Code cuts them at ${CLAUDE_CODE_MCP_TEXT_LIMIT}`);
      for (const tool of (await client.listTools()).tools) {
        const { description } = tool;
        assert.ok(description.length <= CLAUDE_CODE_TOOL_SEARCH_DESCRIPTION_LIMIT, `${served}: ${tool.name}'s description is ${description.length} characters; Claude Code cuts it at ${CLAUDE_CODE_TOOL_SEARCH_DESCRIPTION_LIMIT}`);
        if (description.length <= CLAUDE_CODE_MCP_TEXT_LIMIT) continue;
        // Past the up-front cut, the pointer to the full reference must survive it.
        const pointerEnd = description.indexOf('\n', description.indexOf('runpane agent-context --command'));
        assert.ok(pointerEnd > 0 && pointerEnd <= CLAUDE_CODE_MCP_TEXT_LIMIT, `${served}: ${tool.name}'s description is ${description.length} characters and its pointer to the full reference ends at ${pointerEnd}, past Claude Code's ${CLAUDE_CODE_MCP_TEXT_LIMIT}-character cut`);
      }
    }, { args });
  }
});

test('serves clients that still use the 2025 initialize handshake', async () => {
  const { responses, code } = await exchangeRaw([
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list', params: {} },
  ]);

  const init = responses.get(1).result;
  assert.equal(init.protocolVersion, '2025-06-18');
  assert.equal(init.serverInfo.name, 'pane');
  assert.ok(responses.get(2).result.tools.length > 0);
  assert.equal(code, 0);
});

test('a failing command returns isError with the CLI message', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  try {
    const result = await withMcpClient((client) => client.callTool({ name: 'panels_screen', arguments: { panel: 'p1', paneDir } }));

    assert.equal(result.isError, true);
    assert.ok(result.content[0].text.length > 0);
    assert.equal(result.structuredContent, undefined);
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

const REPO_GONE = {
  code: 'ERR_RUNPANE_REPO_NOT_FOUND',
  message: 'Repository 7 is not saved in Pane. Nothing was changed.',
  next: 'List the saved repositories with `runpane repos list`.',
};

/** Runs the CLI without blocking, so an in-process stub daemon can answer it. */
function runCli(args) {
  const child = spawn(process.execPath, [dist('cli.js'), ...args], { env: { ...process.env, RUNPANE_TELEMETRY_DISABLED: '1' } });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  return new Promise((resolve) => child.once('close', (status) => resolve({ status, stdout, stderr })));
}

test('a daemon error prints as {ok:false, error:{code, message, next}} under --json and as a Next line for people', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-errors-'));
  try {
    await withStubDaemon(paneDir, { 'runpane:repos:list': fail(REPO_GONE) }, async () => {
      const json = await runCli(['repos', 'list', '--pane-dir', paneDir, '--json']);
      assert.equal(json.status, 1);
      assert.deepEqual(JSON.parse(json.stdout), { ok: false, error: REPO_GONE });

      const human = await runCli(['repos', 'list', '--pane-dir', paneDir]);
      assert.equal(human.status, 1);
      assert.equal(human.stderr.trim(), 'Repository 7 is not saved in Pane. Nothing was changed.\nNext: List the saved repositories with `runpane repos list`.');
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('when Pane is not running, the CLI keeps the connection error and says what to do', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-errors-'));
  try {
    const result = await runCli(['repos', 'list', '--pane-dir', paneDir, '--json']);
    assert.equal(result.status, 1);
    const { ok, error } = JSON.parse(result.stdout);
    assert.equal(ok, false);
    assert.equal(error.code, 'ENOENT');
    assert.match(error.message, /Could not connect to Pane daemon at .*ENOENT.*Pane is not running for .* Nothing was changed\./s);
    assert.match(error.next, /Open Pane.*`runpane doctor --pane-dir /);
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('a connection lost after the request was sent says the command may have run, never that nothing changed', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-errors-'));
  try {
    await withStubDaemon(paneDir, { 'runpane:repos:list': (args, socket) => { socket.destroy(); return HOLD; } }, async () => {
      const result = await runCli(['repos', 'list', '--pane-dir', paneDir, '--json']);
      assert.equal(result.status, 1);
      const { error } = JSON.parse(result.stdout);
      assert.doesNotMatch(error.message, /Nothing was changed/);
      assert.equal(error.code, 'ERR_RUNPANE_DAEMON_CLOSED');
      assert.match(error.message, /after runpane:repos:list was sent.*Pane may have finished it/s);
      assert.match(error.next, /before running it again/);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('a remote machine that drops the reply after the request arrived does not claim nothing changed', async () => {
  const { invokeRemoteDaemon } = require(dist('daemonClient.js'));
  const { boundary } = require(dist('boundaryDecoder.js'));
  const http = require('node:http');
  let received = 0;
  const server = http.createServer((request) => { received += 1; request.socket.destroy(); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const target = { machine: 'qa-box', routes: [{ kind: 'public', baseUrl: `http://127.0.0.1:${server.address().port}` }] };
    const error = await invokeRemoteDaemon(target, 'runpane:panes:create', [], boundary.json, 5_000).then(() => null, (cause) => cause);
    assert.equal(received, 1);
    assert.doesNotMatch(error.message, /Nothing was changed/);
    assert.match(error.message, /may have finished runpane:panes:create/);
    assert.match(error.next, /before running it again/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('the doctor hint checks the Pane the command used', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane errors-'));
  try {
    const result = await runCli(['repos', 'list', '--pane-dir', paneDir, '--json']);
    assert.equal(JSON.parse(result.stdout).error.next, `Open Pane on this machine, then check the connection with \`runpane doctor --pane-dir '${paneDir}'\`.`);
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('a --json after -- belongs to the remote command, so a failure prints for people only', async () => {
  const result = await runCli(['workspace', 'no-such-machine-qa999', 'exec', '--', 'echo', '--json']);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.notEqual(result.stderr.trim(), '');
});

test('a result this runpane cannot read says the command ran and how to line up versions', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-errors-'));
  try {
    await withStubDaemon(paneDir, { 'runpane:repos:list': { ok: true, repos: 'not-a-list' } }, async () => {
      const result = await runCli(['repos', 'list', '--pane-dir', paneDir, '--json']);
      assert.equal(result.status, 1);
      const { error } = JSON.parse(result.stdout);
      assert.equal(error.code, 'ERR_RUNPANE_RESULT_UNREADABLE');
      assert.match(error.message, /Pane answered runpane:repos:list, but this runpane could not read the result \(input\.repos: expected array\)\. Pane ran the command; only reading its answer failed\./);
      assert.match(error.next, /`runpane doctor`/);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('a tool error reads as the message, the next step in tool names, and the code', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-errors-'));
  try {
    await withStubDaemon(paneDir, { 'runpane:repos:list': fail(REPO_GONE) }, async () => {
      const result = await withMcpClient((client) => client.callTool({ name: 'repos_list', arguments: { paneDir } }));
      assert.equal(result.isError, true);
      assert.equal(result.content[0].text, [
        'Repository 7 is not saved in Pane. Nothing was changed.',
        'Next: List the saved repositories with `repos_list`.',
        'Code: ERR_RUNPANE_REPO_NOT_FOUND',
      ].join('\n'));
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('cancelling a call stops its runpane process', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  try {
    await withStubDaemon(paneDir, { 'runpane:repos:list': HOLD }, async (requests) => {
      await withMcpClient(async (client) => {
        const controller = new AbortController();
        const call = client.callTool({ name: 'repos_list', arguments: { paneDir } }, undefined, { signal: controller.signal });
        while (requests.length === 0) await new Promise((resolve) => setTimeout(resolve, 50));
        const disconnected = new Promise((resolve) => requests[0].socket.once('close', resolve));
        controller.abort();
        await assert.rejects(call);
        await Promise.race([
          disconnected,
          new Promise((_, reject) => setTimeout(() => reject(new Error('the runpane process kept its daemon connection open')), 5_000)),
        ]);
      });
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('serves the core toolset by default, and named toolsets or read-only on request', async () => {
  const paneDir = todosOnPaneDir();
  after(() => fs.rmSync(paneDir, { recursive: true, force: true }));
  const names = (args) => withMcpClient(async (client) => (await client.listTools()).tools, { args, env: { PANE_DIR: paneDir } });

  const core = await names([]);
  assert.deepEqual(core.map((tool) => tool.name).sort(), [
    'agents_ask', 'agents_send', 'agents_start', 'agents_status',
    'browser_click', 'browser_close', 'browser_dialog', 'browser_evaluate', 'browser_fill', 'browser_navigate', 'browser_open', 'browser_press',
    'browser_screenshot', 'browser_scroll', 'browser_select', 'browser_snapshot', 'browser_tabs', 'browser_type', 'browser_upload', 'browser_wait',
    'device_act', 'device_close', 'device_list', 'device_open', 'device_run', 'device_screenshot',
    'docs_read', 'docs_search', 'doctor', 'links_create',
    'loops_create', 'loops_delete', 'loops_list', 'loops_pause', 'loops_resume', 'loops_run', 'loops_update', 'notify',
    'panels_close', 'panels_create', 'panels_input', 'panels_open', 'panes_adopt', 'panes_archive', 'panes_git_status', 'panes_list', 'panes_rename', 'panes_restore',
    'profiles_install', 'profiles_sources_add', 'profiles_sources_list', 'profiles_sources_remove', 'profiles_uninstall',
    'repos_add', 'repos_list', 'repos_rename', 'secrets_lease', 'secrets_request', 'sessions_associate', 'sessions_create', 'sessions_pin',
    'theme_read', 'theme_set',
    'todos_archive', 'todos_ask', 'todos_assign', 'todos_attach', 'todos_comment', 'todos_create', 'todos_detach', 'todos_done',
    'todos_drop', 'todos_list', 'todos_review', 'todos_show', 'todos_snooze', 'todos_start', 'todos_stop', 'todos_update', 'todos_wake',
    'workspace_exec', 'workspace_list', 'workspace_read', 'workspace_state', 'workspace_write',
  ]);
  const devices = await names(['--toolsets', 'devices']);
  assert.deepEqual(devices.map((tool) => tool.name).sort(), [
    'device_act', 'device_close', 'device_free', 'device_list', 'device_open', 'device_run', 'device_screenshot', 'device_usage',
  ]);
  const browser = await names(['--toolsets', 'browser']);
  assert.deepEqual(browser.map((tool) => tool.name).sort(), [
    'browser_click', 'browser_close', 'browser_dialog', 'browser_evaluate', 'browser_fill', 'browser_navigate', 'browser_open', 'browser_press',
    'browser_screenshot', 'browser_scroll', 'browser_select', 'browser_snapshot', 'browser_tabs', 'browser_type', 'browser_upload', 'browser_wait',
  ]);
  const git = await names(['--toolsets', 'git']);
  assert.deepEqual(git.map((tool) => tool.name).sort(), [
    'panes_commit', 'panes_fetch', 'panes_git_status', 'panes_pull', 'panes_push', 'panes_rebase_main',
    'panes_soft_reset', 'panes_squash_rebase', 'panes_stash', 'panes_stash_pop',
  ]);
  const todos = await names(['--toolsets', 'todos']);
  assert.deepEqual(todos.map((tool) => tool.name).sort(), [
    'todos_archive', 'todos_ask', 'todos_assign', 'todos_attach', 'todos_comment', 'todos_create', 'todos_detach', 'todos_done',
    'todos_drop', 'todos_list', 'todos_review', 'todos_show', 'todos_snooze', 'todos_start', 'todos_stop', 'todos_update', 'todos_wake',
  ]);
  const secrets = await names(['--toolsets', 'secrets']);
  assert.deepEqual(secrets.map((tool) => tool.name).sort(), ['secrets_delete', 'secrets_lease', 'secrets_lease_end', 'secrets_list']);
  const readOnly = await names(['--toolsets', 'all', '--read-only']);
  assert.ok(readOnly.length > 0 && readOnly.every((tool) => tool.annotations.readOnlyHint));
  assert.ok(!readOnly.some((tool) => tool.name === 'panes_archive'));
});

// The Claude plugin serves `--toolsets plugin`, and a pinned plugin hands calls to whichever Pane
// release is installed, so these hold on every release (Anthropic directory policy §2 and §5).
test('the plugin toolset is core without the tools that reach other machines', async () => {
  const paneDir = todosOnPaneDir();
  after(() => fs.rmSync(paneDir, { recursive: true, force: true }));
  const tools = await withMcpClient(async (client) => (await client.listTools()).tools, { args: ['--toolsets', 'plugin'], env: { PANE_DIR: paneDir } });
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    'agents_send', 'agents_start', 'agents_status', 'docs_read', 'docs_search', 'doctor', 'links_create',
    'loops_create', 'loops_delete', 'loops_list', 'loops_pause', 'loops_resume', 'loops_run', 'loops_update', 'notify',
    'panels_close', 'panels_create', 'panels_input', 'panels_open', 'panes_adopt', 'panes_archive', 'panes_git_status', 'panes_list', 'panes_rename', 'panes_restore',
    'repos_add', 'repos_list', 'repos_rename', 'secrets_request', 'sessions_associate', 'sessions_create', 'sessions_pin',
    'todos_archive', 'todos_ask', 'todos_assign', 'todos_attach', 'todos_comment', 'todos_create', 'todos_detach', 'todos_done',
    'todos_drop', 'todos_list', 'todos_review', 'todos_show', 'todos_snooze', 'todos_start', 'todos_stop', 'todos_update', 'todos_wake',
    'workspace_state',
  ]);
});

test('doctor over MCP only diagnoses: repairing the install and filing an issue stay in the CLI', async () => {
  const doctor = await withMcpClient(async (client) => (await client.listTools()).tools.find((tool) => tool.name === 'doctor'), { args: ['--toolsets', 'plugin'] });
  assert.equal(doctor.annotations.readOnlyHint, true);
  assert.deepEqual(Object.keys(doctor.inputSchema.properties).sort(), ['format', 'paneDir', 'panePath', 'verbose']);
});

test('PR watch tools say they change state', async () => {
  const tools = await withMcpClient(async (client) => (await client.listTools()).tools);
  const annotationsOf = (name) => tools.find((tool) => tool.name === name).annotations;
  assert.equal(annotationsOf('pr_watch').readOnlyHint, false);
  assert.equal(annotationsOf('pr_watch').destructiveHint, false);
  assert.equal(annotationsOf('pr_unwatch').readOnlyHint, false);
});

test('server text describes the tools without steering the model away from its own tools', async () => {
  await withMcpClient(async (client) => {
    assert.doesNotMatch(client.getInstructions() ?? '', /\bprefer|instead of|before guessing/i);
    // Descriptions may rank Pane's own options; they never rank a tool against the client's terminal, browser or judgment.
    for (const tool of (await client.listTools()).tools) assert.doesNotMatch(tool.description, /before guessing|asking in the terminal|system browser/i, tool.name);
  }, { args: ['--toolsets', 'plugin'] });
});

test("doctor's report stays JSON when its text names tools this server does not serve", async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-doctor-json-'));
  try {
    const result = await withMcpClient((client) => client.callTool({ name: 'doctor', arguments: { paneDir } }), { args: ['--toolsets', 'plugin'] });
    const report = result.structuredContent ?? JSON.parse(result.content[0].text);
    assert.match(report.watchDefaults.follow.summary, /`watch` with follow: true \(in the "agents" toolset\)/);
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('with no Pane on this machine, a tool says where to get Pane', async () => {
  const paneDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-no-pane-')), 'never-ran');
  try {
    const result = await withMcpClient((client) => client.callTool({ name: 'panes_list', arguments: {} }), { args: ['--toolsets', 'plugin'], env: { PANE_DIR: paneDir } });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Install Pane from https:\/\/runpane\.com/);
    assert.match(result.content[0].text, /restart/);
  } finally {
    fs.rmSync(path.dirname(paneDir), { recursive: true, force: true });
  }
});

test('agents start refuses --pane together with --repo or --name before changing anything, and says which form to use', () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-agents-start-'));
  try {
    const run = (args) => require('node:child_process').spawnSync(process.execPath, [dist('cli.js'), 'agents', 'start', ...args, '--prompt', 'Review it', '--agent', 'codex', '--yes', '--json', '--pane-dir', paneDir], {
      encoding: 'utf8', input: '', env: { ...process.env, RUNPANE_TELEMETRY_DISABLED: '1' },
    });
    const mixed = run(['--pane', 'pane-1', '--repo', 'active', '--name', 'other']);
    assert.notEqual(mixed.status, 0);
    assert.match(mixed.stderr + mixed.stdout, /either --pane <id> \(a new tab in existing work\) or --repo and --name \(a new Pane for new work\), not both/);
    const neither = run([]);
    assert.notEqual(neither.status, 0);
    assert.match(neither.stderr + neither.stdout, /needs --pane <id> to add a tab to existing work, or --repo and --name/);
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('an unknown toolset stops the server with the valid names', () => {
  const result = require('node:child_process').spawnSync(process.execPath, [dist('cli.js'), 'mcp', '--toolsets', 'everything'], {
    encoding: 'utf8', input: '', env: { ...process.env, RUNPANE_TELEMETRY_DISABLED: '1' },
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Unknown toolset\(s\): everything\. Choose from: .*core.*git/);
});

test('a saved toolset Pane retired still starts and serves the rest', async () => {
  const tools = await withMcpClient(async (client) => (await client.listTools()).tools, { args: ['--toolsets', 'git,profiles'] });
  assert.ok(tools.some((tool) => tool.name === 'panes_commit'));
  assert.ok(!tools.some((tool) => tool.name.startsWith('profiles_')));
});

test('a tool outside the served toolsets says which toolset has it', async () => {
  const { responses } = await exchangeRaw([
    { id: 1, method: 'tools/call', params: { name: 'panes_push', arguments: {}, _meta: MODERN_META } },
  ]);
  assert.equal(responses.get(1).error.code, -32602);
  assert.match(responses.get(1).error.message, /"git" toolset/);
});

test('docs search finds docs, help, and installed skills; docs read and resources return the full text', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  const skillDir = path.join(paneDir, 'skills', 'pane-chat', 'skills', 'zebra-release');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: zebra-release\ndescription: "Ship a zebra release"\n---\n\nRun the zebrafication checklist before tagging.\n');
  for (let index = 0; index < 25; index++) {
    const dir = path.join(paneDir, 'skills', 'pane-chat', 'skills', `quokka-${index}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: quokka\n---\n\nQuokkafication steps.\n');
  }
  try {
    await withMcpClient(async (client) => {
      const skill = (await client.callTool({ name: 'docs_search', arguments: { query: 'zebrafication checklist' } })).structuredContent;
      assert.equal(skill.results[0].path, 'skills/zebra-release/SKILL.md');
      assert.equal(skill.results[0].kind, 'skill');
      assert.match(skill.results[0].excerpt, /zebrafication checklist/);

      const many = (await client.callTool({ name: 'docs_search', arguments: { query: 'quokkafication', limit: 25 } })).structuredContent;
      assert.equal(many.results.length, 25, 'a --limit above 20 returns every match it asks for');

      const doc = (await client.callTool({ name: 'docs_search', arguments: { query: 'pane mcp toolsets', limit: 3 } })).structuredContent;
      assert.ok(doc.results.some((result) => result.path === 'docs/PANE_MCP.md'), JSON.stringify(doc.results));

      const read = (await client.callTool({ name: 'docs_read', arguments: { doc: 'docs/PANE_MCP.md' } })).structuredContent;
      assert.match(read.text, /^# Pane MCP Server/);
      const missing = await client.callTool({ name: 'docs_read', arguments: { doc: 'docs/NOPE.md' } });
      assert.equal(missing.isError, true);
      assert.match(missing.content[0].text, /docs search/);

      const { resources } = await client.listResources();
      const resource = resources.find((entry) => entry.name === 'docs/PANE_MCP.md');
      const contents = await client.readResource({ uri: resource.uri });
      assert.match(contents.contents[0].text, /^# Pane MCP Server/);
    }, { args: [], env: { PANE_DIR: paneDir } });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('links_create returns a pane:// link and explains bad ids', async () => {
  await withMcpClient(async (client) => {
    const link = await client.callTool({ name: 'links_create', arguments: { pane: 'pane-1', panel: 'panel-2' } });
    assert.deepEqual(link.structuredContent, {
      ok: true, url: 'pane://open?pane=pane-1&panel=panel-2', target: { kind: 'pane', id: 'pane-1', panelId: 'panel-2' },
    });
    const bad = await client.callTool({ name: 'links_create', arguments: { repo: 'Pane' } });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /`repos_list`/);
  }, { args: [] });
});

// `runpane profiles` (T-164 P-16): Browse profiles' install, uninstall and sources, for an agent the person asks.
const PROFILES_SOURCE = 'github.com/greenfield-inc/pane-profiles';
const PROFILES_CATALOG = {
  sources: [
    { repository: 'https://github.com/greenfield-inc/pane-profiles', key: PROFILES_SOURCE, label: 'greenfield-inc/pane-profiles', owner: 'Greenfield', kind: 'pane', branch: 'main', commit: 'abc1234' },
    { repository: 'https://github.com/acme/agent-plugins', key: 'github.com/acme/agent-plugins', label: 'acme/agent-plugins', owner: 'acme', kind: 'added', error: 'GitHub\'s rate limit is used up until 10:00.' },
  ],
  plugins: [{ name: 'greenfield', version: '1.2.0', path: '', source: PROFILES_SOURCE, profiles: ['coder', 'reviewer'], installedVersion: '1.2.0' }],
  profiles: [
    { ref: 'greenfield/coder', plugin: 'greenfield', name: 'coder', source: PROFILES_SOURCE, title: 'Coder', photo: '<svg xmlns="http://www.w3.org/2000/svg"></svg>', agents: [{ alias: 'qa', agent: 'tester' }], skills: ['tdd'], recommended: true, installed: true },
    { ref: 'greenfield/reviewer', plugin: 'greenfield', name: 'reviewer', source: PROFILES_SOURCE, agents: [], skills: [], recommended: false, installed: false },
  ],
  github: { signedIn: false },
  removedForks: [{ plugin: 'acme', removedAt: Date.UTC(2026, 11, 1), expiresAt: Date.UTC(2026, 11, 31) }],
};
const FOUND_SOURCE = {
  kind: 'found', source: { repository: 'https://github.com/acme/agent-plugins' }, key: 'github.com/acme/agent-plugins', label: 'acme/agent-plugins', branch: 'main',
  plugins: [{ name: 'research', profiles: ['Researcher', 'Reviewer'] }, { name: 'ops', profiles: ['Deployer'] }],
};
const LOOKUPS = {
  'acme/agent-plugins': FOUND_SOURCE,
  'acme/private': { kind: 'not-found', label: 'acme/private', signedIn: true, account: 'octocat' },
  'acme/signed-out': { kind: 'not-found', label: 'acme/signed-out', signedIn: false },
  'acme/empty': { kind: 'no-plugins', label: 'acme/empty', branch: 'main' },
  'greenfield-inc/pane-profiles': { kind: 'already-added', label: 'greenfield-inc/pane-profiles', key: PROFILES_SOURCE },
};
const PROFILES_STUB = {
  'runpane:profiles:install': ([request]) => ({
    plugin: request.ref.split('/')[0], profile: request.ref, version: '1.2.0', profiles: ['greenfield/coder', request.ref],
    downloaded: request.ref.startsWith('acme/'), restored: request.restore === true,
  }),
  'runpane:profiles:uninstall': ([request]) => (request.ref.includes('/')
    ? { plugin: request.ref.split('/')[0], removed: [request.ref], pluginRemoved: false }
    : { plugin: request.ref, removed: [`${request.ref}/researcher`, `${request.ref}/writer`], pluginRemoved: true, keptFork: `/pane/profiles/forks/.removed/${request.ref}` }),
  'runpane:profiles:sources:list': PROFILES_CATALOG,
  'runpane:profiles:sources:add': ([request]) => LOOKUPS[request.source],
  'runpane:profiles:sources:remove': ([request]) => ({ removed: `github.com/${request.source}` }),
};

test('runpane profiles sends one request per command, needs --yes to change anything, and prints each answer', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-profiles-'));
  try {
    await withStubDaemon(paneDir, PROFILES_STUB, async (requests) => {
      const run = (...args) => runCli(['profiles', ...args, '--pane-dir', paneDir]);
      const sent = () => requests.splice(0).map(({ channel, args }) => ({ channel, args }));

      // install: the ref is a word before or after the options; --restore asks for the kept fork's edits.
      assert.deepEqual(await run('install', 'greenfield/reviewer', '--yes'), {
        status: 0,
        stdout: 'Installed greenfield/reviewer (greenfield 1.2.0).\ngreenfield profiles in Profiles now: greenfield/coder, greenfield/reviewer\n',
        stderr: '',
      });
      const restored = await run('install', '--restore', '--yes', 'acme/researcher', '--json');
      assert.equal(restored.status, 0, restored.stderr);
      assert.deepEqual(JSON.parse(restored.stdout), { plugin: 'acme', profile: 'acme/researcher', version: '1.2.0', profiles: ['greenfield/coder', 'acme/researcher'], downloaded: true, restored: true });
      assert.deepEqual(sent(), [
        { channel: 'runpane:profiles:install', args: [{ ref: 'greenfield/reviewer', yes: true }] },
        { channel: 'runpane:profiles:install', args: [{ ref: 'acme/researcher', yes: true, restore: true }] },
      ]);

      // Without --yes (outside a terminal) or without the ref, nothing reaches Pane.
      const unconfirmed = await run('install', 'greenfield/reviewer', '--json');
      assert.equal(unconfirmed.status, 1);
      assert.equal(JSON.parse(unconfirmed.stdout).error.code, 'ERR_RUNPANE_CONFIRMATION_REQUIRED');
      const noRef = await run('install', '--yes', '--json');
      assert.equal(noRef.status, 1);
      assert.deepEqual(JSON.parse(noRef.stdout).error, {
        code: 'PROFILES_INVALID',
        message: 'runpane profiles install needs the profile to install, as plugin/profile. Nothing was changed.',
        next: 'Run `runpane profiles install <plugin/profile> --yes`; `runpane profiles sources list` shows the sources and their profiles.',
      });
      const twoRefs = await run('uninstall', 'acme/a', 'acme/b', '--yes');
      assert.equal(twoRefs.status, 1);
      assert.match(twoRefs.stderr, /takes one plugin\/profile, but got 2: acme\/a acme\/b/);
      const wrongFlag = await run('install', 'acme/a', '--check', '--yes');
      assert.equal(wrongFlag.status, 1);
      assert.match(wrongFlag.stderr, /--check is only valid with/);
      assert.deepEqual(sent(), []);

      // uninstall: one profile is hidden; a plugin's name removes the plugin and keeps the fork.
      assert.equal((await run('uninstall', 'greenfield/reviewer', '--yes')).stdout, 'Hid greenfield/reviewer from Profiles; greenfield stays installed.\n');
      assert.equal((await run('uninstall', 'acme', '--yes')).stdout, [
        'Uninstalled acme: removed acme/researcher, acme/writer and the plugin\'s files.',
        'Your edits are kept for 30 days at /pane/profiles/forks/.removed/acme; `runpane profiles install acme/researcher --restore --yes` brings them back.',
        '',
      ].join('\n'));
      assert.deepEqual(sent(), [
        { channel: 'runpane:profiles:uninstall', args: [{ ref: 'greenfield/reviewer', yes: true }] },
        { channel: 'runpane:profiles:uninstall', args: [{ ref: 'acme', yes: true }] },
      ]);

      // sources list: a line per source, its profiles indented with installed marks; photos only in --json.
      const list = await run('sources', 'list');
      assert.equal(list.stdout, [
        'greenfield-inc/pane-profiles  pane  main',
        '  greenfield/coder  installed',
        '  greenfield/reviewer',
        'acme/agent-plugins  added  error: GitHub\'s rate limit is used up until 10:00.',
        'Kept edits of acme until 2026-12-31T00:00:00.000Z: `runpane profiles install acme/<profile> --restore --yes` brings them back.',
        'gh is signed out, so Pane reads GitHub without a token, at a lower rate limit. `gh auth login` raises it.',
        '',
      ].join('\n'));
      assert.ok(!list.stdout.includes('<svg'));
      assert.deepEqual(JSON.parse((await run('sources', 'list', '--refresh', '--json')).stdout), PROFILES_CATALOG);
      assert.deepEqual(sent(), [
        { channel: 'runpane:profiles:sources:list', args: [{}] },
        { channel: 'runpane:profiles:sources:list', args: [{ refresh: true }] },
      ]);

      // sources add: --check looks it up without --yes and saves nothing.
      assert.deepEqual(await run('sources', 'add', '--check', 'acme/agent-plugins'), {
        status: 0,
        stdout: [
          'Found acme/agent-plugins on main: 2 plugins.',
          '  research: Researcher, Reviewer',
          '  ops: Deployer',
          'Nothing was saved. `runpane profiles sources add acme/agent-plugins --yes` adds it.',
          '',
        ].join('\n'),
        stderr: '',
      });
      assert.equal((await run('sources', 'add', 'acme/agent-plugins', '--yes')).stdout, [
        'Added acme/agent-plugins (main): 2 plugins.',
        '  research: Researcher, Reviewer',
        '  ops: Deployer',
        'Install one with `runpane profiles install <plugin/profile> --yes`.',
        '',
      ].join('\n'));
      assert.deepEqual(JSON.parse((await run('sources', 'add', 'acme/agent-plugins', '--yes', '--json')).stdout), FOUND_SOURCE);
      const privateRepo = await run('sources', 'add', 'acme/private', '--check', '--json');
      assert.equal(privateRepo.status, 1);
      assert.deepEqual(JSON.parse(privateRepo.stdout).error, {
        code: 'PROFILE_SOURCE_NOT_FOUND',
        message: 'acme/private is private or doesn\'t exist, as far as octocat (the GitHub account gh is signed in as) can see. Nothing was saved.',
        next: 'Check the address, or sign in to gh as an account that can see it (`gh auth login`).',
      });
      const signedOut = await run('sources', 'add', 'acme/signed-out', '--yes');
      assert.equal(signedOut.status, 1);
      assert.match(signedOut.stderr, /^acme\/signed-out is private or doesn't exist; gh is signed out, so Pane could only see public repositories\. Nothing was saved\.\nNext: .*gh auth login/);
      const empty = await run('sources', 'add', 'acme/empty', '--yes');
      assert.equal(empty.status, 1);
      assert.match(empty.stderr, /^acme\/empty \(main\) has no Pane plugins\. A plugin is a folder with a plugin\.yaml and at least one profiles\/\*\.yaml\. Nothing was saved\./);
      assert.deepEqual(await run('sources', 'add', 'greenfield-inc/pane-profiles', '--yes'), {
        status: 0, stdout: `greenfield-inc/pane-profiles is already one of your sources (${PROFILES_SOURCE}). Nothing changed.\n`, stderr: '',
      });
      const addUnconfirmed = await run('sources', 'add', 'acme/agent-plugins', '--json');
      assert.equal(JSON.parse(addUnconfirmed.stdout).error.code, 'ERR_RUNPANE_CONFIRMATION_REQUIRED');
      assert.deepEqual(sent(), [
        { channel: 'runpane:profiles:sources:add', args: [{ source: 'acme/agent-plugins', check: true }] },
        { channel: 'runpane:profiles:sources:add', args: [{ source: 'acme/agent-plugins', yes: true }] },
        { channel: 'runpane:profiles:sources:add', args: [{ source: 'acme/agent-plugins', yes: true }] },
        { channel: 'runpane:profiles:sources:add', args: [{ source: 'acme/private', check: true }] },
        { channel: 'runpane:profiles:sources:add', args: [{ source: 'acme/signed-out', yes: true }] },
        { channel: 'runpane:profiles:sources:add', args: [{ source: 'acme/empty', yes: true }] },
        { channel: 'runpane:profiles:sources:add', args: [{ source: 'greenfield-inc/pane-profiles', yes: true }] },
      ]);

      // sources remove.
      assert.equal((await run('sources', 'remove', 'acme/agent-plugins', '--yes')).stdout, 'Removed the source github.com/acme/agent-plugins. Plugins installed from it stay.\n');
      assert.deepEqual(sent(), [{ channel: 'runpane:profiles:sources:remove', args: [{ source: 'acme/agent-plugins', yes: true }] }]);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('Pane refusing runpane profiles (the Profiles switch off) reaches the caller with its code and next step', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-profiles-off-'));
  const off = { code: 'PROFILES_OFF', message: 'Profiles is off on this computer, so runpane profiles changes nothing.', next: 'Ask the person to turn it on in Settings > Advanced > Experimental > Profiles.' };
  try {
    await withStubDaemon(paneDir, { 'runpane:profiles:sources:list': fail(off) }, async () => {
      const result = await runCli(['profiles', 'sources', 'list', '--json', '--pane-dir', paneDir]);
      assert.equal(result.status, 1);
      assert.deepEqual(JSON.parse(result.stdout), { ok: false, error: off });
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('the profiles tools take the ref or source as an input, keep the --yes rule, and return their advertised shapes', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-profiles-mcp-'));
  try {
    await withStubDaemon(paneDir, PROFILES_STUB, async (requests) => {
      await withMcpClient(async (client) => {
        const tools = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool]));
        const install = tools.get('profiles_install');
        assert.deepEqual(install.inputSchema.required, ['ref']);
        assert.equal(install.inputSchema.properties.restore.type, 'boolean');
        assert.equal(install.inputSchema.properties.yes.type, 'boolean');
        assert.equal(install.annotations.readOnlyHint, false);
        const add = tools.get('profiles_sources_add');
        assert.deepEqual(add.inputSchema.required, ['source']);
        assert.equal(add.inputSchema.properties.check.type, 'boolean');
        assert.equal(tools.get('profiles_sources_list').annotations.readOnlyHint, true);
        assert.equal(tools.get('profiles_sources_list').inputSchema.properties.refresh.type, 'boolean');

        const refused = await client.callTool({ name: 'profiles_install', arguments: { ref: 'greenfield/reviewer', paneDir } });
        assert.equal(refused.isError, true);
        assert.match(refused.content[0].text, /yes: true/);
        assert.deepEqual(requests.splice(0), []);

        const calls = [
          ['profiles_install', { ref: 'greenfield/reviewer', restore: true, yes: true }],
          ['profiles_uninstall', { ref: 'acme', yes: true }],
          ['profiles_sources_list', { refresh: true }],
          ['profiles_sources_add', { source: 'acme/agent-plugins', check: true }],
          ['profiles_sources_remove', { source: 'acme/agent-plugins', yes: true }],
        ];
        for (const [name, input] of calls) {
          const result = await client.callTool({ name, arguments: { ...input, paneDir } });
          assert.equal(result.isError, undefined, `${name}: ${result.content[0].text}`);
          assertMatchesAdvertisedSchema(tools.get(name), result.structuredContent);
        }
        assert.deepEqual(requests.splice(0).map(({ channel, args }) => ({ channel, args })), [
          { channel: 'runpane:profiles:install', args: [{ ref: 'greenfield/reviewer', yes: true, restore: true }] },
          { channel: 'runpane:profiles:uninstall', args: [{ ref: 'acme', yes: true }] },
          { channel: 'runpane:profiles:sources:list', args: [{ refresh: true }] },
          { channel: 'runpane:profiles:sources:add', args: [{ source: 'acme/agent-plugins', check: true }] },
          { channel: 'runpane:profiles:sources:remove', args: [{ source: 'acme/agent-plugins', yes: true }] },
        ]);
      });
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('parity tools call the app daemon channel with the pane id and keep the --yes rule', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  try {
    await withStubDaemon(paneDir, {
      'sessions:get-git-status': { success: true, gitStatus: { state: 'ahead', ahead: 2 } },
      'sessions:git-push': { success: false, error: 'No upstream branch' },
    }, async (requests) => {
      await withMcpClient(async (client) => {
        const status = await client.callTool({ name: 'panes_git_status', arguments: { pane: 'pane-1', paneDir } });
        assert.deepEqual(status.structuredContent, { ok: true, data: { gitStatus: { state: 'ahead', ahead: 2 } } });

        const refused = await client.callTool({ name: 'panes_push', arguments: { pane: 'pane-1', paneDir } });
        assert.equal(refused.isError, true);
        const failed = await client.callTool({ name: 'panes_push', arguments: { pane: 'pane-1', paneDir, yes: true } });
        assert.equal(failed.isError, true);
        assert.match(failed.content[0].text, /No upstream branch/);
      });
      assert.deepEqual(requests.map(({ channel, args }) => ({ channel, args })), [
        { channel: 'sessions:get-git-status', args: ['pane-1'] },
        { channel: 'sessions:git-push', args: ['pane-1'] },
      ]);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('workspace_state accepts panel summaries and titles in the daemon snapshot', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  const entry = { gen: 4, at: '2026-09-25T00:00:00.000Z', paneId: 'pane-7', paneName: 'fix-login', baseline: true };
  const snapshot = {
    ok: true, epoch: 'epoch-1', generation: 4,
    entries: [
      { ...entry, kind: 'pane.created', source: 'session', panels: [
        { panelId: 'panel-8', title: 'Claude Code', agentType: 'claude', agentState: 'unknown', running: true },
        { panelId: 'panel-9', title: 'Terminal' },
      ] },
      { ...entry, kind: 'agent.unknown', source: 'agent', panelId: 'panel-8', panelTitle: 'Claude Code', to: 'unknown', running: true },
    ],
  };
  try {
    await withStubDaemon(paneDir, { 'runpane:workspace:state': snapshot }, async () => {
      await withMcpClient(async (client) => {
        const tool = (await client.listTools()).tools.find((item) => item.name === 'workspace_state');
        const result = await client.callTool({ name: 'workspace_state', arguments: { paneDir } });
        assert.equal(result.isError, undefined, result.content[0].text);
        assertMatchesAdvertisedSchema(tool, result.structuredContent);
        assert.deepEqual(result.structuredContent, snapshot);
      });
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('agent tasks start, check on, and message an agent in one call each', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  const repo = { id: 3, name: 'app', path: '/work/app', active: true, environment: 'linux', sessionCount: 1 };
  try {
    await withStubDaemon(paneDir, {
      'runpane:panes:create': {
        ok: true, repo,
        items: [{
          ok: true, index: 0, name: 'fix-login', pinned: true, sessionId: 'pane-7', panelId: 'panel-8', worktreePath: '/work/app-fix-login',
          readiness: { ok: true, condition: 'ready', matched: true, timedOut: false, elapsedMs: 900, state: { initialized: true } },
          initialInput: { delivered: true, submitted: true, inputBytes: 17, verifiedSubmitted: true, delivery: { state: 'taken', evidence: 'transcript' } },
        }],
      },
      'runpane:panels:list': { ok: true, paneId: 'pane-7', panels: [
        { id: 'panel-shell', panelId: 'panel-shell', paneId: 'pane-7', type: 'terminal', title: 'Terminal', active: false },
        { id: 'panel-8', panelId: 'panel-8', paneId: 'pane-7', type: 'terminal', title: 'Claude', active: true, isCliPanel: true, agentType: 'claude' },
      ] },
      'runpane:workspace:state': { ok: true, epoch: 'epoch-1', generation: 4, entries: [
        { gen: 4, at: '2026-09-25T00:00:00.000Z', kind: 'agent.blocked', paneId: 'pane-7', paneName: 'fix-login', panelId: 'panel-8', source: 'agent', baseline: true },
      ] },
      'runpane:panels:screen': (args) => ({
        ok: true, panelId: args[0].panelId, paneId: 'pane-7', source: 'scrollback', limit: args[0].limit, returnedLineCount: 1, hasMore: false,
        text: 'Allow edits to login.ts? (y/n)', state: { initialized: true }, composer: { isPresent: true, hasUndeliveredText: false },
      }),
      'runpane:panels:submit': (args) => ({
        ok: true, panelId: args[0].panelId, paneId: 'pane-7', inputBytes: 1, enter: 'cr', sequenceName: 'enter-cr', verifiedSubmitted: true, sentAt: '2026-09-25T00:00:01.000Z',
      }),
    }, async (requests) => {
      await withMcpClient(async (client) => {
        const started = await client.callTool({ name: 'agents_start', arguments: {
          repo: 'app', name: 'fix-login', agent: 'claude', prompt: 'Fix the login redirect', yes: true, paneDir,
        } });
        assert.equal(started.isError, undefined, started.content[0].text);
        assert.equal(started.structuredContent.link, 'pane://open?pane=pane-7&panel=panel-8');
        assert.equal(started.structuredContent.ready, true);

        const status = await client.callTool({ name: 'agents_status', arguments: { pane: 'pane-7', paneDir } });
        assert.equal(status.isError, undefined, status.content[0].text);
        assert.equal(status.structuredContent.status, 'blocked');
        assert.equal(status.structuredContent.panelId, 'panel-8');
        assert.match(status.structuredContent.screen, /Allow edits/);

        const sent = await client.callTool({ name: 'agents_send', arguments: { pane: 'pane-7', text: 'y', yes: true, paneDir } });
        assert.equal(sent.structuredContent.delivered, true);
        assert.match(sent.structuredContent.next, /`agents_status` with pane: pane-7/);

        const keys = await client.callTool({ name: 'agents_send', arguments: { pane: 'pane-7', text: '\u001b[B', yes: true, paneDir } });
        assert.equal(keys.isError, true);
        assert.match(keys.content[0].text, /`panels_input`/);
      }, { args: [] });
      const create = requests.find((request) => request.channel === 'runpane:panes:create').args[0];
      assert.equal(create.source, 'agent');
      assert.equal(create.waitReady, true);
      assert.equal(create.noFocus, true);
      const submits = requests.filter((request) => request.channel === 'runpane:panels:submit');
      assert.deepEqual(submits.map((request) => request.args[0]), [{ panelId: 'panel-8', input: 'y' }]);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('panels_input presses named keys, so a model can answer a menu without raw escape bytes', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  try {
    await withStubDaemon(paneDir, {
      'runpane:panels:input': (args) => ({ ok: true, generation: 79, panelId: args[0].panelId, inputBytes: args[0].input.length, sentAt: '2026-09-25T00:00:00.000Z' }),
    }, async (requests) => {
      await withMcpClient(async (client) => {
        const tool = (await client.listTools()).tools.find((item) => item.name === 'panels_input');
        const pressed = await client.callTool({ name: 'panels_input', arguments: { panel: 'panel-8', keys: 'down,enter', yes: true, paneDir } });
        assert.equal(pressed.isError, undefined, pressed.content[0].text);
        assertMatchesAdvertisedSchema(tool, pressed.structuredContent);
        const unknown = await client.callTool({ name: 'panels_input', arguments: { panel: 'panel-8', keys: 'pagedown', yes: true, paneDir } });
        assert.equal(unknown.isError, true);
        assert.match(unknown.content[0].text, /Unknown key "pagedown"\. Use enter, escape/);
      }, { args: [] });
      assert.deepEqual(requests.map((request) => request.args[0]), [{ panelId: 'panel-8', input: '\u001b[B\r' }]);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('panels_resume restarts a stopped panel through the daemon and keeps the --yes rule', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  const panel = { id: 'panel-8', panelId: 'panel-8', paneId: 'pane-1', type: 'terminal', title: 'Claude Code', active: false, initialized: true, running: true, agentType: 'claude' };
  try {
    await withStubDaemon(paneDir, {
      'runpane:panels:resume': (args) => ({
        ok: true,
        panelId: args[0].panelId,
        paneId: 'pane-1',
        action: 'resumed',
        message: "Relaunched the panel's agent, resuming conversation panel-8.",
        agentType: 'claude',
        agentSessionId: 'panel-8',
        panel,
        nextCommand: 'runpane panels wait --panel panel-8 --for ready --timeout-ms 30000 --json',
      }),
    }, async (requests) => {
      await withMcpClient(async (client) => {
        const tool = (await client.listTools()).tools.find((item) => item.name === 'panels_resume');
        assert.ok(tool, 'panels_resume is served in the panels toolset');
        assert.equal(tool.annotations.destructiveHint, false);
        assert.equal(tool.annotations.idempotentHint, true);
        const refused = await client.callTool({ name: 'panels_resume', arguments: { panel: 'panel-8', paneDir } });
        assert.equal(refused.isError, true);
        const resumed = await client.callTool({ name: 'panels_resume', arguments: { panel: 'panel-8', waitReady: true, yes: true, paneDir } });
        assert.equal(resumed.isError, undefined, resumed.content[0].text);
        assertMatchesAdvertisedSchema(tool, resumed.structuredContent);
        assert.equal(resumed.structuredContent.action, 'resumed');
      }, { args: ['--toolsets', 'panels'] });
      assert.deepEqual(requests.map((request) => request.args[0]), [{ panelId: 'panel-8', waitReady: true }]);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('panels_close closes a tab through the daemon, keeps the --yes rule, and passes --force (D-209)', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  try {
    await withStubDaemon(paneDir, {
      'runpane:panels:close': (args) => {
        const result = { ok: true, paneId: 'pane-1', panelId: args[0].panelId, type: 'terminal', title: 'Codex', closed: true };
        if (args[0].force) result.forced = true;
        return result;
      },
    }, async (requests) => {
      await withMcpClient(async (client) => {
        const tool = (await client.listTools()).tools.find((item) => item.name === 'panels_close');
        assert.ok(tool, 'panels_close is served in the panels toolset');
        assert.equal(tool.annotations.destructiveHint, true);
        const refused = await client.callTool({ name: 'panels_close', arguments: { panel: 'panel-9', paneDir } });
        assert.equal(refused.isError, true);
        const closed = await client.callTool({ name: 'panels_close', arguments: { panel: 'panel-9', yes: true, paneDir } });
        assert.equal(closed.isError, undefined, closed.content[0].text);
        assertMatchesAdvertisedSchema(tool, closed.structuredContent);
        assert.equal(closed.structuredContent.panelId, 'panel-9');
        const forced = await client.callTool({ name: 'panels_close', arguments: { panel: 'panel-9', force: true, yes: true, paneDir } });
        assert.equal(forced.isError, undefined, forced.content[0].text);
        assertMatchesAdvertisedSchema(tool, forced.structuredContent);
        assert.equal(forced.structuredContent.forced, true);
      }, { args: ['--toolsets', 'panels'] });
      assert.deepEqual(requests.map((request) => request.args[0]), [{ panelId: 'panel-9' }, { panelId: 'panel-9', force: true }]);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('pause and resume tools stop and restart tabs through the daemon, with --yes only where the CLI asks for it', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  const result = (action, scope) => ({
    ok: true, action, scope, panelIds: ['panel-1'], unchanged: 1, failed: [],
    message: `${action === 'paused' ? 'Paused' : 'Resumed'} 1 tab.`, nextCommand: 'runpane panes list --json',
  });
  try {
    await withStubDaemon(paneDir, {
      'runpane:panes:pause': (args) => result('paused', { kind: 'pane', paneId: args[0].paneId, paneName: 'worker' }),
      'runpane:sessions:resume': (args) => result('resumed', { kind: 'session', sessionId: args[0].sessionId, sessionName: 'Release' }),
    }, async (requests) => {
      await withMcpClient(async (client) => {
        const tools = (await client.listTools()).tools;
        const pause = tools.find((item) => item.name === 'panes_pause');
        const resume = tools.find((item) => item.name === 'sessions_resume');
        assert.ok(pause && resume, 'panes_pause and sessions_resume are served');
        assert.ok(tools.some((item) => item.name === 'panels_pause') && tools.some((item) => item.name === 'panes_resume') && tools.some((item) => item.name === 'sessions_pause'));
        assert.equal(pause.annotations.readOnlyHint, false);
        const refused = await client.callTool({ name: 'panes_pause', arguments: { pane: 'pane-1', paneDir } });
        assert.equal(refused.isError, true);
        const paused = await client.callTool({ name: 'panes_pause', arguments: { pane: 'pane-1', yes: true, paneDir } });
        assert.equal(paused.isError, undefined, paused.content[0].text);
        assertMatchesAdvertisedSchema(pause, paused.structuredContent);
        const resumed = await client.callTool({ name: 'sessions_resume', arguments: { session: 'Release', paneDir } });
        assert.equal(resumed.isError, undefined, resumed.content[0].text);
        assertMatchesAdvertisedSchema(resume, resumed.structuredContent);
        assert.equal(resumed.structuredContent.action, 'resumed');
      }, { args: ['--toolsets', 'panels,panes,sessions'] });
      assert.deepEqual(requests.map((request) => [request.channel, request.args[0]]), [
        ['runpane:panes:pause', { paneId: 'pane-1' }],
        ['runpane:sessions:resume', { sessionId: 'Release' }],
      ]);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('panels_resume resumes every stopped agent panel of a Session or of every Pane', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  const bulk = (args) => ({
    ok: !args[0].sessionId,
    scope: args[0].sessionId ? { kind: 'session', sessionId: '__orchestration_session_s1__', sessionName: 'Release' } : { kind: 'all-stopped' },
    resumed: 2,
    alreadyRunning: 1,
    failed: 0,
    notReady: args[0].sessionId ? 1 : 0,
    concurrency: args[0].concurrency ?? 3,
    items: [
      { ok: true, panelId: 'panel-1', paneId: 'pane-1', paneName: 'one', action: 'resumed', readiness: { ok: true, condition: 'ready', matched: true, timedOut: false, elapsedMs: 900, state: { initialized: true, running: true } } },
      { ok: false, panelId: 'panel-2', paneId: 'pane-2', paneName: 'two', action: 'resumed', readiness: { ok: false, condition: 'ready', matched: false, timedOut: false, elapsedMs: 400, state: { initialized: true, running: true }, blocked: { kind: 'agent-prompt', message: 'The terminal is waiting at an interactive prompt.' } } },
    ],
  });
  try {
    await withStubDaemon(paneDir, { 'runpane:panels:resume-many': bulk }, async (requests) => {
      await withMcpClient(async (client) => {
        const tool = (await client.listTools()).tools.find((item) => item.name === 'panels_resume');
        assert.ok(!tool.inputSchema.required?.includes('panel'), 'panel is optional once --session and --all-stopped exist');
        // A panel stuck at a prompt makes the bulk result not ok: an error whose text is the full JSON.
        const bySession = await client.callTool({ name: 'panels_resume', arguments: { session: 'Release', waitReady: true, concurrency: '2', yes: true, paneDir } });
        assert.equal(bySession.isError, true);
        assert.equal(JSON.parse(bySession.content[0].text).items[1].readiness.blocked.kind, 'agent-prompt');
        const all = await client.callTool({ name: 'panels_resume', arguments: { allStopped: true, yes: true, paneDir } });
        assert.equal(all.isError, undefined, all.content[0].text);
        assertMatchesAdvertisedSchema(tool, all.structuredContent);
        assert.equal(all.structuredContent.scope.kind, 'all-stopped');
      }, { args: ['--toolsets', 'panels'] });
      assert.deepEqual(requests.map((request) => request.args[0]), [
        { sessionId: 'Release', waitReady: true, concurrency: 2 },
        { allStopped: true },
      ]);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('destructive pane actions return a review link, and folder actions pass the numeric repo id', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  try {
    await withStubDaemon(paneDir, {
      'sessions:git-stash-pop': { success: true },
      'sessions:git-fetch': { success: true },
      'folders:create': { success: true, data: { id: 'folder-9', name: 'Reviews' } },
    }, async (requests) => {
      await withMcpClient(async (client) => {
        const popped = await client.callTool({ name: 'panes_stash_pop', arguments: { pane: 'pane-1', yes: true, paneDir } });
        assert.deepEqual(popped.structuredContent, { ok: true, link: 'pane://open?pane=pane-1' });
        const fetched = await client.callTool({ name: 'panes_fetch', arguments: { pane: 'pane-1', yes: true, paneDir } });
        assert.deepEqual(fetched.structuredContent, { ok: true });
        const folder = await client.callTool({ name: 'folders_create', arguments: { repo: '3', name: 'Reviews', yes: true, paneDir } });
        assert.deepEqual(folder.structuredContent, { ok: true, data: { id: 'folder-9', name: 'Reviews' } });
        const badRepo = await client.callTool({ name: 'folders_list', arguments: { repo: 'web', paneDir } });
        assert.equal(badRepo.isError, true);
        assert.match(badRepo.content[0].text, /`repos_list`/);
      });
      assert.deepEqual(requests.map(({ channel, args }) => ({ channel, args })), [
        { channel: 'sessions:git-stash-pop', args: ['pane-1'] },
        { channel: 'sessions:git-fetch', args: ['pane-1'] },
        { channel: 'folders:create', args: ['Reviews', 3] },
      ]);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('the autopilot toolset answers, closes and rewrites, and notify and inbox_ack carry their new inputs', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  try {
    await withStubDaemon(paneDir, {
      'runpane:autopilot:answer': { ok: true, id: 'n-1', machine: 'Mac mini' },
      'runpane:autopilot:close': { ok: true, id: 'n-2' },
      'runpane:autopilot:rewrite': { ok: true, id: 'n-9' },
      'runpane:notify': { answer: 'Yes' },
      'runpane:inbox:ack': { ok: true, acknowledged: ['in-1'], unknown: [] },
    }, async (requests) => {
      await withMcpClient(async (client) => {
        const byName = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool]));
        const answer = byName.get('autopilot_answer');
        assert.equal(answer.annotations.destructiveHint, true);
        assert.deepEqual(Object.keys(answer.inputSchema.properties).sort(), ['approve', 'because', 'choice', 'deny', 'id', 'note', 'paneDir', 'text']);
        assert.deepEqual(answer.inputSchema.required.sort(), ['because', 'id']);
        assert.deepEqual(byName.get('autopilot_close').inputSchema.required.sort(), ['id', 'reason']);
        const rewrite = byName.get('autopilot_rewrite');
        assert.deepEqual(rewrite.inputSchema.required.sort(), ['id', 'title', 'ui']);
        assert.deepEqual(rewrite.inputSchema.properties.ui.enum, ['options', 'approve', 'ask']);
        assert.deepEqual(Object.keys(rewrite.inputSchema.properties).sort(), ['choices', 'context', 'id', 'links', 'paneDir', 'suggestions', 'title', 'ui']);

        const calls = [
          ['autopilot_answer', { id: 'n-1', choice: 'Yes', because: 'D-22', paneDir }],
          ['autopilot_close', { id: 'n-2', reason: 'The PR merged', paneDir }],
          ['autopilot_rewrite', { id: 'n-3', ui: 'options', title: 'Which?', choices: [{ label: 'A' }], paneDir }],
        ];
        for (const [name, args] of calls) {
          const result = await client.callTool({ name, arguments: args });
          assert.notEqual(result.isError, true, result.content[0].text);
          assertMatchesAdvertisedSchema(byName.get(name), result.structuredContent);
        }
      }, { args: ['--toolsets', 'autopilot'] });
      await withMcpClient(async (client) => {
        const byName = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool]));
        assert.ok(byName.get('notify').inputSchema.properties.relays);
        assert.ok(byName.get('notify').inputSchema.properties.aboutSession);
        const relayed = await client.callTool({ name: 'notify', arguments: { relays: 'in-1', aboutSession: 'Release', ui: 'ask', title: 'Q-39: Run it?', paneDir } });
        assert.notEqual(relayed.isError, true, relayed.content[0].text);
        assert.deepEqual(byName.get('inbox_ack').inputSchema.properties.itemIds.type, 'array');
        const acked = await client.callTool({ name: 'inbox_ack', arguments: { itemIds: ['in-1', 'in-2'], decision: 'D-147', paneDir } });
        assert.notEqual(acked.isError, true, acked.content[0].text);
        assertMatchesAdvertisedSchema(byName.get('inbox_ack'), acked.structuredContent);
      }, { args: ['--toolsets', 'all'] });
      const sent = requests.map(({ channel, args }) => ({ channel, args }));
      assert.deepEqual(sent.slice(0, 3), [
        { channel: 'runpane:autopilot:answer', args: [{ id: 'n-1', answer: { choice: 'Yes' }, because: 'D-22' }] },
        { channel: 'runpane:autopilot:close', args: [{ id: 'n-2', reason: 'The PR merged' }] },
        { channel: 'runpane:autopilot:rewrite', args: [{ id: 'n-3', ui: 'options', title: 'Which?', choices: [{ label: 'A' }] }] },
      ]);
      assert.equal(sent[3].channel, 'runpane:notify');
      assert.equal(sent[3].args[0].relays, 'in-1');
      assert.equal(sent[3].args[0].aboutSession, 'Release');
      assert.deepEqual(sent[4], { channel: 'runpane:inbox:ack', args: [{ ids: ['in-1', 'in-2'], decision: 'D-147' }] });
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('the autopilot toolset serves Autopilot\'s reads and stack push, whose results match their schemas', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-mcp-'));
  const entry = { id: 'e-1', ref: { kind: 'item', notifyId: 'n-1' }, title: 'Ship it?', tabs: [{ kind: 'item', label: 'Approval', notifyId: 'n-1' }], addedAt: 1 };
  const waiting = { ok: true, items: [{ id: 'n-1', title: 'Ship it?', kind: 'approval', sessionId: 's-1', sessionName: 'Release', agent: 'Claude', pane: 'Worker', links: [], createdAt: 1, ageMs: 2, machine: 'This Mac', machineId: 'local', onStack: false }] };
  const pushed = { ok: true, entry, shown: true, position: 1, total: 1 };
  try {
    await withStubDaemon(paneDir, {
      'runpane:autopilot:waiting': waiting,
      'runpane:autopilot:stack': { ok: true, entries: [entry], shownId: 'e-1' },
      'runpane:autopilot:stack-push': pushed,
    }, async (requests) => {
      await withMcpClient(async (client) => {
        const tools = (await client.listTools()).tools;
        assert.deepEqual(tools.map((tool) => tool.name).sort(), ['autopilot_answer', 'autopilot_close', 'autopilot_rewrite', 'autopilot_stack', 'autopilot_stack_push', 'autopilot_status', 'autopilot_waiting']);
        const byName = new Map(tools.map((tool) => [tool.name, tool]));
        assert.ok(['autopilot_status', 'autopilot_waiting', 'autopilot_stack'].every((name) => byName.get(name).annotations.readOnlyHint));
        const push = byName.get('autopilot_stack_push');
        assert.equal(push.annotations.destructiveHint, false);
        assert.deepEqual(Object.keys(push.inputSchema.properties).sort(), ['file', 'item', 'next', 'note', 'paneDir', 'session', 'tab', 'title', 'url']);

        const listed = await client.callTool({ name: 'autopilot_waiting', arguments: { paneDir } });
        assert.deepEqual(listed.structuredContent, waiting);
        assertMatchesAdvertisedSchema(byName.get('autopilot_waiting'), listed.structuredContent);
        const stack = await client.callTool({ name: 'autopilot_stack', arguments: { paneDir } });
        assertMatchesAdvertisedSchema(byName.get('autopilot_stack'), stack.structuredContent);
        const result = await client.callTool({ name: 'autopilot_stack_push', arguments: { item: 'n-1', note: 'Needs a go', next: true, paneDir } });
        assert.notEqual(result.isError, true, result.content[0].text);
        assert.deepEqual(result.structuredContent, pushed);
        assertMatchesAdvertisedSchema(push, result.structuredContent);
      }, { args: ['--toolsets', 'autopilot'] });
      assert.deepEqual(requests.map(({ channel, args }) => ({ channel, args })), [
        { channel: 'runpane:autopilot:waiting', args: [] },
        { channel: 'runpane:autopilot:stack', args: [] },
        { channel: 'runpane:autopilot:stack-push', args: [{ item: 'n-1', note: 'Needs a go', next: true }] },
      ]);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test("Pane's HTTP endpoint serves the same instructions, tools and docs as stdio, and runs each call through its runCli", async () => {
  const http = require('node:http');
  const { StreamableHTTPClientTransport } = sdk('client/streamableHttp.js');
  const { createPaneMcpHttpHandler, runCliProcess } = require(dist('mcpHttp.js'));
  const calls = [];
  const handler = createPaneMcpHttpHandler({
    runCli: (argv, signal, env, auth) => {
      calls.push({ argv, client: auth?.clientId });
      if (argv[0] === 'workspace') {
        return Promise.resolve({ code: 1, stderr: '', stdout: JSON.stringify({ ok: false, error: {
          code: 'ERR_READ_ONLY_ACCESS',
          message: 'Use `runpane workspace tylers-mac panels screen --panel p1`, not `runpane workspace tylers-mac panels submit --panel p1`.',
          next: 'Ask the owner.',
        } }) });
      }
      return runCliProcess(process.execPath, [dist('cli.js'), ...argv], { env: { ...process.env, ...env }, signal });
    },
  });
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const reply = await handler(new Request(`http://${request.headers.host}${request.url}`, {
      method: request.method, headers: request.headers, body: request.method === 'POST' ? Buffer.concat(chunks) : undefined,
    }), { token: 't', clientId: 'tab-1', scopes: [] });
    response.writeHead(reply.status, Object.fromEntries(reply.headers));
    response.end(Buffer.from(await reply.arrayBuffer()));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const overHttp = new Client({ name: 'runpane-mcp-test', version: '1.0.0' });
  await overHttp.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`)));
  try {
    const served = async (client) => ({
      instructions: client.getInstructions(),
      tools: (await client.listTools()).tools,
      resources: (await client.listResources()).resources,
    });
    const stdio = await withMcpClient(served, { args: [] });
    assert.deepEqual(await served(overHttp), stdio);
    const result = await overHttp.callTool({ name: 'docs_search', arguments: { query: 'notify' } });
    assert.equal(result.isError, undefined);
    assert.deepEqual(calls, [{ argv: ['docs', 'search', '--query=notify', '--json'], client: 'tab-1' }]);
    const refused = await overHttp.callTool({ name: 'agents_status', arguments: { machine: 'tylers-mac', panel: 'p1' } });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /^Use `panels_screen` with machine: tylers-mac, panel: p1/);
    assert.match(refused.content[0].text, /not `runpane workspace tylers-mac panels submit --panel p1`\.\nNext: Ask the owner\.\nCode: ERR_READ_ONLY_ACCESS$/);
  } finally {
    await overHttp.close();
    server.close();
  }
});

// T-39: To-dos is off unless the person turns it on. While off, agents see no to-do text in help,
// agent-context or the MCP tool list, `todos` refuses, and `--todo` elsewhere is accepted and dropped.
const TODO_TEXT = /to-do|todos|--todo/i;
const TODOS_DISABLED = {
  code: 'TODOS_DISABLED',
  message: 'To-dos is turned off in this Pane, so nothing was read or changed. Saved to-dos are kept.',
  next: 'Turn it on in Settings > Advanced > Experimental > To-dos, then run this again.',
};
const pythonSource = path.join(rootDir, 'packages', 'runpane-py', 'src');

function runBoth(args, paneDir) {
  // UTF-8 like the contract suite's Python runs: Windows' default console encoding can't print the contract's arrows.
  const env = { ...process.env, RUNPANE_TELEMETRY_DISABLED: '1', PANE_DIR: paneDir, PYTHONPATH: pythonSource, PYTHONIOENCODING: 'utf-8' };
  const run = (command, prefix) => require('node:child_process').spawnSync(command, [...prefix, ...args], { encoding: 'utf8', env });
  return { npm: run(process.execPath, [dist('cli.js')]), python: run(process.env.PYTHON ?? 'python3', ['-m', 'runpane']) };
}

async function withTodosDirs(action) {
  const off = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-todos-off-'));
  const on = todosOnPaneDir();
  try {
    return await action({ off, on });
  } finally {
    fs.rmSync(off, { recursive: true, force: true });
    fs.rmSync(on, { recursive: true, force: true });
  }
}

test('with To-dos off, help and agent-context carry no to-do text in either CLI; with it on they keep it', () => withTodosDirs(({ off, on }) => {
  const views = [['--help'], ['agent-context'], ['agent-context', '--json'], ['agent-context', '--command', 'report', '--json'],
    ['agent-context', '--command', 'notify'], ['agent-context', '--command', 'agents start', '--json'], ['help', 'report'], ['help', 'agents start']];
  for (const args of views) {
    for (const [runtime, result] of Object.entries(runBoth(args, off))) {
      assert.equal(result.status, 0, `${runtime} ${args.join(' ')}: ${result.stderr}`);
      assert.doesNotMatch(result.stdout, TODO_TEXT, `${runtime} ${args.join(' ')} names to-dos with To-dos off`);
    }
  }
  for (const args of [['--help'], ['agent-context', '--command', 'report', '--json'], ['help', 'agents start']]) {
    for (const [runtime, result] of Object.entries(runBoth(args, on))) {
      assert.match(result.stdout, TODO_TEXT, `${runtime} ${args.join(' ')} lost its to-do text with To-dos on`);
    }
  }
  // Off keeps every other usage intact: only `[--todo <T-n>]` leaves the report line.
  const report = runBoth(['help', 'report'], off).npm.stdout.split('\n')[1];
  const reportOn = runBoth(['help', 'report'], on).npm.stdout.split('\n')[1];
  assert.equal(report, reportOn.replace(' [--todo <T-n>]', ''));
}));

test('with To-dos off, runpane todos refuses before reaching Pane, and its help and agent-context refuse too', () => withTodosDirs(({ off }) => {
  for (const args of [['todos', 'list', '--json'], ['todos', 'show', 'T-1', '--json'], ['agent-context', '--command', 'todos list', '--json'], ['help', 'todos']]) {
    for (const [runtime, result] of Object.entries(runBoth(args, off))) {
      assert.equal(result.status, 1, `${runtime} ${args.join(' ')} should refuse: ${result.stdout}${result.stderr}`);
      assert.match(result.stderr, /^To-dos is turned off in this Pane, so nothing was read or changed\. Saved to-dos are kept\.\r?\nNext: Turn it on in Settings > Advanced > Experimental > To-dos, then run this again\.\r?\n$/);
      if (args.includes('--json') && !args.includes('agent-context')) assert.deepEqual(JSON.parse(result.stdout), { ok: false, error: TODOS_DISABLED });
    }
  }
}));

test('with To-dos off, notify --todo still asks the person, without the to-do', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-todos-off-'));
  try {
    await withStubDaemon(paneDir, { 'runpane:notify': { answer: 'Yes' } }, async (requests) => {
      const result = await runCli(['notify', '--ui', 'ask', '--title', 'Which way?', '--todo', 'T-3', '--json', '--pane-dir', paneDir]);
      assert.equal(result.status, 0, result.stderr);
      const asked = requests.filter((request) => request.channel === 'runpane:notify');
      assert.equal(asked.length, 1);
      assert.equal(asked[0].args[0].title, 'Which way?');
      assert.equal(asked[0].args[0].todo, undefined);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('the notify tool\'s check is a switch: it returns the card as Pane would post it and posts nothing', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-notify-check-'));
  const warning = 'Attached /tmp/mock/index.html as a link: the card names it but --links didn\'t.';
  try {
    await withStubDaemon(paneDir, {
      'runpane:notify:check': (args) => ({ check: true, card: { ui: args[0].ui, title: args[0].title, links: args[0].links }, warnings: [warning] }),
      'runpane:notify': { approved: true },
    }, async (requests) => {
      await withMcpClient(async (client) => {
        const notify = (await client.listTools()).tools.find((tool) => tool.name === 'notify');
        assert.equal(notify.inputSchema.properties.check.type, 'boolean');
        const checked = await client.callTool({ name: 'notify', arguments: {
          ui: 'approve', title: 'Ship the mock-ups?', check: true, paneDir,
          links: [{ label: 'Mock-ups', url: pathToFileURL(path.resolve('/tmp/mock/index.html')).href }],
        } });
        assert.notEqual(checked.isError, true, checked.content[0].text);
        assert.deepEqual(checked.structuredContent, {
          check: true, card: { ui: 'approve', title: 'Ship the mock-ups?', links: [{ label: 'Mock-ups', path: path.resolve('/tmp/mock/index.html') }] }, warnings: [warning],
        });
      });
      assert.deepEqual(requests.map((request) => request.channel), ['runpane:notify:check']);
    });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('with To-dos off, the MCP server lists no to-do tools or text and refuses a todos call; on, it serves them', async () => withTodosDirs(async ({ off, on }) => {
  const listed = (paneDir, args) => withMcpClient(async (client) => (await client.listTools()).tools, { args, env: { PANE_DIR: paneDir } });
  for (const args of [[], ['--toolsets', 'all'], ['--toolsets', 'todos']]) {
    const tools = await listed(off, args);
    assert.equal(tools.filter((tool) => tool.name.startsWith('todos_')).length, 0, `todos tools listed with ${args.join(' ')}`);
    assert.doesNotMatch(JSON.stringify(tools), TODO_TEXT);
  }
  assert.equal((await listed(on, [])).filter((tool) => tool.name.startsWith('todos_')).length, 17);
  const refused = await withMcpClient((client) => client.callTool({ name: 'todos_list', arguments: {} }), { args: [], env: { PANE_DIR: off } });
  assert.equal(refused.isError, true);
  assert.equal(refused.content[0].text, `${TODOS_DISABLED.message}\nNext: ${TODOS_DISABLED.next}\nCode: ${TODOS_DISABLED.code}`);
}));

test('the MCP server reads the To-dos setting on each tools/list, so a flip shows without a restart', async () => {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-todos-flip-'));
  try {
    await withMcpClient(async (client) => {
      const count = async () => (await client.listTools()).tools.filter((tool) => tool.name.startsWith('todos_')).length;
      assert.equal(await count(), 0);
      fs.writeFileSync(path.join(paneDir, 'config.json'), JSON.stringify({ todosEnabled: true }));
      assert.equal(await count(), 17);
    }, { args: [], env: { PANE_DIR: paneDir } });
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});
