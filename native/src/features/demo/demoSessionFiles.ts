import type { NotifyItem } from '@shared/types/notify';
import type { SessionFile } from '@shared/types/sessionFiles';

import { approvalFile } from '@/features/sessionFiles/sessionFiles';

const MINUTE = 60_000;
const FOLDER = '/Users/you/code/storefront/tmp/plans/dark-mode';

/** A drawn phone screen, 390 by 520: the sample mock-up. */
export const DEMO_PICTURES: Record<string, string> = {
  'home-dark.png': 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAYYAAAIIBAMAAACY/FTjAAAAJFBMVEX////m7fO43MhYpv8/uVDSmSL0cGejcfeLlJ4vb08dICYUFhoK59WJAAADR0lEQVR42u3dP1IbMRQH4G0p01LSpU5H7So9TQ5AwQUykxNkqLbdSUtlTuBwuQwTYGyZf2skr97jeweQ5rMe411Z6Des49fAwMDAwMDAwMDAwMCwXzer1Sq44Z6wjxjiEfYQoQwPhNX3Fw1fZtfpMstQLkQkwxOhWAiGhVqpaCaGhVqpaCYGBgYGBt9xwQ2e+eK8P2R4j/M+bV/jE+0v2atkYGBgYGBgYGBgWNRwF78YGBgYGBgYGBgYGBgYGBgY0hg2U/f1lmGKUH9eNUxTQMQQrZGeaachJGEXMQTspLKbshkCtdJOMw0xl2FnIZIZQrXSdjMxdGeIRdj6g2BgYGBgYGBgYGBgYPiQYWhbJwwMDAwMDAwMDAwMDAwMDH0a7M0wMDAwMDAwMDBEMJxVqa8MDAwMDAwMDAwdGzx7MzAwMDAwMDAwMDAwMDAcahjfdRipa8NxT1Q1MRz7WFgDwzjjbFunhnHWAb0+DUscMmTYM4wzT3v2aFjmxCpDYRhnHx1mYKh1Zv2EgYGBgcF3HIPn1s9lyPAeZ0/A/pJ9vmz7rSn2vVP8/jD5LYuBgYHh44bNJDuBoY5Bpksnhk2CfCBZU50YNglyyzLkx6XI8UuRp5gi11JGKgMDAwMDAwMDAwMDA8ORDX/XFetIIxeGqhPtTNVu5MJQeaKtqdqNXBpqT7S+bT9yYaj+YT19XO1GLg31J3r8uNqNnNDQYMEflrzdyBkNLSb6v+TtRmbo2fCtVp2Xhota9YOBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGB4XCD/+FgYGBgYGBgaGn4PaOuZxlajMzAwMDAwMAQzeCZj4GBgYGBgYGBgaG1wR2DfRjcudmJIcP9rRnu0U1xn3GGe6VT3O/trngGBgYGBgYGBgbZOrJ1ZOvI1pGtI1vHvrdsHb9lpTD8rFW/SsNlrbpiYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYDjc4H84GBgYGBgYGGTrMDAwMDAwMMjW8czHwMDAwMDAwMDAIFtHto47N2XryNaRrSNbx13xDAwMDAwMDAwMXdQ/Swu0NftK/p8AAAAASUVORK5CYII=',
};

export const DEMO_TEXTS: Record<string, string> = {
  'sale-notes.md': '# Spring sale notes\n\nWhat is left before the sale opens.\n\n- The checkout fix needs one more green run\n- Dark mode waits on a color pick\n- The staging migration is **not** approved yet\n\n| Work | State |\n| --- | --- |\n| Checkout fix | Testing |\n| Dark mode | Waiting |\n',
};

/** The sample Session's files: what its approvals link, and a few its agents added, newest first. */
export function demoSessionFiles(sessionId: string, items: readonly NotifyItem[], now: number, machine: string, paneId: string): SessionFile[] {
  const linked = items.filter(item => item.source.session?.id === sessionId).flatMap(item => (item.links ?? []).flatMap(link => approvalFile(item, link, machine) ?? []));
  const added: SessionFile[] = [
    { label: 'Home in dark mode', kind: 'mockup', path: `${FOLDER}/home-dark.png`, addedBy: 'designer', addedAt: now - 15 * MINUTE, machine, paneId },
    { label: 'Spring sale notes', kind: 'other', path: `${FOLDER}/sale-notes.md`, addedBy: 'planner', addedAt: now - 50 * MINUTE, machine, paneId },
    { label: 'Fix the checkout race', kind: 'pr', url: 'https://github.com/acme/web/pull/128', addedBy: 'builder', addedAt: now - 25 * MINUTE, machine, paneId: 'demo-fix-checkout-race' },
    { label: 'Launch checklist', kind: 'page', url: 'https://example.com/launch-checklist', machine },
  ];
  return [...linked, ...added].sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0));
}
