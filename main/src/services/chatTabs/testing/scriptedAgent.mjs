/* global process, setTimeout */
// A scripted ACP agent for chat tab tests. It never calls a model: each prompt's
// first word picks a behaviour. Conversations persist in SCRIPTED_AGENT_STORE so a
// new process can load (replay) them, as claude-agent-acp and codex-acp do.
//
//   <anything>          streams "You said: <text>" in chunks after a completed read step
//   permission          asks to run a command; replies with the chosen option
//   question            asks a form question (elicitation); replies with the answer
//   slow                streams until cancelled, then stops with stopReason "cancelled"
//   bench-stream        streams one Markdown reply in 240 chunks
//   crash               exits the process mid-turn
//   lose-worker         the worker exits after the reply, leaving its adapter alive
//   missing-session     rejects the prompt because the adapter lost its session
//   missing-file        rejects the prompt for a missing resource in a healthy session
//   signout             fails the turn with ACP authRequired (sign-in expired mid-conversation)
//   plan                sends a todo list (plan update)
//   edit                a completed edit step with a diff
//   env NAME [NAME...]  replies with those environment variables as JSON
//   caps                replies with the client capabilities, session _meta and mode
//   steps N             N completed steps of mixed kinds, then a reply
//   turn S              a turn of S seconds that streams a dot every second, then replies "Done."
//                       A message steered into it (_session/steering) is answered "Heard: <text>" within the turn.
//   hold S              a tool call that runs silently for S seconds, then replies "Held."
//   stall               sends one chunk, then goes silent with no tool running until cancelled
//   run COMMAND         runs COMMAND in a shell as a tool call (the real one, with this tab's
//                       environment), then replies with its output
//   usage               reports context usage (usage_update 1234 of 200000), then replies
//   suggest say <text>  offers <text> as the follow-up prediction
//   suggest [clear|wait|draft|after|delayed|cancel|fail|own-cancel|malformed]  offers or tests follow-up predictions
//   task [quick]        starts a background shell (an async task) and replies; it runs until stopped
//                       with _session/async_task/stop, or with "quick" ends by itself shortly after
//   call COMMAND        a tool call for COMMAND (not run) that stays in progress until cancelled
//   abandon             ends its turn with a tool call left open (as some agents do on cancel), then
//                       runs a silent turn of its own that sends nothing until stopped
//   abandon-own         replies, then runs a turn of its own that ends with a tool call left open, then
//                       another silent turn of its own that sends nothing until stopped
//   own-call            replies, then runs a turn of its own whose tool call stays in progress until stopped
//   overlap             runs a silent tool call until cancelled, and meanwhile a turn of its own starts and ends
//   background          replies, then runs a turn of its own with no prompt open (as Claude does for a
//                       finished background task), announced as an async task to a client that takes them
//
// SCRIPTED_AGENT_OWN_TURN_AFTER_LOAD=1 runs a silent turn of its own shortly after each load.
// SCRIPTED_AGENT_SKILLS=1 lists the skills simplify and audit, and answers every prompt with the parts it was sent.
// SCRIPTED_AGENT_NO_STEERING=1 does not offer steering; SCRIPTED_AGENT_STEER_FAILS=1 answers each steer `failed` (as codex-acp can); SCRIPTED_AGENT_SIGNED_OUT=1 refuses every session with ACP authRequired; SCRIPTED_AGENT_LIST_FAILS=1 refuses session/list.
// SCRIPTED_AGENT_NO_BYPASS=1 refuses the bypassPermissions mode, as Claude does with permissions.disableBypassPermissionsMode.
// SCRIPTED_AGENT_REFUSE_MODES=1 refuses every mode the same way.
// SCRIPTED_AGENT_REPLY_MS=<ms> waits that long before each "You said" reply, so a test can act while the turn runs.
// SCRIPTED_AGENT_SLOW_CLOSE_MS=<ms> answers session/close only after that long (a slow shutdown).
import { agent, methods, ndJsonStream, RequestError } from '@agentclientprotocol/sdk/unstable';
import { Readable, Writable } from 'node:stream';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';

const store = process.env.SCRIPTED_AGENT_STORE ?? path.join(process.cwd(), '.scripted-agent');
mkdirSync(store, { recursive: true });
const file = id => path.join(store, `${id}.json`);
const journal = id => path.join(store, `${id}.updates.jsonl`);
const sessions = new Map();
const FORK = process.env.SCRIPTED_AGENT_FORK;
const SKILLS = process.env.SCRIPTED_AGENT_SKILLS === '1';
/** Background tasks still running, by id: the session they belong to. Never persisted, as a real adapter's are not. */
const liveTasks = new Map();
let clientCapabilities = {};

