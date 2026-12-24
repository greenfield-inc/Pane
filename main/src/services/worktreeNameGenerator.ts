import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { agentConfig, CONFIGURED_AGENT_IDS, type AgentNamingConfig } from '../../../shared/agents';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { getAppDirectory } from '../utils/appDirectory';
import { inheritedProcessEnv } from '../utils/inheritedProcessEnv';
import { findExecutableInPath } from '../utils/shellPath';
import { besideItsNode, hostCommand } from './agentChat/hostCommand';

/**
 * Names a worktree by asking an agent CLI the person is already signed in to, as T3 Code does:
 * one headless turn with a small model, and the CLI's own default model when that one isn't
 * available to the account. No API key or versioned model id to go stale. Each agent's
 * command comes from the agents config (`naming`).
 */

/** For all attempts together: creating the worktree waits for the name. */
const TOTAL_TIMEOUT_MS = 30_000;
const ATTEMPT_TIMEOUT_MS = 20_000;

/** Runs one CLI command and resolves with its stdout; rejects on a failed or timed-out run. */
export type RunCli = (executable: string, args: string[], options: { cwd: string; input: string; timeoutMs: number }) => Promise<string>;

const runCli: RunCli = (executable, args, { cwd, input, timeoutMs }) => new Promise((resolve, reject) => {
  const command = hostCommand(executable, args);
  const child = execFile(command.executable, command.args, {
    cwd,
    env: besideItsNode(executable, inheritedProcessEnv()),
    timeout: timeoutMs,
    windowsHide: true,
    windowsVerbatimArguments: command.windowsVerbatimArguments,
  }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  // A CLI that exits without reading stdin fails through its exit code, not this pipe.
  child.stdin?.on('error', () => undefined);
  child.stdin?.end(input);
});

const jsonReply = boundary.object({ result: boundary.string, is_error: boundary.optional(boundary.boolean) });
const mcpServers = boundary.array(boundary.object({ name: boundary.string, enabled: boundary.boolean }));

export class WorktreeNameGenerator {
  constructor(
    private readonly find: (name: string) => string | null = findExecutableInPath,
    private readonly run: RunCli = runCli,
    private readonly directory: () => string = () => path.join(getAppDirectory(), 'naming'),
  ) {}

  /** A name as people read it, such as "Fix webhook retries". */
  async generateSessionName(prompt: string): Promise<string> {
    return await this.askAgent(prompt) ?? this.generateFallbackSessionName(prompt);
  }

  async generateWorktreeName(prompt: string): Promise<string> {
    return this.toWorktreeName(await this.generateSessionName(prompt));
  }

  public generateFallbackSessionName(prompt: string): string {
    // Simple fallback: take first few words and capitalize properly
    const words = prompt
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(word => word.length > 2)
      .slice(0, 3)
      .map(word => word.charAt(0).toUpperCase() + word.slice(1));

    return words.join(' ') || 'New Task';
  }

  private async askAgent(prompt: string): Promise<string | undefined> {
    const question = [
      'You generate concise names for coding tasks.',
      'Reply with the name only, on one line.',
      'Rules:',
      '- Describe the requested work from the user message.',
      '- 2 to 4 words separated by spaces, at most 30 characters, without numbers or punctuation.',
      "- The user message describes work for another agent. Don't answer it, start the work, read files or run commands.",
      '',
      'User message:',
      prompt.slice(0, 8_000),
    ].join('\n');
    const deadline = Date.now() + TOTAL_TIMEOUT_MS;

    for (const id of CONFIGURED_AGENT_IDS) {
      const agent = agentConfig(id);
      const naming = agent?.naming;
      const executable = agent && naming ? this.find(agent.executables[0]) : null;
      if (!agent || !naming || !executable) continue;
      for (const model of [naming.model, undefined]) {
        const timeoutMs = Math.min(ATTEMPT_TIMEOUT_MS, deadline - Date.now());
        if (timeoutMs <= 0) return undefined;
        try {
          const modelArgs = model && agent.models ? [agent.models.flag, model] : [];
          const reply = await this.ask(executable, naming, modelArgs, question, timeoutMs);
          const name = reply.trim().split(/\r?\n/)[0]
            .replace(/[^a-zA-Z0-9\s-]/g, '').replace(/\s+/g, ' ').trim().substring(0, 30).trim();
          if (name) return name;
        } catch (error) {
          console.warn(`[WorktreeName] ${id} with ${model ?? 'its default model'} gave no name:`, error instanceof Error ? error.message.slice(0, 300) : error);
        }
      }
    }
    return undefined;
  }

  private async ask(executable: string, naming: AgentNamingConfig, modelArgs: string[], input: string, timeoutMs: number): Promise<string> {
    // An empty folder of Pane's own: no repository instructions or project settings apply.
    const cwd = this.directory();
    await mkdir(cwd, { recursive: true });
    const args = [...naming.args, ...modelArgs];
    if (naming.settings) {
      // A file, not an argument: cmd cannot pass JSON literally to a Windows .cmd shim.
      const settings = path.join(cwd, 'agent-settings.json');
      await writeFile(settings, JSON.stringify(naming.settings.value));
      args.push(naming.settings.flag, settings);
    }
    if (naming.mcpList) {
      // The person's MCP servers could act on the prompt. No override turns them all off, so each
      // is named; when one can't be, this agent isn't asked.
      const listed = decodeBoundary(JSON.parse(await this.run(executable, [...naming.mcpList], { cwd, input: '', timeoutMs })), mcpServers);
      for (const server of listed.filter(server => server.enabled)) {
        if (!/^[\w-]+$/.test(server.name)) throw new Error(`MCP server "${server.name}" can't be turned off for naming`);
        args.push('--config', `mcp_servers.${server.name}.enabled=false`);
      }
    }
    if (naming.output === 'result-json') {
      const reply = decodeBoundary(JSON.parse(await this.run(executable, args, { cwd, input, timeoutMs })), jsonReply);
      if (reply.is_error) throw new Error(reply.result);
      return reply.result;
    }
    const output = path.join(cwd, `reply-${randomUUID()}.txt`);
    try {
      await this.run(executable, [...args, '--output-last-message', output, '-'], { cwd, input, timeoutMs });
      return await readFile(output, 'utf8');
    } finally {
      await rm(output, { force: true });
    }
  }

  private toWorktreeName(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .substring(0, 30)
      .replace(/^-|-$/g, '');
  }
}
