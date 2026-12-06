import { expect, test, type Locator, type Page } from '@playwright/test';
import { gotoApp } from './electronApiMock';
import { dismissStartupDialogs, installSessionsFixture, paneFixture, sessionFixture } from './orchestrationSessionsFixture';
import type { JsonObject } from '../shared/validation/boundaryDecoder';

/** The Pane a tree's tab opens in (T-83 P4). */
const TAB_PANE = 'pane-onboarding';
import { expectNoAxeViolations } from './axeTest';
import type { AgentFarmProfileEntry } from '../shared/types/agentFarmProfiles';
import type { ProfileLinkMode, ProfilePhotos, ProfilePlugin, ProfileRecovery, ProfileSubagentNode, ProfileSummary, ProfileTreeNode, ProfilesOverview } from '../shared/types/profileEditor';
import type { ProfileSyncStatus } from '../shared/types/profileSync';
import type { PluginProposal, PluginPullPreview, PluginUpstream } from '../shared/types/pluginPull';

/**
 * The Profiles tab (T-63 PR 5, design round 4 "Tree + preview"; T-83 P2, Agent Farm 0.3.0's
 * `profiles list --json`): every listed profile with pins, a profile's cover page and the agents it
 * links to in a tree (inside its parent, its own process, its own launch, a cycle back up), previews
 * (HTML, Markdown with front-matter, YAML) with Edit, Edit details, Restore, SVG photos, and changes
 * made outside Pane. PANE_PROFILES_SHOTS=<dir> also saves a screenshot of each screen, light and
 * dark, for review.
 */

const identity = (description: string, extra = '') => `---\ndescription: ${description}\nharness: claude\nmodel: claude-opus-5-5${extra}\n---\n\n`;
const file = (id: string, path: string, note?: string): ProfileTreeNode => (note ? { kind: 'file', id, path, label: path.split('/').pop() ?? path, note } : { kind: 'file', id, path, label: path.split('/').pop() ?? path });
const folder = (id: string, label: string, children: ProfileTreeNode[]): ProfileTreeNode => ({ kind: 'folder', id, label, children });
const skill = (base: string, name: string): ProfileTreeNode => folder(`${base}/skills/${name}`, name, [file(`${base}/skills/${name}/SKILL.md`, `skills/${name}/SKILL.md`)]);

interface LinkExtra { harness?: string; description?: string; variants?: string[]; command?: string; cycle?: boolean }

/** A linked agent of greenfield, as Agent Farm lists it: `greenfield/<alias>`, run by `mode`. */
function link(base: string, alias: string, label: string, mode: ProfileLinkMode, children: ProfileTreeNode[], extra: LinkExtra = {}): ProfileSubagentNode {
  const id = `${base}/sub:${alias}`;
  const harness = extra.harness ?? 'claude';
  const node: ProfileSubagentNode = {
    kind: 'subagent', id, alias, agent: `greenfield/${alias}`, label, mode, harness, model: harness === 'codex' ? 'gpt-6.1-sol' : 'claude-opus-5-5',
    identity: `agents/${alias}.md`,
    // A cycle isn't expanded again: Agent Farm lists it with no rows under it.
    children: extra.cycle ? [] : [file(`${id}/identity`, `agents/${alias}.md`, 'identity'), ...children],
  };
  if (extra.description) node.description = extra.description;
  if (extra.variants) node.variants = extra.variants;
  if (extra.command) node.command = extra.command;
  if (extra.cycle) node.cycle = true;
  return node;
}
const settings = (base: string, name: string): ProfileTreeNode => folder(`${base}/settings`, 'Settings', [file(`${base}/settings/profiles/${name}.yaml`, `profiles/${name}.yaml`)]);

function profile(plugin: string, name: string, harness: string, title: string, description: string, tree: ProfileTreeNode[], extra: Partial<ProfileSummary> = {}): ProfileSummary {
  return {
    name, ref: `${plugin}/${name}`, entry: `agents/${name}.md`, harness, model: harness === 'codex' ? 'gpt-6.1-sol' : 'claude-opus-5-5', title, description,
    tree: tree.length ? tree : [file(`${name}/identity`, `agents/${name}.md`, 'identity'), settings(name, name)], ...extra,
  };
}

function plugin(name: string, version: string, bundled: boolean, profiles: ProfileSummary[], files: string[]): ProfilePlugin {
  return { name, version, bundled, edited: false, profiles, files: [...files].sort() };
}

const BOTH = ['claude', 'codex'];
const LAUNCH = (agent: string) => `agent-farm run greenfield/${agent} --agent-only`;

/** The Orchestrator's own agent tree in greenfield 0.1.0: launch links, native links, a process link, and implementer ↔ reviewer. */
function orchestratorTree(): ProfileTreeNode[] {
  const base = 'orchestrator';
  const implementer = `${base}/sub:implementer`;
  const reviewer = `${implementer}/sub:reviewer`;
  return [
    file(`${base}/identity`, 'agents/orchestrator.md', 'identity'),
    folder(`${base}/instructions`, 'Instructions', [file(`${base}/instructions/standing-rules.md`, 'instructions/standing-rules.md')]),
    folder(`${base}/skills`, 'Skills', [skill(base, 'plan'), skill(base, 'review')]),
    folder(`${base}/subagents`, 'Subagents', [
      link(base, 'planner', 'Planner', 'launch', [folder(`${base}/sub:planner/skills`, 'Skills', [skill(`${base}/sub:planner`, 'plan')])],
        { description: 'Turn a request into a plan.', variants: BOTH, command: LAUNCH('planner') }),
      link(base, 'implementer', 'Implementer', 'launch', [
        folder(`${implementer}/subagents`, 'Subagents', [
          link(implementer, 'reviewer', 'Reviewer', 'launch', [
            folder(`${reviewer}/subagents`, 'Subagents', [link(reviewer, 'implementer', 'Implementer', 'launch', [], { cycle: true, variants: BOTH, command: LAUNCH('implementer') })]),
          ], { harness: 'codex', variants: ['codex', 'claude'], command: LAUNCH('reviewer') }),
        ]),
      ], { description: 'Build an approved plan.', variants: BOTH, command: LAUNCH('implementer') }),
      link(base, 'qa-and-fix', 'QA and fix', 'launch', [], { variants: BOTH, command: LAUNCH('qa-and-fix') }),
      link(base, 'explorer', 'Explorer', 'native', [], { description: 'Inspect the repository and return facts.' }),
      link(base, 'cold-reader', 'Cold reader', 'native', []),
      link(base, 'advisor', 'Advisor', 'process', [], { harness: 'codex', command: 'agent-farm run greenfield/advisor' }),
      link(base, 'designer', 'Designer', 'native', [folder(`${base}/sub:designer/skills`, 'Skills', [skill(`${base}/sub:designer`, 'ui-mockup')])], { description: 'Draw three UI options on the real product.' }),
    ]),
    settings(base, 'orchestrator'),
  ];
}

/** greenfield's own SVG photo for the Orchestrator, as Agent Farm resolves it. */
const ORCHESTRATOR_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#2f6f4f"/><circle cx="32" cy="26" r="11" fill="#e9f5ee"/></svg>';
const ORCHESTRATOR_PHOTO = `data:image/svg+xml;utf8,${encodeURIComponent(ORCHESTRATOR_SVG)}`;

/** A long Markdown file, for the reading column, its text size and find (build 8 feedback). */
const STANDING_RULES = [
  '# Standing rules',
  '',
  'These apply to every agent in the workstream. Chat is scratch: decisions, plans and reports live in documents, and work is handed to another agent by document path, never by paraphrase. Revise a document in place with a change-log line.',
  '',
  '## What needs asking',
  '',
  'Go ahead without asking for reading and searching, local tests, lint, type checks, builds and a local dev server. Ask first for migrations, anything that touches production, deleting data, spending money and merging a pull request.',
  '',
  '- Never merge a pull request unless the person asks for that pull request to be merged.',
  '- Never push to a default branch.',
  '- Close every browser, simulator and preview server you open once you are done.',
  '',
  '## When you are done',
  '',
  'Report what you did, what you checked, and what is left for the person. A workstream is done when its pull requests are reviewed, its checks are green, and the person has what they need to decide.',
  '',
].join('\n');

/** The Profiles tab's fixture: plugins and files, with Pull from source and Propose changes when a test adds them (T-164 Phase 5). */
interface ProfilesFixture {
  overview: ProfilesOverview;
  files: Record<string, string>;
  photos: ProfilePhotos;
  upstream?: Record<string, PluginUpstream>;
  pullPreviews?: Record<string, PluginPullPreview>;
  proposals?: Record<string, PluginProposal>;
  sourceFiles?: Record<string, Record<string, string>>;
}

function fixture(): ProfilesFixture {
  const orchestrator = profile('greenfield', 'orchestrator', 'claude', 'Orchestrator', 'Coordinate planners, implementers and reviewers for one workstream.', orchestratorTree(),
    { cover: 'covers/orchestrator.html', variants: BOTH });
  const business = profile('greenfield', 'business', 'claude', 'Business', 'Answers BloomText support tickets and escalates refunds to you.', [
    file('business/identity', 'agents/business.md', 'identity'),
    folder('business/skills', 'Skills', [skill('business', 'triage')]),
    folder('business/references', 'References', [file('business/references/tone.md', 'references/business/tone.md')]),
    settings('business', 'business'),
  ], { variants: BOTH });
  // SEO has a single agent: no variants.
  const seo = profile('greenfield', 'seo', 'claude', 'SEO', 'Draft blog posts in my voice.', []);
  const agents = ['planner', 'implementer', 'reviewer', 'qa-and-fix', 'explorer', 'cold-reader', 'advisor', 'designer'];
  const greenfield = plugin('greenfield', '0.1.0', true, [orchestrator, business, seo], [
    'plugin.yaml', 'covers/orchestrator.html', 'profiles/orchestrator.yaml', 'profiles/business.yaml', 'profiles/seo.yaml',
    'agents/orchestrator.md', 'agents/orchestrator-codex.md', 'agents/business.md', 'agents/seo.md', ...agents.map(agent => `agents/${agent}.md`),
    'instructions/standing-rules.md', 'skills/plan/SKILL.md', 'skills/review/SKILL.md', 'skills/ui-mockup/SKILL.md', 'skills/triage/SKILL.md', 'references/business/tone.md']);
  const files: Record<string, string> = {};
  for (const path of greenfield.files) files[`greenfield/${path}`] = `# ${path}\n`;
  // Each linked agent's identity, so its generated cover reads like the real one.
  for (const agent of agents) files[`greenfield/agents/${agent}.md`] = `${identity(`The ${agent} agent.`)}You are the ${agent} for one workstream. Do your part, then report back to whoever started you.\n`;
  files['greenfield/plugin.yaml'] = 'name: greenfield\nversion: 0.1.0\ncli_major: 0\n';
  for (const item of greenfield.profiles) {
    files[`greenfield/profiles/${item.name}.yaml`] = `title: ${item.title}\nagent: ${item.name}\n`;
    files[`greenfield/agents/${item.name}.md`] = `${identity(item.description ?? '')}# ${item.name}\n\n${item.description}\n`;
  }
  files['greenfield/profiles/orchestrator.yaml'] = 'title: Orchestrator\nphoto: covers/orchestrator.svg\nvariants:\n  claude: { agent: orchestrator }\n  codex: { agent: orchestrator-codex }\ndefault: claude\n';
  files['greenfield/agents/orchestrator.md'] = `${identity('Coordinate planners, implementers and reviewers for one workstream.', '\nskills: [plan, review]')}# Orchestrator\n\nYou run one workstream. Plan before building, and send every pull request to the reviewer.\n`;
  files['greenfield/agents/designer.md'] = `${identity('Draw three UI options on the real product.', '\nskills: [ui-mockup]')}# Designer\n\nCapture the real screen, then draw three options.\n`;
  files['greenfield/agents/planner.md'] = `${identity('Turn a request into a plan.', '\nskills: [plan]')}# Planner\n\nWrite the plan, then wait for the person to approve it.\n`;
  files['greenfield/covers/orchestrator.html'] = '<html><head><title>Orchestrator</title></head><body><h1>Greenfield orchestrator</h1><p>Runs one workstream from idea to merged pull request.</p><h2>How it works</h2><p>1 Plan with you · 2 Build in a Pane · 3 Review every PR · 4 Ask before merging</p><script>document.body.dataset.ran = "yes"</script></body></html>';
  files['greenfield/instructions/standing-rules.md'] = STANDING_RULES;
  files['greenfield/agents/business.md'] =`${identity('Answer BloomText support tickets.', '\nskills: [triage]\nreferences: business')}# Support\n\nAnswer new tickets in the help desk. Escalate refunds to the person through an approval.\n`;
  // Your copy of Pane's greenfield (T-164: managed by you), so its files can be edited here; the
  // Mine / Installed tests make it managed by its plugin, read-only, with `adjust`.
  greenfield.management = { managedBy: 'me', base: { version: '0.1.0' } };
  const overview: ProfilesOverview = { machine: 'studio-mac', plugins: [greenfield] };
  const photos: ProfilePhotos = { profiles: { 'greenfield/orchestrator': ORCHESTRATOR_PHOTO }, sources: { 'greenfield/orchestrator': 'plugin' }, titles: { 'greenfield/orchestrator': 'Orchestrator', 'greenfield/business': 'Business', 'greenfield/seo': 'SEO' } };
  return { overview, files, photos };
}

