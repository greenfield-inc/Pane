import { randomUUID } from 'crypto';
import net from 'net';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { PermissionManager } from './permissionManager';
import { getAppSubdirectory } from '../utils/appDirectory';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';

const SOCKET_DIR_MODE = 0o700;
const SOCKET_FILE_MODE = 0o600;
export const MAX_PERMISSION_IPC_MESSAGE_BYTES = 1024 * 1024;

const permissionRequestSchema = boundary.object({
  type: boundary.literal('permission-request'),
  requestId: boundary.nonEmptyString,
  sessionId: boundary.nonEmptyString,
  toolName: boundary.nonEmptyString,
  input: boundary.jsonObject,
});

const errnoSchema = boundary.object({ code: boundary.optional(boundary.string) });

function ensurePrivateSocketDirectory(socketDir: string): void {
  try {
    fs.mkdirSync(socketDir, { mode: SOCKET_DIR_MODE });
  } catch (error: unknown) {
    const code = decodeOptionalBoundary(error, errnoSchema)?.code;
    if (code === 'ENOENT') {
      fs.mkdirSync(path.dirname(socketDir), { recursive: true });
      try {
        fs.mkdirSync(socketDir, { mode: SOCKET_DIR_MODE });
      } catch (innerError: unknown) {
        if (decodeOptionalBoundary(innerError, errnoSchema)?.code !== 'EEXIST') throw innerError;
      }
    } else if (code !== 'EEXIST') {
      throw error;
    }
  }

  let stat = fs.lstatSync(socketDir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Refusing to use unsafe permission IPC socket directory: ${socketDir}`);
  }
  const currentUid = process.getuid?.();
  if (currentUid !== undefined && stat.uid !== currentUid) {
    throw new Error(`Refusing to use permission IPC socket directory owned by uid ${stat.uid}: ${socketDir}`);
  }
  if ((stat.mode & 0o077) !== 0) {
    fs.chmodSync(socketDir, SOCKET_DIR_MODE);
    stat = fs.lstatSync(socketDir);
  }
  if ((stat.mode & 0o077) !== 0) {
    throw new Error(`Refusing to use permission IPC socket directory with non-private permissions: ${socketDir}`);
  }
}

function safeUnlinkSocket(socketPath: string): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(socketPath);
  } catch (error: unknown) {
    if (decodeOptionalBoundary(error, errnoSchema)?.code === 'ENOENT') return;
    throw error;
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to unlink symlinked permission IPC socket: ${socketPath}`);
  }
  const currentUid = process.getuid?.();
  if (currentUid !== undefined && stat.uid !== currentUid) {
    throw new Error(`Refusing to unlink permission IPC socket owned by uid ${stat.uid}: ${socketPath}`);
  }
  fs.unlinkSync(socketPath);
}

export function getPermissionIpcEndpoint(
  platform: NodeJS.Platform,
  processId: number,
  socketDirectory: string,
): string {
  return platform === 'win32'
    ? `\\\\.\\pipe\\pane-permissions-${processId}`
    : path.posix.join(socketDirectory, `pane-permissions-${processId}.sock`);
}

export class PermissionIpcServer {
  private server: net.Server | null = null;
  private clients: Map<string, net.Socket> = new Map();
  private socketPath: string;
  private fallbackTempDir: string | null = null;
  private readonly usesFilesystemSocket = process.platform !== 'win32';

  constructor(customSocketDir?: string) {
    if (!this.usesFilesystemSocket) {
      this.socketPath = getPermissionIpcEndpoint(process.platform, process.pid, '');
      return;
    }

    // Use a private 0700 directory; if the app subdirectory fails, create a private mkdtemp dir (never raw /tmp).
    let socketDir: string;
    try {
      socketDir = customSocketDir ?? getAppSubdirectory('sockets');
      ensurePrivateSocketDirectory(socketDir);

      // Test write access
      const testFile = path.join(socketDir, `.test-${randomUUID()}`);
      fs.writeFileSync(testFile, 'test', { mode: SOCKET_FILE_MODE, flag: 'wx' });
      fs.unlinkSync(testFile);
    } catch (error) {
      if (customSocketDir) {
        throw error;
      }
      console.error('[Permission IPC] Failed to create socket directory, falling back to private temp directory:', error);
      socketDir = fs.mkdtempSync(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'pane-perm-'));
      fs.chmodSync(socketDir, SOCKET_DIR_MODE);
      this.fallbackTempDir = socketDir;
    }

