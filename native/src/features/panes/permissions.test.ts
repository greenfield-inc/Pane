import { describe, expect, it } from 'vitest';

import type { PanePermissionRequest } from '@shared/types/permissions';

import { describePermission } from './permissions';

const request = (id: string, sessionId: string, toolName: string, input: PanePermissionRequest['input']): PanePermissionRequest =>
  ({ id, sessionId, toolName, input, timestamp: 1 });

describe('describePermission', () => {
  it('leads with what the tool will act on', () => {
    expect(describePermission(request('r', 's', 'Bash', { command: 'rm -rf dist', description: 'Clean build' })))
      .toEqual({ title: 'Run a command', target: 'rm -rf dist', detail: '{\n  "command": "rm -rf dist",\n  "description": "Clean build"\n}' });
    expect(describePermission(request('r', 's', 'Edit', { file_path: '/repo/src/app.ts', old_string: 'a', new_string: 'b' })).target)
      .toBe('/repo/src/app.ts');
    expect(describePermission(request('r', 's', 'WebFetch', { url: 'https://example.com' })))
      .toMatchObject({ title: 'Use WebFetch', target: 'https://example.com' });
  });
});