/** The same profiles as New Session reads them (chat-tab:profiles), titled by Agent Farm. */
const PALETTE_PROFILES: AgentFarmProfileEntry[] = [
  { ref: 'greenfield/orchestrator', plugin: 'greenfield', version: '0.1.0', harness: 'claude', hidden: false, title: 'Orchestrator' },
  { ref: 'greenfield/business', plugin: 'greenfield', version: '0.1.0', harness: 'claude', hidden: false, title: 'Business' },
  { ref: 'greenfield/seo', plugin: 'greenfield', version: '0.1.0', harness: 'claude', hidden: false, title: 'SEO' },
];

interface ProfilesOptions { theme?: string; saveError?: string; pins?: string[]; on?: boolean; sync?: ProfileSyncStatus; pane?: boolean; plannerCover?: boolean; recovered?: ProfileRecovery[]; adjust?: (data: ReturnType<typeof fixture>) => void }

async function installProfiles(page: Page, options: ProfilesOptions = {}): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  const data = fixture();
  if (options.recovered) data.overview.recovered = options.recovered;
  options.adjust?.(data);
  // With `plannerCover`, the Planner link opens the Business profile, whose own cover file it then shows.
  if (options.plannerCover) {
    const greenfield = data.overview.plugins[0];
    const business = greenfield.profiles.find(item => item.name === 'business');
    const planner = greenfield.profiles.find(item => item.name === 'orchestrator')?.tree.find(node => node.id === 'orchestrator/subagents');
    const node = planner?.kind === 'folder' ? planner.children.find(child => child.id === 'orchestrator/sub:planner') : undefined;
    if (!business || node?.kind !== 'subagent') throw new Error('The profiles fixture has no Planner link or Business profile.');
    node.profile = business.ref;
    business.cover = 'covers/business.html';
    greenfield.files = [...greenfield.files, 'covers/business.html'].sort();
    data.files['greenfield/covers/business.html'] = '<html><head><title>Planner</title></head><body><h1>Planner cover</h1></body></html>';
  }
  // With `pane`, Session s1 holds one Pane, for opening an agent in a tab from the tree (T-83 P4).
  const associations = options.pane ? [{ paneId: TAB_PANE, panelIds: [], attachedAt: '2026-11-25T08:00:00.000Z' }] : [];
  await installSessionsFixture(page, [
    { ...sessionFixture('s1', 'Session profiles plan', '', '', '2026-11-25T08:00:00.000Z', associations), agentProfile: { ref: 'greenfield/orchestrator', hash: 'h1' } },
    { ...sessionFixture('s2', 'Weekend blog post', '', '', '2026-11-25T08:01:00.000Z'), agentProfile: { ref: 'pane/claude', hash: 'h' } },
    { ...sessionFixture('s3', 'Sprint tracker upkeep', '', '', '2026-11-25T08:02:00.000Z'), agentProfile: { ref: 'greenfield/business', hash: 'h2' } },
  ], options.pane ? [paneFixture(TAB_PANE, 'feature/onboarding')] : [], {
    initialConfig: { theme: options.theme ?? 'light', chatTabsEnabled: true, pinnedProfiles: options.pins ?? [], sessionProfilesEnabled: options.on ?? true },
    profileEditor: { ...data, saveError: options.saveError, sync: options.sync },
    agentFarmProfiles: { profiles: PALETTE_PROFILES },
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
}

async function openProfilesTab(page: Page, options: Omit<ProfilesOptions, 'on'> = {}): Promise<void> {
  await installProfiles(page, options);
  await page.getByTestId('profiles-nav').click();
  await expect(page.getByTestId('profiles-view')).toBeVisible();
}

/** Another profile, from the Profiles screen: back to All profiles with the arrow, then its row (D-518: no sidebar list). */
async function openProfile(page: Page, plugin: string, name: string): Promise<void> {
  const back = page.getByTestId('profiles-back');
  if (await back.isVisible()) await back.click();
  await page.getByTestId(`profile-row-${plugin}-${name}`).click();
}

/** Back to the list page: Esc, from anywhere but a text field (round 5 dropped the ‹ Profiles pill). */
async function backToList(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('profiles-list')).toBeVisible();
}

/** The source editor's input, once it has loaded. */
async function editorInput(page: Page) {
  const input = page.getByTestId('profiles-editor').locator('textarea.inputarea');
  await expect(input).toBeFocused({ timeout: 30_000 });
  return input;
}

/** The editor's platform key: it reads the browser's user agent (Windows in these tests), not the host's. */
const editorMod = (page: Page) => page.evaluate(() => (navigator.userAgent.includes('Macintosh') ? 'Meta' : 'Control'));

/** Replaces everything in the source editor with `value`. */
async function setEditorText(page: Page, value: string): Promise<void> {
  await editorInput(page);
  await page.keyboard.press(`${await editorMod(page)}+a`);
  await page.keyboard.insertText(value);
}

/** What the source editor holds. */
const editorText = (page: Page) => page.evaluate(() => {
  // SAFETY: the editor's loader puts its API on window once it has loaded.
  const api = (window as typeof window & { monaco?: { editor: { getEditors(): Array<{ getValue(): string }> } } }).monaco;
  return api?.editor.getEditors()[0]?.getValue() ?? null;
});

/** Hides a plugin from the list for a moment, as sync does while it installs a save from another computer (QA F-1). */
const hidePlugin = (page: Page, plugin: string, hide: boolean) => page.evaluate(({ plugin, hide }) => {
  // SAFETY: installElectronApiMock adds this control before the app loads.
  const mockWindow = window as typeof window & { __paneTestElectronMock: { hideProfilePlugin: (plugin: string, hide: boolean) => void } };
  mockWindow.__paneTestElectronMock.hideProfilePlugin(plugin, hide);
}, { plugin, hide });

/** Changes a profile file "on disk" behind the tab's back, as an agent, the CLI or sync would. Null removes it. */
const writeOnDisk = (page: Page, plugin: string, path: string, content: string | null) => page.evaluate(({ plugin, path, content }) => {
  // SAFETY: installElectronApiMock adds this control before the app loads.
  const mockWindow = window as typeof window & { __paneTestElectronMock: { writeProfileFile: (plugin: string, path: string, content: string | null) => void } };
  mockWindow.__paneTestElectronMock.writeProfileFile(plugin, path, content);
}, { plugin, path, content });

const shotsDir = process.env.PANE_PROFILES_SHOTS;
async function shot(page: Page, name: string): Promise<void> {
  // Menus and dialogs finish their entrance first.
  await page.waitForTimeout(400);
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png` });
}

test('the list shows every profile Agent Farm lists, by title, pinned first, and pins from a row', async ({ page }) => {
  await openProfilesTab(page, { pins: ['greenfield/business'] });
  const list = page.getByTestId('profiles-list');
  // Your copy of greenfield is under Mine (T-164); nothing is installed from elsewhere.
  await expect(page.getByTestId('profiles-mine-heading')).toHaveText('Mine');
  await expect(page.getByTestId('profiles-installed-heading')).toHaveCount(0);
  await expect(list.getByTestId('profile-row-greenfield-business')).toContainText('Business');
  // greenfield 0.1.0's three profiles; its helpers are agents in the Orchestrator's tree, not profiles.
  await expect(list.locator('[data-profiles-item]')).toHaveCount(3);
  await expect(list.getByTestId('profile-row-greenfield-planner')).toHaveCount(0);
  // A row is photo, name and one line: no counts, chips or Edited pill (T-164 simplified).
  await expect(list.getByTestId('profile-row-greenfield-orchestrator')).toHaveText(/^O?Orchestrator\s*Coordinate planners, implementers and reviewers for one workstream\.$/);
  await expect(list.getByTestId('profile-row-greenfield-seo')).toContainText('SEO');
  // greenfield's own SVG photo shows on the Orchestrator's row.
  await expect(list.getByTestId('profile-row-greenfield-orchestrator').getByTestId('profile-avatar')).toHaveAttribute('data-avatar', 'picture');
  await expect(list.getByTestId('profile-row-greenfield-seo').getByTestId('profile-avatar')).toHaveAttribute('data-avatar', 'initials');
  const rows = list.locator('[data-profiles-item]');
  await expect(rows.first()).toHaveAttribute('data-testid', 'profile-row-greenfield-business');
  await page.getByTestId('profile-pin-greenfield/orchestrator').click();
  await expect(page.getByTestId('profile-pin-greenfield/orchestrator')).toHaveAttribute('aria-pressed', 'true');
  await expect(rows.nth(1)).toHaveAttribute('data-testid', 'profile-row-greenfield-orchestrator');
  // The footer keeps the sync line and telemetry; the stats are gone.
  await expect(page.getByTestId('profiles-footer')).not.toContainText('profiles ·');
  // Sync (PR 6) is live while the Profiles switch is on.
  await expect(page.getByTestId('profiles-sync')).toBeEnabled();
  await expectNoAxeViolations(page, { include: '[data-testid="profiles-view"]' });
  // Keyboard: the first profile has focus; ↓ moves, Enter opens on the cover page.
  await rows.first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('profiles-title')).toHaveText('Orchestrator');
  await expect(page.getByTestId('profiles-subtitle')).toHaveText('Coordinate planners, implementers and reviewers for one workstream.');
  await expect(page.getByTestId('profiles-ownership')).toHaveText('Your copy, from Pane');
  await expect(page.getByTestId('profiles-tree-cover')).toHaveAttribute('aria-selected', 'true');
});

/**
 * T-164 Phase 1 (concept C simplified): greenfield managed by its plugin, a fork of greenfield-inc/skills,
 * a plugin from dcouple, and one made in Pane, with the first pass's notice.
 */
function managedFixture(data: ReturnType<typeof fixture>): void {
  const greenfield = data.overview.plugins[0];
  greenfield.management = { managedBy: 'plugin', profiles: greenfield.profiles.map(item => item.name) };
  const support = profile('dcouple', 'support', 'claude', 'Support', 'First reply on new help-desk tickets', [
    file('support/identity', 'agents/support.md', 'identity'),
    folder('support/skills', 'Skills', [skill('support', 'refunds'), skill('support', 'tone')]),
    settings('support', 'support'),
  ]);
  const writer = profile('dcouple', 'writer', 'claude', 'Writer', 'Release notes and changelogs', []);
  const dcouple = plugin('dcouple', '0.1.10', false, [support, writer], ['plugin.yaml', 'agents/support.md', 'agents/writer.md', 'profiles/support.yaml', 'profiles/writer.yaml', 'skills/refunds/SKILL.md', 'skills/tone/SKILL.md']);
  dcouple.management = { managedBy: 'me', source: { repository: 'https://github.com/greenfield-inc/skills', commit: '31eeb54d0c1e' }, base: { version: '0.1.10', commit: '31eeb54d0c1e' } };
  const overseer = profile('orchestra', 'overseer', 'claude', 'Overseer', 'Watches a fleet of agents overnight', []);
  const orchestra = plugin('orchestra', '0.1.10', false, [overseer], ['plugin.yaml', 'agents/overseer.md', 'profiles/overseer.yaml']);
  orchestra.management = { managedBy: 'plugin', source: { repository: 'https://github.com/dcouple/orchestra', commit: 'cd3d468' }, profiles: ['overseer'] };
  const standup = profile('standup', 'standup', 'claude', 'Standup', 'Morning summary of yesterday\'s Sessions', []);
  const made = plugin('standup', '0.1.0', false, [standup], ['plugin.yaml', 'agents/standup.md', 'profiles/standup.yaml']);
  made.management = { managedBy: 'me' };
  data.overview.plugins.push(dcouple, orchestra, made);
  for (const entry of [dcouple, orchestra, made]) {
    for (const path of entry.files) data.files[`${entry.name}/${path}`] = `# ${path}\n`;
    for (const item of entry.profiles) data.files[`${entry.name}/agents/${item.name}.md`] = `${identity(item.description ?? '')}# ${item.title}\n`;
    data.files[`${entry.name}/plugin.yaml`] = `name: ${entry.name}\nversion: ${entry.version}\ncli_major: 0\n`;
  }
  data.overview.migration = { moved: [{ plugin: 'dcouple', reason: 'edited', from: 'greenfield-inc/skills' }, { plugin: 'standup', reason: 'no-source' }] };
}

