import { createHash, randomUUID } from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrchestrationSessionRecord } from '../../../shared/types/orchestrationSession';
import { readSessionWorkersFrom } from './sessionWorkersGuide';
import { sessionGroupStore } from './sessionGroups';
import { prepareSessionWorkspace, sessionWorkspacePath, isPristineSessionWorkspace, sessionGitCeiling, discardSessionScaffold, statusPageRenderer, writeSessionProfile, clearSessionProfile } from './sessionWorkspace';

describe('Session workspace instructions', () => {
  const previousPaneDir = process.env.PANE_DIR;
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-session-workspace-'));
    process.env.PANE_DIR = root;
  });

  afterEach(async () => {
    if (previousPaneDir === undefined) delete process.env.PANE_DIR;
    else process.env.PANE_DIR = previousPaneDir;
    await fs.rm(root, { recursive: true, force: true });
  });

  it('allocates distinct stable folders and keeps opaque IDs inside the managed root', async () => {
    const first = prepareSessionWorkspace('session-a');
    const second = prepareSessionWorkspace('session-b');
    const unusual = prepareSessionWorkspace('../session/a');
    expect(first).not.toBe(second);
    expect(path.dirname(unusual)).toBe(path.join(root, 'sessions'));
    expect(unusual).not.toBe(prepareSessionWorkspace('..%2Fsession%2Fa'));
    await fs.writeFile(path.join(first, 'notes.md'), 'Keep this artifact.');
    expect(prepareSessionWorkspace('session-a', 'Updated behavior.')).toBe(first);
    expect(sessionWorkspacePath('session-a')).toBe(first);
    await expect(fs.readFile(path.join(first, 'notes.md'), 'utf8')).resolves.toBe('Keep this artifact.');
  });

  it('asks the agent to name only a Session that still has its default name', async () => {
    const base: OrchestrationSessionRecord = {
      id: 'unnamed', name: 'New chat', agent: 'claude', internalSessionId: 'owner',
      panelIds: { claude: 'claude', codex: 'codex', cursor: 'cursor', opencode: 'opencode' },
      goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [],
      associations: [], activity: [], revision: 1, createdAt: '2026-11-16', updatedAt: '2026-11-16',
    };
    const agentsFor = async (record: OrchestrationSessionRecord) =>
      fs.readFile(path.join(prepareSessionWorkspace(record.id, undefined, record), 'AGENTS.md'), 'utf8');
    expect(await agentsFor({ ...base, nameIsDefault: true })).toContain('runpane sessions update --session unnamed');
    expect(await agentsFor({ ...base, id: 'named', name: 'Billing exports' })).not.toContain('runpane sessions update');
  });

  it("gives a grouped Session's agent its group's instructions, and takes them away when it leaves the group", async () => {
    const group = sessionGroupStore(root).create({ name: 'Storefront', description: 'Our online shop', instructions: 'Never edit a price by hand.' });
    const record: OrchestrationSessionRecord = {
      id: 'grouped', name: 'Price sync', agent: 'claude', internalSessionId: 'owner', groupId: group.id,
      panelIds: { claude: 'claude', codex: 'codex', cursor: 'cursor', opencode: 'opencode' },
      goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [],
      associations: [], activity: [], revision: 1, createdAt: '2026-12-16', updatedAt: '2026-12-16',
    };
    const agents = () => fs.readFile(path.join(sessionWorkspacePath(record.id), 'AGENTS.md'), 'utf8');
    prepareSessionWorkspace(record.id, undefined, record);
    expect(await agents()).toContain('## Session Group: Storefront');
    expect(await agents()).toContain('Never edit a price by hand.');
    const { groupId: _left, ...ungrouped } = record;
    prepareSessionWorkspace(record.id, undefined, ungrouped);
    expect(await agents()).not.toContain('Session Group');
  });

  describe('with Sessions: Branches and Workers', () => {
    const record: OrchestrationSessionRecord = {
      id: 'shop', name: 'Shop search', agent: 'claude', internalSessionId: 'owner',
      panelIds: { claude: 'claude', codex: 'codex', cursor: 'cursor', opencode: 'opencode' },
      goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [],
      associations: [], activity: [], revision: 1, createdAt: '2026-12-22', updatedAt: '2026-12-22',
    };
    let on = false;
    let existing = false;
    beforeEach(() => { on = false; existing = false; readSessionWorkersFrom(() => ({ sessionWorkersEnabled: on, sessionWorkersInExistingEnabled: existing })); });
    afterEach(() => readSessionWorkersFrom(() => undefined));

    /** Every file in the Session folder, by path. */
    const written = async (session: OrchestrationSessionRecord) => {
      const cwd = prepareSessionWorkspace(session.id, undefined, session);
      const files = (await fs.readdir(cwd, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile());
      return Object.fromEntries(await Promise.all(files.map(async entry => {
        const file = path.join(entry.parentPath, entry.name);
        return [path.relative(cwd, file).split(path.sep).join('/'), await fs.readFile(file, 'utf8')];
      })));
    };

    it.each(['standard', 'minimal', 'custom'] as const)('gives a %s Session that gets events the guide alone, and its exact old folder back when the setting goes off', async instructionMode => {
      const session = { ...record, instructionMode };
      const before = await written(session);
      on = true;
      expect(await written(session)).toEqual(before);

      const withEvents = { ...session, events: true as const };
      const taught = await written(withEvents);
      expect(taught['AGENTS.md']).toContain('## Pane essentials: running workers');
      expect(taught['AGENTS.md']).not.toMatch(/runpane (panes create|panels (create|screen|wait|submit)|watch --|inbox --)|pane-orchestrat/);
      expect(taught['.claude/skills/wrap-up/SKILL.md']).not.toContain('runpane');
      expect(taught['.claude/settings.json']).toContain('"pane-orchestration": "user-invocable-only"');
      expect(isPristineSessionWorkspace(withEvents)).toBe(true);

      on = false;
      expect(await written(withEvents)).toEqual(before);
    });

    it('moves a Session that was already there with the setting under it, only while the first is on, and gives its exact folder back', async () => {
      const before = await written(record);
      existing = true;
      expect(await written(record)).toEqual(before);
      on = true;
      const moved = await written(record);
      expect(await written({ ...record, events: true })).toEqual(moved);
      existing = false;
      expect(await written({ ...record, events: true })).toEqual(moved);
      expect(await written(record)).toEqual(before);
    });

    it('hides only the replaced skills from a Standard Session', async () => {
      on = true;
      const settings = (await written({ ...record, events: true }))['.claude/settings.json'];
      expect(Object.keys(JSON.parse(settings).skillOverrides)).toEqual(['orchestrate-sessions', 'pane-orchestration', 'runpane', 'pane-orchestrator']);
    });
  });

  it.each(['runtime-context.md', '.pane-runtime/runpane', '.pane-runtime/notes.txt', 'notes.txt'])('retains failed WSL scaffolds with user content in %s', async fileName => {
    const record: OrchestrationSessionRecord = {
      id: 'failed-wsl', name: 'WSL', agent: 'codex', internalSessionId: 'owner', runtime: 'wsl', wslDistribution: 'Ubuntu',
      panelIds: { claude: 'claude', codex: 'codex', cursor: 'cursor', opencode: 'opencode' },
      goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [],
      associations: [], activity: [], revision: 1, createdAt: '2026-09-21', updatedAt: '2026-09-21',
    };
    const cwd = prepareSessionWorkspace(record.id, undefined, record);
    const file = path.join(cwd, fileName);
    await fs.appendFile(file, 'Keep this user content');
    const edited = await fs.readFile(file, 'utf8');
    expect(discardSessionScaffold(record)).toBe(false);
    expect(await fs.readFile(file, 'utf8')).toBe(edited);
    await expect(fs.access(path.join(cwd, 'AGENTS.md'))).resolves.toBeUndefined();
  });

  it.each(['AGENTS.md', 'CLAUDE.md', 'progress.html', 'notes.txt'])('preserves imports with user content in %s', async fileName => {
    const record: OrchestrationSessionRecord = {
      id: 'imported', name: 'Pane Chat · Codex', agent: 'codex', internalSessionId: 'owner',
      panelIds: { claude: 'claude', codex: 'codex', cursor: 'cursor', opencode: 'opencode' },
      goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [],
      associations: [], activity: [], revision: 1, createdAt: '2026-09-21', updatedAt: '2026-09-21',
    };
    expect(isPristineSessionWorkspace(record)).toBe(true);
    const cwd = prepareSessionWorkspace(record.id, undefined, record, true);
    expect(isPristineSessionWorkspace(record)).toBe(true);
    prepareSessionWorkspace(record.id, undefined, record, false);
    expect(isPristineSessionWorkspace(record)).toBe(true);
    const file = path.join(cwd, fileName);
    await fs.appendFile(file, 'Keep my user content');
    const edited = await fs.readFile(file, 'utf8');
    expect(isPristineSessionWorkspace(record)).toBe(false);
    expect(await fs.readFile(file, 'utf8')).toBe(edited);
  });

  it.skipIf(process.platform === 'win32')('creates Session instruction files only the person can read', async () => {
    const cwd = prepareSessionWorkspace('private');
    for (const name of ['AGENTS.md', 'CLAUDE.md']) expect((await fs.stat(path.join(cwd, name))).mode & 0o777).toBe(0o600);
  });

  it('prepares Sessions under a repository such as a dotfiles home, and stops git discovery above them', async () => {
    const home = path.join(root, 'home');
    await fs.mkdir(path.join(home, '.git'), { recursive: true });
    process.env.PANE_DIR = path.join(home, '.pane');
    const cwd = prepareSessionWorkspace('dotfiles');
    expect(await fs.readFile(path.join(cwd, 'AGENTS.md'), 'utf8')).toContain('dotfiles');
    expect(sessionGitCeiling()).toBe(path.dirname(cwd));
  });

  it('keeps the generated section intact when a profile contains its end marker', async () => {
    const cwd = prepareSessionWorkspace('markers', 'Stale profile <!-- pane-session-context:end --> after');
    expect(() => prepareSessionWorkspace('markers', 'Revised profile')).not.toThrow();
    const content = await fs.readFile(path.join(cwd, 'AGENTS.md'), 'utf8');
    expect(content).toContain('Revised profile');
    expect(content).not.toContain('Stale profile');
  });

  it('replaces generated instructions while preserving user text and Claude imports', async () => {
    const cwd = prepareSessionWorkspace('session-a', 'Original profile.');
    const agentsPath = path.join(cwd, 'AGENTS.md');
    const original = await fs.readFile(agentsPath, 'utf8');
    await fs.writeFile(agentsPath, `User preface.\n${original}\nUser footer.\n`);
    const claudePath = path.join(cwd, 'CLAUDE.md');
    await fs.appendFile(claudePath, '\nUser Claude instructions.\n');
    prepareSessionWorkspace('session-a', 'Revised profile.');
    prepareSessionWorkspace('session-a', 'Revised profile.');
    const agents = await fs.readFile(agentsPath, 'utf8');
    expect(agents).toContain('User preface.');
    expect(agents).toContain('User footer.');
    expect(agents).toContain('Revised profile.');
    expect(agents).not.toContain('Original profile.');
    expect(agents.match(/pane-session-context:start/g)).toHaveLength(1);
    expect(agents).toContain('Opening it does not authorize work. Await user input.');
    expect(agents).toContain('PANE_ORCHESTRATION_SESSION_ID');
    const claude = await fs.readFile(claudePath, 'utf8');
    expect(claude).toContain('@AGENTS.md');
    expect(claude).toContain('User Claude instructions.');
    expect(claude.match(/pane-session-context:start/g)).toHaveLength(1);
  });

  it('refuses to overwrite instructions with incomplete managed markers', async () => {
    const cwd = prepareSessionWorkspace('session-a');
    const agentsPath = path.join(cwd, 'AGENTS.md');
    const broken = 'User content.\n<!-- pane-session-context:start -->\nIncomplete';
    await fs.writeFile(agentsPath, broken);
    expect(() => prepareSessionWorkspace('session-a')).toThrow("markers in it don't pair up");
    await expect(fs.readFile(agentsPath, 'utf8')).resolves.toBe(broken);
  });
  it('tells the agent to write plans as HTML, link them from the status document, and open the ones the user asked for', async () => {
    const cwd = prepareSessionWorkspace('plans');
    const agents = (await fs.readFile(path.join(cwd, 'AGENTS.md'), 'utf8')).replace(/\s+/g, ' ');
    expect(agents).toContain('self-contained HTML file');
    expect(agents).toContain('runpane panels open --file');
    expect(agents).toContain('Link it from the Session\'s status document');
    expect(agents).toContain('If the user asked for it, also open it beside the chat as soon as it is ready');
    expect(agents).not.toContain('Then show the rendered page with runpane panels open');
    expect(agents).not.toContain('progress.html');
  });

  it("names Pane's own status-page renderer by path and puts Pane's asking and waiting rules over a profile's", async () => {
    const cwd = prepareSessionWorkspace('renderer');
    const agents = (await fs.readFile(path.join(cwd, 'AGENTS.md'), 'utf8')).replace(/\s+/g, ' ');
    const renderer = statusPageRenderer();
    expect(renderer.script).toBe(path.join(root, 'skills', 'pane-chat', 'skills', 'orchestrate-sessions', 'assets', 'status-page', 'render.mjs'));
    expect(agents).toContain(`${renderer.command} <status.json> session/index.html`);
    expect(agents).toContain(`the file ${renderer.guide} lists`);
    expect(agents).not.toContain("the orchestrate-sessions skill's renderer");
    expect(agents).toContain('never AskUserQuestion');
    expect(agents).toContain('win over any profile or skill that says otherwise');
    expect(agents).toContain('send an answer: or recorded: line of your own');
  });

  it('gives the renderer as one absolute shell word for a relative, spaced or WSL data root', async () => {
    const wsl = { runtime: 'wsl' as const, wslDistribution: 'Ubuntu' };
    const tail = 'skills/pane-chat/skills/orchestrate-sessions/assets/status-page/render.mjs';
    vi.stubEnv('PANE_DIR', 'relative pane');
    try {
      const relative = statusPageRenderer();
      expect(relative.script).toBe(path.resolve('relative pane', ...tail.split('/')));
      expect(path.isAbsolute(relative.guide)).toBe(true);
      if (process.platform !== 'win32') expect(relative.command).toBe(`node '${relative.script}'`);
      vi.stubEnv('PANE_DIR', "C:\\Users\\Ada O'Neil\\Pane Data");
      expect(statusPageRenderer(wsl)).toMatchObject({
        script: `/mnt/c/Users/Ada O'Neil/Pane Data/${tail}`,
        command: `node '/mnt/c/Users/Ada O'\\''Neil/Pane Data/${tail}'`,
        guide: "/mnt/c/Users/Ada O'Neil/Pane Data/skills/pane-chat/skills/orchestrate-sessions/references/status-board.md",
      });
    } finally {
      vi.unstubAllEnvs();
    }
    // A WSL Session's generated instructions carry the WSL form.
    const record: OrchestrationSessionRecord = {
      id: 'wsl-renderer', name: 'WSL', agent: 'codex', internalSessionId: 'owner', ...wsl,
      panelIds: { claude: 'claude', codex: 'codex', cursor: 'cursor', opencode: 'opencode' },
      goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [],
      associations: [], activity: [], revision: 1, createdAt: '2026-11-24', updatedAt: '2026-11-24',
    };
    const agents = (await fs.readFile(path.join(prepareSessionWorkspace(record.id, undefined, record), 'AGENTS.md'), 'utf8')).replace(/\s+/g, ' ');
    expect(agents).toContain(`${statusPageRenderer(record).command} <status.json> session/index.html`);
  });

  it('gives the orchestrator its own Keep the Session tidy section', async () => {
    const cwd = prepareSessionWorkspace('tidy');
    const agents = (await fs.readFile(path.join(cwd, 'AGENTS.md'), 'utf8')).replace(/\s+/g, ' ');
    expect(agents).toContain('## Keep the Session tidy');
    expect(agents).toContain('Clean up as you go, without asking. In your next message, say in one line what you closed or archived.');
    expect(agents).toContain('Keep one status document for this Session at `session/index.html` in the Session folder, and update it in place.');
    expect(agents).toContain("Pane shows it in the Session's Overview, in the right sidebar, so never open it as a tab.");
    expect(agents).toContain('When the person asks for a document, page or file, open it beside the chat as soon as it is ready; don\'t only link it');
    expect(agents).toContain('runpane panels close --panel <id> --yes --json');
    expect(agents).toContain('A tab\'s age is a signal to close it; having been viewed recently is not a reason to keep it.');
    expect(agents).toContain('Never close a tab the person opened, an agent in the middle of a turn, or a tab with text the person typed and didn\'t send.');
    expect(agents).toContain('archive its Pane right after the merge, in the same turn');
    expect(agents).toContain('runpane panes archive --pane <id> --dry-run --json');
    expect(agents).toContain('Never pass `--force`.');
    expect(agents).toContain('runpane panes archive --session tidy --merged --closed --dry-run --json');
    expect(agents).toContain('Never touch Panes or tabs of another Session.');
    expect(agents).toContain(`When the person types /wrap-up or asks to wrap up, follow ${path.join(cwd, '.claude', 'skills', 'wrap-up', 'SKILL.md')}`);
    expect(agents).not.toMatch(/archiv[^.]*approv|approv[^.]*archiv/i);
  });

  it('installs /wrap-up in the Session folder for Claude Code and Codex, and keeps the scaffold pristine', async () => {
    const record: OrchestrationSessionRecord = {
      id: 'wrap', name: 'Wrap', agent: 'claude', internalSessionId: 'owner',
      panelIds: { claude: 'claude', codex: 'codex', cursor: 'cursor' },
      goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [],
      associations: [], activity: [], revision: 1, createdAt: '2026-11-04', updatedAt: '2026-11-04',
    };
    const cwd = prepareSessionWorkspace(record.id, undefined, record);
    const bundled = await fs.readFile(path.join(__dirname, 'paneChatBundle', 'skills', 'wrap-up', 'SKILL.md'), 'utf8');
    for (const folder of ['.claude', '.agents']) {
      const skill = await fs.readFile(path.join(cwd, folder, 'skills', 'wrap-up', 'SKILL.md'), 'utf8');
      expect(skill).toContain('name: wrap-up');
      expect(skill).toContain(bundled.split('---\n').slice(2).join('---\n').trim());
    }
    expect(isPristineSessionWorkspace(record)).toBe(true);
    // A user's own edit to the skill survives the next launch and marks the folder as used.
    const claudeSkill = path.join(cwd, '.claude', 'skills', 'wrap-up', 'SKILL.md');
    await fs.writeFile(claudeSkill, '---\nname: wrap-up\n---\nMine.\n');
    prepareSessionWorkspace(record.id, undefined, record);
    await expect(fs.readFile(claudeSkill, 'utf8')).resolves.toBe('---\nname: wrap-up\n---\nMine.\n');
    expect(isPristineSessionWorkspace(record)).toBe(false);
    expect(discardSessionScaffold(record)).toBe(false);
  });

  function skillSession(instructionMode: OrchestrationSessionRecord['instructionMode']): OrchestrationSessionRecord {
    return {
      id: 'skills-' + instructionMode, name: 'Skills', agent: 'codex', internalSessionId: 'owner', instructionMode,
      panelIds: { claude: 'claude', codex: 'codex', cursor: 'cursor', opencode: 'opencode' },
      goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [],
      associations: [], activity: [], revision: 1, createdAt: '2026-11-04', updatedAt: '2026-11-04',
    };
  }

  it.each(['minimal', 'custom'] as const)('gives each %s Session a stable, distinct watch name', async mode => {
    const watchName = async (id: string) => {
      const cwd = prepareSessionWorkspace(id, undefined, { ...skillSession(mode), id });
      const agents = await fs.readFile(path.join(cwd, 'AGENTS.md'), 'utf8');
      const name = /runpane watch --session \S+ --as (\S+) --until-event/.exec(agents)?.[1];
      expect(name).toMatch(/^[A-Za-z0-9._-]{1,64}$/);
      return name;
    };
    const first = `__orchestration_session_${randomUUID()}__`;
    const second = `__orchestration_session_${randomUUID()}__`;
    const name = await watchName(first);
    expect(await watchName(second)).not.toBe(name);
    expect(await watchName(first)).toBe(name);
  });

  it.each(['standard', 'minimal', 'custom'] as const)('keeps the %s skill selection local to a pristine, removable scaffold', async mode => {
    const record = skillSession(mode);
    const cwd = prepareSessionWorkspace(record.id, undefined, record);
    const settings = path.join(cwd, '.claude', 'settings.json');
    const codex = path.join(cwd, '.agents', 'skills');
    const keep = mode === 'minimal' ? ['handoff', 'pane-work', 'wrap-up'] : ['wrap-up'];
    expect((await fs.readdir(codex)).sort()).toEqual(keep);
    for (const name of keep.filter(name => name !== 'wrap-up')) {
      const directory = path.join(codex, name);
      const entry = await fs.readFile(path.join(directory, 'SKILL.md'), 'utf8');
      const link = /\]\(([^)]+)\)/.exec(entry)?.[1];
      expect(path.resolve(directory, link ?? '')).toBe(path.join(root, 'skills', 'pane-chat', 'skills', name, 'SKILL.md'));
    }
    if (mode === 'standard') {
      await expect(fs.access(settings)).rejects.toMatchObject({ code: 'ENOENT' });
    } else {
      const bundled = await fs.readdir(path.join(__dirname, 'paneChatBundle', 'skills'));
      const manual = [...bundled, 'pane-orchestrator'].filter(name => !keep.includes(name));
      expect(JSON.parse(await fs.readFile(settings, 'utf8'))).toEqual({
        skillOverrides: Object.fromEntries(manual.map(name => [name, 'user-invocable-only'])),
        paneSessionSkills: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
    }
    expect(isPristineSessionWorkspace(record)).toBe(true);
    expect(discardSessionScaffold(record)).toBe(true);
    await expect(fs.access(cwd)).rejects.toThrow();
  });

  it('retires only unmodified Minimal guides when switching Codex back to Standard', async () => {
    const record = skillSession('minimal');
    const cwd = prepareSessionWorkspace(record.id, undefined, record);
    const skills = path.join(cwd, '.agents', 'skills');
    const handoff = path.join(skills, 'handoff', 'SKILL.md');
    const settings = path.join(cwd, '.claude', 'settings.json');
    expect(await fs.readFile(handoff, 'utf8')).toContain('runpane handoff');
    await fs.appendFile(handoff, 'Personal notes.');
    prepareSessionWorkspace(record.id, undefined, record);
    prepareSessionWorkspace(record.id);
    expect((await fs.readdir(skills)).sort()).toEqual(['handoff', 'wrap-up']);
    expect(await fs.readFile(handoff, 'utf8')).toContain('Personal notes.');
    await expect(fs.access(settings)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(discardSessionScaffold({ ...record, instructionMode: 'standard' })).toBe(false);
  });

  it('refreshes its settings after a bundle change and leaves other Sessions alone', async () => {
    const record = skillSession('minimal');
    const cwd = prepareSessionWorkspace(record.id, undefined, record);
    const settings = path.join(cwd, '.claude', 'settings.json');
    const original = await fs.readFile(settings, 'utf8');
    // What an older Pane wrote: its overrides, then its mark (the SHA-256 of the text before it).
    const body = '{\n  "skillOverrides": {\n    "retired-skill": "user-invocable-only"\n  }';
    await fs.writeFile(settings, `${body},\n  "paneSessionSkills": "${createHash('sha256').update(body).digest('hex')}"\n}\n`);
    prepareSessionWorkspace(record.id, undefined, record);
    const other = skillSession('custom');
    prepareSessionWorkspace(other.id, undefined, other);
    await expect(fs.readFile(settings, 'utf8')).resolves.toBe(original);
    expect(isPristineSessionWorkspace(record)).toBe(true);
  });

  it('leaves a linked Claude settings file and its target alone', async () => {
    const record = skillSession('custom');
    const cwd = prepareSessionWorkspace(record.id);
    const target = path.join(root, 'outside.json');
    const settings = path.join(cwd, '.claude', 'settings.json');
    await fs.symlink(target, settings);
    prepareSessionWorkspace(record.id, undefined, record);
    await expect(fs.readlink(settings)).resolves.toBe(target);
    await expect(fs.access(target)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(discardSessionScaffold(record)).toBe(false);
  });

  it('preserves personal Claude settings and refuses to discard an edited scaffold', async () => {
    const record = skillSession('minimal');
    const cwd = prepareSessionWorkspace(record.id, undefined, record);
    const settings = path.join(cwd, '.claude', 'settings.json');
    const personal = '{"skillOverrides":{"runpane":"off","mine":"on"}}';
    await fs.writeFile(settings, personal);
    prepareSessionWorkspace(record.id, undefined, record);
    expect(isPristineSessionWorkspace(record)).toBe(false);
    expect(discardSessionScaffold(record)).toBe(false);
    prepareSessionWorkspace(record.id);
    await expect(fs.readFile(settings, 'utf8')).resolves.toBe(personal);
  });

  it('requires Pane delegation instead of silent fallbacks', async () => {
    const cwd = prepareSessionWorkspace('delegation');
    const agents = await fs.readFile(path.join(cwd, 'AGENTS.md'), 'utf8');
    expect(agents).toContain(`runpane doctor --json --pane-dir "${root}"`);
    expect(agents).toContain('$PANE_RUNPANE_BIN');
    expect(agents).toContain('associated with this Session automatically');
    expect(agents).toContain('runpane sessions overview --session delegation --json');
    expect(agents).toContain('Never substitute plain git worktrees');
    expect(agents).toContain(path.join(root, 'skills', 'pane-chat', 'pane-orchestrator', 'SKILL.md'));
  });

  it('keeps what waits on the person posted to Approvals without blocking the orchestrator', async () => {
    const cwd = prepareSessionWorkspace('approvals');
    const agents = await fs.readFile(path.join(cwd, 'AGENTS.md'), 'utf8');
    expect(agents).toContain('## What waits on the person (while Approvals is on)');
    expect(agents).toContain("posted to Pane's Approvals, exactly once. Workers in this Session don't post; they report blocked to you.");
    expect(agents).toContain('with runpane notify ... --json as a background command (in Claude Code, Bash with run_in_background), not the MCP notify tool or AskUserQuestion');
    expect(agents).toContain('title it with its Q-n and pass the worker\'s files and PR as --links');
    expect(agents).toContain('relay into it with runpane notify --relays <item>');
    expect(agents).toContain('The answer goes straight to the worker\'s tab');
    expect(agents).toContain('runpane inbox ack <item> --decision <D-n>');
    expect(agents).toContain('correction: Q-n → <answer> (by you)');
    expect(agents).toContain('reply: Q-n → "<their words>" (picked: <picks>) (by you)');
    expect(agents).toContain('Pane records it as the answer once its reader gets it. If it answers, act on it. If it\'s a question, find out, then run runpane notify --update');
    expect(agents).toContain('A `comment:` line (or a result with `comment: true`) is not an answer.');
    expect(agents).toContain('Act on it, then run its `--took`');
    expect(agents).toContain('runpane notify --update <id|Q-n> --asked "<their question>" --what-changed "<one line per change>"');
    expect(agents).toContain('never post a second approval for it');
    expect(agents).toContain('## Asking the person in Pane');
    expect(agents).toContain('about 80 to 100 characters on one line');
    expect(agents).toContain('Withdraw an item that went stale with runpane notify --close <id|Q-n>; stopping its background command no longer closes the card.');
    expect(agents).toContain('Approvals survive a restart and their commands ending; an item closes by itself only when its asking tab, Pane or Session is gone.');
    expect(agents).toContain("The card doesn't depend on that command staying alive");
    expect(agents).toContain('never keep it alive with nohup');
    expect(agents).not.toContain('Pane keeps no approvals');
    expect(agents).toContain('If notify returns unavailable because Approvals is off, ask in this tab as before.');
  });

  it('still brings decisions to the person, and says nothing of Autopilot (D-92, D-770)', async () => {
    const cwd = prepareSessionWorkspace('decisions-to-person');
    const agents = (await fs.readFile(path.join(cwd, 'AGENTS.md'), 'utf8')).replace(/\s+/g, ' ');
    expect(agents).not.toContain('Autopilot');
    expect(agents).toContain('Decisions (plans, merges, anything the person must choose) still go to the person as approvals, whoever asked.');
  });

  it('removes the legacy progress switch but keeps user documents', async () => {
    const cwd = sessionWorkspacePath('legacy-progress');
    await fs.mkdir(cwd, { recursive: true });
    await fs.writeFile(path.join(cwd, '.pane-progress.json'), '{"enabled":true}');
    await fs.writeFile(path.join(cwd, 'progress.html'), '<h1>Working</h1>');
    prepareSessionWorkspace('legacy-progress');
    await expect(fs.access(path.join(cwd, '.pane-progress.json'))).rejects.toThrow();
    await expect(fs.readFile(path.join(cwd, 'progress.html'), 'utf8')).resolves.toBe('<h1>Working</h1>');
  });

});

describe('A Session\'s Agent Farm profile in its folder (T-63)', () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-session-profile-'));
    vi.stubEnv('PANE_DIR', root);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('writes PROFILE.md and the same text into its own AGENTS.md section, replaced at the next start', async () => {
    const folder = prepareSessionWorkspace('profiled');
    await fs.appendFile(path.join(folder, 'AGENTS.md'), '\nMy own note.\n');
    writeSessionProfile(folder, 'greenfield/orchestrator', 'You are the orchestrator.\n\nLAUNCH CONTEXT\nheadless: false\n');
    const profile = await fs.readFile(path.join(folder, 'PROFILE.md'), 'utf8');
    expect(profile).toContain('# Agent Farm profile: greenfield/orchestrator');
    expect(profile).toContain('You are the orchestrator.\n\nLAUNCH CONTEXT\nheadless: false\n');
    const agents = await fs.readFile(path.join(folder, 'AGENTS.md'), 'utf8');
    expect(agents).toContain('# Pane Session');
    expect(agents).toContain('My own note.');
    expect(agents).toMatch(/<!-- pane-session-profile:start -->\n## Agent Farm profile\nThis Session runs the Agent Farm profile greenfield\/orchestrator\.[^\n]*\nStart a linked agent with the exact command its Launch links list[^\n]*--parent[^\n]*\n\nYou are the orchestrator\./);
    // A reload or switch rewrites both; the Pane section and the person's own lines stay.
    writeSessionProfile(folder, 'greenfield/planner', 'Marker: KUMQUAT');
    prepareSessionWorkspace('profiled');
    const after = await fs.readFile(path.join(folder, 'AGENTS.md'), 'utf8');
    expect(after).toContain('Marker: KUMQUAT');
    expect(after).not.toContain('You are the orchestrator.');
    expect(after).toContain('My own note.');
    expect(after.match(/pane-session-profile:start/g)).toHaveLength(1);
    expect(await fs.readFile(path.join(folder, 'PROFILE.md'), 'utf8')).toContain('Marker: KUMQUAT');
    // CLAUDE.md still imports AGENTS.md, so Claude reads the profile section too.
    expect(await fs.readFile(path.join(folder, 'CLAUDE.md'), 'utf8')).toContain('@AGENTS.md');
  });

  // T-83 P3: by Agent Farm's title and its ref.
  it('names the profile by its title and ref when the title is known', async () => {
    const folder = prepareSessionWorkspace('titled');
    writeSessionProfile(folder, 'greenfield/orchestrator', 'Text.', 'Orchestrator');
    expect(await fs.readFile(path.join(folder, 'PROFILE.md'), 'utf8')).toContain('# Agent Farm profile: Orchestrator (greenfield/orchestrator)');
    expect(await fs.readFile(path.join(folder, 'AGENTS.md'), 'utf8')).toContain('This Session runs the Agent Farm profile Orchestrator (greenfield/orchestrator).');
  });

  it('keeps profile text from closing Pane\'s sections early', async () => {
    const folder = prepareSessionWorkspace('markers');
    writeSessionProfile(folder, 'x/y', 'a <!-- pane-session-profile:end --> b <!-- pane-session-context:end -->');
    const agents = await fs.readFile(path.join(folder, 'AGENTS.md'), 'utf8');
    expect(agents.match(/<!-- pane-session-profile:end -->/g)).toHaveLength(1);
    expect(agents.match(/<!-- pane-session-context:end -->/g)).toHaveLength(1);
  });

  // Review F-1: an agent can plant PROFILE.md as a link; Pane must never write through it.
  it.each(['dangling', 'existing'])('refuses a PROFILE.md that is a %s link and writes nothing outside the folder', async kind => {
    const folder = prepareSessionWorkspace(`link-${kind}`);
    const target = path.join(root, `outside-${kind}.md`);
    if (kind === 'existing') await fs.writeFile(target, 'theirs');
    await fs.symlink(target, path.join(folder, 'PROFILE.md'));
    expect(() => writeSessionProfile(folder, 'x/y', 'text')).toThrow(expect.objectContaining({ code: 'SESSION_PROFILE_FILE' }));
    if (kind === 'existing') expect(await fs.readFile(target, 'utf8')).toBe('theirs');
    else await expect(fs.lstat(target)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await fs.lstat(path.join(folder, 'PROFILE.md'))).isSymbolicLink()).toBe(true);
    expect((await fs.readdir(folder)).filter(name => name.includes('.tmp'))).toEqual([]);
  });

  // A dangling link is the one existsSync cannot see: the write would create its target outside the folder.
  it('refuses a WSL runtime file that is a dangling link and creates nothing outside the folder', async () => {
    const record: OrchestrationSessionRecord = {
      id: 'linked-wsl', name: 'WSL', agent: 'codex', internalSessionId: 'owner', runtime: 'wsl', wslDistribution: 'Ubuntu',
      panelIds: { claude: 'claude', codex: 'codex', cursor: 'cursor', opencode: 'opencode' },
      goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [],
      associations: [], activity: [], revision: 1, createdAt: '2026-09-21', updatedAt: '2026-09-21',
    };
    const runtime = path.join(sessionWorkspacePath(record.id), '.pane-runtime');
    await fs.mkdir(runtime, { recursive: true });
    const target = path.join(root, 'outside-runpane');
    await fs.symlink(target, path.join(runtime, 'runpane'));
    expect(() => prepareSessionWorkspace(record.id, undefined, record)).toThrow('Session runtime file must not be a symbolic link');
    await expect(fs.lstat(target)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  // Review F-1: a PROFILE.md a person or agent wrote is theirs; Pane replaces and removes only its own.
  it('keeps a PROFILE.md Pane did not write, and still puts the profile in AGENTS.md', async () => {
    const folder = prepareSessionWorkspace('theirs');
    const file = path.join(folder, 'PROFILE.md');
    await fs.writeFile(file, '# My profile notes\n');
    writeSessionProfile(folder, 'greenfield/orchestrator', 'Marker: QUINCE');
    expect(await fs.readFile(file, 'utf8')).toBe('# My profile notes\n');
    const agents = await fs.readFile(path.join(folder, 'AGENTS.md'), 'utf8');
    expect(agents).toContain('Marker: QUINCE');
    expect(agents).toContain('PROFILE.md here is not Pane\'s');
    clearSessionProfile(folder);
    expect(await fs.readFile(file, 'utf8')).toBe('# My profile notes\n');
    expect(await fs.readFile(path.join(folder, 'AGENTS.md'), 'utf8')).not.toContain('Marker: QUINCE');
  });

  it('removes only the PROFILE.md Pane wrote, including one from before its marker', async () => {
    const folder = prepareSessionWorkspace('ours');
    const file = path.join(folder, 'PROFILE.md');
    writeSessionProfile(folder, 'x/y', 'Marker: FIG');
    clearSessionProfile(folder);
    await expect(fs.lstat(file)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(path.join(folder, 'AGENTS.md'), 'utf8')).not.toContain('Marker: FIG');
    await fs.writeFile(file, "# Agent Farm profile: x/y\n\nPane writes this file from the profile at every start of this Session's agent; edit the profile instead.\n\nold\n");
    clearSessionProfile(folder);
    await expect(fs.lstat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('writes only into a Session folder under Pane\'s sessions folder', async () => {
    const outside = await fs.mkdtemp(path.join(root, 'elsewhere-'));
    expect(() => writeSessionProfile(outside, 'x/y', 'text')).toThrow(expect.objectContaining({ code: 'SESSION_PROFILE_FOLDER' }));
    await expect(fs.access(path.join(outside, 'PROFILE.md'))).rejects.toThrow();
    const folder = prepareSessionWorkspace('linked');
    await fs.mkdir(path.join(folder, 'PROFILE.md'));
    expect(() => writeSessionProfile(folder, 'x/y', 'text')).toThrow(expect.objectContaining({ code: 'SESSION_PROFILE_FILE' }));
  });
});

