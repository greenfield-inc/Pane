import { existsSync, readFileSync, realpathSync, rmSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';
import { agentFarmConfigRoot, installBundledAgentFarm } from './bundledAgentFarm';
import { readProfileSync, syncedPluginEdits } from './profileSyncFile';
import { execFileAsync, tempDir, bundle, agentFarm, type Computer, computer, desktop, SVG, OVERRIDES, setDisplay, removeTempDirs } from '../../test/profileSyncComputers';

removeTempDirs();

describe('profile sync: Pane\'s own plugins', () => {
  /** Really installed on each: an installed copy names its own folder, so one can't stand in for another. */
  const installPanePlugins = async (...computers: Computer[]) => {
    // One after the other: side by side takes as long, and starves the test files running beside this one.
    for (const { paneDir } of computers) await installBundledAgentFarm({ paneDir, bundle, log: () => undefined });
  };

  it('syncs a display override on a Pane plugin without making it edited, and an edit of one as yours', async () => {
    const a = computer('studio', 'a-id');
    const b = computer('build', 'b-id');
    await installPanePlugins(a, b);
    await setDisplay(a, 'greenfield/orchestrator', { title: 'Chief', description: 'Runs the team', photo: SVG('red') });
    await desktop(a, [b]).syncNow();
    const overrides = OVERRIDES(b.paneDir, 'greenfield');
    expect(readFileSync(path.join(overrides, 'orchestrator.svg'), 'utf8')).toBe(SVG('red'));
    expect(readFileSync(path.join(overrides, 'orchestrator.json'), 'utf8')).toBe(readFileSync(path.join(OVERRIDES(a.paneDir, 'greenfield'), 'orchestrator.json'), 'utf8'));
    // Agent Farm on B shows A's title and photo.
    const listed = decodeBoundary(JSON.parse(await agentFarm(b.paneDir, ['profiles', 'list', '--json'])), boundary.object({ profiles: boundary.array(boundary.object({ ref: boundary.string, title: boundary.optional(boundary.string), photo: boundary.optional(boundary.nullable(boundary.string)) })) }));
    const orchestrator = listed.profiles.find(profile => profile.ref === 'greenfield/orchestrator');
    expect(orchestrator).toMatchObject({ title: 'Chief', photo: path.join(realpathSync(overrides), 'orchestrator.svg') });
    expect((await b.editor.list()).plugins.find(plugin => plugin.name === 'greenfield')?.edited).toBe(false);

    // A changes the title and removes the photo: B follows, and the removed photo goes.
    a.clock.now += 60_000;
    await setDisplay(a, 'greenfield/orchestrator', { title: 'Boss', photo: '' });
    await desktop(a, [b]).syncNow();
    expect(readFileSync(path.join(overrides, 'orchestrator.json'), 'utf8')).toContain('Boss');
    expect(existsSync(path.join(overrides, 'orchestrator.svg'))).toBe(false);

    a.clock.now += 60_000;
    const planner = 'agents/orchestrator.md';
    const text = await a.editor.read('greenfield', planner);
    await a.editor.save('greenfield', [{ path: planner, content: `${text}\nMarker: MANGO\n` }]);
    await a.host.recordChange();
    await desktop(a, [b]).syncNow();
    expect(await b.editor.read('greenfield', planner)).toContain('Marker: MANGO');
    expect((await b.editor.list()).plugins.find(plugin => plugin.name === 'greenfield')?.edited).toBe(true);
    expect(await syncedPluginEdits(agentFarmConfigRoot(b.paneDir))).toEqual(new Set(['greenfield']));
    // A Pane update on B keeps the edit that arrived (a missing manifest makes it set up again, as an update does).
    rmSync(path.join(agentFarmConfigRoot(b.paneDir), 'pane-manifest.json'));
    const status = await installBundledAgentFarm({ paneDir: b.paneDir, bundle, profiles: true, log: () => undefined });
    expect(status.edited).toContain('greenfield');
    expect(await b.editor.read('greenfield', planner)).toContain('Marker: MANGO');

    // Restore Pane's version on A brings it back on B too, display override kept.
    a.clock.now += 60_000;
    await a.editor.restore('greenfield');
    await a.host.recordChange();
    await desktop(a, [b]).syncNow();
    expect(await b.editor.read('greenfield', planner)).not.toContain('Marker: MANGO');
    expect((await b.editor.list()).plugins.find(plugin => plugin.name === 'greenfield')?.edited).toBe(false);
    expect(readFileSync(path.join(overrides, 'orchestrator.json'), 'utf8')).toContain('Boss');

    // Clearing the last field removes A's override files, and B's folder goes with them.
    a.clock.now += 60_000;
    await setDisplay(a, 'greenfield/orchestrator', { title: '', description: '' });
    expect(existsSync(path.join(OVERRIDES(a.paneDir, 'greenfield'), 'orchestrator.json'))).toBe(false);
    await desktop(a, [b]).syncNow();
    expect(existsSync(overrides)).toBe(false);
  }, 240_000);

  it('keeps an edited Pane plugin when restoring Pane\'s version of it fails (F-3)', async () => {
    let failInstalls = false;
    const a = computer('studio', 'a-id');
    const b = computer('build', 'b-id', tempDir(), {
      run: async process => {
        if (failInstalls && process.args.includes('install')) throw Object.assign(new Error('install failed'), { stderr: 'error: disk full' });
        return (await execFileAsync(process.executable, process.args, { env: process.env })).stdout;
      },
    });
    await installPanePlugins(a, b);
    const planner = 'agents/orchestrator.md';
    a.clock.now = Date.now() + 60_000;
    await a.editor.save('greenfield', [{ path: planner, content: `${await a.editor.read('greenfield', planner)}\nMarker: MANGO\n` }]);
    await desktop(a, [b]).syncNow();
    expect(await b.editor.read('greenfield', planner)).toContain('Marker: MANGO');
    a.clock.now += 60_000;
    await a.editor.restore('greenfield');
    failInstalls = true;
    await desktop(a, [b]).syncNow();
    expect(await b.editor.read('greenfield', planner)).toContain('Marker: MANGO');
    expect(existsSync(path.join(agentFarmConfigRoot(b.paneDir), 'pane-installing.json'))).toBe(false);
    expect((await readProfileSync(agentFarmConfigRoot(b.paneDir))).plugins.greenfield?.state).toBe('saved');
  }, 240_000);

  it('lets a Pane update replace an arriving edit of a Pane plugin while Profiles is off (F-12)', async () => {
    const a = computer('studio', 'a-id');
    const b = computer('build', 'b-id');
    await installPanePlugins(a, b);
    const planner = 'agents/orchestrator.md';
    a.clock.now = Date.now() + 60_000;
    await a.editor.save('greenfield', [{ path: planner, content: `${await a.editor.read('greenfield', planner)}\nMarker: MANGO\n` }]);
    await desktop(a, [b]).syncNow();
    expect(await b.editor.read('greenfield', planner)).toContain('Marker: MANGO');
    // Profiles off, then an update: the receipt-matching copy is Pane's to replace, as before T-63.
    rmSync(path.join(agentFarmConfigRoot(b.paneDir), 'pane-manifest.json'));
    const status = await installBundledAgentFarm({ paneDir: b.paneDir, bundle, profiles: false, log: () => undefined });
    expect(status.edited).not.toContain('greenfield');
    expect(await b.editor.read('greenfield', planner)).not.toContain('Marker: MANGO');
  }, 240_000);

  it('syncs a cover page added to an otherwise unchanged Pane plugin (F-13)', async () => {
    const a = computer('studio', 'a-id');
    const b = computer('build', 'b-id');
    await installPanePlugins(a, b);
    a.clock.now = Date.now() + 60_000;
    await a.editor.save('greenfield', [{ path: 'covers/orchestrator.md', content: '# Chief planner\n' }]);
    await desktop(a, [b]).syncNow();
    expect(readFileSync(path.join(agentFarmConfigRoot(b.paneDir), 'plugins', 'greenfield', 'covers', 'orchestrator.md'), 'utf8')).toContain('Chief planner');
  }, 240_000);
});
