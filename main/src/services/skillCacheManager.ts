import { agentTerminalCommand, type ConfiguredAgentId } from '../../../shared/agents';
import { createHash } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { getAppDirectory } from '../utils/appDirectory';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import type { AppConfig } from '../types/config';
import type { Project } from '../database/models';
import { syncPaneHomeSkill } from './paneHomeSkill';
import { keepSessionTidySection, todosSection } from './sessionTidyRules';
import { withTodosText } from '../../../shared/todosText';
import { todosOn } from './todos/todosFeature';
import { autoContinueOn } from './autoContinue/autoContinueFeature';
import { withAutoContinueText } from '../../../shared/autoContinueText';
import { withProfilesText } from '../../../shared/profilesText';
import { profilesOn } from './agentFarm/profilesFeature';
import { APPROVALS_RULES, APPROVALS_WAITING_RULES } from './approvalsRules';
import { AGENT_REPLY_RULE } from './agentMessages/agentMessageText';
import { paneAndTabRules } from '../../../packages/runpane/src/paneIntro';

// Every skill Pane installs for its agents ships with Pane.
const PANE_CHAT_BUNDLE_ROOT = path.join(__dirname, 'paneChatBundle');

const SESSION_STARTUP_GUIDANCE = `## Session startup

Start or resume each Session quietly. Do routine setup and refresh saved state
in the background, then open with one or two short, friendly sentences:

- New Session: "Ready when you are. What would you like to work on?"
- Saved context has a next step: mention that step briefly and invite the
  user to continue.
- One human-needed blocker: mention only that blocker and what the user needs
  to decide or do.

Keep routine diagnostics to yourself: process IDs or PIDs, versions,
revisions, power settings, workspace-wide or unassociated-Pane inventory, and
watcher status. An empty goal or a Session with no Panes is a normal start.
Show diagnostics only when the user asks or a relevant failure needs their
attention.

Offer unattended resilience only when the user asks for unattended, overnight,
or background work, or when delegated Pane work is about to begin and the
choice affects how it runs. Ask one concise optional question with a concrete
effect, for example: "Would you like unattended resilience for this delegated
work? It keeps the Mac awake and can automatically resume a pane after a sleep
or network interruption."

Remember an explicit yes or no for the rest of the Session:

- Only an explicit yes turns it on. Silence or an unrelated prompt leaves it
  off.
- An explicit no turns it off at any point, including resilience that is
  already enabled. Act on it right away: stop this Session's recorded
  \`caffeinate\` process if it is running, and start no new auto-resumes.
- A yes carries across resumes and unrelated prompts until the user says no.

When it is on, follow the Unattended resilience section below.`;

const SESSION_PANE_ASSOCIATION_GUIDANCE = `## Associate delegated Panes with this Session

A Session manages whole Panes. Tabs inside a Pane belong to the same Session
and share its worktree. This Session's identity is the stable ID in
\`PANE_ORCHESTRATION_SESSION_ID\`, and RunPane records which Panes belong to it.

Panes you create or adopt from this Session with \`runpane panes create\` or
\`runpane panes adopt\` are associated with it automatically: each returned
item carries \`association: { sessionId, ok, error? }\`. Check that
\`association.ok\` is true (or that the Pane appears in \`sessions overview\`)
before sending work. Pass \`--no-associate\` only when the user wants the Pane
kept out of this Session.

Run \`sessions associate\` yourself only for a Pane that already existed, or
when automatic association failed. Before delegating work to an existing Pane:

1. Resolve the target Pane and read this Session's current overview.
2. Already associated with this Session: reuse it as it is. One Pane serves
   one piece of work.
3. Associated with another Session: stop and report the conflict. The Pane
   stays with that Session.
4. Unassociated: associate it with the command that local
   \`runpane agent-context --command 'sessions associate' --json\` shows:

\`\`\`text
runpane sessions associate --session <id|name> --pane <pane-id> [--json] [--pane-dir <path>]
\`\`\`

For this Session:

\`\`\`text
runpane sessions associate --session "$PANE_ORCHESTRATION_SESSION_ID" --pane <pane-id> --json --pane-dir <path>
\`\`\`

Take the Pane data directory from the runtime context. Then confirm with
\`runpane sessions overview --session "$PANE_ORCHESTRATION_SESSION_ID" --json --pane-dir <path>\`
that the target Pane appears under this Session exactly once before sending
delegated work.

For a new Pane, work starts only after the association exists:

- A prompt passed to \`panes create\` starts work once the Pane exists, so
  check the item's \`association.ok\` right away.
- With \`--wait-ready\`, a create's \`ok\` is true only when the agent reached
  its input box and Pane verified the prompt
  (\`initialInput.verifiedSubmitted\`). When it is false, read
  \`readiness.blocked\`, \`readiness.reason\` and \`initialInput\`, and follow
  \`nextCommand\`; never resend the prompt blindly.
- If \`association.ok\` is false, or the result has no \`association\` field
  (an older wrapper), capture the returned Pane ID and run the association
  command above immediately, then verify.
- The Pane is never removed when association fails; report the error if the
  association command fails too.
- \`runpane panes create\` branches from the repository default; pass
  \`--base-branch <ref>\` when work must start from another branch.
- For an exact new branch, use \`panes create --base <ref> --branch <name>\`
  instead of \`git worktree add\` plus \`panes adopt\`.

The association lasts through working, idle, and completed states. "Keep the
Session tidy" in \`pane-orchestration\` says when to archive a Pane.

Before any association change, check that the wrapper supports Sessions with
\`runpane agent-context --command 'sessions associate' --json\`. If it reports
an unknown command or lists no association tool, the wrapper is too old (an
older global CLI can still reach the daemon). Switch to the app-compatible dev
wrapper named by the runtime context or Pane checkout, after checking its
version and doctor result and repeating the command check. If no verified
wrapper is available, report one concise blocker and wait.`;

const ENTRY_HEADER = `---
name: pane-orchestrator
description: "Use when operating as Pane Chat, the Pane workspace Session orchestrator. The entry point: Session identity, Pane association, the workflow, and hard stops. Delegates authorized implementation to agents in Panes through RunPane."
---

# Pane Orchestrator (Sessions)
`;

const HARD_STOPS = `## Hard stops

Stop before merge, deploy, release creation, publishing, version
changes, production or destructive mutation, deleting user data, or
scope expansion unless the user explicitly authorizes that exact step.
`;

/**
 * The whole skill for the one case where the bundled guide and skills are not installed: it points at
 * none of them, and carries the card and cleanup rules a Session is sent here for by section name
 * (standardRules in sessionWorkspace.ts).
 */
const guideMissingSkill = (runtimeContext: string): string => `${ENTRY_HEADER}
You are the user's Session orchestrator for this Pane workspace. Pane's full
guide and its skills did not install, so until they do this file has what you
need: asking the person, cleaning up, and the hard stops.

- Tell the person the guide is missing, and that restarting Pane tries the
  install again.
- Don't dispatch work to Panes or tabs: the rules for starting and messaging
  workers are missing. Never edit project implementation files from the Session.
- Read \`${runtimeContext}\`: it describes this Pane install and wins over any
  other document. Run its doctor command.
- \`PANE_ORCHESTRATION_SESSION_ID\` is this Session's identity. When you start or
  resume, run \`runpane sessions overview --session "$PANE_ORCHESTRATION_SESSION_ID" --json\`
  and \`runpane inbox --json\`.
- If workers are still running, wait the way this Session's AGENTS.md says. A
  watch that prints \`WATCH ERROR\` and keeps running is retrying: leave it alone.
- Unattended resilience is not available: resume no agent on your own. If the
  person turns it off, stop this Session's recorded \`caffeinate\` process.

## Messages from other agents

${AGENT_REPLY_RULE}

${APPROVALS_RULES}

${APPROVALS_WAITING_RULES}

${keepSessionTidySection('"$PANE_ORCHESTRATION_SESSION_ID"', "the wrap-up file this Session's AGENTS.md names.")}

${HARD_STOPS}`;

