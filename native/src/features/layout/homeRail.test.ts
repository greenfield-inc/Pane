import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

// Drawing the rail would take the app's theme and router, so this reads the source instead.
it('says Sessions where the rail acts on Sessions, and Panes where it opens them', () => {
  const rail = readFileSync(new URL('./HomeRail.tsx', import.meta.url), 'utf8');
  expect(rail).toContain("{ tile: 'working', spoken: 'Working Sessions',");
  expect(rail).toContain('label="Search Sessions"');
  expect(rail).toContain("{ tile: 'all', spoken: 'All panes',");
  expect(rail).not.toMatch(/Search panes|spoken: 'Working'/);
});
