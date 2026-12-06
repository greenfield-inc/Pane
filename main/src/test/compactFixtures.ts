import type { CompactCard } from '../../../shared/approvalCompact';

/**
 * The six real cards of the compact-copy plan (V-F1), as posted and with the agent's text from the
 * mockup page. The expected cut-down text is the plan's "Cut-down text" column, character for character.
 */
export interface Fixture {
  card: CompactCard;
  agent: { headline: string; subhead: string; words?: string[] };
  cut: { headline: string; subhead: string; words: string[]; open: string | null };
}

const choices = (...labels: string[]) => labels.map(label => ({ label }));

export const FIXTURES = {
  'Q-3': {
    card: {
      title: 'Q-3 Merge #1843 launch polish: no text overlap, light status icons, no skeleton flash',
      context: "Draft, CI green (46 pass), review clean (0 Must/Should). JS only, so it reaches 1.9 phones over the air. The body also asks whether to keep launch D's prelude and finale or match concept D.",
      choices: choices('Merge #1843', 'Hold'),
    },
    agent: { headline: 'Merge the phone launch polish?', subhead: 'Checks pass, review clean. Goes to phones over the air.', words: ['Merge', 'Hold'] },
    cut: { headline: 'Merge launch polish', subhead: 'Draft, CI green, review clean.', words: ['Merge', 'Hold'], open: null },
  },
  'Q-13': {
    card: {
      title: 'Q-13 Merge desktop launch D (#1848)? Review: 0 Must-Fix, 1 Should-Fix, mergeable',
      context: 'CI green. The one Should-Fix: after clicking the Pane mark, focus stays on it instead of returning to the terminal, so the next keys miss and Space replays. Fix rounds are used up.',
      choices: choices('Merge #1848 as is', 'Fix focus, then merge', 'Hold'),
    },
    agent: { headline: 'Merge the desktop launch animation?', subhead: 'Checks pass. One small focus issue would ship as known.', words: ['Merge', 'Fix first', 'Hold'] },
    cut: { headline: 'Merge desktop launch D?', subhead: 'CI green.', words: ['Merge as is', 'Fix focus', 'Hold'], open: 'Open · 3 choices' },
  },
  'Q-14': {
    card: {
      title: 'Q-14 Live Activity plan: approve it, plus what starts it, phone tap and which store build',
      context: 'Six packages: one Session-at-a-glance activity for Lock Screen, StandBy and Watch; the Island stays empty until a question waits; Android the same. Phone first, then computers push and start it.',
      questions: [
        { title: 'Approve the Live Activity plan and start building?', choices: choices('Approve, start with L0', 'Not yet') },
        { title: 'What starts the board?', choices: choices('By itself when agents work or wait', 'Only when I turn it on', 'Only when something needs me') },
        { title: 'Do Approve and Deny on the phone need a second tap?', choices: choices('One tap on the phone', 'A second tap everywhere', 'One tap, 5 s Undo') },
        { title: 'Which store build carries it?', choices: choices('A build of its own', 'With the Watch build', 'With the hold-menu build') },
      ],
    },
    agent: { headline: 'Approve the Lock Screen board plan?', subhead: '4 picks: the plan, what starts it, taps, store build.' },
    cut: { headline: 'Live Activity plan', subhead: 'Six packages: one Session-at-a-glance activity for Lock Screen, StandBy and…', words: [], open: 'Open · 4 questions' },
  },
  'Q-6': {
    card: {
      title: 'Q-6 Pick a borderless glass direction for Pane (phone and desktop)',
      context: 'Three directions with stills beside today and motion at 0.25x. Suggested rollout: desktop first (CSS only), then the phone without blur (OTA), then real phone blur (native, store build).',
      choices: choices('Quiet base + Float overlays', '1 Float everywhere', '2 Layers', '3 Quiet only'),
    },
    agent: { headline: 'Pick the new glass look for Pane', subhead: '4 looks with stills and motion. One is recommended.' },
    cut: { headline: 'Pick a borderless glass direction for…', subhead: 'Three directions with stills beside today and motion at 0.25x.', words: ['Quiet base +', '1 Float', '2 Layers', '3 Quiet only'], open: 'Open · 4 choices' },
  },
  'Q-7': {
    card: {
      title: 'Q-7 Desktop launch D (#1848): spend one more fix round on 3 small QA issues?',
      context: 'Its 3 fix rounds are used. QA found title-bar buttons dark for ~1 s on every light-theme first launch (Windows/Linux), a cut instead of a fade on very slow machines, and a blink on double-click.',
      choices: choices('One more round', 'Accept as is', 'Re-plan'),
    },
    agent: { headline: 'Fix 3 small launch issues first?', subhead: 'Out of fix rounds. All 3 issues are minor.', words: ['Fix them', 'Accept', 'Re-plan'] },
    cut: { headline: 'Spend one more fix round on 3 small QA…', subhead: 'Its 3 fix rounds are used.', words: ['One more', 'Accept as is', 'Re-plan'], open: 'Open · 3 choices' },
  },
  'Q-2': {
    card: {
      title: 'Q-2 Add 3 App Store Connect secrets to GitHub so TestFlight uploads run without your Mac',
      context: "The TestFlight workflow (#1841) is built and proven unsigned. A signed upload needs ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_P8 (base64 .p8) in repo Actions secrets. Don't paste values here.",
      choices: choices('Added them', 'Later'),
    },
    agent: { headline: 'Add 3 App Store keys to GitHub', subhead: 'TestFlight uploads need them. Add on github.com.', words: ['Added', 'Later'] },
    cut: { headline: 'Add 3 App Store Connect secrets to…', subhead: 'The TestFlight workflow is built and proven unsigned.', words: ['Added them', 'Later'], open: null },
  },
} satisfies Record<string, Fixture>;

/** The card with the agent's text from the mockup page. */
export function withAgentText(fixture: Fixture): CompactCard {
  const card: CompactCard = { ...fixture.card, compact: { headline: fixture.agent.headline, subhead: fixture.agent.subhead } };
  const words = fixture.agent.words;
  if (words && card.choices) card.choices = card.choices.map((choice, index) => ({ ...choice, short: words[index] }));
  return card;
}