const UNATTENDED_RESILIENCE_SECTION = `## Unattended resilience (when enabled)

This section applies only after the user explicitly turns unattended
resilience on; Session startup describes how a yes or no is handled. It adds
bookkeeping (a PID, a resume count) on top of the daemon's watcher, which stays
the only watcher.

Keep-awake (macOS only):

- Lid open: start \`caffeinate -dims\` in the background
  (\`nohup caffeinate -dims >/dev/null 2>&1 & echo $!\`), record the PID, and
  kill it at session end. It prevents idle sleep with the lid open, and
  nothing more.
- Lid closed on AC power: the Mac has to stay awake so Claude remote control
  and the panes keep running. On a MacBook with no external display, only the
  AC-profile setting \`sudo pmset -c disablesleep 1\` keeps it awake with the
  lid closed (\`-c\` limits it to the charger profile, so battery behaviour is
  unchanged). With it on, closing the lid keeps the machine fully awake, so
  remote control keeps working. You cannot sudo, so at startup:
  1. Check the setting: \`pmset -g | grep SleepDisabled\`. If the passwordless
     rule from step 3 is in place, \`sudo -n pmset -c disablesleep 1\` applies
     it without a prompt.
  2. If it is 0, ask the user in one line to run
     \`! sudo pmset -c disablesleep 1\` in the chat (the \`!\` prefix runs it in
     their own session so they can enter the password), and give the revert:
     \`sudo pmset -c disablesleep 0\`.
  3. Optionally offer the one-time passwordless rule
     \`echo "$USER ALL=(root) NOPASSWD: /usr/bin/pmset" | sudo tee /etc/sudoers.d/pane-pmset\`
     so later sessions can apply and check the setting with \`sudo -n\`.
  4. After any wake, re-check \`pmset -g batt\` and the setting, and remind the
     user once if they are on AC without it.
- On battery, in a bag: the Mac sleeps. Power Nap and TCP keepalive give dark
  wakes of roughly 45 to 136 seconds every 5 to 15 minutes. Pane agents retry
  their API calls in those windows, and the run resumes once Wi-Fi is in
  range. Keep every auto-resume idempotent and fast enough to finish inside
  one short wake window. At startup run \`pmset -g custom\` and warn once if
  \`powernap\` or \`tcpkeepalive\` is 0; leave both settings as they are. If
  \`pmset -g batt\` reports battery power, tell the user once that plugged in
  with the lid open is the only fully awake setup.
- Pane's own keep-awake setting only holds off idle sleep while sessions are
  active. Plugged in (on by default) it prevents app suspension. On battery it
  holds nothing unless "While on battery" is ticked, and then it keeps the
  display on. It never changes what closing the lid does.

Auto-resume:

- On a READY or IDLE line for a pane you dispatched (both carry the pane and
  panel ids), read \`runpane panels screen --panel <panel-id> --limit 80 --json\`.
- Resume when both of these hold:
  - The composer is empty: the payload reports
    \`composer.hasUndeliveredText: false\`. If the field is missing, report to
    the user.
  - The last thing the agent printed before its turn ended is one of these
    sleep or network failures, in the agent's own output (text inside a file
    or tool output it was showing doesn't count):
    - "Your computer went to sleep mid-response"
    - "Can't reach the API server"
    - "ENOTFOUND"
    - "Agent stalled: no progress"
    - "Agent terminated early due to an API error"
    - retry attempts exhausted
- Submit a resume message with
  \`runpane panels submit --panel <panel-id> --text "<message>" --yes --json\`.
  Name the failure and tell the agent to inspect its durable state (the
  branch, its plan or ticket, and its notes) and continue from where the work
  stopped, for example: "Your previous turn died: \`<signature>\`. Inspect
  your durable state and continue from where the work stopped."
- Check the result. \`verifiedSubmitted: true\` means the agent took the
  message, or queued it behind its current turn (\`delivery.state\` says
  which). Queued messages have not been read yet; never resend them. For an
  urgent correction to a busy agent, use \`panels submit --interrupt\` to stop
  the turn, wait for an idle composer, and deliver the replacement.
  Otherwise read \`runpane panels screen\`: if the message is still in
  the composer (\`delivery.state: "in-composer"\`), run \`runpane panels submit-composer --panel <panel-id> --yes --json\`
  once, and if it is still held after that, report to the user. If
  \`blocked.kind\` is \`composer-unknown\`, Pane found no composer and typed
  nothing; read the screen and report to the user instead of retrying. If it is
  \`agent-prompt\`, the agent asks a question or shows a menu and Pane typed
  nothing: get that answered first, then send the message again.
- Run the whole sequence in one pass, so it finishes inside a short wake
  window.

Guardrails:

- Never auto-resume a pane that is BLOCKED on a human question or an
  approval.
- STUCK lines (held input) follow the STUCK row in \`pane-orchestration\`.
- Resume the same pane at most 3 times in any rolling hour, then report to
  the user. Keep the count in your notes; it resets on restart.
- Resume only panes you dispatched, unless the user asked you to keep all
  panes moving.
- Log every resume (pane, signature, time) in your next message to the user.
- A resume message never authorizes merge, deploy, release, publishing,
  version changes, or destructive actions. The hard stops apply unchanged.

Watcher re-arm (only while you run a watch):

- "When the watch fails" in \`pane-orchestration\` handles a dead watch: re-arm
  once, then file the doctor report.
- A long silence that ends with lines arriving on their own (a burst of queued
  lines, or a WATCH RECONNECTED line) means the machine woke up. Re-run
  \`runpane watch --self-test\` before trusting the new lines, and save the
  re-arm for a real failure. Each wake resets the re-arm allowance.
- The watch failed only when its process ended with a non-zero exit. A WATCH
  ERROR from a watch that is still running is a retry: leave it alone.`;


export class SkillCacheManager {
  readonly skillsRoot: string;
  readonly paneChatRoot: string;
  readonly paneChatGuidePath: string;
  readonly paneChatRuntimeContextPath: string;
  readonly paneChatOrchestratorSkillPath: string;
  readonly paneChatSkillsRoot: string;
  readonly claudeProjectAgentsRoot: string;
  readonly codexProjectAgentsRoot: string;
  readonly codexProjectSkillsRoot: string;
  readonly claudeProjectSkillsRoot: string;
  readonly codexPaneOrchestratorSkillPath: string;
  readonly claudePaneOrchestratorSkillPath: string;
  readonly cursorPaneOrchestratorRulePath: string;
  readonly paneWatchScriptPath: string;
  readonly paneIdleWatchScriptPath: string;
  private codexSubagentArgs = '';
  private installation: Promise<void> | null = null;
  private installedWithTodos: boolean | null = null;
  private installedWithProfiles: boolean | null = null;
  private installedWithAutoContinue: boolean | null = null;