test('Mine, then Installed under source labels: forks carry a mark, pins lead their group, and the first-run notice shows once (T-164)', async ({ page }) => {
  await openProfilesTab(page, { pins: ['greenfield/seo'], adjust: managedFixture });
  const list = page.getByTestId('profiles-list');
  const order = await list.locator('[data-profiles-item], [data-testid="profiles-mine-heading"], [data-testid="profiles-installed-heading"], [data-testid="profiles-group-label"]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-testid') === 'profiles-group-label' ? `label:${node.textContent}` : node.getAttribute('data-testid')));
  expect(order).toEqual([
    'profiles-mine-heading', 'profile-row-dcouple-support', 'profile-row-dcouple-writer', 'profile-row-standup-standup',
    'profiles-installed-heading',
    'label:Greenfield', 'profile-row-greenfield-seo', 'profile-row-greenfield-orchestrator', 'profile-row-greenfield-business',
    'label:dcouple', 'profile-row-orchestra-overseer',
  ]);
  // A fork has the mark; a plugin made in Pane and an installed one don't.
  await expect(page.getByTestId('profile-fork-dcouple/support')).toBeVisible();
  await expect(page.getByTestId('profile-fork-standup/standup')).toHaveCount(0);
  await expect(page.getByTestId('profile-fork-orchestra/overseer')).toHaveCount(0);
  // No Edited pill, chips, Recently used or stats.
  await expect(page.locator('[data-testid^="profiles-edited-"]')).toHaveCount(0);
  await expect(page.getByTestId('profiles-footer')).not.toContainText('Session');
  // Browse profiles comes with its view (Phase 4).
  await expect(page.getByRole('button', { name: 'Browse profiles' })).toHaveCount(0);
  const notice = page.getByTestId('profiles-migration');
  await expect(notice).toContainText('2 plugins moved to Mine. Your edits are kept exactly as they were');
  await expect(page.getByTestId('profiles-migration-list')).toHaveText(/dcouple · edited, from greenfield-inc\/skills\s*standup · made in Pane/);
  await shot(page, 'profiles-mine-installed-light');
  await expectNoAxeViolations(page, { include: '[data-testid="profiles-view"]' });
  await page.getByTestId('profiles-migration-dismiss').click();
  await expect(notice).toHaveCount(0);
  await shot(page, 'profiles-state-1-light');
});

test('search matches title, description, plugin, skills and agents, across Mine and Installed (T-164)', async ({ page }) => {
  await openProfilesTab(page, { adjust: managedFixture });
  const search = page.getByTestId('profiles-search');
  const rows = page.getByTestId('profiles-list').locator('[data-profiles-item]');
  // "refund" finds Support by its skill, refunds, and Business by its description.
  await search.fill('refund');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveAttribute('data-testid', 'profile-row-dcouple-support');
  await expect(rows.nth(1)).toHaveAttribute('data-testid', 'profile-row-greenfield-business');
  // "tone" only by a skill: Business's tone.md is a reference.
  await search.fill('tone');
  await expect(rows).toHaveCount(1);
  await expect(page.getByTestId('profiles-installed-heading')).toHaveCount(0);
  // By description, and by plugin.
  await search.fill('overnight');
  await expect(rows).toHaveCount(1);
  await expect(page.getByTestId('profiles-group-label')).toHaveText('dcouple');
  await search.fill('orchestra');
  await expect(rows.first()).toHaveAttribute('data-testid', 'profile-row-greenfield-orchestrator');
  // By an agent the profile runs.
  await search.fill('cold reader');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute('data-testid', 'profile-row-greenfield-orchestrator');
  await search.fill('nothing at all');
  await expect(page.getByTestId('profiles-no-match')).toHaveText('No profile matches “nothing at all”.');
  await search.fill('');
  await expect(rows).toHaveCount(7);
});

test('an opened profile says who it belongs to: From its source and read-only, Made by you, or Your copy (T-164 states 4, 6, 7)', async ({ page }) => {
  await openProfilesTab(page, { adjust: managedFixture });
  // Managed by its source: read-only, Fork to edit in place of Edit (New opens the Fork sheet, T-164 P-14), and About names it.
  await page.getByTestId('profile-row-orchestra-overseer').click();
  await expect(page.getByTestId('profiles-ownership')).toHaveText('From dcouple · read-only');
  await expect(page.getByTestId('profiles-fork')).toBeVisible();
  await expect(page.getByTestId('profiles-cover-main-agent')).toHaveText('Main agent · Claude · claude-opus-5-5');
  await expect(page.getByTestId('profiles-about-from')).toHaveText('dcouple/orchestra');
  await expect(page.getByTestId('profiles-about-version')).toHaveText('0.1.10');
  await expect(page.getByTestId('profiles-about-used-by')).toHaveText('No Sessions');
  // About is a right column beside the cover (state 4), and read-only keeps Edit details (rev 2 P-14).
  const cover = await page.getByTestId('profiles-cover-main-agent').boundingBox();
  const about = await page.getByTestId('profiles-about').boundingBox();
  expect(about!.x).toBeGreaterThan(cover!.x + cover!.width);
  await expect(page.getByTestId('profiles-edit-details')).toBeVisible();
  await expect(page.getByTestId('profiles-start-session')).toBeVisible();
  await expect(page.getByTestId('profiles-title-fork')).toHaveCount(0);
  await page.getByTestId('profiles-file-agents/overseer.md').click();
  // A file, not the cover: no About column.
  await expect(page.getByTestId('profiles-about')).toHaveCount(0);
  await expect(page.getByTestId('profiles-path')).toHaveText('agents/overseer.md');
  await expect(page.getByTestId('profiles-edit')).toHaveCount(0);
  await expect(page.getByTestId('profiles-fork-to-edit')).toBeVisible();
  await shot(page, 'profiles-state-4-light');
  // Greenfield's own cover file has About beside it too, with its Session.
  await openProfile(page, 'greenfield', 'orchestrator');
  await expect(page.getByTestId('profiles-ownership')).toHaveText('From Greenfield · read-only');
  await expect(page.getByTestId('profiles-about-from')).toHaveText('Pane (greenfield)');
  await expect(page.getByTestId('profiles-about-used-by')).toHaveText('1 Session');
  // Made in Pane.
  await openProfile(page, 'standup', 'standup');
  await expect(page.getByTestId('profiles-ownership')).toHaveText('Made by you');
  await expect(page.getByTestId('profiles-add')).toBeVisible();
  await expect(page.getByTestId('profiles-about-made-by')).toHaveText('You');
  await expect(page.getByTestId('profiles-about-updates')).toHaveText('None: it’s yours');
  await shot(page, 'profiles-state-6-light');
  // A fork.
  await openProfile(page, 'dcouple', 'support');
  await expect(page.getByTestId('profiles-ownership')).toHaveText('Your copy, from greenfield-inc/skills');
  await expect(page.getByTestId('profiles-about-copied-from')).toHaveText('greenfield-inc/skills');
  await expect(page.getByTestId('profiles-about-based-on')).toHaveText('0.1.10 · 31eeb54');
  await expect(page.getByTestId('profiles-about-copied-with-it')).toHaveText('Writer');
  // The fork mark beside a fork's name (state 7).
  await expect(page.getByTestId('profiles-title-fork')).toBeVisible();
  await page.getByTestId('profiles-file-agents/support.md').click();
  await expect(page.getByTestId('profiles-edit')).toBeVisible();
  await page.getByTestId('profiles-tree-cover').click();
  await shot(page, 'profiles-state-7-fork-light');
});

/** T-164 Phase 5: dcouple (a fork of greenfield-inc/skills) has 3 new changes upstream, one in a file you changed. */
function pullFixture(data: ReturnType<typeof fixture>): void {
  managedFixture(data);
  data.upstream = { dcouple: { plugin: 'dcouple', kind: 'repository', source: 'greenfield-inc/skills', from: '31eeb54', to: 'a9e41c0', head: 'a9e41c0aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', changes: 3, matches: false, checkedAt: 1 } };
  data.pullPreviews = { dcouple: {
    plugin: 'dcouple', kind: 'repository', source: 'greenfield-inc/skills', from: '31eeb54', to: 'a9e41c0', target: 'a9e41c0aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', changes: 3, yours: 4,
    files: [
      { path: 'profiles/support.yaml', status: 'conflict', diff: '', conflict: { mine: 'agent: support\ntone: warm\n', source: 'agent: support\ntone: brisk\n', merged: 'agent: support\n<<<<<<< yours\ntone: warm\n=======\ntone: brisk\n>>>>>>> source\n', both: 'agent: support\ntone: warm\ntone: brisk\n', binary: false } },
      { path: 'profiles/writer.yaml', status: 'clean', diff: '@@ -1,2 +1,2 @@\n agent: writer\n-description: Release notes and changelogs\n+description: Release notes, changelogs and upgrade guides\n' },
      { path: 'references/sql-style.md', status: 'added', diff: '@@ -0,0 +1 @@\n+# SQL style\n' },
    ],
  } };
  data.proposals = { dcouple: {
    plugin: 'dcouple', repository: 'greenfield-inc/skills', path: '', signedIn: true, account: 'tyler', title: 'dcouple: update 2 files', body: 'Changes to dcouple made in Pane.',
    files: [{ path: 'agents/support.md', added: 3, removed: 1, status: 'modified' }, { path: 'skills/refunds/SKILL.md', added: 22, removed: 4, status: 'modified' }],
  } };
}

test('a fork shows its source\'s new changes; nothing merges until Pull, a conflict keeps Pull off, and Undo pull puts it back (T-164 Phase 5, R9)', async ({ page }) => {
  await openProfilesTab(page, { adjust: pullFixture });
  await openProfile(page, 'dcouple', 'support');
  const card = page.getByTestId('profiles-upstream');
  await expect(card).toHaveAttribute('data-kind', 'changes');
  await expect(page.getByTestId('profiles-upstream-line')).toHaveText('3 new changes in greenfield-inc/skills');
  await shot(page, 'profiles-state-7-changes-light');
  await page.getByTestId('profiles-review-changes').click();
  const sheet = page.getByTestId('profiles-pull-sheet');
  await expect(sheet).toContainText('dcouple: pull 3 changes from greenfield-inc/skills');
  // The conflict opens first, and Pull waits for a choice.
  await expect(sheet.getByTestId('profiles-pull-conflict')).toBeVisible();
  await expect(sheet.getByTestId('profiles-pull-needs')).toHaveText('1 file needs you before you can pull.');
  await expect(sheet.getByTestId('profiles-pull-confirm')).toBeDisabled();
  await shot(page, 'profiles-pull-sheet-conflict-light');
  // Edit result starts from Git's merge, with its markers: still not resolved.
  await sheet.getByTestId('profiles-pull-choice-edit').click();
  await expect(sheet.getByTestId('profiles-pull-edit')).toHaveValue(/<<<<<<< yours/);
  await expect(sheet.getByTestId('profiles-pull-confirm')).toBeDisabled();
  await sheet.getByTestId('profiles-pull-edit').fill('agent: support\ntone: warm but brisk\n');
  await expect(sheet.getByTestId('profiles-pull-confirm')).toBeEnabled();
  // Another file shows the source's change.
  await sheet.getByTestId('profiles-pull-file-profiles/writer.yaml').click();
  await expect(sheet.getByTestId('profiles-pull-diff')).toContainText('+description: Release notes, changelogs and upgrade guides');
  await sheet.getByTestId('profiles-pull-confirm').click();
  await expect(page.getByTestId('profiles-notice')).toContainText('Pulled 3 changes from greenfield-inc/skills into dcouple.');
  await expect(card).toHaveAttribute('data-kind', 'pulled');
  await page.getByTestId('profiles-undo-pull').click();
  await expect(page.getByTestId('profiles-notice')).toContainText('dcouple is back to how it was before the pull.');
  await expect(card).toHaveAttribute('data-kind', 'changes');
});

test('Propose changes is prefilled from your changes, sends the files you choose and opens a pull request (T-164 Phase 5, R10)', async ({ page }) => {
  await openProfilesTab(page, { adjust: pullFixture });
  await openProfile(page, 'dcouple', 'support');
  await page.getByTestId('profiles-propose').click();
  const sheet = page.getByTestId('profiles-propose-sheet');
  await expect(sheet).toContainText('Propose your changes to greenfield-inc/skills');
  await expect(sheet.getByTestId('profiles-propose-title')).toHaveValue('dcouple: update 2 files');
  await expect(sheet.getByTestId('profiles-propose-account')).toHaveText('Signed in to GitHub as tyler');
  await shot(page, 'profiles-propose-sheet-light');
  await sheet.getByTestId('profiles-propose-file-skills/refunds/SKILL.md').uncheck();
  await expect(sheet).toContainText('Files · 1 of 2');
  await sheet.getByTestId('profiles-propose-confirm').click();
  await expect(sheet).toHaveAttribute('data-result', 'pull-request');
  await expect(sheet).toContainText('pane/dcouple-1');
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(sheet).toHaveCount(0);
  // A plugin made in Pane has no source to propose to, and someone else's isn't yours to propose from.
  await openProfile(page, 'standup', 'standup');
  await expect(page.getByTestId('profiles-propose')).toHaveCount(0);
  await expect(page.getByTestId('profiles-upstream')).toHaveCount(0);
});

