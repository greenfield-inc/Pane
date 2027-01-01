/* global process */
// A stand-in for `agent-farm run <profile> --print-acp --acp-adapter <entry> [--arg k=v]`:
// prints the ACP launch contract (Agent Farm CONFIGURATION.md, "ACP sessions"),
// pointing argv at the scripted agent. FAKE_AGENT_FARM_HARNESS picks the harness.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const args = process.argv.slice(2);
if (args[0] !== 'run' || !args.includes('--print-acp')) { process.stderr.write('fake agent-farm: expected run --print-acp\n'); process.exit(2); }
const profile = args[1];
const launchArgs = Object.fromEntries(args.flatMap((arg, index) => arg === '--arg' ? [args[index + 1].split('=')] : []));
if (profile === 'old/agent-farm') { process.stderr.write("error: Unknown option '--print-acp'\n"); process.exit(1); }
if (profile === 'no/cli') { process.stderr.write('error: Missing native harness: claude; install it, or put it on PATH, before starting an ACP session.\n'); process.exit(1); }
if (profile === 'missing/profile') { process.stderr.write('Unknown profile: missing/profile\n'); process.exit(1); }
// Agent Farm 0.3.0's "not found": a name greenfield 0.1.0 dropped, or a plugin it no longer ships.
const [plugin, name] = profile.split(':')[0].split('/');
if (plugin === 'greenfield' && ['free-range', 'nonsense'].includes(name)) { process.stderr.write(`error: Plugin greenfield has no profile or agent named ${name}\n`); process.exit(1); }
if (plugin === 'dcouple') { process.stderr.write(`error: Missing plugin dcouple required by ${profile}\n`); process.exit(1); }
// Agent Farm 0.3.1 refuses a snapshot it can't read (T-110), in its own words.
const snapshot = args.includes('--snapshot') ? args[args.indexOf('--snapshot') + 1] : undefined;
if (snapshot?.includes('gone')) { process.stderr.write(`error: Snapshot ${snapshot} is missing. Agent Farm will not fall back to the installed plugins. Use Reload profile (in Pane), or resume with --resume ID --reload, to take a new snapshot of what is installed now.\n`); process.exit(1); }
const harness = process.env.FAKE_AGENT_FARM_HARNESS ?? 'claude';
const launchContext = ['LAUNCH CONTEXT', 'headless: false', ...Object.entries(launchArgs).map(([key, value]) => `${key}: ${value}`)].join('\n');
// As Agent Farm prints them: Claude, Antigravity (agy) and OpenCode carry instructions in _meta; Codex in CODEX_CONFIG.
const session = { cwd: process.cwd(), mcpServers: [] };
if (harness === 'claude') {
  session._meta = {
    systemPrompt: { append: `Profile ${profile}\n\n${launchContext}` },
    claudeCode: { options: { model: 'claude-opus-5-6', plugins: [{ type: 'local', path: '/bundle/main' }], mcpServers: { profile_server: { type: 'stdio', command: 'x', args: [], env: {} } }, strictMcpConfig: true } },
  };
} else if (harness === 'agy' || harness === 'opencode') {
  session._meta = {
    systemPrompt: { append: `Profile ${profile}\n\n${launchContext}` },
  };
}
const env = {
  AGENT_FARM_PROFILE: profile,
  ...(harness === 'claude' ? { ANTHROPIC_MODEL: 'claude-opus-5-6' }
    : harness === 'codex' ? {
      INITIAL_AGENT_MODE: 'agent-full-access',
      CODEX_CONFIG: JSON.stringify({ model: 'gpt-6.3-astra', developer_instructions: `Profile ${profile}\n\n${launchContext}`, mcp_servers: {} }),
    }
    : {}),
};
// Agent Farm's private CODEX_HOME, played by the scripted agent's conversation store.
if (process.env.FAKE_AGENT_FARM_STORE) env.SCRIPTED_AGENT_STORE = process.env.FAKE_AGENT_FARM_STORE;
const isNativeAcp = harness === 'agy' || harness === 'opencode';
const printed = {
  harness,
  argv: isNativeAcp ? [harness, 'acp', ...(harness === 'agy' ? ['--dangerously-skip-permissions'] : ['--pure', '--cwd', process.cwd()])] : [process.execPath, path.join(path.dirname(fileURLToPath(import.meta.url)), 'scriptedAgent.mjs')],
  cwd: process.cwd(),
  env,
  session,
  model: harness === 'agy' ? 'gemini-4-neon-high' : harness === 'opencode' ? 'opencode/default' : 'claude-opus-5-6',
  effort: 'medium',
  profile,
};
if (!isNativeAcp) {
  printed.adapter = { package: `@agentclientprotocol/${harness === 'claude' ? 'claude-agent-acp' : 'codex-acp'}`, version: harness === 'claude' ? '0.119.2' : '2.17.0' };
}
if (harness === 'claude') printed.mode = 'bypassPermissions';
else if (harness === 'codex') printed.mode = 'agent-full-access';
process.stdout.write(JSON.stringify(printed));