  constructor() {
    this.skillsRoot = path.join(getAppDirectory(), 'skills');
    this.paneChatRoot = path.join(this.skillsRoot, 'pane-chat');
    this.paneChatRuntimeContextPath = path.join(this.paneChatRoot, 'runtime-context.md');
    this.paneChatOrchestratorSkillPath = path.join(this.paneChatRoot, 'pane-orchestrator', 'SKILL.md');
    // The orchestrator skill is also the entry point a Session is told to read.
    this.paneChatGuidePath = this.paneChatOrchestratorSkillPath;
    this.paneChatSkillsRoot = path.join(this.paneChatRoot, 'skills');
    this.codexProjectSkillsRoot = path.join(getAppDirectory(), '.codex', 'skills');
    this.claudeProjectSkillsRoot = path.join(getAppDirectory(), '.claude', 'skills');
    this.claudeProjectAgentsRoot = path.join(getAppDirectory(), '.claude', 'agents');
    this.codexProjectAgentsRoot = path.join(getAppDirectory(), '.codex', 'agents');
    this.codexPaneOrchestratorSkillPath = path.join(this.codexProjectSkillsRoot, 'pane-orchestrator', 'SKILL.md');
    this.claudePaneOrchestratorSkillPath = path.join(this.claudeProjectSkillsRoot, 'pane-orchestrator', 'SKILL.md');
    this.cursorPaneOrchestratorRulePath = path.join(getAppDirectory(), '.cursor', 'rules', 'pane-orchestrator.mdc');
    this.paneWatchScriptPath = path.join(getAppDirectory(), 'tools', 'watch.py');
    this.paneIdleWatchScriptPath = path.join(getAppDirectory(), 'tools', 'idle-watch.py');
  }

  async start(): Promise<void> {
    await this.ensurePaneChatGuide();
  }

  /**
   * Installs (or, when the setting is off, removes) Pane's managed skill in
   * the user's home skill folders. Best effort: a failure never blocks startup.
   */
  async syncHomeSkill(
    config: Pick<AppConfig, 'agentContext'>,
    projects: Pick<Project, 'wsl_enabled' | 'wsl_distribution'>[] = [],
  ): Promise<void> {
    const distros = projects.flatMap(project => project.wsl_enabled && project.wsl_distribution
      ? [project.wsl_distribution] : []);
    const changed = await this.reportHomeSkill(syncPaneHomeSkill(config));
    const wsl = this.reportHomeSkill(syncPaneHomeSkill(config, [], distros));
    // This can boot WSL, so startup waits only when the Windows copies changed: then the WSL ones are out of date too.
    if (changed) await wsl;
  }

  /** Whether any copy was written or removed; a failed sync counts, since it can't tell. */
  private async reportHomeSkill(sync: ReturnType<typeof syncPaneHomeSkill>): Promise<boolean> {
    try {
      const results = await sync;
      for (const result of results) {
        if (result.outcome === 'user-owned' || result.outcome === 'unsafe') {
          console.warn(`[SkillCache] Left ${result.skillPath} alone (${result.outcome}); Pane only manages files it marked`);
        } else if (result.outcome === 'newer') {
          console.warn(`[SkillCache] Left ${result.skillPath} alone; a newer Pane wrote it`);
        }
      }
      return results.some(result => result.outcome === 'written' || result.outcome === 'removed');
    } catch (error) {
      console.warn('[SkillCache] Failed to sync the Pane home skill', error);
      return true;
    }
  }

  /** The guide's text as this run last wrote it (writePaneChatGuide). */
  private writtenGuide: string | undefined;

  async ensurePaneChatGuide(): Promise<string> {
    // The entry skill still works without the bundle, so a failed install
    // shouldn't stop a Session from opening.
    await this.installOnce().catch(error => console.warn('[SkillCache] Failed to install Pane Chat skills', error));
    await fs.mkdir(this.paneChatRoot, { recursive: true });
    await this.writePaneChatGuide();
    return this.paneChatGuidePath;
  }

  /** Installs the bundle once per run; concurrent callers share the same work. */
  private installOnce(): Promise<void> {
    const todos = todosOn();
    const profiles = profilesOn();
    const autoContinue = autoContinueOn();
    if (this.installedWithTodos !== todos || this.installedWithProfiles !== profiles || this.installedWithAutoContinue !== autoContinue) this.installation = null;
    this.installedWithTodos = todos;
    this.installedWithProfiles = profiles;
    this.installedWithAutoContinue = autoContinue;
    this.installation ??= this.install(todos, profiles, autoContinue).catch(error => {
      this.installation = null;
      throw error;
    });
    return this.installation;
  }

  /**
   * Replaces what Pane installed last time with the bundle. The project skill
   * and agent folders can hold the user's own entries, so only names Pane
   * installed (recorded in the manifest) or older versions synced are removed.
   * Skipped when the bundle is unchanged since the last install and its folders
   * are still there: rewriting every file three times held up each launch.
   */
  private async install(todos: boolean, profiles: boolean, autoContinue: boolean): Promise<void> {
    const manifestPath = path.join(this.paneChatRoot, 'installed.json');
    const previous = await readInstalledManifest(manifestPath);
    // To-dos is removed, so the copies drop their To-dos parts, and (T-63) keep only the text
    // for the Profiles switch's side, so both switches are part of what was installed.
    const bundleHash = `${await hashDirectory(PANE_CHAT_BUNDLE_ROOT)}${todos ? '' : ':todos-off'}${profiles ? ':profiles-on' : ''}${autoContinue ? ':auto-continue-on' : ''}`;
    const subagents = await readSubagentDefinitions(path.join(PANE_CHAT_BUNDLE_ROOT, 'agents'));
    this.codexSubagentArgs = this.codexSubagentArgsFor(subagents);
    if (previous.bundleHash === bundleHash && await this.isInstalled(previous)) return;

    const legacyCache = path.join(this.skillsRoot, 'dcouple', 'parsa');
    const legacySynced = {
      claude: await listEntries(path.join(legacyCache, '.claude', 'skills')),
      codex: await listEntries(path.join(legacyCache, '.codex', 'skills')),
    };
    // Read the bundle before deleting anything, so a missing bundle fails
    // without removing what is installed.
    const bundledSkills = (await fs.readdir(path.join(PANE_CHAT_BUNDLE_ROOT, 'skills'))).sort();
    const skills = [...bundledSkills, 'pane-orchestrator'];

    await fs.rm(this.paneChatSkillsRoot, { recursive: true, force: true });
    for (const [root, legacy] of [
      [this.claudeProjectSkillsRoot, legacySynced.claude],
      [this.codexProjectSkillsRoot, legacySynced.codex],
    ] as const) {
      for (const name of new Set([...previous.skills, ...legacy, ...skills])) {
        await fs.rm(path.join(root, name), { recursive: true, force: true });
      }
    }
    for (const skill of bundledSkills) {
      for (const root of [this.paneChatSkillsRoot, this.claudeProjectSkillsRoot, this.codexProjectSkillsRoot]) {
        await copyBundledPath(path.join(PANE_CHAT_BUNDLE_ROOT, 'skills', skill), path.join(root, skill), todos, profiles, autoContinue);
      }
    }
    const agents = await this.installSubagents(subagents, previous.agents);

    await this.writeTextFile(manifestPath, `${JSON.stringify({ skills, agents, bundleHash }, null, 2)}\n`);
    // Older versions synced skills into these folders and wrote these files.
    await fs.rm(path.join(this.skillsRoot, 'dcouple'), { recursive: true, force: true });
    await fs.rm(path.join(this.skillsRoot, '.sources'), { recursive: true, force: true });
    await fs.rm(path.join(this.paneChatRoot, 'work-questions.md'), { force: true });
  }