test('once your copy matches its source, the card offers Go back to the original (T-164 Phase 5)', async ({ page }) => {
  await openProfilesTab(page, { adjust: data => { pullFixture(data); if (data.upstream) data.upstream.dcouple = { ...data.upstream.dcouple, changes: 0, matches: true }; } });
  await openProfile(page, 'dcouple', 'support');
  await expect(page.getByTestId('profiles-upstream-line')).toHaveText('Your copy matches greenfield-inc/skills now.');
  await page.getByTestId('profiles-upstream-go-back').click();
  await expect(page.getByTestId('profiles-return-sheet')).toBeVisible();
});

test('the card follows your saves: a save ends Undo pull, and saving the source\'s files offers Go back (T-164 Phase 5, QA F-2)', async ({ page }) => {
  const source = '# Support\n\nFirst reply on new help-desk tickets, from the source.\n';
  await openProfilesTab(page, { adjust: data => {
    pullFixture(data);
    if (data.upstream) data.upstream.dcouple = { ...data.upstream.dcouple, changes: 0, lastPull: { changes: 3, at: 1 } };
    data.sourceFiles = { dcouple: { 'agents/support.md': source } };
  } });
  await openProfile(page, 'dcouple', 'support');
  const card = page.getByTestId('profiles-upstream');
  await expect(card).toHaveAttribute('data-kind', 'pulled');
  await expect(page.getByTestId('profiles-undo-pull')).toBeVisible();
  // A save after the pull: Undo pull can't put it back any more, so the card stops offering it.
  await page.getByTestId('profiles-file-agents/support.md').click();
  await page.getByTestId('profiles-edit').click();
  await setEditorText(page, '# Support\n\nMine.\n');
  await page.getByTestId('profiles-save').click();
  await expect(page.getByTestId('profiles-undo-pull')).toHaveCount(0);
  await expect(card).toHaveCount(0);
  // Saving the source's files back: the copy matches, and Go back is offered without a reload.
  await page.getByTestId('profiles-edit').click();
  await setEditorText(page, source);
  await page.getByTestId('profiles-save').click();
  await expect(card).toHaveAttribute('data-kind', 'matches');
  await expect(page.getByTestId('profiles-upstream-go-back')).toBeVisible();
});

test('Start a Session opens Create New with the profile in To, and leaves the To it remembers alone (T-164)', async ({ page }) => {
  await openProfilesTab(page, { adjust: managedFixture });
  await page.getByTestId('profile-row-greenfield-business').click();
  await page.getByTestId('profiles-start-session').click();
  const dialog = page.getByTestId('create-new-page');
  await expect(dialog.getByRole('combobox', { name: 'To', exact: true })).toHaveValue(/Business/);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  // Opened the usual way, Create New starts on the To it remembers, not on this profile.
  await page.getByTestId('new-orchestration-session').click();
  await expect(page.getByTestId('create-new-page').getByRole('combobox', { name: 'To', exact: true })).not.toHaveValue(/Business/);
});

for (const theme of ['light', 'dark']) {
  test(`screenshots of states 1, 6 and a fork in ${theme} (T-164 Phase 1)`, async ({ page }) => {
    test.skip(!shotsDir, 'Set PANE_PROFILES_SHOTS to a folder to save them.');
    await openProfilesTab(page, { theme, adjust: data => { managedFixture(data); delete data.overview.migration; } });
    await shot(page, `t164-state-1-${theme}`);
    await page.getByTestId('profile-row-standup-standup').click();
    await expect(page.getByTestId('profiles-ownership')).toHaveText('Made by you');
    await shot(page, `t164-state-6-${theme}`);
    await openProfile(page, 'dcouple', 'support');
    await expect(page.getByTestId('profiles-ownership')).toHaveText('Your copy, from greenfield-inc/skills');
    await shot(page, `t164-state-7-fork-${theme}`);
    await openProfile(page, 'orchestra', 'overseer');
    await shot(page, `t164-state-4-${theme}`);
  });
}

test('pins lead Create New\'s To, which shows each profile by its title', async ({ page }) => {
  await openProfilesTab(page, { pins: ['greenfield/business'] });
  await page.getByTestId('new-orchestration-session').click();
  const dialog = page.getByTestId('create-new-page');
  await dialog.getByRole('combobox', { name: 'To', exact: true }).focus();
  await page.keyboard.type('green');
  // To's list floats in the dialog's portal layer, outside the dialog's own box (round 6).
  const options = page.getByRole('listbox', { name: 'Agents and profiles' }).getByRole('option');
  await expect(options).toHaveText([/Business\s*greenfield\/business/, /Orchestrator\s*greenfield\/orchestrator/, /SEO\s*greenfield\/seo/]);
});

test('a profile opens on its cover page: its own HTML in a sandbox, or one Pane makes', async ({ page }) => {
  await openProfilesTab(page);
  await page.getByTestId('profile-row-greenfield-orchestrator').click();
  const frame = page.getByTestId('profiles-html-preview');
  await expect(frame).toHaveAttribute('sandbox', 'allow-same-origin');
  await expect(page.getByTestId('profiles-cover-note')).toHaveText('From the profile: covers/orchestrator.html');
  const content = page.frameLocator('[data-testid="profiles-html-preview"]');
  await expect(content.getByRole('heading', { name: 'Greenfield orchestrator' })).toBeVisible();
  // Scripts don't run in the cover (its sandbox allows none); Pane reads its text for find.
  const body = await frame.evaluate(element => {
    // SAFETY: the locator is the preview's <iframe>.
    const doc = (element as HTMLIFrameElement).contentDocument;
    return { ran: doc?.body?.dataset.ran ?? null, text: doc?.body?.textContent ?? '' };
  });
  expect(body.ran).toBeNull();
  expect(body.text).toContain('Runs one workstream');
  await openProfile(page, 'greenfield', 'business');
  const cover = page.getByTestId('profiles-generated-cover');
  await expect(cover.getByRole('heading', { name: 'Business', exact: true })).toBeVisible();
  await expect(cover).toContainText('Answers BloomText support tickets and escalates refunds to you.');
  await expect(cover).toContainText('Claude or Codex');
  await expect(cover).toContainText('Escalate refunds to the person through an approval.');
  await expect(cover).toContainText('Add covers/business.html to replace it.');
  await expect(cover.getByText('triage', { exact: true })).toBeVisible();
  await expect(cover.getByText('tone.md', { exact: true })).toBeVisible();
  // The page without a sandboxed frame (axe can't enter one) meets WCAG AA.
  await expectNoAxeViolations(page, { include: '[data-testid="profiles-view"]' });
});

test('the tree holds only the profile\'s files; folders open and close; a subagent shows its own cover', async ({ page }) => {
  await openProfilesTab(page);
  await page.getByTestId('profile-row-greenfield-orchestrator').click();
  const tree = page.getByRole('tree', { name: 'greenfield/orchestrator files' });
  // Skills and Subagents start open, Instructions closed; nothing of the plugin's other profiles shows.
  await expect(tree.getByTestId('profiles-tree-orchestrator/sub:designer')).toBeVisible();
  await expect(tree.getByTestId('profiles-file-instructions/standing-rules.md')).toHaveCount(0);
  await expect(tree.getByTestId('profiles-file-agents/business.md')).toHaveCount(0);
  await tree.getByTestId('profiles-tree-orchestrator/instructions').click();
  await expect(tree.getByTestId('profiles-file-instructions/standing-rules.md')).toBeVisible();
  await tree.getByTestId('profiles-tree-orchestrator/instructions').click();
  await expect(tree.getByTestId('profiles-file-instructions/standing-rules.md')).toHaveCount(0);
  // Clicking a subagent opens it and shows its own cover.
  await tree.getByTestId('profiles-tree-orchestrator/sub:designer').click();
  await expect(page.getByTestId('profiles-path')).toHaveText('Designer');
  await expect(page.getByTestId('profiles-generated-cover')).toContainText('Capture the real screen, then draw three options.');
  await expect(page.getByTestId('profiles-cover-link')).toHaveText('designer · greenfield/designer · runs inside its parent');
  await expect(tree.getByTestId('profiles-file-agents/designer.md')).toBeVisible();
  // A launch link's cover says how it runs and gives the command that starts it on its own.
  await tree.getByTestId('profiles-tree-orchestrator/sub:planner').click();
  await expect(page.getByTestId('profiles-cover-link')).toHaveText('planner · greenfield/planner · runs as its own launch, in a tab or headless');
  await expect(page.getByTestId('profiles-cover-command')).toHaveText('agent-farm run greenfield/planner --agent-only');
  await expect(page.getByTestId('profiles-generated-cover')).toContainText('Claude or Codex');
  // Keyboard: ← closes a folder, → opens it.
  await tree.getByTestId('profiles-tree-orchestrator/skills').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(tree.getByTestId('profiles-tree-orchestrator/skills/plan')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(tree.getByTestId('profiles-tree-orchestrator/skills/plan')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('profiles-list')).toBeVisible();
});

test('a linked agent with its own cover still says how it runs and gives its command (review F-8)', async ({ page }) => {
  await installProfiles(page, {
    adjust: data => {
      // The advisor is a process link to a profile of the same plugin with a cover of its own.
      const greenfield = data.overview.plugins[0];
      const business = greenfield.profiles.find(item => item.name === 'business')!;
      business.cover = 'covers/business.html';
      greenfield.files = [...greenfield.files, 'covers/business.html'].sort();
      data.files['greenfield/covers/business.html'] = '<html><body><h1>Business cover</h1><p>Answers support tickets.</p></body></html>';
      const orchestrator = greenfield.profiles.find(item => item.name === 'orchestrator')!;
      const subagents = orchestrator.tree.find(node => node.kind === 'folder' && node.label === 'Subagents');
      const advisor = subagents?.kind === 'folder' ? subagents.children.find(node => node.kind === 'subagent' && node.alias === 'advisor') : undefined;
      if (advisor?.kind === 'subagent') advisor.profile = 'greenfield/business';
    },
  });
  await page.getByTestId('profiles-nav').click();
  await page.getByTestId('profile-row-greenfield-orchestrator').click();
  await page.getByRole('tree', { name: 'greenfield/orchestrator files' }).getByTestId('profiles-tree-orchestrator/sub:advisor').click();
  await expect(page.getByTestId('profiles-html-preview')).toBeVisible();
  await expect(page.getByTestId('profiles-generated-cover')).toHaveCount(0);
  await expect(page.getByTestId('profiles-cover-link')).toContainText('advisor · greenfield/advisor');
  await expect(page.getByTestId('profiles-cover-command')).toHaveText('agent-farm run greenfield/advisor');
  await shot(page, 'linked-custom-cover');
});

test('the tree says how each agent runs, and implementer ↔ reviewer stops at a cycle node', async ({ page }) => {
  await openProfilesTab(page);
  await page.getByTestId('profile-row-greenfield-orchestrator').click();
  const tree = page.getByRole('tree', { name: 'greenfield/orchestrator files' });
  const note = (id: string) => tree.getByTestId(`profiles-tree-note-orchestrator/${id}`);
  await expect(note('sub:planner')).toHaveText('own launch');
  await expect(note('sub:qa-and-fix')).toHaveText('own launch');
  await expect(note('sub:explorer')).toHaveText('inside parent');
  await expect(note('sub:cold-reader')).toHaveText('inside parent');
  await expect(note('sub:advisor')).toHaveText('own process');
  await expect(tree.getByTestId('profiles-tree-orchestrator/sub:advisor')).toHaveAttribute('title', 'greenfield/advisor · Runs as its own process');
  await expect(tree.getByTestId('profiles-tree-orchestrator/sub:planner')).toHaveAttribute('title', 'greenfield/planner · Runs as its own launch, in a tab or headless · Claude or Codex');
  // Implementer → Reviewer → Implementer again: the last is a cycle, marked ↻ and not expanded.
  await tree.getByTestId('profiles-tree-orchestrator/sub:implementer').click();
  await tree.getByTestId('profiles-tree-orchestrator/sub:implementer/subagents').click();
  await tree.getByTestId('profiles-tree-orchestrator/sub:implementer/sub:reviewer').click();
  await expect(note('sub:implementer/sub:reviewer')).toHaveText('own launch');
  await tree.getByTestId('profiles-tree-orchestrator/sub:implementer/sub:reviewer/subagents').click();
  const cycleId = 'orchestrator/sub:implementer/sub:reviewer/sub:implementer';
  const cycle = tree.getByTestId(`profiles-tree-${cycleId}`);
  await expect(cycle).toBeVisible();
  await expect(cycle.getByTestId('profiles-tree-mark-cycle')).toBeVisible();
  await expect(tree.getByTestId(`profiles-tree-note-${cycleId}`)).toHaveText('already above');
  await expect(cycle).toHaveAttribute('title', 'greenfield/implementer, already above on this path · Runs as its own launch, in a tab or headless · Claude or Codex');
  await expect(cycle).not.toHaveAttribute('aria-expanded', /.+/);
  await cycle.click();
  await expect(page.getByTestId('profiles-cover-cycle')).toContainText('already above on this path');
  await expect(tree.getByTestId(`profiles-tree-${cycleId}/sub:reviewer`)).toHaveCount(0);
});

test('files preview first: Markdown under a metadata header, YAML as key/value; Fork to edit, ⌘S, Cancel and Go back', async ({ page }) => {
  // greenfield as Pane ships it: managed by Greenfield, so read-only until forked (T-164 P-14).
  await openProfilesTab(page, { adjust: data => { data.overview.plugins[0].management = { managedBy: 'plugin' }; } });
  await page.getByTestId('profile-row-greenfield-orchestrator').click();
  await page.getByTestId('profiles-tree-orchestrator/sub:designer').click();
  await page.getByTestId('profiles-file-agents/designer.md').click();
  const meta = page.getByTestId('profiles-front-matter');
  await expect(meta).toContainText('Draw three UI options on the real product.');
  await expect(meta).toContainText('ui-mockup');
  await expect(page.getByTestId('profiles-markdown-preview').getByRole('heading', { name: 'Designer' })).toBeVisible();
  await page.getByTestId('profiles-tree-orchestrator/settings').click();
  await page.getByTestId('profiles-file-profiles/orchestrator.yaml').click();
  const yaml = page.getByTestId('profiles-yaml-preview');
  await expect(yaml).toContainText('variants');
  await expect(yaml).toContainText('agent: orchestrator-codex');
  await expect(yaml).toContainText('default');
  await expect(page.getByTestId('profiles-editor')).toHaveCount(0);
  // Someone else's plugin has no Edit, only Fork to edit, whose sheet names every profile that moves.
  await expect(page.getByTestId('profiles-edit')).toHaveCount(0);
  await page.getByTestId('profiles-fork-to-edit').click();
  const sheet = page.getByTestId('profiles-fork-sheet');
  await expect(sheet).toContainText('Fork greenfield to edit it?');
  await expect(sheet.getByTestId('profiles-fork-moves')).toContainText('greenfield moves from Managed by Greenfield to Mine. The whole plugin moves, so Orchestrator, Business and SEO come with it.');
  await expect(sheet.getByTestId('profiles-fork-sessions')).toContainText('2 Sessions use');
  await shot(page, 'fork-sheet');
  // Fork, and the file opens in Edit; ⌘S saves and returns to the preview.
  await sheet.getByTestId('profiles-fork-confirm').click();
  await expect(page.getByTestId('profiles-notice')).toContainText('greenfield is yours now. It moved to Mine.');
  const editor = page.getByTestId('profiles-editor');
  await page.keyboard.press('End');
  await (await editorInput(page)).pressSequentially('\nmarker: KUMQUAT');
  await expect(page.getByTestId('profiles-editor-status')).toHaveText('Unsaved changes');
  await page.keyboard.press(`${await editorMod(page)}+s`);
  await expect(page.getByTestId('profiles-notice')).toContainText('Saved greenfield/profiles/orchestrator.yaml. 2 Sessions can reload it.');
  await expect(editor).toHaveCount(0);
  await expect(page.getByTestId('profiles-go-back')).toBeVisible();
  await expect(page.getByTestId('profiles-fork')).toHaveCount(0);
  // Cancel with edits asks first; Esc in the editor does the same.
  await page.getByTestId('profiles-edit').click();
  await setEditorText(page, 'changed: yes\n');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Discard your edits?' })).toBeVisible();
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page.getByTestId('profiles-editor')).toHaveCount(0);
  await expect(yaml).toContainText('KUMQUAT');
  // Go back to the original brings Pane's version back, read-only again.
  await page.getByTestId('profiles-go-back').click();
  await page.getByTestId('profiles-return-confirm').click();
  await expect(page.getByTestId('profiles-go-back')).toHaveCount(0);
  await expect(page.getByTestId('profiles-fork')).toBeVisible();
  await expect(yaml).not.toContainText('KUMQUAT');
});

