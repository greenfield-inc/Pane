import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { COMPACT_HEADLINE_MAX, COMPACT_SHORT_MAX, COMPACT_SUBHEAD_MAX } from '../../../shared/approvalCompact';
import { RUNPANE_CONTRACT } from '../../../shared/types/generatedRunpaneContract';
import { APPROVALS_RULES, APPROVALS_RULES_POINTER, APPROVALS_WAITING_RULES } from './approvalsRules';
import { buildPaneHomeSkill } from './paneHomeSkill';
import { prepareSessionWorkspace } from './sessionWorkspace';
import { SkillCacheManager } from './skillCacheManager';

const bundle = path.join(__dirname, 'paneChatBundle', 'skills');
const read = (file: string) => fs.readFile(file, 'utf8');

/** Wording that would send a worker's or a relayed question through Claude's own card. */
const ASK_USER_QUESTION_INSTRUCTION = /\b(use|call|through|with|via|put [^.]* through)\s+(the\s+)?`?AskUserQuestion`?|harness question tool/i;

function expectNoAskUserQuestionInstruction(text: string, where: string): void {
  for (const sentence of text.replace(/\s+/g, ' ').split(/(?<=[.;:])\s/)) {
    if (!/AskUserQuestion|harness question tool/i.test(sentence)) continue;
    // Naming it to forbid it ("never", "not", "don't") is fine; telling an agent to use it is not.
    if (/\b(never|not|don't|no)\b/i.test(sentence)) continue;
    expect(sentence, where).not.toMatch(ASK_USER_QUESTION_INSTRUCTION);
  }
}

describe('Pane approvals rules: one text everywhere an agent learns to ask (D-342.1, D-347)', () => {
  const previousPaneDir = process.env.PANE_DIR;
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-approvals-rules-'));
    process.env.PANE_DIR = root;
  });

  afterEach(async () => {
    if (previousPaneDir === undefined) delete process.env.PANE_DIR;
    else process.env.PANE_DIR = previousPaneDir;
    await fs.rm(root, { recursive: true, force: true });
  });

  it('points every copy of the generated pane-orchestrator skill at the section', async () => {
    const manager = new SkillCacheManager();
    await manager.ensurePaneChatGuide();
    for (const file of [manager.paneChatOrchestratorSkillPath, manager.codexPaneOrchestratorSkillPath, manager.claudePaneOrchestratorSkillPath, manager.cursorPaneOrchestratorRulePath]) {
      const text = await read(file);
      expect(text, file).toContain('"Asking the person in Pane"');
      expect(text, file).not.toContain(APPROVALS_RULES);
      expectNoAskUserQuestionInstruction(text, file);
    }
  });

  it('keeps the bundled pane-orchestration guide\'s marked blocks the same as the source', async () => {
    const text = await read(path.join(bundle, 'pane-orchestration', 'SKILL.md'));
    const block = /<!-- approvals-rules:start[^>]*-->\n([\s\S]*?)\n<!-- approvals-rules:end -->/.exec(text)?.[1];
    expect(block, 'Copy APPROVALS_RULES from approvalsRules.ts between the approvals-rules markers').toBe(APPROVALS_RULES);
    const waiting = /<!-- approvals-waiting:start[^>]*-->\n([\s\S]*?)\n<!-- approvals-waiting:end -->/.exec(text)?.[1];
    expect(waiting, 'Copy APPROVALS_WAITING_RULES from approvalsRules.ts between the approvals-waiting markers').toBe(APPROVALS_WAITING_RULES);
    expectNoAskUserQuestionInstruction(text.replace(APPROVALS_RULES, ''), 'pane-orchestration/SKILL.md');
  });

  it('sends each Session\'s orchestrator to the section in the installed guide, which carries it whole', async () => {
    const manager = new SkillCacheManager();
    await manager.ensurePaneChatGuide();
    const agents = await read(path.join(prepareSessionWorkspace('approvals-rules'), 'AGENTS.md'));
    const guide = /The full guide is (.+?SKILL\.md)\. Read it before your first dispatch, approval card or cleanup/.exec(agents)?.[1] ?? '';
    expect(await read(guide)).toContain(APPROVALS_RULES);
    expect(agents).toContain('Before your first card, read "Asking the person in Pane" in the guide');
    expect(agents).not.toContain(APPROVALS_RULES);
    expectNoAskUserQuestionInstruction(agents, 'Session AGENTS.md');
  });

  it('carries the section in the pane home skill, under the name the pointer gives', () => {
    const skill = buildPaneHomeSkill();
    expect(skill).toContain(APPROVALS_RULES);
    expect(APPROVALS_RULES.startsWith('## Asking the person in Pane\n')).toBe(true);
    expect(APPROVALS_RULES_POINTER).toContain('"Asking the person in Pane"');
    expectNoAskUserQuestionInstruction(skill.replace(APPROVALS_RULES, ''), 'pane home skill');
  });

  it('points the bundled orchestrate-sessions skill at the section and never relays through Claude\'s card', async () => {
    const skill = await read(path.join(bundle, 'orchestrate-sessions', 'SKILL.md'));
    const relay = await read(path.join(bundle, 'orchestrate-sessions', 'references', 'relay.md'));
    expect(skill).toContain('[references/relay.md](references/relay.md)');
    expect(skill).toContain('"Asking the person in Pane"');
    expect(relay).toContain('"Asking the person in Pane"');
    expect(relay).toContain('## A check, not a pipe');
    expect(relay).toContain('clarify: Q-n → <the person\'s question>');
    expectNoAskUserQuestionInstruction(skill, 'orchestrate-sessions/SKILL.md');
    expectNoAskUserQuestionInstruction(relay, 'orchestrate-sessions/references/relay.md');
  });

  it('gives the same which-card rule in the notify guidance and the managed AGENTS.md block', () => {
    const { notifyGuidance, managedBlock } = RUNPANE_CONTRACT.agentContext;
    const guidance = notifyGuidance.rules.join('\n');
    const block = managedBlock.join('\n');
    for (const [where, text] of [['notifyGuidance', guidance], ['managedBlock', block]] as const) {
      expect(text, where).toContain("Claude's own card (AskUserQuestion)");
      expect(text, where).toContain('approval card');
      expectNoAskUserQuestionInstruction(text, where);
    }
  });

  it('teaches the phone text with the limits Pane enforces and the never list (compact-copy C2)', () => {
    for (const text of [
      `--headline\`, up to ${COMPACT_HEADLINE_MAX} characters`,
      `--subhead\`, up to ${COMPACT_SUBHEAD_MAX}:`,
      `\`short\`, up to ${COMPACT_SHORT_MAX}`,
      '"compact": {"headline": "…", "subhead": "…"}',
      '{"label": "…", "short": "…"}',
      'not `ui info`',
      'Never put a Q-number, #123, a commit hash, a file path or a secret',
    ]) expect(APPROVALS_RULES).toContain(text);
  });

  it('gives the notify tool one good and one bad headline, and the worker its needs_you.compact', () => {
    const notes = RUNPANE_CONTRACT.agentContext.commands.notify.notes.join('\n');
    expect(notes).toContain('--headline "Merge the desktop launch animation?"');
    expect(notes).toContain('not --headline "Q-13 Merge #1848?"');
    const skill = buildPaneHomeSkill();
    expect(skill).toContain('`compact` (`{"headline": "…", "subhead": "…"}`)');
  });

  it('tells the orchestrator to give a relayed worker question a headline', async () => {
    const guide = await read(path.join(bundle, 'pane-orchestration', 'SKILL.md'));
    expect(guide.replace(/\s+/g, ' ')).toContain('A relayed question gets a headline');
  });

  it('catches a text that tells an agent to use AskUserQuestion', () => {
    expect(() => expectNoAskUserQuestionInstruction('Relay the question with AskUserQuestion once the files are open.', 'sample')).toThrow();
    expect(() => expectNoAskUserQuestionInstruction('On Claude, put the questions through the harness question tool.', 'sample')).toThrow();
    expect(() => expectNoAskUserQuestionInstruction("Don't block your turn on AskUserQuestion.", 'sample')).not.toThrow();
  });
});