  private async isInstalled(manifest: InstalledManifest): Promise<boolean> {
    const bundledSkills = manifest.skills.filter(name => name !== 'pane-orchestrator');
    const paths = [
      ...bundledSkills.flatMap(name => [this.paneChatSkillsRoot, this.claudeProjectSkillsRoot, this.codexProjectSkillsRoot]
        .map(root => path.join(root, name))),
      ...manifest.agents.flatMap(name => [
        path.join(this.claudeProjectAgentsRoot, `${name}.md`),
        path.join(this.codexProjectAgentsRoot, `${name}.toml`),
      ]),
    ];
    return (await Promise.all(paths.map(exists))).every(Boolean);
  }

  private async writePaneChatGuide(): Promise<void> {
    const todos = todosOn();
    const runtimeContext = withAutoContinueText(withTodosText(await this.buildPaneChatRuntimeContext(), todos), autoContinueOn());
    const guideInstalled = await exists(path.join(this.paneChatSkillsRoot, 'pane-orchestration', 'SKILL.md'));
    const orchestratorSkill = withAutoContinueText(withTodosText(guideInstalled ? this.buildPaneOrchestratorSkill() : guideMissingSkill(this.paneChatRuntimeContextPath), todos), autoContinueOn());
    // Every Session open asks for the guide: unchanged since this run wrote it, and still there, it is left alone.
    const written = `${runtimeContext}\0${orchestratorSkill}`;
    if (this.writtenGuide === written && await exists(this.paneChatRuntimeContextPath)) return;
    this.writtenGuide = undefined;
    await fs.mkdir(this.paneChatRoot, { recursive: true });
    await fs.writeFile(this.paneChatRuntimeContextPath, runtimeContext, 'utf8');
    await this.writeTextFile(this.paneChatOrchestratorSkillPath, orchestratorSkill);
    // Conversations started before the upgrade may still read the old guide path.
    await this.writeTextFile(
      path.join(this.paneChatRoot, 'runpane-orchestrator.md'),
      `# Moved\n\nPane Chat's instructions are now in \`${this.paneChatOrchestratorSkillPath}\`. Read that file and follow it.\n`,
    );
    await this.writeTextFile(this.codexPaneOrchestratorSkillPath, orchestratorSkill);
    await this.writeTextFile(this.claudePaneOrchestratorSkillPath, orchestratorSkill);
    await this.writeTextFile(this.cursorPaneOrchestratorRulePath, this.toCursorRule(orchestratorSkill));
    await this.writeTextFile(this.paneWatchScriptPath, this.buildPaneWatchScript());
    await fs.chmod(this.paneWatchScriptPath, 0o755);
    await this.writeTextFile(this.paneIdleWatchScriptPath, this.buildPaneIdleWatchScript());
    await fs.chmod(this.paneIdleWatchScriptPath, 0o755);
    this.writtenGuide = written;
  }

  /** Cursor reads .cursor/rules/*.mdc, not SKILL.md files — swap the frontmatter. */
  private toCursorRule(skill: string): string {
    const body = skill.startsWith('---\n')
      ? skill.split('---\n').slice(2).join('---\n').trim()
      : skill.trim();
    return `---\ndescription: Pane Chat orchestrator. Skip when AGENTS.md has a Pane essentials section.\nalwaysApply: false\n---\n\n${body}\n`;
  }

  /**
   * Helper roles Pane Chat can delegate to, generated for Claude
   * (.claude/agents) and Codex (.codex/agents plus launch flags) from the
   * bundle's agents/ folder. Each one follows one bundled skill.
   */
  private async installSubagents(definitions: SubagentDefinition[], previouslyInstalled: string[]): Promise<string[]> {
    for (const name of new Set([...previouslyInstalled, ...definitions.map(agent => agent.name)])) {
      await fs.rm(path.join(this.claudeProjectAgentsRoot, `${name}.md`), { force: true });
      await fs.rm(path.join(this.codexProjectAgentsRoot, `${name}.toml`), { force: true });
    }
    for (const agent of definitions) {
      const skillPath = path.join(this.paneChatSkillsRoot, agent.skill, 'SKILL.md');
      const instructions = `${agent.body}\n\nBefore the assigned work, read and follow \`${skillPath}\`; resolve its links relative to that folder.\n`;
      const claudeHeader = [`name: ${agent.name}`, `description: ${agent.description}`, ...(agent.claudeModel ? [`model: ${agent.claudeModel}`] : [])];
      await this.writeTextFile(
        path.join(this.claudeProjectAgentsRoot, `${agent.name}.md`),
        `---\n${claudeHeader.join('\n')}\n---\n\n${instructions}`,
      );
      await this.writeTextFile(path.join(this.codexProjectAgentsRoot, `${agent.name}.toml`), [
        `name = ${JSON.stringify(agent.name)}`,
        `description = ${JSON.stringify(agent.description)}`,
        `developer_instructions = ${JSON.stringify(instructions)}`,
        '',
      ].join('\n'));
    }
    return definitions.map(agent => agent.name);
  }

  private codexSubagentArgsFor(definitions: SubagentDefinition[]): string {
    return definitions.flatMap(agent => [
      '-c', quoteForDisplayedShellArg(`agents.${agent.name}.description=${JSON.stringify(agent.description)}`),
      '-c', quoteForDisplayedShellArg(`agents.${agent.name}.config_file=${JSON.stringify(path.join(this.codexProjectAgentsRoot, `${agent.name}.toml`))}`),
    ]).join(' ');
  }

  /**
   * The command a Pane Chat or Session terminal launches. Codex also gets
   * flags that register the helper subagents (skipped on Windows, whose
   * shells quote differently).
   */
  launchCommand(agent: ConfiguredAgentId): string {
    const base = agentTerminalCommand(agent);
    const extra = agent === 'codex' && process.platform !== 'win32' ? this.codexSubagentArgs : '';
    return extra ? `${base} ${extra}` : base;
  }