test('a plugin missing from one read, as while sync installs a save, keeps the opened profile and its Fork sheet (QA F-1)', async ({ page }) => {
  await openProfilesTab(page, { adjust: data => { data.overview.plugins[0].management = { managedBy: 'plugin' }; } });
  await page.getByTestId('profile-row-greenfield-seo').click();
  await page.getByTestId('profiles-fork').click();
  await expect(page.getByTestId('profiles-fork-sheet')).toBeVisible();
  // Gone from the next read (the window's focus reads the list at once), back a moment later.
  await hidePlugin(page, 'greenfield', true);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => profilesCalls(page).then(calls => calls.filter(call => call === 'list').length)).toBeGreaterThan(1);
  await page.waitForTimeout(500);
  await expect(page.getByTestId('profiles-fork-sheet')).toBeVisible();
  await hidePlugin(page, 'greenfield', false);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(7_000);
  await expect(page.getByTestId('profiles-fork-sheet')).toBeVisible();
  await expect(page.getByTestId('profiles-title')).toBeVisible();
  // A plugin that stays gone still goes back to the list, after the grace.
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await hidePlugin(page, 'greenfield', true);
  await expect(page.getByTestId('profiles-title')).toHaveCount(0, { timeout: 15_000 });
});

test('New subagent on someone else\'s plugin opens the Fork sheet first; Edit details doesn\'t fork (T-164 P-14)', async ({ page }) => {
  await openProfilesTab(page, { adjust: data => { data.overview.plugins[0].management = { managedBy: 'plugin' }; } });
  await page.getByTestId('profile-row-greenfield-seo').click();
  await page.getByTestId('profiles-add').click();
  await page.getByRole('menuitem', { name: /New subagent/ }).click();
  await expect(page.getByTestId('profiles-fork-sheet')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByTestId('profiles-fork-sheet')).toHaveCount(0);
  await page.getByTestId('profiles-edit-details').click();
  await page.locator('#profiles-details-title').fill('Blog');
  await page.getByTestId('profiles-details-save').click();
  await expect(page.getByTestId('profiles-title')).toHaveText('Blog');
  await expect(page.getByTestId('profiles-fork')).toBeVisible();
  expect(await profilesCalls(page)).not.toContain('fork');
});

test('undo in one file never brings back another file\'s text after switching between drafts (#1762 F-3)', async ({ page }) => {
  await openProfilesTab(page);
  await page.getByTestId('profile-row-greenfield-orchestrator').click();
  await page.getByTestId('profiles-tree-orchestrator/sub:designer').click();
  await page.getByTestId('profiles-file-agents/designer.md').click();
  await page.getByTestId('profiles-edit').click();
  await setEditorText(page, '# Designer draft\n');
  await page.getByTestId('profiles-tree-orchestrator/settings').click();
  await page.getByTestId('profiles-file-profiles/orchestrator.yaml').click();
  await page.getByTestId('profiles-edit').click();
  await setEditorText(page, 'yaml: draft\n');
  // Both have drafts, so each opens in Edit.
  await page.getByTestId('profiles-file-agents/designer.md').click();
  await expect.poll(() => editorText(page)).toBe('# Designer draft\n');
  await page.getByTestId('profiles-file-profiles/orchestrator.yaml').click();
  await expect.poll(() => editorText(page)).toBe('yaml: draft\n');
  await page.getByTestId('profiles-editor').locator('.view-lines').click();
  await page.keyboard.press(`${await editorMod(page)}+z`);
  expect(await editorText(page)).not.toContain('Designer draft');
});

test('with the editor unable to load (offline), Edit is a plain text box that still saves and cancels (#1762 F-4)', async ({ page }) => {
  await page.route('**/cdn.jsdelivr.net/**', route => route.abort());
  await openProfilesTab(page);
  await page.getByTestId('profile-row-greenfield-orchestrator').click();
  await page.getByTestId('profiles-tree-orchestrator/settings').click();
  await page.getByTestId('profiles-file-profiles/orchestrator.yaml').click();
  await page.getByTestId('profiles-edit').click();
  const plain = page.getByTestId('profiles-plain-editor');
  await expect(plain).toBeFocused({ timeout: 15_000 });
  await plain.press('End');
  await plain.pressSequentially('\nmarker: OFFLINE');
  await expect(page.getByTestId('profiles-editor-status')).toHaveText('Unsaved changes');
  await plain.press(`${await editorMod(page)}+s`);
  await expect(page.getByTestId('profiles-notice')).toContainText('Saved greenfield/profiles/orchestrator.yaml.');
  await expect(page.getByTestId('profiles-editor')).toHaveCount(0);
  await expect(page.getByTestId('profiles-yaml-preview')).toContainText('OFFLINE');
  await page.getByTestId('profiles-edit').click();
  await page.getByTestId('profiles-plain-editor').fill('changed: yes\n');
  await page.getByTestId('profiles-plain-editor').press('Escape');
  await expect(page.getByRole('dialog', { name: 'Discard your edits?' })).toBeVisible();
});

test('Edit details saves the title and description through Agent Farm, leaving greenfield\'s files and Edited alone', async ({ page }) => {
  await openProfilesTab(page);
  await page.getByTestId('profile-row-greenfield-seo').click();
  await page.getByTestId('profiles-edit-details').click();
  const dialog = page.getByTestId('profiles-details-dialog');
  await expect(dialog.getByLabel('Title')).toHaveValue('SEO');
  await expect(dialog).toContainText('Agent Farm keeps the title, description and photo on this computer, apart from greenfield’s files');
  await dialog.getByLabel('Title').fill('Blog writer');
  await dialog.getByLabel('Description').fill('Drafts posts in my voice, then cuts a third.');
  await page.getByTestId('profiles-details-save').click();
  await expect(page.getByTestId('profiles-title')).toHaveText('Blog writer');
  // Still Pane's own copy: no ", edited", and nothing to restore.
  await expect(page.getByTestId('profiles-subtitle')).toHaveText('Drafts posts in my voice, then cuts a third.');
  await expect(page.getByTestId('profiles-restore')).toHaveCount(0);
  await backToList(page);
  await expect(page.getByTestId('profile-row-greenfield-seo')).toContainText('Blog writer');
  await expect(page.getByTestId('profiles-edited-greenfield')).toHaveCount(0);
  // The agent's identity file keeps the plugin's own description.
  await page.getByTestId('profile-row-greenfield-seo').click();
  await page.getByTestId('profiles-file-agents/seo.md').click();
  await expect(page.getByTestId('profiles-front-matter')).toContainText('Draft blog posts in my voice.');
  await expect(page.getByTestId('profiles-front-matter')).not.toContainText('cuts a third');
});

test('a save Agent Farm refuses shows why, and keeps the edit', async ({ page }) => {
  await openProfilesTab(page, { saveError: 'greenfield wasn\'t saved: Agent Farm says Missing skill greenfield/nope. Fix the file, then save again. Nothing was changed.' });
  await page.getByTestId('profile-row-greenfield-seo').click();
  await page.getByTestId('profiles-file-agents/seo.md').click();
  await page.getByTestId('profiles-edit').click();
  await setEditorText(page, '---\nskills: [nope]\n---\n');
  await page.getByTestId('profiles-save').click();
  await expect(page.getByTestId('profiles-save-error')).toContainText('Missing skill greenfield/nope');
  await expect(page.getByTestId('profiles-editor-status')).toHaveText('Unsaved changes');
});

test('New subagent, skill and reference add a file to the tree and open it; New profile opens on its cover', async ({ page }) => {
  await openProfilesTab(page);
  await page.getByTestId('profile-row-greenfield-seo').click();
  for (const [kind, name, path] of [['subagent', 'researcher', 'agents/researcher.md'], ['skill', 'weekly-recap', 'skills/weekly-recap/SKILL.md'], ['reference', 'style-guide', 'references/seo/style-guide.md']]) {
    await page.getByTestId('profiles-add').click();
    await page.getByRole('menuitem', { name: new RegExp(`New ${kind}`) }).click();
    await page.getByTestId('profiles-new-file-dialog').getByLabel('Name').fill(name);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('profiles-path')).toHaveText(path);
    await expect(page.getByTestId(`profiles-file-${path}`).first()).toBeVisible();
  }
  // New profile, from All profiles (D-518: the sidebar has no New profile row).
  await page.getByTestId('profiles-back').click();
  await page.getByTestId('profiles-new').click();
  await page.getByTestId('profiles-new-dialog').getByLabel('Name').fill('researcher');
  await page.getByTestId('profiles-new-create').click();
  await expect(page.getByTestId('profiles-title')).toHaveText('Researcher');
  await expect(page.getByTestId('profiles-tree-cover')).toHaveAttribute('aria-selected', 'true');
});

