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
/** More text than this is a card to download, as for a file from another computer. */
const TEXT_LIMIT_BYTES = 2 * 1024 * 1024;
type SearchBody = Pick<SavedSearchRequest, 'q' | 'before'>;
const refusal = boundary.object({ error: boundary.string });

const offline = () => new PaneError(SAVED_PROBLEMS.offline, 'Pane Cloud can’t be reached.', 'Check the connection, then try again.');

/**
 * Reads what an organization saved (docs/SESSIONS.md, "Pane Cloud"), with this computer's sign-in,
 * which stays in this process. The service checks membership on every read. Nothing read is kept or logged.
 */
export class SavedSessionReader {
  constructor(private readonly cloud: Pick<PaneCloud, 'signIn' | 'state' | 'readAccount'>) {}

  sessions({ organization, before }: SavedSessionsRequest): Promise<SavedSessions> {
    return this.json(organization, `sessions${before ? `?before=${encodeURIComponent(before)}` : ''}`, savedSessionsSchema);
  }

  search({ organization, q, before }: SavedSearchRequest): Promise<SavedSearch> {
    return this.json(organization, 'search', savedSearchSchema, { q, before });
  }

  session({ organization, session }: SavedSessionRequest): Promise<SavedSessionDetail> {
    return this.json(organization, `sessions/${session}`, savedSessionDetailSchema);
  }

  messages({ organization, session, conversation, from, limit }: SavedMessagesRequest): Promise<SavedMessages> {
    return this.json(organization, `sessions/${session}/conversations/${conversation}/messages?from=${from}&limit=${limit}`, savedMessagesSchema);
  }

  async file({ organization, session, file }: SavedFileRequest): Promise<SavedFileContent> {
    if (file.size > DOCUMENT_BYTES_LIMIT) return { kind: 'file', size: file.size };
    return fileContent(file.path, await this.read(organization, `sessions/${session}/files/${file.id}`));
  }

  private async json<Value>(organization: string, route: string, schema: BoundarySchema<Value>, body?: SearchBody): Promise<Value> {
    const value = decodeOptionalBoundary(parsed(await this.read(organization, route, body)), schema);
    if (value === undefined) throw new PaneError('ERR_PANE_CLOUD_ANSWER', 'Pane Cloud answered in a way this Pane doesn’t know.', 'Update Pane, then try again.');
    return value;
  }

  private async read(organization: string, route: string, body?: SearchBody): Promise<Buffer> {
    if (!this.cloud.state().on) throw new PaneError('ERR_PANE_CLOUD_OFF', 'Pane Cloud is off on this computer.', 'Turn it on in Settings › Advanced › Experimental.');
    const signIn = this.cloud.signIn;
    const signedOut = () => new PaneError(SAVED_PROBLEMS.signedOut, 'This computer is signed out of Pane Cloud.', 'Sign in under Settings › Privacy.');
    if (!signIn) throw signedOut();
    let status: number;
    let bytes: Buffer;
    try {
      const response = await fetch(`${signIn.registry}/v1/organizations/${organization}/${route}`, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(READ_LIMIT_MS),
        headers: { authorization: `Bearer ${signIn.token}`, ...(body && { 'content-type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) }),
      });
      status = response.status;
      bytes = Buffer.from(await response.arrayBuffer());
    } catch {
      throw offline();
    }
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
    throw new PaneError('ERR_PANE_CLOUD_REFUSED', words ? `Pane Cloud answered: ${words.replace(/\.$/, '')}.` : `Pane Cloud answered with an error (${status}).`, 'Try again in a minute.');
  }
}

function parsed(bytes: Buffer): JsonValue | undefined {
  try { return decodeBoundary(JSON.parse(bytes.toString('utf8')), boundary.json); } catch { return undefined; }
}

/** What the viewer shows of a file, by its name and bytes, as `readDocument` decides for a file on a computer. */
export function fileContent(name: string, bytes: Buffer): SavedFileContent {
  const size = bytes.length;
  const image = imageType(name);
  if (image) return { kind: 'image', dataUrl: `data:${image};base64,${bytes.toString('base64')}` };
  if (isPdfFile(name)) return { kind: 'pdf', size, data: bytes.toString('base64') };
  if (/\.html?$/i.test(name)) return { kind: 'html', html: bytes.toString('utf8') };
  if (size <= TEXT_LIMIT_BYTES && !looksBinary(bytes.subarray(0, 8192), size > 8192)) return { kind: 'text', text: bytes.toString('utf8') };
  return { kind: 'file', size, data: bytes.toString('base64') };
}
