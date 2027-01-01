import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { AppConfig } from '../../../../shared/types/config';
import { UsageLimitSettings } from './UsageLimitSettings';

function render(config: AppConfig) {
  return renderToStaticMarkup(<UsageLimitSettings persistence={{ config, saveStates: {}, saveConfig: vi.fn() }} />);
}

it('asks in both directions by default and reflects saved handoff choices', () => {
  const defaults = render({});
  expect(defaults.match(/aria-checked="true"[^>]*>Ask/g)).toHaveLength(2);
  expect(defaults).toMatch(/aria-checked="true"[^>]*>Both ways/);
  const saved = render({ usageLimitMode: 'auto', usageLimitFallbacks: ['codex'], usageLimitReturn: 'off' });
  expect(saved).toMatch(/aria-checked="true"[^>]*>Auto/);
  expect(saved).toMatch(/aria-checked="true"[^>]*>To Codex/);
  expect(saved).toMatch(/aria-checked="true"[^>]*>Off/);
});
