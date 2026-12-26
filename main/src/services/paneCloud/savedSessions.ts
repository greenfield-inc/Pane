import { PaneError } from '../../../../shared/paneError';
import {
  organizationLabel, savedMessagesSchema, savedSearchSchema, savedSessionDetailSchema, savedSessionsSchema, SAVED_PROBLEMS,
  type SavedFileContent, type SavedFileRequest, type SavedMessages, type SavedMessagesRequest, type SavedSearch, type SavedSearchRequest,
  type SavedSessionDetail, type SavedSessionRequest, type SavedSessions, type SavedSessionsRequest,
} from '../../../../shared/types/paneCloud';
import { DOCUMENT_BYTES_LIMIT, imageType, isPdfFile, looksBinary } from '../../../../shared/utils/documentFile';
import { boundary, decodeBoundary, decodeOptionalBoundary, type BoundarySchema, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import type { PaneCloud } from './paneCloud';

const READ_LIMIT_MS = 30_000;
/** The most Pane takes in one answer: a file it can show, or more than the service puts in one answer. */
const ANSWER_BYTES_LIMIT = DOCUMENT_BYTES_LIMIT;
/** More text than this is a card to download, as for a file from another computer. */
const TEXT_LIMIT_BYTES = 2 * 1024 * 1024;
type SearchBody = Pick<SavedSearchRequest, 'q' | 'before'>;
const refusal = boundary.object({ error: boundary.string });

const offline = () => new PaneError(SAVED_PROBLEMS.offline, 'Pane Cloud can’t be reached.', 'Check the connection, then try again.');
const strange = () => new PaneError('ERR_PANE_CLOUD_ANSWER', 'Pane Cloud answered in a way this Pane doesn’t know.', 'Update Pane, then try again.');

/**
 * Reads what an organization saved (docs/SESSIONS.md, "Pane Cloud"), with this computer's sign-in,
 * which stays in this process. The service checks membership on every read. Nothing read is kept or logged.
 */
export class SavedSessionReader {
  constructor(private readonly cloud: Pick<PaneCloud, 'signIn' | 'state' | 'readAccount'>) {}

  async sessions({ organization, before }: SavedSessionsRequest): Promise<SavedSessions> {
    const page = await this.json(organization, `sessions${before ? `?before=${encodeURIComponent(before)}` : ''}`, savedSessionsSchema);
    checkPage(page.sessions.length, page.next, before);
    return page;
  }

  async search({ organization, q, before }: SavedSearchRequest): Promise<SavedSearch> {
    const page = await this.json(organization, 'search', savedSearchSchema, { q, before });
    checkPage(page.results.length, page.next, before);
    return page;
  }

  session({ organization, session }: SavedSessionRequest): Promise<SavedSessionDetail> {
    return this.json(organization, `sessions/${session}`, savedSessionDetailSchema);
  }

  /** Always at least one message further, so reading to an end takes at most as many answers as messages. */
  async messages({ organization, session, conversation, from, limit }: SavedMessagesRequest): Promise<SavedMessages> {
    const piece = await this.json(organization, `sessions/${session}/conversations/${conversation}/messages?from=${from}&limit=${limit}`, savedMessagesSchema);
    if (piece.messages.length === 0 || piece.messages.length > limit || piece.next <= from) throw strange();
    return piece;
  }

  async file({ organization, session, file }: SavedFileRequest): Promise<SavedFileContent> {
    if (file.size > DOCUMENT_BYTES_LIMIT) return { kind: 'file', size: file.size };
    return fileContent(file.path, await this.read(organization, `sessions/${session}/files/${file.id}`));
  }

  private async json<Value>(organization: string, route: string, schema: BoundarySchema<Value>, body?: SearchBody): Promise<Value> {
    const value = decodeOptionalBoundary(parsed(await this.read(organization, route, body)), schema);
    if (value === undefined) throw strange();
    return value;
  }

  private async read(organization: string, route: string, body?: SearchBody): Promise<Buffer> {
    if (!this.cloud.state().on) throw new PaneError('ERR_PANE_CLOUD_OFF', 'Pane Cloud is off on this computer.', 'Turn it on in Settings › Advanced › Experimental.');
    const signIn = this.cloud.signIn;
    const signedOut = () => new PaneError(SAVED_PROBLEMS.signedOut, 'This computer is signed out of Pane Cloud.', 'Sign in under Settings › Privacy.');
    if (!signIn) throw signedOut();
    let status: number;
    let bytes: Buffer | undefined;
    try {
      const response = await fetch(`${signIn.registry}/v1/organizations/${organization}/${route}`, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(READ_LIMIT_MS),
        headers: { authorization: `Bearer ${signIn.token}`, ...(body && { 'content-type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) }),
      });
      status = response.status;
      bytes = await answerBytes(response);
    } catch {
      throw offline();
    }
    if (!bytes) throw strange();
    if (status === 200) return bytes;
    if (status === 401) {
      await this.cloud.readAccount();
      throw signedOut();
    }
    if (status === 404 || status === 410) {
      // The service answers the same 404 for a Session that is gone and an organization that isn't yours.
      await this.cloud.readAccount();
      const mine = this.cloud.state().signedIn?.organizations;
      if (mine && !mine.includes(organization)) throw new PaneError(SAVED_PROBLEMS.notMember, `You’re no longer a member of ${organizationLabel(organization)}, so you can’t read its Sessions.`, 'Ask whoever runs Pane Cloud to add you.');
      throw new PaneError(SAVED_PROBLEMS.gone, 'This is no longer saved: someone deleted it.', 'Pick another Session.');
    }
    const words = decodeOptionalBoundary(parsed(bytes), refusal)?.error;
    throw new PaneError('ERR_PANE_CLOUD_REFUSED', words ? `Pane Cloud answered: ${words.slice(0, 300).replace(/\.$/, '')}.` : `Pane Cloud answered with an error (${status}).`, 'Try again in a minute.');
  }
}

/** A page says there is more only when it holds something, and never points at itself. */
const PAGE_LIMIT = 200;
function checkPage(length: number, next: string | null, before: string | undefined): void {
  if (length > PAGE_LIMIT || (next !== null && (length === 0 || next === before))) throw strange();
}

/** The answer's bytes, or undefined once there are more than the limit: the rest isn't read. */
export async function answerBytes(response: Response): Promise<Buffer | undefined> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let part = await reader?.read(); part?.value; part = await reader?.read()) {
    size += part.value.length;
    if (size > ANSWER_BYTES_LIMIT) {
      await reader?.cancel();
      return undefined;
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks);
}

function parsed(bytes: Buffer): JsonValue | undefined {
  try { return decodeBoundary(JSON.parse(bytes.toString('utf8')), boundary.json); } catch { return undefined; }
}

/** What the viewer shows of a file, by its name and bytes, as `readDocument` decides for a file on a computer. */
export function fileContent(name: string, bytes: Buffer): SavedFileContent {
  const size = bytes.length;
  const image = imageType(name);
  // A drawing can be as costly as a page, so it is shown as one, outside Pane's own window.
  if (image === 'image/svg+xml') return { kind: 'html', html: `<body style="margin:0;min-height:100vh;display:grid;place-items:center"><img alt="" style="max-width:100%;max-height:100vh" src="data:${image};base64,${bytes.toString('base64')}">` };
  if (image) return { kind: 'image', dataUrl: `data:${image};base64,${bytes.toString('base64')}` };
  if (isPdfFile(name)) return { kind: 'pdf', size, data: bytes.toString('base64') };
  if (/\.html?$/i.test(name)) return { kind: 'html', html: bytes.toString('utf8') };
  if (size <= TEXT_LIMIT_BYTES && !looksBinary(bytes.subarray(0, 8192), size > 8192)) return { kind: 'text', text: bytes.toString('utf8') };
  return { kind: 'file', size, data: bytes.toString('base64') };
}
