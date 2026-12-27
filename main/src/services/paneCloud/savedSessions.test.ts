import http from 'http';
import type { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SAVED_PROBLEMS, type PaneCloudState } from '../../../../shared/types/paneCloud';
import type { JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { fileContent, SavedSessionReader } from './savedSessions';

let server: http.Server;
interface Answer { status: number; body: string; retryAfter?: number }
let answer: Answer;
let asked: Array<{ method?: string; url?: string; authorization?: string; body: string }>;
let organizations: string[];
let available: boolean;
/** Whether the service says who is signed in. */
let known: boolean;
let reader: SavedSessionReader;

beforeEach(async () => {
  asked = [];
  organizations = ['acme'];
  available = true;
  known = true;
  server = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; }).on('end', () => {
      asked.push({ method: request.method, url: request.url, authorization: request.headers.authorization, body });
      response.writeHead(answer.status, answer.retryAfter ? { 'retry-after': String(answer.retryAfter) } : {}).end(answer.body);
    });
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  // SAFETY: a server listening on a port has an AddressInfo.
  const { port } = server.address() as AddressInfo;
  const state = (): PaneCloudState => ({ available, agreed: [], signedIn: { id: 'person-1', login: 'maya-example', organizations }, names: [{ key: 'acme', name: 'Acme' }], neverProjects: [] });
  reader = new SavedSessionReader({ signIn: { registry: `http://127.0.0.1:${port}`, token: 'made-up' }, state, readAccount: async () => known });
});
afterEach(() => { vi.restoreAllMocks(); server.closeAllConnections(); server.close(); });

const says = (status: number, body: JsonValue) => { answer = { status, body: JSON.stringify(body) }; };
const code = (request: Promise<object>) => request.then(() => 'answered', (error: { code?: string }) => error.code);
const session = { organization: 'acme', session: 'pay' };

describe('reading what an organization saved', () => {
  it('asks with the sign-in and hands on only what the page shows', async () => {
    says(200, { sessions: [{ id: 'pay', name: 'Pay button', owner: { id: 'person-1', login: 'maya-example', name: null }, computer: 'maya-laptop', agent: 'claude', model: null, started_at: '2026-11-12T09:00:00Z', ended_at: null, updated_at: '2026-11-12T09:00:00Z' }], next: 'a b' });
    const page = await reader.sessions({ organization: 'acme', before: 'x&y' });
    expect(asked[0]).toMatchObject({ method: 'GET', url: '/v1/organizations/acme/sessions?before=x%26y', authorization: 'Bearer made-up' });
    expect(page).toEqual({ sessions: [{ id: 'pay', name: 'Pay button', owner: { id: 'person-1', login: 'maya-example', name: null }, computer: 'maya-laptop', started_at: '2026-11-12T09:00:00Z', ended_at: null }], next: 'a b' });
  });

  it('asks nothing while the switch is off', async () => {
    available = false;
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

  it('waits and asks again when the service says later, and says later when that is too long or can’t be told', async () => {
    const requests = [() => reader.sessions({ organization: 'acme' }), () => reader.search({ organization: 'acme', q: 'refund' }), () => reader.session(session),
      () => reader.messages({ ...session, conversation: 'lead', from: 0, limit: 10 }), () => reader.file({ ...session, file: { id: 'f1', path: 'notes.md', size: 90 } })];
    answer = { status: 503, body: '{"error":"busy"}', retryAfter: 60 };
    for (const request of requests) expect(await code(request())).toBe(SAVED_PROBLEMS.later);
    expect(asked).toHaveLength(requests.length);
    answer = { ...answer, retryAfter: 1 };
    const reading = reader.sessions({ organization: 'acme' });
    await expect.poll(() => asked.length).toBe(requests.length + 1);
    says(200, { sessions: [], next: null });
    expect(await reading).toEqual({ sessions: [], next: null });
    // Not found, while the service can't say whether the person is still a member.
    says(404, { error: 'There is no such Session' });
    known = false;
    expect(await code(reader.session(session))).toBe(SAVED_PROBLEMS.later);
  });

  it('refuses an answer that would fill or stall Pane', async () => {
    const wrong = 'ERR_PANE_CLOUD_ANSWER';
    const message = (number: number, text = 'x') => ({ number, role: 'assistant', at: '2026-11-12T09:00:00Z', text });
    const messages = { ...session, conversation: 'lead', from: 10, limit: 2 };
    says(200, { messages: [message(10), message(11)], next: 12 });
    expect(await code(reader.messages(messages))).toBe('answered');
    // Never moving on, more than was asked, or nothing where there should be something.
    for (const [given, next] of [[[message(10)], 10], [[message(10), message(11), message(12)], 13], [[], 12], [[message(10, 'x'.repeat(200_001))], 11]] as const) {
      says(200, { messages: [...given], next });
      expect(await code(reader.messages(messages))).toBe(wrong);
    }
    // A page with nothing on it, or the same one, that says there is more.
    says(200, { sessions: [], next: 'more' });
    expect(await code(reader.sessions({ organization: 'acme' }))).toBe(wrong);
    says(200, { results: [], next: 'more' });
    expect(await code(reader.search({ organization: 'acme', q: 'refund' }))).toBe(wrong);
    says(200, { sessions: [], next: null });
    expect(await code(reader.sessions({ organization: 'acme' }))).toBe('answered');
    answer = { status: 200, body: `{"sessions":[],"next":null}${' '.repeat(9 * 1024 * 1024)}` };
    expect(await code(reader.sessions({ organization: 'acme' }))).toBe(wrong);
    expect(await code(reader.file({ ...session, file: { id: 'f1', path: 'notes.md', size: 90 } }))).toBe(wrong);
  });

  it('gives up on an answer that keeps trickling in', async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(200));
    server.removeAllListeners('request').on('request', (_request, response: http.ServerResponse) => {
      const drip = setInterval(() => response.write(' '), 20);
      response.on('close', () => clearInterval(drip));
    });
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
    const drawing = fileContent('chart.svg', Buffer.from('<svg/>'));
    expect(drawing).toMatchObject({ kind: 'html', html: expect.stringContaining('src="data:image/svg+xml;base64,PHN2Zy8+"') });
    expect(fileContent('data.bin', Buffer.from([0, 1, 2, 0])).kind).toBe('file');
  });
});
