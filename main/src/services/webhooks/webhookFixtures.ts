import { createHmac } from 'crypto';
import type { JsonObject } from '../../../../shared/validation/boundaryDecoder';

/** Made-up calls for tests, signed the way each sender signs. */

export const NOW = Date.parse('2026-12-24T18:00:00.000Z');
export const REPOSITORY = 'octo-org/example-app';
export const GITHUB_SECRET = 'b'.repeat(64);

export function githubRun(run: JsonObject = {}, event: JsonObject = {}): JsonObject {
  return {
    action: 'completed',
    repository: { full_name: REPOSITORY, default_branch: 'main' },
    workflow_run: {
      id: 9_000_000_001, run_attempt: 1, name: 'Tests', head_branch: 'main', head_sha: 'a1'.repeat(20), event: 'push',
      conclusion: 'failure', updated_at: '2026-12-24T17:58:00Z', head_repository: { full_name: REPOSITORY },
      display_title: 'Add retries', head_commit: { message: 'Add retries', author: { name: 'Sam' } }, pull_requests: [], ...run,
    },
    ...event,
  };
}

export function githubHeaders(body: Buffer, secret = GITHUB_SECRET) {
  return { 'x-github-event': 'workflow_run', 'x-github-delivery': '72d3162e-cc78-11e3-81ab-4c9367dc0958', 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` };
}

export function standardHeaders(body: Buffer, secret: string, id = 'msg_1', at = NOW) {
  const time = String(Math.floor(at / 1000));
  const key = secret.startsWith('whsec_') ? Buffer.from(secret.slice(6), 'base64') : Buffer.from(secret);
  return { 'webhook-id': id, 'webhook-timestamp': time, 'webhook-signature': `v1,${createHmac('sha256', key).update(`${id}.${time}.`).update(body).digest('base64')}` };
}

export const bytes = (value: JsonObject | string) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