test('a sample photo shows in the profile and its Session row; removing it brings the initials back, or the plugin\'s own photo', async ({ page }) => {
  await openProfilesTab(page);
  await page.getByTestId('profile-row-greenfield-business').click();
  await page.getByTestId('profile-photo').click();
  await page.getByTestId('profile-photo-sample-star').click();
  const avatar = page.getByTestId('profile-photo').getByTestId('profile-avatar');
  await expect(avatar).toHaveAttribute('data-avatar', 'picture');
  await expect(avatar.locator('img')).toHaveAttribute('src', /^data:image\/svg\+xml/);
  const row = page.getByTestId('orchestration-session-s3');
  await expect(row.getByTestId('profile-avatar').first()).toHaveAttribute('data-avatar', 'picture');
  await page.getByTestId('profiles-edit-details').click();
  await page.getByTestId('profiles-details-initials').click();
  await expect(avatar).toHaveAttribute('data-avatar', 'initials');
  await expect(row.getByTestId('profile-avatar').first()).toHaveAttribute('data-avatar', 'initials');
  await page.keyboard.press('Escape');
  // The Orchestrator has greenfield's own photo: yours replaces it, and removing yours brings it back.
  await openProfile(page, 'greenfield', 'orchestrator');
  await expect(avatar.locator('img')).toHaveAttribute('src', ORCHESTRATOR_PHOTO);
  await page.getByTestId('profile-photo').click();
  await expect(page.getByRole('menuitem', { name: 'Remove my photo' })).toBeDisabled();
  await page.getByTestId('profile-photo-sample-star').click();
  await expect(avatar.locator('img')).not.toHaveAttribute('src', ORCHESTRATOR_PHOTO);
  await page.getByTestId('profile-photo').click();
  await page.getByRole('menuitem', { name: 'Remove my photo' }).click();
  await expect(page.getByTestId('profiles-notice')).toContainText('Photo removed. The plugin’s own photo shows');
  await expect(avatar.locator('img')).toHaveAttribute('src', ORCHESTRATOR_PHOTO);
});

test('a photo is an SVG: a PNG is refused before it is sent, and an SVG file is set', async ({ page }) => {
  await openProfilesTab(page);
  await page.getByTestId('profile-row-greenfield-seo').click();
  await page.getByTestId('profiles-edit-details').click();
  const dialog = page.getByTestId('profiles-details-dialog');
  await expect(page.getByTestId('profiles-details-upload')).toHaveText('Upload SVG…');
  await expect(page.getByTestId('profiles-details-photo-file')).toHaveAttribute('accept', '.svg,image/svg+xml');
  await page.getByTestId('profiles-details-photo-file').setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) });
  await expect(dialog.getByRole('alert')).toHaveText('avatar.png isn\'t an SVG. Profile photos are SVG files only: choose a .svg file, or pick a sample.');
  // SAFETY: installElectronApiMock adds this control before the app loads.
  const calls = () => page.evaluate(() => (window as typeof window & { __paneTestElectronMock: { getProfilesCalls: () => string[] } }).__paneTestElectronMock.getProfilesCalls());
  expect(await calls()).not.toContain('setPhoto');
  const avatar = dialog.getByTestId('profile-avatar');
  await expect(avatar).toHaveAttribute('data-avatar', 'initials');
  // A .svg whose text isn't an SVG: Agent Farm refuses it and says why.
  await page.getByTestId('profiles-details-photo-file').setInputFiles({ name: 'notes.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('just some text') });
  await expect(dialog.getByRole('alert')).toContainText('isn\'t an SVG image');
  await page.getByTestId('profiles-details-photo-file').setInputFiles({ name: 'seo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(ORCHESTRATOR_SVG) });
  await expect(avatar).toHaveAttribute('data-avatar', 'picture');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(page.getByTestId('profiles-details-initials')).toBeEnabled();
});

test('Enter on the sidebar\'s Profiles row puts keyboard focus on the first profile', async ({ page }) => {
  await openProfilesTab(page);
  await page.getByTestId('profiles-nav').click();
  await expect(page.getByTestId('profiles-view')).toHaveCount(0);
  await page.getByTestId('profiles-nav').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('profile-row-greenfield-orchestrator')).toBeFocused();
});

test('a change made outside Pane shows in the open file and the tree', async ({ page }) => {
  await openProfilesTab(page);
  await page.getByTestId('profile-row-greenfield-business').click();
  await page.getByTestId('profiles-file-agents/business.md').click();
  const preview = page.getByTestId('profiles-markdown-preview');
  await expect(preview).toContainText('Answer new tickets');
  await writeOnDisk(page, 'greenfield', 'agents/business.md', '---\nharness: claude\n---\n\n# Support\n\nMarker: KUMQUAT\n');
  await expect(preview).toContainText('Marker: KUMQUAT', { timeout: 8000 });
  await expect(page.getByTestId('profiles-disk-changed')).toHaveCount(0);
  // A reference removed on disk leaves the tree.
  await page.getByTestId('profiles-tree-business/references').click();
  await expect(page.getByTestId('profiles-file-references/business/tone.md')).toBeVisible();
  await writeOnDisk(page, 'greenfield', 'references/business/tone.md', null);
  await expect(page.getByTestId('profiles-file-references/business/tone.md')).toHaveCount(0, { timeout: 8000 });
});

test('with unsaved edits, a change on disk keeps them and asks: reload, or keep mine', async ({ page }) => {
  await openProfilesTab(page);
  await page.getByTestId('profile-row-greenfield-seo').click();
  await page.getByTestId('profiles-file-agents/seo.md').click();
  await page.getByTestId('profiles-edit').click();
  await setEditorText(page, '# Mine\n');
  await writeOnDisk(page, 'greenfield', 'agents/seo.md', '# Theirs\n');
  const notice = page.getByTestId('profiles-disk-changed');
  await expect(notice).toContainText('changed outside Pane', { timeout: 8000 });
  await expect.poll(() => editorText(page)).toBe('# Mine\n');
  await page.getByTestId('profiles-disk-keep').click();
  await expect(notice).toHaveCount(0);
  await expect.poll(() => editorText(page)).toBe('# Mine\n');
  await writeOnDisk(page, 'greenfield', 'agents/seo.md', '# Theirs again\n');
  await expect(notice).toBeVisible({ timeout: 8000 });
  await page.getByTestId('profiles-disk-reload').click();
  await expect(notice).toHaveCount(0);
  await expect.poll(() => editorText(page)).toBe('# Theirs again\n');
});

/** build-box has every save; travel-laptop is offline and gets one when it reconnects (PR 6). */
const SYNC: ProfileSyncStatus = { running: false, lastSyncAt: 1, computers: [
  { key: 'build', id: 'b', name: 'build-box', state: 'up-to-date', waiting: [] },
  { key: 'travel', id: 't', name: 'travel-laptop', state: 'offline', waiting: ['business'] },
] };

for (const theme of ['light', 'dark']) {
  test(`Sync shows each computer's state and sends every profile again; a save says where it goes (PR 6, ${theme})`, async ({ page }) => {
    await openProfilesTab(page, { theme, sync: SYNC });
    await expect(page.getByTestId('profiles-sync-status')).toHaveText('Synced to build-box · travel-laptop gets 1 change when it reconnects');
    if (shotsDir) await page.screenshot({ path: `${shotsDir}/sync7-footer-${theme}.png` });
    await page.getByTestId('profiles-sync').click();
    const sheet = page.getByTestId('profiles-sync-sheet');
    await expect(sheet.getByRole('heading', { name: 'Sync profiles now' })).toBeVisible();
    await expect(page.getByTestId('profiles-sync-row-build-box')).toContainText('Up to date (every save is pushed)');
    await expect(page.getByTestId('profiles-sync-row-travel-laptop')).toContainText('Offline: gets 1 change when it reconnects');
    await expect(page.getByTestId('profiles-sync-now')).toBeFocused();
    await expectNoAxeViolations(page, { include: '[data-testid="profiles-sync-sheet"]' });
    await shot(page, `sync7-sheet-${theme}`);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('profiles-notice')).toHaveText('Sent all profiles to build-box; travel-laptop gets them when it reconnects.');
    await expect(sheet).toHaveCount(0);

    await page.getByTestId('profile-row-greenfield-business').click();
    await page.getByTestId('profiles-file-agents/business.md').click();
    await page.getByTestId('profiles-edit').click();
    await page.keyboard.press('End');
    await (await editorInput(page)).pressSequentially('\nMarker: X');
    await page.keyboard.press(`${await editorMod(page)}+s`);
    await expect(page.getByTestId('profiles-notice')).toHaveText('Saved greenfield/agents/business.md. Sending it to build-box; travel-laptop gets it when it reconnects. 2 Sessions can reload it.');
    await shot(page, `sync7-saved-${theme}`);
  });
}

// #1740 review F-3: an edited greenfield this Agent Farm rejected was saved aside and replaced.
const RECOVERED: ProfileRecovery = {
  id: 'greenfield-0.0.46-2026-11-27T10-00-00-000Z',
  plugin: 'greenfield',
  folder: '/Users/you/.pane/agent-farm/recovered/greenfield-0.0.46-2026-11-27T10-00-00-000Z',
};

const profilesCalls = (page: Page) =>
  // SAFETY: installElectronApiMock adds this control before the app loads.
  page.evaluate(() => (window as typeof window & { __paneTestElectronMock: { getProfilesCalls: () => string[] } }).__paneTestElectronMock.getProfilesCalls());

for (const theme of ['light', 'dark']) {
  test(`a plugin Pane saved aside shows a notice once: Open folder opens it, and dismissed it stays gone (${theme})`, async ({ page }) => {
    await openProfilesTab(page, { theme, recovered: [RECOVERED] });
    const notice = page.getByTestId(`profiles-recovery-${RECOVERED.id}`);
    await expect(notice).toHaveText(`Your edits to greenfield didn't work with this version of Agent Farm. They're saved in ${RECOVERED.folder}.Open folder`);
    await shot(page, `recovery-notice-${theme}`);
    await expectNoAxeViolations(page, { include: `[data-testid="profiles-recovery-${RECOVERED.id}"]` });
    await notice.getByRole('button', { name: 'Open folder' }).click();
    await expect.poll(() => profilesCalls(page)).toContain('openRecovery');
    await expect(notice).toBeVisible();
    await notice.getByRole('button', { name: 'Dismiss the notice about greenfield' }).click();
    await expect(notice).toHaveCount(0);
    expect(await profilesCalls(page)).toContain('dismissRecovery');
    // Leaving and coming back reads the list again, and the notice doesn't return.
    await page.getByTestId('profiles-nav').click();
    await page.getByTestId('profiles-nav').click();
    await expect(page.getByTestId('profiles-view')).toBeVisible();
    await expect(page.getByTestId('profile-row-greenfield-orchestrator')).toBeVisible();
    await expect(page.getByTestId(`profiles-recovery-${RECOVERED.id}`)).toHaveCount(0);
  });
}