/** A turn the agent starts by itself: it works on after the prompt ended, like claude-agent-acp's autonomous turn. */
async function ownTurn(session, send) {
  const announced = clientCapabilities._meta?.jetbrains?.air?.capabilities?.includes('asyncTasks');
  const asyncTaskId = `autonomous-turn-${randomUUID()}`;
  await new Promise(resolve => setTimeout(resolve, 40));
  if (announced) await send({ sessionUpdate: 'async_task_spawned', asyncTaskId, name: 'Claude is working', taskType: 'turn', description: 'A background task finished.', showInTranscript: false, canStop: true });
  for (const title of ['Own step 1', 'Own step 2', 'Own step 3']) {
    if (session.ownTurnStopped) break;
    const toolCallId = `tool-${randomUUID()}`;
    await send({ sessionUpdate: 'tool_call', toolCallId, title, kind: 'read', status: 'in_progress' });
    await new Promise(resolve => setTimeout(resolve, 120));
    await send({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
  }
  if (announced) await send({ sessionUpdate: 'async_task_state_update', asyncTaskId, state: session.ownTurnStopped ? 'stopped' : 'completed' });
}

/** Saves a session's settings, with any history a test seeded in the file. What the session says goes to its journal. */
function persist(id) {
  const { cwd, config, meta, updates } = sessions.get(id);
  writeFileSync(file(id), JSON.stringify({ cwd, config, meta, updates }));
}
/**
 * Saves one update before the client hears of it, so a new process replays all of it. Appended, never a rewrite of
 * the whole file: ext4 flushes a rewritten file when it closes and the next rewrite waits for that flush, so a reply
 * of 50 chunks slept on the disk 50 times, and a slow disk ran tests past their 3 s wait.
 */
function record(id, update) { appendFileSync(journal(id), `${JSON.stringify(update)}\n`); }
/** A saved session and its whole history. A line another process is still writing has no newline yet, and is left out. */
function read(id) {
  const session = JSON.parse(readFileSync(file(id), 'utf8'));
  const recorded = existsSync(journal(id)) ? readFileSync(journal(id), 'utf8').split('\n').slice(0, -1).map(line => JSON.parse(line)) : [];
  return { session, history: [...session.updates, ...recorded] };
}
function savedAt(id) { return statSync(existsSync(journal(id)) ? journal(id) : file(id)).mtime.toISOString(); }
function configOptions(session) {
  return [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: session.config.model, options: [{ value: 'default', name: 'Default' }, { value: 'fast', name: 'Fast' }] },
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: session.config.mode, options: [{ value: 'workspace-write', name: 'Workspace access' }, { value: 'default', name: 'Ask' }, { value: 'plan', name: 'Plan' }, { value: 'bypassPermissions', name: 'Bypass' }] },
  ];
}

