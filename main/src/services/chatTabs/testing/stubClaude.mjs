#!/usr/bin/env node
/* global process */
// Stands in for the `claude` that claude-agent-acp starts, for tests of the real adapter. It never
// calls a model. On start it reports a background command an earlier run left unfinished, as Claude
// Code does: a turn of its own that ends with a zero-turn result and an idle. A prompt "die" ends
// it with SIGTERM, "quit" makes it exit cleanly, and any other is answered "Heard: <text>".
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

if (process.argv.includes('--version')) {
  console.log('2.1.358 (Claude Code)');
  process.exit(0);
}
const flag = name => process.argv[process.argv.indexOf(name) + 1];
const session_id = process.argv.includes('--session-id') ? flag('--session-id') : process.argv.includes('--resume') ? flag('--resume') : randomUUID();
const send = message => process.stdout.write(`${JSON.stringify({ session_id, uuid: randomUUID(), ...message })}\n`);
const state = value => send({ type: 'system', subtype: 'session_state_changed', state: value });
const result = (num_turns, text, extra = {}) => send({
  type: 'result', subtype: 'success', is_error: false, duration_ms: 1, duration_api_ms: 0, num_turns, result: text, stop_reason: num_turns ? 'end_turn' : null,
  total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, modelUsage: {}, permission_denials: [], ...extra,
});
let noticed = false;

createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.type === 'control_request') {
    const response = message.request.subtype === 'initialize' ? { commands: [], agents: [], output_style: 'default', available_output_styles: ['default'], models: [{ value: 'default', displayName: 'Default', description: 'Default' }], account: {} } : {};
    send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } });
    if (message.request.subtype !== 'initialize' || noticed) return;
    noticed = true;
    send({ type: 'system', subtype: 'task_notification', task_id: 'task-1', status: 'stopped', output_file: '', summary: 'Background shell command didn\'t finish before the previous session ended' });
    state('running');
    result(0, '', { origin: { kind: 'task-notification' } });
    state('idle');
    return;
  }
  if (message.type !== 'user') return;
  const { content } = message.message;
  const text = [content].flat().map(block => block.text ?? block).join('');
  state('running');
  send({ ...message, isReplay: true });
  if (text === 'die') { process.kill(process.pid, 'SIGTERM'); return; }
  if (text === 'quit') process.exit(0);
  send({ type: 'assistant', parent_tool_use_id: null, message: { id: `msg_${randomUUID()}`, type: 'message', role: 'assistant', model: 'claude-stub', content: [{ type: 'text', text: `Heard: ${text}` }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  result(1, `Heard: ${text}`);
  state('idle');
});