// D-518: the sidebar list round 5 added under Profiles is gone. Profiles is one sidebar item; the screen lists
// the profiles, and a profile's back arrow returns to All profiles.
test('Profiles is one sidebar item that opens the Profiles screen; a profile\'s back arrow returns to All profiles, and the tree sits on the right (D-518)', async ({ page }) => {
  await openProfilesTab(page, { pins: ['greenfield/business'] });
  const nav = page.getByTestId('profiles-nav');
  await expect(nav).toHaveAttribute('aria-pressed', 'true');
  // No list under the item: no profile rows, no New profile row; Sessions follow straight after.
  await expect(page.getByTestId('profiles-sidebar')).toHaveCount(0);
  await expect(page.getByTestId('sidebar').locator('[data-sidebar-key^="profile:"]')).toHaveCount(0);
  await expect(page.getByTestId('sidebar').locator('[data-sidebar-key="profiles-new"]')).toHaveCount(0);
  const navBox = await nav.boundingBox();
  const sessionsBox = await page.getByTestId('sessions-section-header').boundingBox();
  expect(sessionsBox!.y - (navBox!.y + navBox!.height)).toBeLessThan(40);
  // The screen lists the profiles, pinned first.
  await expect(page.getByTestId('profiles-list')).toBeVisible();
  await expect(page.getByTestId('profile-row-greenfield-business')).toBeVisible();
  await page.getByTestId('profile-row-greenfield-orchestrator').click();
  await expect(page.getByTestId('profiles-title')).toHaveText('Orchestrator');
  // A back arrow in the top bar, left of the title, returns to All profiles.
  const back = page.getByTestId('profiles-back');
  await expect(back).toHaveAccessibleName('All profiles');
  const backBox = await back.boundingBox();
  const titleBox = await page.getByTestId('profiles-title').boundingBox();
  expect(backBox!.x).toBeLessThan(titleBox!.x);
  await back.click();
  await expect(page.getByTestId('profiles-list')).toBeVisible();
  await page.getByTestId('profile-row-greenfield-orchestrator').click();
  // The tree is a right sidebar beside the file.
  const tree = await page.getByTestId('profiles-tree').boundingBox();
  const file = await page.getByTestId('profiles-editor-pane').boundingBox();
  expect(tree!.x).toBeGreaterThan(file!.x);
  expect(tree!.width).toBeCloseTo(260, 0);
  await page.getByTestId('profiles-tree-orchestrator/instructions').click();
  await page.getByTestId('profiles-file-instructions/standing-rules.md').click();
  await expect(page.getByTestId('profiles-path')).toHaveText('instructions/standing-rules.md');
  // Esc also goes back to the list; the item, clicked again, leaves Profiles.
  await backToList(page);
  await nav.click();
  await expect(page.getByTestId('profiles-view')).toHaveCount(0);
  await expect(nav).toHaveAttribute('aria-pressed', 'false');
});

test('with Profiles off, there is no Profiles row or page, and nothing reads profiles', async ({ page }) => {
  await installProfiles(page, { on: false });
  await expect(page.getByTestId('sessions-section-header')).toBeVisible();
  await expect(page.getByTestId('profiles-nav')).toHaveCount(0);
  await expect(page.getByTestId('profiles-sidebar')).toHaveCount(0);
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  await expect(page.getByTestId('compact-profiles')).toHaveCount(0);
  // SAFETY: installElectronApiMock adds this control before the app loads.
  const calls = await page.evaluate(() => (window as typeof window & { __paneTestElectronMock: { getProfilesCalls: () => string[] } }).__paneTestElectronMock.getProfilesCalls());
  expect(calls).toEqual([]);
});

test('the Profiles row opens Profiles and, clicked again, returns to where you were', async ({ page }) => {
  await openProfilesTab(page);
  await expect(page.getByTestId('profiles-nav')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('profiles-nav').click();
  await expect(page.getByTestId('profiles-view')).toHaveCount(0);
});

for (const theme of ['light', 'dark']) {
  test(`screens (${theme})`, async ({ page }) => {
    test.skip(!shotsDir, 'Set PANE_PROFILES_SHOTS to save the review screenshots.');
    await openProfilesTab(page, { theme, pins: ['greenfield/orchestrator', 'greenfield/business'] });
    await shot(page, `page-list-${theme}`);
    await page.getByTestId('profile-row-greenfield-orchestrator').click();
    await expect(page.getByTestId('profiles-html-preview')).toBeVisible();
    await shot(page, `page-cover-custom-${theme}`);
    await page.getByTestId('profiles-tree-orchestrator/sub:designer').click();
    await shot(page, `page-tree-subagent-${theme}`);
    // The agent tree open down to the implementer ↔ reviewer cycle, on the launch link's cover.
    await page.getByTestId('profiles-tree-orchestrator/sub:implementer').click();
    await page.getByTestId('profiles-tree-orchestrator/sub:implementer/subagents').click();
    await page.getByTestId('profiles-tree-orchestrator/sub:implementer/sub:reviewer').click();
    await page.getByTestId('profiles-tree-orchestrator/sub:implementer/sub:reviewer/subagents').click();
    await expect(page.getByTestId('profiles-tree-mark-cycle')).toBeVisible();
    await expect(page.getByTestId('profiles-cover-command')).toBeVisible();
    await shot(page, `page-tree-links-${theme}`);
    await page.getByTestId('profiles-tree-orchestrator/sub:implementer/sub:reviewer/sub:implementer').click();
    await expect(page.getByTestId('profiles-cover-cycle')).toBeVisible();
    await shot(page, `page-tree-cycle-${theme}`);
    await page.getByTestId('profiles-tree-orchestrator/sub:designer').click();
    await page.getByTestId('profiles-file-agents/designer.md').click();
    await expect(page.getByTestId('profiles-front-matter')).toContainText('ui-mockup');
    await shot(page, `page-md-preview-${theme}`);
    await page.getByTestId('profiles-tree-orchestrator/settings').click();
    await page.getByTestId('profiles-file-profiles/orchestrator.yaml').click();
    await expect(page.getByTestId('profiles-yaml-preview')).toContainText('variants');
    await shot(page, `page-yaml-preview-${theme}`);
    await page.getByTestId('profiles-edit').click();
    await shot(page, `page-edit-${theme}`);
    await page.getByTestId('profiles-cancel').click();
    await openProfile(page, 'greenfield', 'business');
    await expect(page.getByTestId('profiles-generated-cover')).toBeVisible();
    await shot(page, `page-cover-generated-${theme}`);
    await page.getByTestId('profiles-edit-details').click();
    await shot(page, `page-details-${theme}`);
    await page.getByTestId('profiles-details-photo-file').setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) });
    await expect(page.getByTestId('profiles-details-dialog').getByRole('alert')).toBeVisible();
    await shot(page, `page-details-png-refused-${theme}`);
    await page.keyboard.press('Escape');
    await page.getByTestId('profiles-file-agents/business.md').click();
    await page.getByTestId('profiles-edit').click();
    await setEditorText(page, '# Support\n\nMy edit, not saved yet.\n');
    await writeOnDisk(page, 'greenfield', 'agents/business.md', '# Support\n\nAn agent changed this.\n');
    await expect(page.getByTestId('profiles-disk-changed')).toBeVisible({ timeout: 8000 });
    await shot(page, `page-disk-changed-${theme}`);
  });
}

/** Every panel the renderer created, in order. */
async function panelCreates(page: Page): Promise<JsonObject[]> {
  // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
  return page.evaluate(() => (window as typeof window & { __paneTestElectronMock: { getPanelCreates: () => JsonObject[] } }).__paneTestElectronMock.getPanelCreates());
}

/** Opens the Pane in Session s1, then Profiles from there, so a tree's tab has a Pane to open in. */
async function openProfilesFromPane(page: Page, theme = 'light'): Promise<void> {
  await installProfiles(page, { theme, pane: true });
  await page.getByRole('button', { name: 'Expand Session profiles plan Panes', exact: true }).click();
  await page.getByRole('button', { name: 'feature/onboarding', exact: true }).first().click();
  await expect(page.getByTestId('profiles-nav')).toBeVisible();
  await page.getByTestId('profiles-nav').click();
  await expect(page.getByTestId('profiles-view')).toBeVisible();
  await page.getByTestId('profile-row-greenfield-orchestrator').click();
}

test('a launch or process agent opens in a tab of the Pane you came from, with its listed command (T-83 P4)', async ({ page }) => {
  await openProfilesFromPane(page);
  const tree = page.getByRole('tree', { name: 'greenfield/orchestrator files' });
  // Launch and process rows carry the action; an agent inside its parent doesn't.
  await expect(tree.getByTestId('profiles-tree-tab-orchestrator/sub:planner')).toHaveAttribute('title', /^Open Planner in a tab in feature\/onboarding \((⌘↩|Ctrl\+Enter)\)$/);
  await expect(tree.getByTestId('profiles-tree-tab-orchestrator/sub:advisor')).toHaveCount(1);
  await expect(tree.getByTestId('profiles-tree-tab-orchestrator/sub:explorer')).toHaveCount(0);
  await expect(tree.getByTestId('profiles-tree-tab-orchestrator/sub:designer')).toHaveCount(0);
  // Hidden until the row is hovered or chosen.
  await expect(tree.getByTestId('profiles-tree-tab-orchestrator/sub:planner')).toHaveCSS('opacity', '0');
  await tree.getByTestId('profiles-tree-orchestrator/sub:planner').hover();
  await expect(tree.getByTestId('profiles-tree-tab-orchestrator/sub:planner')).toHaveCSS('opacity', '1');
  await expectNoAxeViolations(page, { include: '[data-testid="profiles-tree"]' });

  const before = (await panelCreates(page)).length;
  await tree.getByTestId('profiles-tree-tab-orchestrator/sub:planner').click();
  await expect.poll(async () => (await panelCreates(page)).length).toBe(before + 1);
  const created = (await panelCreates(page)).at(-1);
  expect(created).toMatchObject({ sessionId: TAB_PANE, type: 'terminal', title: 'Planner', state: { customState: { initialCommand: 'agent-farm run greenfield/planner --agent-only' } } });
  // Pane shows that Pane with the new tab in front; the row's own click didn't also open the cover.
  await expect(page.getByTestId('profiles-view')).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /Planner/ })).toHaveAttribute('aria-selected', 'true');
});

test('the cover and ⌘↩ open the agent in a tab too (T-83 P4)', async ({ page }) => {
  await openProfilesFromPane(page);
  const tree = page.getByRole('tree', { name: 'greenfield/orchestrator files' });
  await tree.getByTestId('profiles-tree-orchestrator/sub:qa-and-fix').click();
  await expect(page.getByTestId('profiles-cover-tab-pane')).toHaveText('in feature/onboarding');
  await page.getByTestId('profiles-cover-open-tab').click();
  await expect.poll(async () => (await panelCreates(page)).at(-1)?.title).toBe('QA and fix');
  await expect(page.getByRole('tab', { name: /QA and fix/ })).toHaveAttribute('aria-selected', 'true');

  // ⌘↩ (Ctrl+Enter) on a row: from the tree's keyboard.
  await page.getByTestId('profiles-nav').click();
  await tree.getByTestId('profiles-tree-orchestrator/sub:advisor').focus();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(async () => (await panelCreates(page)).at(-1)?.title).toBe('Advisor');
  expect((await panelCreates(page)).at(-1)).toMatchObject({ state: { customState: { initialCommand: 'agent-farm run greenfield/advisor' } } });
});

test('an agent whose cover is its own file opens in a tab from the cover header (T-83 P4, review F-4)', async ({ page }) => {
  await installProfiles(page, { pane: true, plannerCover: true });
  await page.getByRole('button', { name: 'Expand Session profiles plan Panes', exact: true }).click();
  await page.getByRole('button', { name: 'feature/onboarding', exact: true }).first().click();
  await page.getByTestId('profiles-nav').click();
  await page.getByTestId('profile-row-greenfield-orchestrator').click();
  const tree = page.getByRole('tree', { name: 'greenfield/orchestrator files' });
  await tree.getByTestId('profiles-tree-orchestrator/sub:planner').click();
  await expect(page.getByTestId('profiles-cover-note')).toHaveText('From the subagent’s profile: covers/business.html');
  await expect(page.getByTestId('profiles-cover-open-tab')).toHaveAttribute('title', 'Open Planner in a tab in feature/onboarding');
  await page.getByTestId('profiles-cover-open-tab').click();
  await expect.poll(async () => (await panelCreates(page)).at(-1)?.title).toBe('Planner');
  await expect(page.getByRole('tab', { name: /Planner/ })).toHaveAttribute('aria-selected', 'true');
});

test('with no Pane to open in, the tab action says so and starts nothing (T-83 P4)', async ({ page }) => {
  await openProfilesTab(page);
  await page.getByTestId('profile-row-greenfield-orchestrator').click();
  const tree = page.getByRole('tree', { name: 'greenfield/orchestrator files' });
  await tree.getByTestId('profiles-tree-orchestrator/sub:planner').click();
  await expect(page.getByTestId('profiles-cover-tab-pane')).toHaveText('Open a Pane first: the tab opens in the Pane you came from');
  const before = (await panelCreates(page)).length;
  await tree.getByTestId('profiles-tree-tab-orchestrator/sub:planner').click();
  await expect(page.getByTestId('profiles-notice')).toHaveText('Pane didn’t open Planner: no Pane is open to put its tab in. Open a Pane, then come back to Profiles and try again.');
  expect((await panelCreates(page)).length).toBe(before);
  await expect(page.getByTestId('profiles-view')).toBeVisible();
});