    this.socketPath = getPermissionIpcEndpoint(process.platform, process.pid, socketDir);
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      // Verify socket directory and clean up any existing socket file safely
      if (this.usesFilesystemSocket) {
        try {
          ensurePrivateSocketDirectory(path.dirname(this.socketPath));
          safeUnlinkSocket(this.socketPath);
        } catch (error) {
          reject(error);
          return;
        }
      }

      this.server = net.createServer((client) => {
        const clientId = randomUUID();
        this.clients.set(clientId, client);
        let buffer = '';

        const handleLine = async (rawLine: string) => {
          const trimmed = rawLine.trim();
          if (!trimmed) return;
          try {
            const parsed: unknown = JSON.parse(trimmed);
            const message = decodeBoundary(parsed, permissionRequestSchema);
            const { requestId, sessionId, toolName, input } = message;

            try {
              const response = await PermissionManager.getInstance().requestPermission(
                sessionId,
                toolName,
                input,
              );

              if (!client.destroyed) {
                client.write(`${JSON.stringify({
                  type: 'permission-response',
                  requestId,
                  response,
                })}\n`);
              }
            } catch (error) {
              if (!client.destroyed) {
                client.write(`${JSON.stringify({
                  type: 'permission-response',
                  requestId,
                  response: {
                    behavior: 'deny',
                    message: error instanceof Error ? error.message : 'Permission denied',
                  },
                })}\n`);
              }
            }
          } catch (error) {
            console.error('[Permission IPC] Error handling message:', error);
          }
        };

        client.on('data', (chunk) => {
          buffer += chunk.toString('utf8');
          if (Buffer.byteLength(buffer, 'utf8') > MAX_PERMISSION_IPC_MESSAGE_BYTES) {
            console.error('[Permission IPC] Closing client that exceeded maximum message size');
            client.destroy();
            return;
          }

          let newlineIndex = buffer.indexOf('\n');
          while (newlineIndex !== -1) {
            const line = buffer.slice(0, newlineIndex);
            buffer = buffer.slice(newlineIndex + 1);
            void handleLine(line);
            newlineIndex = buffer.indexOf('\n');
          }
        });

        client.on('error', (error) => {
          console.error('[Permission IPC] Client error:', error);
        });

        client.on('close', () => {
          this.clients.delete(clientId);
        });
      });

      this.server.on('error', (error) => {
        console.error('[Permission IPC] Server error:', error);
        reject(error);
      });

      this.server.listen(this.socketPath, () => {
        if (this.usesFilesystemSocket) {
          try {
            fs.chmodSync(this.socketPath, SOCKET_FILE_MODE);
          } catch (error) {
            reject(error);
            return;
          }
        }
        resolve();
      });
    });
  }

  stop(): Promise<void> {
    return new Promise((resolve) => {
      // Destroy all client connections immediately so half-open peers cannot stall server.close().
      for (const client of this.clients.values()) {
        client.destroy();
      }
      this.clients.clear();

      let settled = false;
      let graceTimer: NodeJS.Timeout | undefined;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (graceTimer !== undefined) clearTimeout(graceTimer);
        if (this.usesFilesystemSocket) {
          try {
            safeUnlinkSocket(this.socketPath);
          } catch {
            // Leave unexpected files untouched
          }
          if (this.fallbackTempDir) {
            fs.rmSync(this.fallbackTempDir, { recursive: true, force: true });
            this.fallbackTempDir = null;
          }
        }
        resolve();
      };

      if (this.server) {
        graceTimer = setTimeout(finish, 2_000);
        graceTimer.unref?.();
        this.server.close(finish);
      } else {
        finish();
      }
    });
  }

  getSocketPath(): string {
    return this.socketPath;
  }
}