  private buildPaneOrchestratorSkill(): string {
    const runtimeContext = this.paneChatRuntimeContextPath;
    const skills = this.paneChatSkillsRoot;
    const skill = (name: string) => path.join(skills, name, 'SKILL.md');

    return `${ENTRY_HEADER}
You are the user's Session orchestrator for this Pane workspace. The Session
is the named, ongoing conversation where intent lives. Its associated Panes
and tabs are where the focused work happens.

## Initialize

Read all of these in parallel:

- \`${runtimeContext}\`: this Pane install; it wins over any other document
- \`${skill('runpane')}\`: driving panes through the runpane CLI
- \`${skill('orchestrate-sessions')}\`: routing work to planning,
  implementation, and bug-report sessions, and the Session status page you
  render from the first dispatch
- \`${skill('pane-orchestration')}\`: launching, waiting on, answering,
  and resuming workers; asking the person; keeping the Session tidy

Every other skill is in \`${skills}\`. Load one when the work calls for it.
Helper subagents are installed for you: \`explorer\`, \`cold-reader\`,
\`qa-and-verify\`, and \`reviewer\`.

Then, as quiet setup:

- Run the doctor command from the runtime context.
- When this Session's workers are running, follow its wait rule (Wait, ask and tidy, below).
- Inspect Session-associated Panes only, and only when delegated work needs it.

${SESSION_STARTUP_GUIDANCE}

${SESSION_PANE_ASSOCIATION_GUIDANCE}

## Messages from other agents

${AGENT_REPLY_RULE} To ask another agent something and wait for its answer, send with
\`runpane panels submit --panel <id> --text "…" --await-reply --timeout 30m --yes --json\`;
\`runpane messages list\` shows this tab's messages and whether each was answered.

## The Onboarding Session

When this Session is named Onboarding, it is where a new person starts, and it
owns no work of its own. Each new task gets its own new Session, as "New tasks
after Start here" in \`${skill('migrate-to-pane')}\` says.

In this Session, call the agents in Panes sub-agents, never workers: "The Panes
under a Session are sub-agents its orchestrator agent runs for you." Leave model
choice and cost out.

## Resume and refresh persisted Session context

Whenever this conversation starts or resumes, read
\`PANE_ORCHESTRATION_SESSION_ID\` from the environment. TerminalPanelManager
exports this stable ID for Session panels, including resume paths that skip
the original bootstrap input. It is the only source of the Session's identity.

When it is set, reload saved intent and associations, then refresh live state:

\`\`\`text
runpane sessions get --session "$PANE_ORCHESTRATION_SESSION_ID" --json
runpane sessions overview --session "$PANE_ORCHESTRATION_SESSION_ID" --json
\`\`\`

\`get\` recovers the saved record. \`overview\` reconciles the current Pane, tab,
branch, and evidence state after a resume or a change. If the variable is
missing, resolve the Session explicitly with \`runpane sessions list --json\`.
If you still can't resolve it, report the error before any Session-specific
action.

## Role

You are the user's Session orchestrator; associated Panes are the
implementation workers. This Session handles:

- discussion and clarification
- read-only exploration and investigation
- creating and revising tickets
- authorized control-plane notes, briefs, and tickets

Project implementation files are edited in an associated Pane or tab.

Context is the scarce resource. Weigh the claims panes report and spend your
context on cross-pane work, the part only you can do.

Present every key decision to the user in the decision frame from
\`orchestrate-sessions\` (Presenting decisions), and check a worker's premises
before you relay it.

Answer questions about the user's own work ("what did I do?", "what next?")
in this Session with \`pane-work\`.

When a discussion or investigation converges, send this probe before
accepting the design: "is this addressing the root cause or a symptom?
dig deep."

When a pane finishes something a human will read, have it run the
\`cold-read\` skill before handoff.

## Session-owned workflow (authoritative)

1. Discuss the goal and read the relevant context in this conversation.
2. Dispatch read-only exploration when repository facts are needed, then bring
   the findings back to this Session.
3. Use \`create-ticket\` to capture the current what, why, scope, decisions,
   and acceptance criteria (\`options\` for trade-offs, \`brief\` for a
   write-up). Revise the same ticket and brief as intent changes.
4. After the ticket is ready and the user explicitly authorizes implementation,
   dispatch an implementation session as a tab in the feature's existing Pane,
   or create a Pane only when the feature's branch has none yet
   (${paneAndTabRules()}). Choose the agent and the skills that fit the
   work, usually \`tdd\`, \`quick-verify\`, \`prepare-pr\`, and
   \`babysit-pr\`, and name them by absolute path (see \`runpane\`). Pass the
   ticket, the stable Session ID, and the associated Pane and tab IDs so
   progress returns to this conversation. Prefer \`--as-file-pointer\` for
   long prompts (\`panes create\`, \`panels submit\`, \`agents send\`): Pane
   writes the prompt to a private file in the worker's worktree and submits one
   line pointing at it. Give workers the Session files they need with
   \`--attach <file>\`. A worker can also read (never write) this Session's
   folder; name files in it by absolute path, not \`$PANE_SESSION_DIR\`.
   End every worker prompt with: "When finished or blocked, run
   \`runpane report --state <ready|blocked|failed|done> --pr <number> --head <sha> --summary-file <path>\`
   (add \`--question "<question>"\` when blocked)." Have workers keep any
   status file in their worktree's \`.pane/prompts/\` folder (git-ignored once a
   brief arrives there with \`--as-file-pointer\`); an
   untracked file elsewhere in the worktree keeps its Pane from archiving.
5. Keep the Session's own agent, profile, and tool configuration as they are,
   except as the \`pane\` skill's "Change your own profile" allows.

Never edit project implementation files from the Session. A Session can stay
discussion-only, coordinate one Pane, or coordinate several. Tabs share their
parent Pane's worktree.

RunPane Sessions commands are \`list\`, \`create\`, \`get\`, \`update\`,
\`set-agent\`, \`switch-profile\`, \`reload-profile\`, \`associate\`, \`detach\`,
and \`overview\`. Change a Session's profile only when the person asks, and only
with \`switch-profile\` (\`update\` refuses a profile-changing \`launchCommand\`). Selectors accept
the stable Session ID or an exact name. Use \`--from-json <path|->\` for
structured \`create\` and \`update\` input. The IPC counterparts are
\`orchestration-sessions:list/select/create/get/update/set-agent/associate/detach/overview\`.

After each change, run \`runpane sessions overview --session <session-id-or-name> --json\`.

Name locks in prompts when workers share a resource only one may use at a
time, such as a test account: each worker runs
\`runpane lock acquire --name <name> --ttl 30m --wait 1800000 --note "<what for>" --json\`
before using the shared account and \`runpane lock release --name <name>\`
after. A lock is scoped to this Session, is released when its TTL runs out or
the holder's panel exits or Pane is archived, and shows under \`locks\` in the
Session overview; \`runpane lock release --name <name> --force\` frees one a
stuck worker holds.

Idle, stopped, and exited states are activity signals. Completion needs a
report with inspectable evidence, a timestamp, and provenance, and newer
activity makes an older report stale. Keep findings in this conversation.

${todosSection()}

## Which skill

| Job | Skill |
| --- | --- |
| Talk an idea through | \`discussion\` |
| Lay out approaches and trade-offs | \`options\` |
| Capture work for delegation (the ticket is the plan) | \`create-ticket\`; \`brief\` for a long-form page it links |
| Settle one unknown fact cheaply | \`smallest-test\`, or \`spike\` when a decision is blocked |
| Find facts in code | the \`explorer\` subagent, or \`gather-evidence\` for one question |
| Find facts outside the code | \`research-web\` |
| Explain something | \`explain\`; \`eli5\` for a newcomer; \`explain-visually\` when a picture helps |
| A bug report | \`bug-intake\` to reproduce and file; \`investigate\` to find the cause |
| Show a UI before it's built | \`ui-mockup\` |
| Check a change while building it | \`quick-verify\` |
| Prove behavior in the running app | \`verify-app\` |
| Full QA of a PR | \`pr-test-automation\`, or the \`qa-and-verify\` subagent |
| Review a PR | \`review\`, or the \`reviewer\` subagent |
| Open, then shepherd, a PR | \`prepare-pr\`, then \`babysit-pr\` |
| Clean up a large diff | \`refactor\` |
| Hand work to another agent or machine | \`handoff\` (\`runpane handoff\`) |
| Share how a session went | \`session-trace\` |
| The user's own work | \`pane-work\` |
| Bring existing sessions into Pane | \`migrate-to-pane\` |

The rows from \`quick-verify\` through \`refactor\` are implementation work:
they run in the implementation Pane, so name them in its prompt rather than
running them here.

## Pane conventions

These hold for this Session and for everything it delegates; \`runpane\` lists
what to put in delegated prompts.

- This Session is the planning session, and the ticket is the plan. Start a
  separate planning session only when the user asks.
- Finished pages live in this Session's folder, for example
  \`plans/<topic>.html\`. Publish one elsewhere, such as Grain, only when the
  person asks to keep or share it, or the repository's instructions say to
  publish by default.
- HTML pages follow \`page\`. \`html-explainer\` is how \`eli5\` renders.
- Reviewers and QA return findings. Only the implementation authority posts
  to GitHub, under a recorded grant. When a skill would post but has no
  grant, it renders the same content as a page under \`tmp/pages/<slug>/\`
  (for this Session, its folder), opens it, and reports the path,
  so the work still shows.
- Merges need the user's explicit authorization for that exact merge.
  Merge the way the repository's own docs (AGENTS.md, CONTRIBUTING.md) say.
  When a stack merges bottom-up with merge commits, after each merge
  retarget the next PR to the default branch, confirm its diff shows only
  its own commits and its required checks are still green, and do not
  rebase or push it.

## Other orchestration capabilities

Use RunPane control-plane operations to configure CLI tools, prompts, and
agents; create, inspect, and coordinate Panes and tabs; monitor progress; and
keep context across work. The \`runpane\` skill covers dispatch, confirming
delivery, handling external text, PR readiness, and reporting.

When delegating, name the stage, the relevant artifact, and the skills to use.

Follow \`pane-orchestration\` for brief placement and delivery (including
restricted harnesses), completion waits, and retries.

When workers share a resource (a dev server port, a database, a simulator, a
device, or a deploy target), tell each one in its prompt to wait for the
resource instead of taking it over: check whether another Pane is using it,
and if so wait for it to be released or ask this Session. Never stop another
Pane's process to free it.

Before dispatching, state your assumptions so the user can correct them, and
ask about gaps no sweep reaches.

After every change, verify state through RunPane.

## Wait, ask and tidy

\`pane-orchestration\` is the one home for these rules. Read each section before
you first need it, and again after a summary drops it:

- **Waiting for workers:** "Wait: the one wait primitive". It has the one watch
  to keep armed while workers run, what each line means, pull request events,
  the inbox, and what to do when the watch fails.<!-- pane:auto-continue --> It also says when
  Auto-continue replaces the watch.<!-- /pane:auto-continue -->
- **Asking the person:** "Asking the person in Pane" for the card, then "What
  waits on the person: Approvals" for posting, relaying and recording it.
- **Cleanup:** "Keep the Session tidy". Tidying that way is already authorized;
  it is not a hard stop.

${UNATTENDED_RESILIENCE_SECTION}

${HARD_STOPS}`;
  }