// PANE_PROFILES_SHOTS=<dir> saves the tab action, the opened tab and the no-Pane notice, light and dark (T-83 P4).
for (const theme of ['light', 'dark']) {
  test(`tab action screenshots, ${theme}`, async ({ page }) => {
    test.skip(!shotsDir, 'set PANE_PROFILES_SHOTS to save screenshots');
    await openProfilesFromPane(page, theme);
    const tree = page.getByRole('tree', { name: 'greenfield/orchestrator files' });
    await tree.getByTestId('profiles-tree-orchestrator/sub:planner').click();
    await tree.getByTestId('profiles-tree-orchestrator/sub:qa-and-fix').hover();
    await shot(page, `tab-action-tree-${theme}`);
    await page.getByTestId('profiles-cover-open-tab').click();
    await expect(page.getByRole('tab', { name: /Planner/ })).toHaveAttribute('aria-selected', 'true');
    await shot(page, `tab-opened-${theme}`);
  });

  test(`tab action no-Pane notice screenshot, ${theme}`, async ({ page }) => {
    test.skip(!shotsDir, 'set PANE_PROFILES_SHOTS to save screenshots');
    await openProfilesTab(page, { theme });
    await page.getByTestId('profile-row-greenfield-orchestrator').click();
    await page.getByTestId('profiles-tree-orchestrator/sub:planner').click();
    await page.getByTestId('profiles-tree-tab-orchestrator/sub:planner').click();
    await expect(page.getByTestId('profiles-notice')).toBeVisible();
    await shot(page, `tab-no-pane-${theme}`);
  });
}

test('the open file\'s folder closes and opens again, and the file stays selected (build 8 feedback 4)', async ({ page }) => {
  await openProfilesTab(page);
  await page.getByTestId('profile-row-greenfield-orchestrator').click();
  const tree = page.getByRole('tree', { name: 'greenfield/orchestrator files' });
  const folderRow = tree.getByTestId('profiles-tree-orchestrator/instructions');
  const fileRow = tree.getByTestId('profiles-file-instructions/standing-rules.md');
  await folderRow.click();
  await fileRow.click();
  await expect(page.getByTestId('profiles-path')).toHaveText('instructions/standing-rules.md');
  // Its folder closes: the file hides, and the page still shows it.
  await folderRow.click();
  await expect(folderRow).toHaveAttribute('aria-expanded', 'false');
  await expect(fileRow).toHaveCount(0);
  await expect(page.getByTestId('profiles-path')).toHaveText('instructions/standing-rules.md');
  // ← on the folder keeps it closed; → opens it with the file still selected.
  await folderRow.focus();
  await page.keyboard.press('ArrowRight');
  await expect(fileRow).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(fileRow).toHaveCount(0);
  // A subagent's folder holding the shown file closes too, from its chevron.
  await tree.getByTestId('profiles-tree-orchestrator/sub:designer').click();
  await tree.getByTestId('profiles-file-agents/designer.md').click();
  await tree.getByTestId('profiles-tree-orchestrator/sub:designer').locator('[role="presentation"]').first().click();
  await expect(tree.getByTestId('profiles-file-agents/designer.md')).toHaveCount(0);
  await expect(page.getByTestId('profiles-path')).toHaveText('agents/designer.md');
});

test('Markdown reads at the chat\'s text size in a reading column (build 8 feedback 1 and 2)', async ({ page }) => {
  await openProfilesTab(page);
  await page.getByTestId('profile-row-greenfield-orchestrator').click();
  const tree = page.getByRole('tree', { name: 'greenfield/orchestrator files' });
  await tree.getByTestId('profiles-tree-orchestrator/instructions').click();
  await tree.getByTestId('profiles-file-instructions/standing-rules.md').click();
  const paragraph = page.getByTestId('profiles-markdown-preview').locator('p').first();
  await expect(paragraph).toBeVisible();
  const read = await paragraph.evaluate(element => {
    const style = getComputedStyle(element);
    const root = getComputedStyle(document.documentElement);
    return {
      fontSize: style.fontSize,
      lineHeight: parseFloat(style.lineHeight) / parseFloat(style.fontSize),
      width: element.getBoundingClientRect().width,
      chatSize: root.getPropertyValue('--chat-message-font-size').trim(),
      chatLine: root.getPropertyValue('--chat-message-line-height').trim(),
    };
  });
  // The chat's own tokens, so a change to the chat's text changes this too.
  expect(read.chatSize).toBe('16px');
  expect(read.chatLine).toBe('1.5');
  expect(read.fontSize).toBe(read.chatSize);
  expect(read.lineHeight).toBeCloseTo(Number(read.chatLine), 2);
  // The reading column caps at 56rem; a 1440 px window leaves less room than that, so it fills it.
  expect(read.width).toBeLessThanOrEqual(56 * 16);
  expect(read.width).toBeGreaterThan(36 * 16);
});

test('Markdown, a cover file and a generated cover share one centred 56rem column, the width of an HTML plan (build 9 feedback 2 and 3)', async ({ page }) => {
  await openProfilesTab(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  // Its width, and how far it sits from centre, inside the pane that holds it.
  const column = (locator: Locator, pane: Locator) => Promise.all([locator.boundingBox(), pane.boundingBox()]).then(([box, outer]) => {
    if (!box || !outer) throw new Error('The column is not on screen.');
    return { width: box.width, offCentre: Math.abs((box.x + box.width / 2) - (outer.x + outer.width / 2)) };
  });
  const filePane = page.getByTestId('profiles-editor-pane');
  // A profile's own cover shares its pane with About (T-164), so it centres in what's left.
  const coverArea = page.getByTestId('profiles-cover-area');

  // A cover file: the frame leaves the page's own 32 px margins, so its text runs 56rem wide.
  await page.getByTestId('profile-row-greenfield-orchestrator').click();
  const frame = page.getByTestId('profiles-html-preview');
  await expect(page.frameLocator('[data-testid="profiles-html-preview"]').getByRole('heading', { name: 'Greenfield orchestrator' })).toBeVisible();
  const frameBox = await column(frame, coverArea);
  expect(frameBox.width).toBeCloseTo(60 * 16, 0);
  expect(frameBox.offCentre).toBeLessThan(2);
  const textWidth = await frame.evaluate(element => {
    // SAFETY: the locator is the preview's <iframe>.
    const heading = (element as HTMLIFrameElement).contentDocument?.querySelector('h1');
    return heading?.getBoundingClientRect().width ?? 0;
  });
  expect(textWidth).toBeCloseTo(56 * 16, 0);

  // A Markdown file.
  const tree = page.getByRole('tree', { name: 'greenfield/orchestrator files' });
  await tree.getByTestId('profiles-tree-orchestrator/instructions').click();
  await tree.getByTestId('profiles-file-instructions/standing-rules.md').click();
  const markdown = await column(page.getByTestId('profiles-markdown-preview').locator('.markdown-preview').first(), filePane);
  expect(markdown.width).toBeCloseTo(56 * 16, 0);
  expect(markdown.offCentre).toBeLessThan(2);

  // The cover Pane makes for a profile without a cover file.
  await openProfile(page, 'greenfield', 'business');
  const generated = await column(page.getByTestId('profiles-cover-column'), coverArea);
  expect(generated.width).toBeCloseTo(56 * 16, 0);
  expect(generated.offCentre).toBeLessThan(2);
});

test('⌘F finds in a previewed file and in Edit, with next and previous (build 8 feedback 3)', async ({ page }) => {
  await openProfilesTab(page);
  await page.getByTestId('profile-row-greenfield-orchestrator').click();
  const tree = page.getByRole('tree', { name: 'greenfield/orchestrator files' });
  await tree.getByTestId('profiles-tree-orchestrator/instructions').click();
  await tree.getByTestId('profiles-file-instructions/standing-rules.md').click();
  const preview = page.getByTestId('profiles-markdown-preview');
  await preview.click({ position: { x: 4, y: 4 } });
  await page.keyboard.press('ControlOrMeta+f');
  const find = page.getByRole('search', { name: 'Find in tab' });
  await expect(find).toBeVisible();
  await page.keyboard.type('person');
  // "person" appears three times in the rules.
  await expect(find).toContainText('1 of 3');
  await page.keyboard.press('Enter');
  await expect(find).toContainText('2 of 3');
  await page.keyboard.press('Shift+Enter');
  await expect(find).toContainText('1 of 3');
  await find.getByRole('button', { name: 'Next match' }).click();
  await expect(find).toContainText('2 of 3');
  // Esc closes find and leaves the file open.
  await page.getByRole('textbox', { name: 'Find' }).press('Escape');
  await expect(find).toHaveCount(0);
  await expect(page.getByTestId('profiles-path')).toHaveText('instructions/standing-rules.md');
  // In Edit, the editor's own find takes ⌘F, as in a file tab; Pane's bar stays closed.
  await page.getByTestId('profiles-edit').click();
  const editor = page.getByTestId('profiles-editor');
  await expect(editor.locator('.monaco-editor')).toBeVisible({ timeout: 30_000 });
  await editorInput(page);
  await page.keyboard.press(`${await editorMod(page)}+f`);
  await expect(editor.locator('.find-widget.visible')).toBeVisible();
  await page.keyboard.type('person');
  await expect(editor.locator('.find-widget .matchesCount')).toHaveText('1 of 3');
  await expect(find).toHaveCount(0);
  // Esc closes the editor's find first, then a second Esc leaves Edit.
  await page.keyboard.press('Escape');
  await expect(editor.locator('.find-widget.visible')).toHaveCount(0);
  await expect(editor).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
});

// PANE_PROFILES_SHOTS=<dir> saves the file viewer after build 8's feedback, light and dark: the Markdown
// reading column at the chat's text size (and larger, as a bigger text size zooms the window), find in
// the preview and in Edit, and the open file's folder collapsed.
for (const theme of ['light', 'dark']) {
  test(`file viewer screenshots, ${theme}`, async ({ page }) => {
    test.skip(!shotsDir, 'set PANE_PROFILES_SHOTS to save screenshots');
    await openProfilesTab(page, { theme });
    await page.getByTestId('profile-row-greenfield-orchestrator').click();
    const tree = page.getByRole('tree', { name: 'greenfield/orchestrator files' });
    await tree.getByTestId('profiles-tree-orchestrator/instructions').click();
    await tree.getByTestId('profiles-file-instructions/standing-rules.md').click();
    const preview = page.getByTestId('profiles-markdown-preview');
    await expect(preview.getByRole('heading', { name: 'Standing rules' })).toBeVisible();
    await shot(page, `viewer-markdown-${theme}`);
    await preview.click({ position: { x: 4, y: 4 } });
    await page.keyboard.press('ControlOrMeta+f');
    await page.keyboard.type('person');
    await page.keyboard.press('Enter');
    await shot(page, `viewer-find-preview-${theme}`);
    // Build 8 has no find here: the keys reach nothing, or type into its editor below.
    const closeFind = page.getByRole('button', { name: 'Close find' });
    if (await closeFind.count()) await closeFind.click();
    await page.getByTestId('profiles-edit').click();
    await page.waitForTimeout(1500);
    await page.keyboard.press(`${await editorMod(page)}+f`);
    await page.keyboard.type('person');
    await shot(page, `viewer-find-edit-${theme}`);
    await page.getByTestId('profiles-cancel').click();
    const discard = page.getByRole('button', { name: 'Discard', exact: true });
    if (await discard.count()) await discard.click();
    await tree.getByTestId('profiles-tree-orchestrator/instructions').click();
    await shot(page, `viewer-folder-collapsed-${theme}`);
    await tree.getByTestId('profiles-tree-orchestrator/instructions').click();
    await page.evaluate(() => { document.documentElement.style.zoom = '1.3'; });
    await shot(page, `viewer-markdown-larger-${theme}`);
  });
}

// PANE_PROFILES_SHOTS=<dir> saves build 9's reading column on a 1920 px window, light and dark: a Markdown
// file, the profile's cover file and a generated cover. It uses only what build 8 has too, for before/after.
for (const theme of ['light', 'dark']) {
  test(`reading column screenshots, ${theme}`, async ({ page }) => {
    test.skip(!shotsDir, 'set PANE_PROFILES_SHOTS to save screenshots');
    await openProfilesTab(page, { theme });
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.getByTestId('profile-row-greenfield-orchestrator').click();
    await expect(page.frameLocator('[data-testid="profiles-html-preview"]').getByRole('heading', { name: 'Greenfield orchestrator' })).toBeVisible();
    await shot(page, `r5-cover-file-${theme}`);
    const tree = page.getByRole('tree', { name: 'greenfield/orchestrator files' });
    await tree.getByTestId('profiles-tree-orchestrator/instructions').click();
    await tree.getByTestId('profiles-file-instructions/standing-rules.md').click();
    await expect(page.getByTestId('profiles-markdown-preview').getByRole('heading', { name: 'Standing rules' })).toBeVisible();
    await shot(page, `r5-markdown-${theme}`);
    await backToList(page);
    await page.getByTestId('profile-row-greenfield-business').click();
    await expect(page.getByTestId('profiles-generated-cover')).toBeVisible();
    await shot(page, `r5-generated-cover-${theme}`);
  });
}
