import http from 'http';
import type { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SAVED_PROBLEMS, type PaneCloudState } from '../../../../shared/types/paneCloud';
import type { JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { fileContent, SavedSessionReader } from './savedSessions';

let server: http.Server;
interface Answer { status: number; body: string }
let answer: Answer;
let asked: Array<{ method?: string; url?: string; authorization?: string; body: string }>;
let organizations: string[];
let on: boolean;
let reader: SavedSessionReader;

beforeEach(async () => {
  asked = [];
  organizations = ['acme'];
  on = true;
  server = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; }).on('end', () => {
      asked.push({ method: request.method, url: request.url, authorization: request.headers.authorization, body });
      response.writeHead(answer.status).end(answer.body);
    });
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  // SAFETY: a server listening on a port has an AddressInfo.
  const { port } = server.address() as AddressInfo;
  const state = (): PaneCloudState => ({ on, available: true, signedIn: { login: 'maya-example', organizations }, noGroup: null, neverProjects: [] });
  reader = new SavedSessionReader({ signIn: { registry: `http://127.0.0.1:${port}`, token: 'made-up' }, state, readAccount: async () => undefined });
});
afterEach(() => { server.close(); });

const says = (status: number, body: JsonValue) => { answer = { status, body: JSON.stringify(body) }; };
const code = (request: Promise<object>) => request.then(() => 'answered', (error: { code?: string }) => error.code);
const session = { organization: 'acme', session: 'pay' };

describe('reading what an organization saved', () => {
  it('asks with the sign-in and hands on only what the page shows', async () => {
    says(200, { sessions: [{ id: 'pay', name: 'Pay button', owner: { login: 'maya-example', name: null }, computer: 'maya-laptop', agent: 'claude', model: null, started_at: '2026-11-12T09:00:00Z', ended_at: null, updated_at: '2026-11-12T09:00:00Z' }], next: 'a b' });
    const page = await reader.sessions({ organization: 'acme', before: 'x&y' });
    expect(asked[0]).toMatchObject({ method: 'GET', url: '/v1/organizations/acme/sessions?before=x%26y', authorization: 'Bearer made-up' });
    expect(page).toEqual({ sessions: [{ id: 'pay', name: 'Pay button', owner: { login: 'maya-example', name: null }, computer: 'maya-laptop', started_at: '2026-11-12T09:00:00Z', ended_at: null }], next: 'a b' });
  });

  it('asks nothing while the switch is off', async () => {
    on = false;
    expect(await code(reader.search({ organization: 'acme', q: 'refund' }))).toBe('ERR_PANE_CLOUD_OFF');
    expect(asked).toEqual([]);
  });

  it('tells a deleted Session, a lost membership, a lost sign-in and no connection apart', async () => {
    says(410, { error: 'deleted' });
    expect(await code(reader.session(session))).toBe(SAVED_PROBLEMS.gone);
    says(404, { error: 'There is no such Session' });
    expect(await code(reader.session(session))).toBe(SAVED_PROBLEMS.gone);
    organizations = [];
    expect(await code(reader.session(session))).toBe(SAVED_PROBLEMS.notMember);
    says(401, { error: 'Sign in' });
    expect(await code(reader.session(session))).toBe(SAVED_PROBLEMS.signedOut);
    server.closeAllConnections();
    await new Promise(resolve => { server.close(resolve); });
    expect(await code(reader.session(session))).toBe(SAVED_PROBLEMS.offline);
  });

  it('doesn’t fetch a file too big to show', async () => {
    const size = 9 * 1024 * 1024;
    expect(await reader.file({ ...session, file: { id: 'f1', path: 'video.mov', size } })).toEqual({ kind: 'file', size });
    expect(asked).toEqual([]);
  });

  it('shows text as text and a page as a page, and anything unreadable as a card', () => {
    expect(fileContent('notes/plan.md', Buffer.from('# Plan'))).toEqual({ kind: 'text', text: '# Plan' });
    expect(fileContent('report.HTML', Buffer.from('<p>hi'))).toEqual({ kind: 'html', html: '<p>hi' });
    expect(fileContent('data.bin', Buffer.from([0, 1, 2, 0])).kind).toBe('file');
  });
});