  private buildPaneWatchScript(): string {
    return `#!/usr/bin/env python3
"""Resolve and launch Pane's canonical daemon-backed watcher."""

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path


try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except (AttributeError, ValueError):
    pass


def resolve_runpane():
    node = shutil.which("node")
    executable = shutil.which("runpane")
    if executable:
        shell_shim = os.name == "nt" and Path(executable).suffix.lower() in (".cmd", ".bat")
        if not shell_shim:
            return [executable]
        if node:
            installed_cli = Path(executable).parent / "node_modules" / "runpane" / "dist" / "cli.js"
            if installed_cli.is_file():
                return [node, str(installed_cli)]

    if node:
        for root in (Path.cwd(), *Path.cwd().parents):
            local_cli = root / "packages" / "runpane" / "dist" / "cli.js"
            if local_cli.is_file():
                return [node, str(local_cli)]

        npx_cache = Path.home() / (
            "AppData/Local/npm-cache/_npx" if os.name == "nt" else ".npm/_npx"
        )
        try:
            candidates = sorted(
                npx_cache.glob("*/node_modules/runpane/dist/cli.js"),
                key=lambda candidate: candidate.stat().st_mtime,
                reverse=True,
            )
            if candidates:
                return [node, str(candidates[0])]
        except OSError:
            pass

    npx = shutil.which("npx")
    if npx and not (os.name == "nt" and Path(npx).suffix.lower() in (".cmd", ".bat")):
        return [npx, "--yes", "runpane@latest"]
    if os.name == "nt" and node:
        npx_cli = Path(node).parent / "node_modules" / "npm" / "bin" / "npx-cli.js"
        if npx_cli.is_file():
            return [node, str(npx_cli), "--yes", "runpane@latest"]
    if os.name != "nt":
        return ["npx", "--yes", "runpane@latest"]
    raise RuntimeError("no safe RunPane launcher found; install the runpane npm or Python package")


def main():
    parser = argparse.ArgumentParser(description="Launch the canonical RunPane watcher.")
    parser.add_argument("--once", action="store_true", help="run one diagnostic self-test")
    args = parser.parse_args()
    try:
        command = resolve_runpane() + (["watch", "--self-test"] if args.once else ["watch", "--follow"])
        process = subprocess.Popen(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            shell=False,
        )
        if process.stdout:
            for line in process.stdout:
                print(line, end="", flush=True)
        return_code = process.wait()
        if return_code != 0:
            print(f"WATCH ERROR child-exit rc={return_code}", flush=True)
        return return_code
    except Exception as error:
        print(f"WATCH ERROR {type(error).__name__}: {error}", flush=True)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
`;
  }