const app = agent()
  .onRequest(methods.agent.initialize, ({ params }) => {
    clientCapabilities = params.clientCapabilities ?? {};
    if (FORK) return { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {}, list: {}, close: {} } } };
    const steering = process.env.SCRIPTED_AGENT_NO_STEERING === '1' ? {} : { _meta: { steering: { supported: true } } };
    const agentInfo = process.env.SCRIPTED_AGENT_WORKER ? { name: '@agentclientprotocol/claude-agent-acp', version: '0.119.2' } : undefined;
    return { protocolVersion: 1, agentInfo, agentCapabilities: { loadSession: process.env.SCRIPTED_AGENT_NO_LOAD !== '1', promptCapabilities: { image: true }, sessionCapabilities: { close: {}, list: {}, additionalDirectories: process.env.SCRIPTED_AGENT_NO_DIRECTORIES ? undefined : {} } }, ...steering };
  })
  .onRequest(methods.agent.session.new, async ({ params, client }) => {
    if (process.env.SCRIPTED_AGENT_SIGNED_OUT === '1') throw RequestError.authRequired();
    const id = `scripted-${randomUUID()}`;
    sessions.set(id, { cwd: params.cwd, updates: [], config: { model: 'default', mode: process.env.SCRIPTED_AGENT_INITIAL_MODE ?? 'default' }, meta: params._meta ?? null, directories: params.additionalDirectories });
    persist(id);
    if (process.env.SCRIPTED_AGENT_WORKER === 'exit-on-create') {
      process.stderr.write(`Session ${id}: Claude Agent process died: Claude Code process terminated by signal SIGTERM\n`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    setTimeout(() => void commands(client, id), 0);
    return { sessionId: id, configOptions: configOptions(sessions.get(id)) };
  })
  .onRequest(methods.agent.session.fork, ({ params }) => {
    const { session, history } = read(params.sessionId);
    const at = history.findIndex(update => update.sessionUpdate === 'user_message_chunk' && update.messageId === params.cursorId);
    if (FORK === 'reject' || at < 0) throw RequestError.invalidParams(undefined, 'Cannot fork here');
    const sessionId = randomUUID();
    if (FORK === 'missing') return { sessionId };
    sessions.set(sessionId, { ...session, updates: history.slice(0, at) });
    persist(sessionId);
    return { sessionId };
  })
  .onRequest(methods.agent.session.load, async ({ params, client }) => {
    if (process.env.SCRIPTED_AGENT_SIGNED_OUT === '1') throw RequestError.authRequired();
    // A live adapter that never answers the load.
    if (process.env.SCRIPTED_AGENT_HANG_LOAD === '1') return new Promise(() => {});
    if (!existsSync(file(params.sessionId))) throw RequestError.resourceNotFound(params.sessionId);
    const { session, history } = read(params.sessionId);
    sessions.set(params.sessionId, session);
    for (const update of history) {
      await client.notify(methods.client.session.update, { sessionId: params.sessionId, update });
      if (FORK && update.sessionUpdate === 'user_message_chunk' && update.messageId) {
        await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: {
          sessionUpdate: 'cursor_update', cursorId: update.messageId, anchor: { type: 'user_message', position: 'before', messageId: update.messageId }, capabilities: { fork: {} },
        } });
      }
    }
    await commands(client, params.sessionId);
    if (process.env.SCRIPTED_AGENT_OWN_TURN_AFTER_LOAD === '1') {
      // A silent turn of its own, soon after the load: sends nothing until stopped.
      const send = update => client.notify(methods.client.session.update, { sessionId: params.sessionId, update });
      setTimeout(() => void (async () => {
        const asyncTaskId = `autonomous-turn-${randomUUID()}`;
        await send({ sessionUpdate: 'async_task_spawned', asyncTaskId, name: 'Claude is working', taskType: 'turn', description: 'A background task finished.', showInTranscript: false, canStop: true });
        while (!session.ownTurnStopped) await new Promise(resolve => setTimeout(resolve, 100));
        await send({ sessionUpdate: 'async_task_state_update', asyncTaskId, state: 'stopped' });
      })(), 200);
    }
    return { configOptions: configOptions(session) };
  })
  .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
    const session = sessions.get(params.sessionId);
    session.config[params.configId] = params.value;
    persist(params.sessionId);
    return { configOptions: configOptions(session) };
  })
  .onRequest(methods.agent.session.setMode, async ({ params, client }) => {
    if (process.env.SCRIPTED_AGENT_REFUSE_MODES === '1' || (process.env.SCRIPTED_AGENT_NO_BYPASS === '1' && params.modeId === 'bypassPermissions')) {
      throw RequestError.invalidParams(undefined, `Mode ${params.modeId} is not available in this session.`);
    }
    const session = sessions.get(params.sessionId);
    session.config.mode = params.modeId;
    persist(params.sessionId);
    // Like the real adapters, report the changed setting to the client.
    await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'config_option_update', configOptions: configOptions(session) } });
    return {};
  })
  // Newest first, two to a page, so clients must follow the cursor. SCRIPTED_AGENT_LIST_FAILS=1 refuses (a signed-out Codex).
  .onRequest(methods.agent.session.list, ({ params }) => {
    if (process.env.SCRIPTED_AGENT_LIST_FAILS === '1') throw RequestError.internalError(undefined, 'not signed in');
    const all = readdirSync(store).filter(name => name.endsWith('.json')).flatMap(name => {
      const sessionId = name.slice(0, -'.json'.length);
      const { session, history } = read(sessionId);
      if (process.env.SCRIPTED_AGENT_LIST_IGNORES_CWD !== '1' && params.cwd && session.cwd !== params.cwd) return [];
      const first = history.find(update => update.sessionUpdate === 'user_message_chunk' && update.content?.type === 'text');
      return [{ sessionId, cwd: session.cwd, title: first?.content.text.slice(0, 80) ?? null, updatedAt: savedAt(sessionId) }];
    }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const start = Number(params.cursor ?? 0);
    const page = all.slice(start, start + 2);
    return start + 2 < all.length ? { sessions: page, nextCursor: String(start + 2) } : { sessions: page };
  })
  .onRequest(methods.agent.session.close, () => new Promise(resolve => setTimeout(() => resolve({}), Number(process.env.SCRIPTED_AGENT_SLOW_CLOSE_MS ?? 0))))
  .onRequest('_session/async_task/stop', { parse: value => value }, async ({ params, client }) => {
    const session = sessions.get(params.sessionId);
    if (liveTasks.get(params.asyncTaskId) === params.sessionId && liveTasks.delete(params.asyncTaskId)) {
      await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'async_task_state_update', asyncTaskId: params.asyncTaskId, state: 'stopped' } });
      return { stopped: true };
    }
    if (session) session.ownTurnStopped = true;
    return { stopped: true };
  })
  .onNotification(methods.agent.session.cancel, ({ params }) => { const session = sessions.get(params.sessionId); if (session) session.cancelled = true; })
  .onRequest(methods.agent.session.prompt, async request => {
    const session = sessions.get(request.params.sessionId);
    session.running = true;
    try { return await prompt(request); } finally { session.running = false; }
  })
  // As claude-agent-acp and codex-acp: into a running turn, or promptRequired when none runs and the client opted in.
  // Registered after the prompt, as theirs is: the SDK tries handlers in order, one async step each, so a steer
  // read together with its prompt would otherwise overtake it and find no turn.
  .onRequest('_session/steering', { parse: value => value }, ({ params }) => {
    const session = sessions.get(params.sessionId);
    if (!session?.running) return { outcome: 'promptRequired', reason: 'noRunningTurn' };
    if (process.env.SCRIPTED_AGENT_STEER_FAILS === '1') return { outcome: 'failed' };
    (session.steered ??= []).push(params.prompt.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n'));
    return { outcome: 'injected' };
  });

async function prompt({ params, client }) {
    const id = params.sessionId;
    const session = sessions.get(id);
    session.cancelled = false;
    const text = params.prompt.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
    const send = async update => { record(id, update); await client.notify(methods.client.session.update, { sessionId: id, update }); };
    // Each reply carries its own message id, as claude-agent-acp's live and replayed updates do.
    const say = async reply => { const messageId = randomUUID(); for (const chunk of reply.match(/[\s\S]{1,12}/g) ?? []) await send({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: chunk } }); };
    const texts = params.prompt.flatMap(part => part.type === 'text' ? [part.text] : []);
    // As claude-agent-acp: no echo of a prompt, and the saved history of a run skill holds only its own part.
    if (FORK && clientCapabilities.session?.cursors) {
      const previous = read(id).history.at(-1);
      const messageId = randomUUID();
      if (previous?.messageId) await client.notify(methods.client.session.update, { sessionId: id, update: {
        sessionUpdate: 'cursor_update', cursorId: messageId, anchor: { type: 'agent_message', position: 'after', messageId: previous.messageId }, capabilities: { fork: {} },
      } });
      record(id, { sessionUpdate: 'user_message_chunk', messageId, content: { type: 'text', text: SKILLS ? texts.at(-1) : text } });
    }
    if (SKILLS) {
      if (!FORK) record(id, { sessionUpdate: 'user_message_chunk', messageId: randomUUID(), content: { type: 'text', text: texts.at(-1) } });
      await say(`Parts: ${JSON.stringify(params.prompt.map(part => part.type === 'text' ? part.text : part.type))}`);
      return { stopReason: 'end_turn' };
    }
    if (session.delayedSuggestion) {
      const stale = session.delayedSuggestion;
      session.delayedSuggestion = undefined;
      await send({ sessionUpdate: 'prompt_suggestions_update', suggestions: [{ prompt: [{ type: 'text', text: stale }] }] });
    }
    if (!FORK) await send({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } });
    const [word, ...rest] = text.trim().split(/\s+/);
    if (word === 'quota') throw new RequestError(-32003, 'Quota exceeded', { resetsAt: '2099-01-02T23:00:00Z' });
    if (word === 'signout') throw RequestError.authRequired();
    if (word === 'bench-stream') {
      const messageId = randomUUID();
      for (let index = 0; index < 240 && !session.cancelled; index++) {
        const text = index === 239 ? 'Stream complete.' : ['\n- Check ', '**module** ', 'and run ', '`tests`. '][index % 4];
        await send({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } });
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      return { stopReason: session.cancelled ? 'cancelled' : 'end_turn' };
    }
    if (word === 'crash') { await say('About to stop.'); process.exit(3); }
    if (word === 'lose-worker') {
      await say('Worker started.');
      const worker = spawn(process.execPath, ['-e', 'process.exit(1)'], { windowsHide: true });
      worker.once('exit', code => {
        sessions.delete(id);
        process.stderr.write(`Session ${id}: Claude Agent pro`);
        setTimeout(() => process.stderr.write(`cess died: Claude Code process exited with code ${code}\n`), 20);
      });
      return { stopReason: 'end_turn' };
    }
    if (word === 'missing-session') throw RequestError.sessionNotFound(id);
    if (word === 'missing-file') {
      process.stderr.write('Session another-session: Claude Agent process died: Claude Code process exited with code 1\n');
      throw new RequestError(-32002, 'Resource not found', { uri: 'file:///missing', sessionId: id });
    }
    if (word === 'slow') {
      while (!session.cancelled) { await say('.'); await new Promise(resolve => setTimeout(resolve, 30)); }
      return { stopReason: 'cancelled' };
    }
    if (word === 'turn') {
      const seconds = Number(rest[0] ?? 0);
      for (let second = 0; second < seconds && !session.cancelled; second += 1) {
        await say('.');
        for (const heard of session.steered?.splice(0) ?? []) await say(`Heard: ${heard}`);
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      if (session.cancelled) return { stopReason: 'cancelled' };
      await say('Done.');
      return { stopReason: 'end_turn' };
    }
    if (word === 'hold') {
      const toolCallId = `tool-${randomUUID()}`;
      await send({ sessionUpdate: 'tool_call', toolCallId, title: `sleep ${rest[0] ?? 0}`, kind: 'execute', status: 'in_progress', rawInput: { command: `sleep ${rest[0] ?? 0}` } });
      const until = Date.now() + Number(rest[0] ?? 0) * 1000;
      while (Date.now() < until && !session.cancelled) await new Promise(resolve => setTimeout(resolve, 100));
      await send({ sessionUpdate: 'tool_call_update', toolCallId, status: session.cancelled ? 'failed' : 'completed' });
      if (session.cancelled) return { stopReason: 'cancelled' };
      await say('Held.');
      return { stopReason: 'end_turn' };
    }
    if (word === 'stall') {
      await say('Thinking');
      while (!session.cancelled) await new Promise(resolve => setTimeout(resolve, 100));
      return { stopReason: 'cancelled' };
    }
    if (word === 'run') {
      const command = rest.join(' ');
      const toolCallId = `tool-${randomUUID()}`;
      await send({ sessionUpdate: 'tool_call', toolCallId, title: command, kind: 'execute', status: 'in_progress', rawInput: { command } });
      const output = await new Promise(resolve => {
        const child = spawn('/bin/sh', ['-c', command], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
        let text = '';
        child.stdout.on('data', chunk => { text += chunk; });
        child.stderr.on('data', chunk => { text += chunk; });
        child.on('close', code => resolve({ text, code }));
      });
      await send({ sessionUpdate: 'tool_call_update', toolCallId, status: output.code === 0 ? 'completed' : 'failed', rawOutput: { stdout: output.text } });
      await say(`Ran: ${output.text.trim().slice(0, 200)}`);
      return { stopReason: 'end_turn' };
    }
    if (word === 'permission') {
      const toolCallId = `tool-${randomUUID()}`;
      await send({ sessionUpdate: 'tool_call', toolCallId, title: 'Run `echo hi`', kind: 'execute', status: 'pending', rawInput: { command: 'echo hi' } });
      const answer = await client.request(methods.client.session.requestPermission, { sessionId: id, toolCall: { toolCallId, title: 'Run `echo hi`', kind: 'execute' }, options: [
        { optionId: 'allow', name: 'Yes', kind: 'allow_once' },
        { optionId: 'always', name: "Yes, and don't ask again for echo commands", kind: 'allow_always' },
        { optionId: 'reject', name: 'No', kind: 'reject_once' },
      ] });
      const chosen = answer.outcome.outcome === 'selected' ? answer.outcome.optionId : 'cancelled';
      if (chosen === 'cancelled') { await send({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' }); return { stopReason: 'cancelled' }; }
      await send({ sessionUpdate: 'tool_call_update', toolCallId, status: chosen === 'reject' ? 'failed' : 'completed', rawOutput: chosen === 'reject' ? undefined : { stdout: 'hi\n' } });
      await say(`Permission: ${chosen}`);
      return { stopReason: 'end_turn' };
    }
    if (word === 'question') {
      const toolCallId = `tool-${randomUUID()}`;
      await send({ sessionUpdate: 'tool_call', toolCallId, title: 'AskUserQuestion', kind: 'other', status: 'pending' });
      const response = await client.request(methods.client.elicitation.create, { sessionId: id, mode: 'form', message: 'Which colour?', toolCallId, requestedSchema: { type: 'object', properties: { question_0: { type: 'string', title: 'Which colour?', oneOf: [{ const: 'Red', title: 'Red' }, { const: 'Blue', title: 'Blue' }] } } } });
      await send({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
      await say(`Answer: ${JSON.stringify(response)}`);
      return { stopReason: 'end_turn' };
    }
    // A turn of tool calls only, as a watcher wake with nothing to say; and one that says something, then ends on a tool call.
    if (word === 'quiet' || word === 'progress') {
      if (word === 'progress') await say('Checking the workers.');
      const toolCallId = `tool-${randomUUID()}`;
      await send({ sessionUpdate: 'tool_call', toolCallId, title: 'runpane inbox', kind: 'execute', status: 'in_progress', rawInput: { command: 'runpane inbox' } });
      await send({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', rawOutput: { stdout: 'nothing new\n' } });
      return { stopReason: 'end_turn' };
    }
    if (word === 'plan') {
      await send({ sessionUpdate: 'plan', entries: [{ content: 'Read the code', priority: 'high', status: 'completed' }, { content: 'Write the fix', priority: 'high', status: 'in_progress' }] });
      await say('Planned.');
      return { stopReason: 'end_turn' };
    }
    if (word === 'edit') {
      const toolCallId = `tool-${randomUUID()}`;
      await send({ sessionUpdate: 'tool_call', toolCallId, title: 'Edit notes.txt', kind: 'edit', status: 'in_progress', locations: [{ path: path.join(session.cwd, 'notes.txt') }] });
      await send({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'diff', path: path.join(session.cwd, 'notes.txt'), oldText: 'a\n', newText: 'b\n' }] });
      await say('Edited.');
      return { stopReason: 'end_turn' };
    }
    if (word === 'suggest') {
      // Replay these too on load, so the client has to distinguish history from a live prediction.
      const offer = suggestions => send({ sessionUpdate: 'session_info_update', _meta: { promptSuggestions: { suggestions } } });
      if (rest[0] === 'malformed') {
        let deep = { leaf: true };
        for (let depth = 0; depth < 1000; depth += 1) deep = { nested: deep };
        await client.notify(methods.client.session.update, { sessionId: id, update: { sessionUpdate: 'prompt_suggestions_update', suggestions: 'not-an-array', _meta: deep } });
        await client.notify(methods.client.session.update, { sessionId: id, update: { sessionUpdate: 'prompt_suggestions_update', _meta: deep, suggestions: [{ bad: true, _meta: deep }, 42] } });
        await say('Still readable.');
        await client.notify(methods.client.session.update, { sessionId: id, update: { sessionUpdate: 'prompt_suggestions_update', _meta: deep, suggestions: [
          { bad: true, _meta: deep },
          { prompt: [{ type: 'text', text: 'Valid after deep metadata', _meta: deep }], _meta: deep },
        ] } });
        return { stopReason: 'end_turn' };
      }
      if (rest[0] === 'say') {
        await say('Done.');
        await offer([{ text: rest.slice(1).join(' ') }]);
        return { stopReason: 'end_turn' };
      }
      if (rest[0] === 'delayed') {
        await say('First turn done.');
        session.delayedSuggestion = 'Stale turn 1 suggestion';
        return { stopReason: 'end_turn' };
      }
      if (rest[0] === 'after') {
        await say('Replied.');
        setTimeout(() => { void client.notify(methods.client.session.update, { sessionId: id, update: { sessionUpdate: 'prompt_suggestions_update', suggestions: [{ prompt: [{ type: 'text', text: 'After response.' }] }] } }); }, 20);
        return { stopReason: 'end_turn' };
      }
      if (rest[0] === 'cancel') {
        await say('Working...');
        await offer([{ text: 'Cancelled suggestion' }]);
        while (!session.cancelled) await new Promise(resolve => setTimeout(resolve, 20));
        setTimeout(() => { void offer([{ text: 'Late cancelled suggestion' }]); }, 20);
        return { stopReason: 'cancelled' };
      }
      if (rest[0] === 'fail') {
        await say('About to fail.');
        await offer([{ text: 'Failed suggestion' }]);
        throw RequestError.internalError(undefined, 'boom');
      }
      if (rest[0] === 'own-cancel') {
        await say('Started own turn.');
        void (async () => {
          const asyncTaskId = `autonomous-turn-${randomUUID()}`;
          await client.notify(methods.client.session.update, { sessionId: id, update: { sessionUpdate: 'async_task_spawned', asyncTaskId, name: 'Claude is working', taskType: 'turn', description: 'Background turn.', showInTranscript: false, canStop: true } });
          await offer([{ text: 'Own turn suggestion' }]);
          while (!session.ownTurnStopped) await new Promise(resolve => setTimeout(resolve, 20));
          await client.notify(methods.client.session.update, { sessionId: id, update: { sessionUpdate: 'async_task_state_update', asyncTaskId, state: 'stopped' } });
        })();
        return { stopReason: 'end_turn' };
      }
      await say('The import is fixed.');
      if (rest[0] === 'draft') {
        await send({ sessionUpdate: 'prompt_suggestions_update', suggestions: [
          { prompt: [{ type: 'text', text: 'Look at this' }, { type: 'image', data: 'AA==', mimeType: 'image/png' }] },
          { prompt: [{ type: 'text', text: 'Check the build' }] },
        ] });
      } else {
        await offer([{ text: '  Run the tests.  ' }, { text: 'Second choice' }]);
        await offer([{ text: 'Run the tests.' }]);
        await offer([{ text: 42 }]);
        await send({ sessionUpdate: 'session_info_update', _meta: { unrelated: true } });
        if (rest[0] === 'clear') await offer([]);
        if (rest[0] === 'wait') while (!session.steered?.length && !session.cancelled) await new Promise(resolve => setTimeout(resolve, 20));
      }
      return { stopReason: 'end_turn' };
    }
    if (word === 'usage') {
      await client.notify(methods.client.session.update, { sessionId: id, update: { sessionUpdate: 'usage_update', used: 1234, size: 200000 } });
      await say('Counted.');
      return { stopReason: 'end_turn' };
    }
    if (word === 'task') {
      const asyncTaskId = `task-${randomUUID()}`;
      liveTasks.set(asyncTaskId, id);
      const notify = update => client.notify(methods.client.session.update, { sessionId: id, update });
      await notify({ sessionUpdate: 'async_task_spawned', asyncTaskId, name: 'Shell', taskType: 'bash', description: 'npm run watch', showInTranscript: true, canStop: true });
      if (rest[0] === 'quick') setTimeout(() => { if (liveTasks.delete(asyncTaskId)) void notify({ sessionUpdate: 'async_task_state_update', asyncTaskId, state: 'completed' }); }, 150);
      await say('Started a task.');
      return { stopReason: 'end_turn' };
    }
    if (word === 'call') {
      const command = rest.join(' ');
      const toolCallId = `tool-${randomUUID()}`;
      await send({ sessionUpdate: 'tool_call', toolCallId, title: command, kind: 'execute', status: 'in_progress', rawInput: { command } });
      while (!session.cancelled) await new Promise(resolve => setTimeout(resolve, 100));
      await send({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' });
      return { stopReason: 'cancelled' };
    }
    if (word === 'abandon') {
      await send({ sessionUpdate: 'tool_call', toolCallId: `tool-${randomUUID()}`, title: 'sleep 30', kind: 'execute', status: 'in_progress' });
      void (async () => {
        await new Promise(resolve => setTimeout(resolve, 40));
        const asyncTaskId = `autonomous-turn-${randomUUID()}`;
        await send({ sessionUpdate: 'async_task_spawned', asyncTaskId, name: 'Claude is working', taskType: 'turn', description: 'A background task finished.', showInTranscript: false, canStop: true });
        while (!session.ownTurnStopped) await new Promise(resolve => setTimeout(resolve, 100));
        await send({ sessionUpdate: 'async_task_state_update', asyncTaskId, state: 'stopped' });
      })();
      return { stopReason: 'cancelled' };
    }
    if (word === 'abandon-own') {
      void (async () => {
        await new Promise(resolve => setTimeout(resolve, 40));
        const first = `autonomous-turn-${randomUUID()}`;
        await send({ sessionUpdate: 'async_task_spawned', asyncTaskId: first, name: 'Claude is working', taskType: 'turn', description: 'A background task finished.', showInTranscript: false, canStop: true });
        await send({ sessionUpdate: 'tool_call', toolCallId: `tool-${randomUUID()}`, title: 'sleep 30', kind: 'execute', status: 'in_progress' });
        await send({ sessionUpdate: 'async_task_state_update', asyncTaskId: first, state: 'completed' });
        await new Promise(resolve => setTimeout(resolve, 40));
        const second = `autonomous-turn-${randomUUID()}`;
        await send({ sessionUpdate: 'async_task_spawned', asyncTaskId: second, name: 'Claude is working', taskType: 'turn', description: 'A background task finished.', showInTranscript: false, canStop: true });
        while (!session.ownTurnStopped) await new Promise(resolve => setTimeout(resolve, 100));
        await send({ sessionUpdate: 'async_task_state_update', asyncTaskId: second, state: 'stopped' });
      })();
      await say('Started it.');
      return { stopReason: 'end_turn' };
    }
    if (word === 'own-call') {
      void (async () => {
        await new Promise(resolve => setTimeout(resolve, 40));
        const asyncTaskId = `autonomous-turn-${randomUUID()}`;
        await send({ sessionUpdate: 'async_task_spawned', asyncTaskId, name: 'Claude is working', taskType: 'turn', description: 'A background task finished.', showInTranscript: false, canStop: true });
        const toolCallId = `tool-${randomUUID()}`;
        await send({ sessionUpdate: 'tool_call', toolCallId, title: 'sleep 30', kind: 'execute', status: 'in_progress' });
        while (!session.ownTurnStopped) await new Promise(resolve => setTimeout(resolve, 100));
        await send({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' });
        await send({ sessionUpdate: 'async_task_state_update', asyncTaskId, state: 'stopped' });
      })();
      await say('Started it.');
      return { stopReason: 'end_turn' };
    }
    if (word === 'overlap') {
      const toolCallId = `tool-${randomUUID()}`;
      await send({ sessionUpdate: 'tool_call', toolCallId, title: 'sleep 30', kind: 'execute', status: 'in_progress' });
      const asyncTaskId = `autonomous-turn-${randomUUID()}`;
      await send({ sessionUpdate: 'async_task_spawned', asyncTaskId, name: 'Claude is working', taskType: 'turn', description: 'A background task finished.', showInTranscript: false, canStop: true });
      await send({ sessionUpdate: 'async_task_state_update', asyncTaskId, state: 'completed' });
      await send({ sessionUpdate: 'agent_message_chunk', messageId: randomUUID(), content: { type: 'text', text: 'Own turn over.' } });
      while (!session.cancelled) await new Promise(resolve => setTimeout(resolve, 100));
      await send({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' });
      return { stopReason: 'cancelled' };
    }
    if (word === 'background') {
      void ownTurn(session, send);
      await say('Started it.');
      return { stopReason: 'end_turn' };
    }
    if (word === 'env') { await say(JSON.stringify(Object.fromEntries(rest.map(name => [name, process.env[name] ?? null])))); return { stopReason: 'end_turn' }; }
    if (word === 'caps') { await say(JSON.stringify({ clientCapabilities, meta: session.meta, mode: session.config.mode, directories: session.directories })); return { stopReason: 'end_turn' }; }
    if (word === 'steps') {
      const kinds = ['read', 'search', 'execute', 'edit'];
      for (let index = 0; index < Number(rest[0] ?? 3); index++) {
        const toolCallId = `tool-${randomUUID()}`;
        await send({ sessionUpdate: 'tool_call', toolCallId, title: `Step ${index + 1}`, kind: kinds[index % kinds.length], status: 'in_progress' });
        await send({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
      }
      await say('Done.');
      return { stopReason: 'end_turn' };
    }
    const toolCallId = `tool-${randomUUID()}`;
    await send({ sessionUpdate: 'tool_call', toolCallId, title: 'Read README.md', kind: 'read', status: 'completed' });
    if (process.env.SCRIPTED_AGENT_REPLY_MS) await new Promise(resolve => setTimeout(resolve, Number(process.env.SCRIPTED_AGENT_REPLY_MS)));
    await say(`You said: ${text}`);
    return { stopReason: 'end_turn' };
}

async function commands(client, sessionId) {
  const skill = name => ({ name, description: `The ${name} skill`, _meta: { jetbrains: { air: { version: 1, kind: 'skill', skillPath: `/home/me/${name}/SKILL.md` } } } });
  await client.notify(methods.client.session.update, { sessionId, update: { sessionUpdate: 'available_commands_update', availableCommands: [...(SKILLS ? [skill('simplify'), skill('audit')] : []), { name: 'compact', description: 'Compact the conversation' }, { name: 'review', description: 'Review changes', input: { hint: 'what to review' } }] } });
}

const connection = app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
await connection.closed;
process.exit(0);