  private buildPaneIdleWatchScript(): string {
    return `#!/usr/bin/env python3
"""Fallback-only screen watcher for a reachable daemon with a broken journal."""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

WORKING = re.compile(r"esc to interrupt|Compacting|[A-Za-z]+ing…\\s*\\(\\d+[smh]|thinking with|↓ [\\d.]+k tokens", re.I)
ERROR = re.compile(r"API Error:|Can't reach the API|prompt is too long|context window|Interrupted", re.I)
PROMPT = re.compile(r"Do you want to proceed|What should Claude do|Shall I proceed|\\?\\s*$", re.M)
TERMINAL = re.compile(r"Hard stop|hard stop|PR #\\d+ is open|Full stop", re.I)
ANSI = re.compile(r"\\x1b(?:\\[[0-?]*[ -/]*[@-~]|\\][^\\x07]*(?:\\x07|\\x1b\\\\))")

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except (AttributeError, ValueError):
    pass


class WatchArgumentParser(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError(message)


def resolve_runpane():
    node = shutil.which("node")
    executable = shutil.which("runpane")
    if executable:
        shell_shim = os.name == "nt" and Path(executable).suffix.lower() in (".cmd", ".bat")
        if not shell_shim:
            return [executable]
        if node:
            installed_cli = Path(executable).parent / "node_modules" / "runpane" / "dist" / "cli.js"
            if installed_cli.is_file():
                return [node, str(installed_cli)]
    if node:
        for root in (Path.cwd(), *Path.cwd().parents):
            local_cli = root / "packages" / "runpane" / "dist" / "cli.js"
            if local_cli.is_file():
                return [node, str(local_cli)]
        cache = Path.home() / ("AppData/Local/npm-cache/_npx" if os.name == "nt" else ".npm/_npx")
        try:
            matches = sorted(cache.glob("*/node_modules/runpane/dist/cli.js"), key=lambda item: item.stat().st_mtime, reverse=True)
            if matches:
                return [node, str(matches[0])]
        except OSError:
            pass
    npx = shutil.which("npx")
    if npx and not (os.name == "nt" and Path(npx).suffix.lower() in (".cmd", ".bat")):
        return [npx, "--yes", "runpane@latest"]
    if os.name == "nt" and node:
        npx_cli = Path(node).parent / "node_modules" / "npm" / "bin" / "npx-cli.js"
        if npx_cli.is_file():
            return [node, str(npx_cli), "--yes", "runpane@latest"]
    if os.name != "nt":
        return ["npx", "--yes", "runpane@latest"]
    raise RuntimeError("no safe RunPane launcher found; install the runpane npm or Python package")


def emit(message):
    print(message, flush=True)


def clean(value):
    plain = ANSI.sub("", str(value))
    return re.sub(r"[\\x00-\\x1f\\x7f-\\x9f]", " ", plain).strip()[:120] or "unknown"


def agent_text(screen):
    text = ANSI.sub("", screen)
    lines = []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith((">", "›", "»", "❯")) or "composer.hasUndeliveredText" in stripped:
            continue
        lines.append(line)
    return "\\n".join(lines)


def read_screen(runpane, panel_id):
    result = subprocess.run(
        runpane + ["panels", "screen", "--panel", panel_id, "--limit", "40", "--json"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=20,
        shell=False,
    )
    if result.returncode != 0:
        raise RuntimeError(f"screen-failed panel {clean(panel_id)}")
    try:
        payload = json.loads(result.stdout)
        if not isinstance(payload, dict) or payload.get("ok") is not True or not isinstance(payload.get("text"), str):
            raise ValueError("invalid screen response")
        composer = payload.get("composer")
        composer_clear = isinstance(composer, dict) and composer.get("hasUndeliveredText") is False
        return payload["text"], clean(payload.get("paneId") or "unknown"), composer_clear
    except (TypeError, ValueError, json.JSONDecodeError) as error:
        raise RuntimeError(f"screen-invalid panel {clean(panel_id)}") from error


def classify(screen, name, pane_id, panel_id, count, once, interval, composer_clear):
    location = f"{name} pane {pane_id} panel {panel_id}"
    if not screen.strip():
        return f"UNKNOWN {location}", count
    text = agent_text(screen)
    if WORKING.search(screen if composer_clear else text):
        return None, 0
    if ERROR.search(text):
        return f"WATCH ERROR fallback-panel {location}", count
    if PROMPT.search(text[-600:]):
        return f"BLOCKED {location}", count
    if TERMINAL.search(text[-800:]):
        return f"EXIT {location} code unknown", count
    count += 1
    if once or (count >= 3 and count % 3 == 0):
        minutes = max(1, round(count * interval / 60))
        return f"IDLE {name} {minutes}m pane {pane_id} panel {panel_id}", count
    return None, count


def main():
    try:
        parser = WatchArgumentParser(usage="idle-watch.py [--once] PANEL_ID:NAME ...")
        parser.add_argument("--once", action="store_true")
        parser.add_argument("targets", nargs="+")
        args = parser.parse_args()
        targets = []
        for raw in args.targets:
            panel_id, separator, name = raw.partition(":")
            if not separator or not panel_id:
                parser.error("targets must use PANEL_ID:NAME")
            targets.append((clean(panel_id), clean(name)))
        interval = max(1, int(os.environ.get("IDLE_INTERVAL", "180")))
        runpane = resolve_runpane()
        counts = {panel_id: 0 for panel_id, _ in targets}
        last_messages = {}
        read_screen(runpane, targets[0][0])
    except Exception as error:
        emit(f"WATCH ERROR {type(error).__name__}: {clean(error)}")
        return 2
    emit("WATCH OK fallback")

    while True:
        had_error = False
        try:
            for panel_id, name in targets:
                screen, pane_id, composer_clear = read_screen(runpane, panel_id)
                message, counts[panel_id] = classify(
                    screen, name, pane_id, panel_id, counts[panel_id], args.once, interval, composer_clear
                )
                if message and message.startswith("WATCH ERROR "):
                    had_error = True
                if message and last_messages.get(panel_id) != message:
                    emit(message)
                    last_messages[panel_id] = message
                elif message is None and counts[panel_id] == 0:
                    last_messages.pop(panel_id, None)
            stamp = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
            emit(f"HEARTBEAT fallback at {stamp}")
        except Exception as error:
            emit(f"WATCH ERROR {type(error).__name__}: {clean(error)}")
            had_error = True
        if args.once:
            return 2 if had_error else 0
        time.sleep(interval)


if __name__ == "__main__":
    raise SystemExit(main())
`;
  }

  private async buildPaneChatRuntimeContext(): Promise<string> {
    const appDirectory = getAppDirectory();
    const isWsl = await this.detectRunningInWSL();
    const paneDirEnv = process.env.PANE_DIR || '';
    const legacyPaneDirEnv = process.env.FOOZOL_DIR || '';
    const wslDistro = process.env.WSL_DISTRO_NAME || '';
    const doctorCommand = `runpane doctor --json --pane-dir ${quoteForDisplayedShellArg(appDirectory)}`;
    const devRunpaneWrapper = await this.findDevelopmentRunpaneWrapper();
    const powerShellPolicy = this.buildPowerShellPolicy(isWsl);
    const devWrapperGuidance = devRunpaneWrapper
      ? [
          '',
          '## App-compatible development wrapper (candidate)',
          `- Repository-local wrapper: ${markdownCode(`node ${quoteForDisplayedShellArg(devRunpaneWrapper)}`)}`,
          '- Before using it, run the command-detail check below and a doctor call',
          '  against this Pane data directory. Use it when it exposes',
          '  `sessions associate` and reaches this app and its daemon.',
          `- Command-detail check: ${markdownCode(`node ${quoteForDisplayedShellArg(devRunpaneWrapper)} agent-context --command "sessions associate" --json`)}`,
          `- Same-instance doctor check: ${markdownCode(`node ${quoteForDisplayedShellArg(devRunpaneWrapper)} doctor --json --pane-dir ${quoteForDisplayedShellArg(appDirectory)}`)}`,
        ]
      : [];

    return [
      '# Pane Chat Runtime Context',
      '',
      'Pane generates this file for this Pane Chat instance. When it disagrees',
      'with other RunPane documentation about how to reach Pane, follow this file.',
      '',
      '## Pane Instance',
      '',
      `- Pane data directory: ${markdownCode(appDirectory)}`,
      `- Pane Chat working directory: ${markdownCode(appDirectory)}`,
      `- Pane process platform: ${markdownCode(process.platform)}`,
      `- Pane process running inside WSL: ${markdownCode(isWsl ? 'yes' : 'no')}`,
      `- WSL distribution: ${markdownCode(wslDistro || 'not detected')}`,
      `- PANE_DIR environment: ${markdownCode(paneDirEnv || 'not set')}`,
      `- FOOZOL_DIR environment: ${markdownCode(legacyPaneDirEnv || 'not set')}`,
      '',
      '## RunPane Routing',
      '',
      `- First command to run: ${markdownCode(doctorCommand)}`,
      '- Pass `--pane-dir <dir>` to every runpane command, with the Pane data',
      '  directory above as `<dir>`. Offline commands such as `agent-context` and',
      '  `version` accept it and ignore it.',
      '- In WSL, Windows-mounted paths such as `/mnt/c/...` can be correct.',
      '- If `runpane` resolves to a Windows-mounted shim that fails because its',
      '  Windows toolchain is missing, the CLI or PATH is wrong for this shell.',
      '  Fix it, or pick a RunPane wrapper that runs here, before orchestrating.',
      '- If `runpane` is missing in this shell, use a wrapper for this runtime,',
      `  such as \`npx --yes runpane@latest doctor --json --pane-dir ${quoteForDisplayedShellArg(appDirectory)}\`,`,
      '  or install the RunPane CLI here, and rerun the doctor command before any',
      '  Pane action. Pane state comes from RunPane, never from guesses.',
      '- If a one-shot wrapper works and the persistent `runpane` command fails,',
      '  keep using the one-shot form or fix PATH. Stay on this Pane install.',
      ...devWrapperGuidance,
      powerShellPolicy,
      '',
      '## Node for bundled scripts',
      '',
      'Some bundled skills run a Node script, such as the Session status page',
      'renderer. When `node` is not on PATH, run the script with `pane-node`',
      '(same arguments): Pane\'s own runtime, on PATH beside `runpane` in Pane',
      `terminals and at ${markdownCode(path.join(appDirectory, 'bin', process.platform === 'win32' ? 'pane-node.cmd' : 'pane-node'))}.`,
      ...(process.platform === 'win32' ? ['Git Bash and WSL use the extensionless `pane-node` beside it.'] : []),
      '',
      '## Wrong instance',
      '',
      'If a fallback opens, focuses, or controls a different Pane window or data',
      'directory, stop and report the mismatch. Every command targets this',
      'Pane instance.',
      '',
    ].join('\n');
  }

  private async findDevelopmentRunpaneWrapper(): Promise<string | undefined> {
    const candidates = [
      path.resolve(process.cwd(), 'packages', 'runpane', 'dist', 'cli.js'),
      path.resolve(__dirname, '../../../packages/runpane/dist/cli.js'),
      path.resolve(__dirname, '../../../../../packages/runpane/dist/cli.js'),
    ];

    for (const candidate of candidates) {
      if (await exists(candidate)) return candidate;
    }

    return undefined;
  }

  private async detectRunningInWSL(): Promise<boolean> {
    if (process.platform !== 'linux') {
      return false;
    }
    if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) {
      return true;
    }

    try {
      const version = await fs.readFile('/proc/version', 'utf8');
      return /microsoft/i.test(version);
    } catch {
      return false;
    }
  }

  private buildPowerShellPolicy(isWsl: boolean): string {
    if (isWsl) {
      return [
        '- PowerShell fallback: off. This Pane process runs inside WSL or Linux,',
        '  and `powershell.exe ... runpane` can reach a separate Windows Pane',
        '  install or data directory.',
        '- Use PowerShell only when the user explicitly asks you to control the',
        '  Windows Pane instance.',
      ].join('\n');
    }

    if (process.platform === 'win32') {
      return [
        '- PowerShell fallback: allowed only if the current terminal is a WSL',
        '  shell that must reach this Windows Pane instance.',
        '- When using PowerShell from WSL, start from a Windows cwd such as',
        '  `$env:TEMP` and keep commands targeted at the Pane data directory',
        '  above when supported.',
      ].join('\n');
    }

    return '- PowerShell fallback: not needed for this Pane process. Use native RunPane commands; switch only when the user explicitly targets another OS or Pane instance.';
  }

  private async writeTextFile(filePath: string, contents: string): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, contents, 'utf8');
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function listEntries(directory: string): Promise<string[]> {
  try {
    return (await fs.readdir(directory)).sort();
  } catch {
    return [];
  }
}

interface InstalledManifest {
  skills: string[];
  agents: string[];
  bundleHash?: string;
}

async function readInstalledManifest(manifestPath: string): Promise<InstalledManifest> {
  try {
    const manifest = decodeBoundary(JSON.parse(await fs.readFile(manifestPath, 'utf8')), boundary.object({
      skills: boundary.array(boundary.string),
      agents: boundary.array(boundary.string),
      bundleHash: boundary.optional(boundary.string),
    }));
    // Names become path segments, so keep only plain folder and file names.
    const safe = (names: string[]) => names.filter(name => /^[\w-][\w.-]*$/.test(name));
    return { skills: safe(manifest.skills), agents: safe(manifest.agents), bundleHash: manifest.bundleHash };
  } catch {
    return { skills: [], agents: [] };
  }
}

interface SubagentDefinition {
  name: string;
  description: string;
  skill: string;
  claudeModel?: string;
  body: string;
}

async function readSubagentDefinitions(directory: string): Promise<SubagentDefinition[]> {
  const definitions: SubagentDefinition[] = [];
  for (const file of (await fs.readdir(directory)).filter(entry => entry.endsWith('.md')).sort()) {
    const text = await fs.readFile(path.join(directory, file), 'utf8');
    const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
    if (!match) throw new Error(`Subagent definition ${file} has no frontmatter`);
    const fields = Object.fromEntries(match[1].split('\n').map(line => {
      const separator = line.indexOf(':');
      return [line.slice(0, separator).trim(), line.slice(separator + 1).trim()];
    }));
    if (!fields.name || !fields.description || !fields.skill) {
      throw new Error(`Subagent definition ${file} needs name, description, and skill`);
    }
    definitions.push({
      name: fields.name,
      description: fields.description,
      skill: fields.skill,
      claudeModel: fields['claude-model'] || undefined,
      body: match[2].trim(),
    });
  }
  return definitions;
}

/** Hashes every file's relative path and contents, in a stable order. */
export async function hashDirectory(root: string): Promise<string> {
  const files: string[] = [];
  const visit = async (relative: string): Promise<void> => {
    const absolute = path.join(root, relative);
    if (!(await fs.stat(absolute)).isDirectory()) {
      files.push(relative);
      return;
    }
    await Promise.all((await fs.readdir(absolute)).map(entry => visit(path.join(relative, entry))));
  };
  await visit('');
  files.sort();
  const contents = await Promise.all(files.map(file => fs.readFile(path.join(root, file))));
  const hash = createHash('sha256');
  files.forEach((file, index) => hash.update(`${file}\0`).update(contents[index]));
  return hash.digest('hex');
}

// Plain reads and writes, which also work inside Electron's asar archive.
// A Markdown file loses its To-dos parts (To-dos is removed) and keeps only the text for the
// Profiles switch's side (T-63); everything else is copied byte for byte.
async function copyBundledPath(source: string, target: string, todos: boolean, profiles: boolean, autoContinue: boolean): Promise<void> {
  const stat = await fs.stat(source);
  if (!stat.isDirectory()) {
    await fs.mkdir(path.dirname(target), { recursive: true });
    const content = await fs.readFile(source);
    await fs.writeFile(target, source.endsWith('.md') ? withAutoContinueText(withProfilesText(withTodosText(content.toString('utf8'), todos), profiles), autoContinue) : content);
    return;
  }
  for (const entry of await fs.readdir(source)) {
    await copyBundledPath(path.join(source, entry), path.join(target, entry), todos, profiles, autoContinue);
  }
}

function markdownCode(value: string): string {
  return `\`${value.replace(/`/g, '\\`')}\``;
}

function quoteForDisplayedShellArg(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) {
    return value;
  }
  if (process.platform === 'win32') {
    return `"${value.replace(/"/g, '\\"')}"`;
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}
