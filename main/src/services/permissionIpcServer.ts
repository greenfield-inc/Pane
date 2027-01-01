import net from 'net';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { PermissionManager } from './permissionManager';
import { getAppSubdirectory } from '../utils/appDirectory';

export function getPermissionIpcEndpoint(
  platform: NodeJS.Platform,
  processId: number,
  socketDirectory: string,
): string {
  return platform === 'win32'
    ? `\\\\.\\pipe\\pane-permissions-${processId}`
    : path.posix.join(socketDirectory, `pane-permissions-${processId}.sock`);
}

/** A folder only this user can open. With default modes the umask decides who can connect and raise permission requests. */
function createPrivateSocketDirectory(): string {
  const directory = getAppSubdirectory('sockets');
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    // mkdir leaves the mode of a folder an earlier Pane made.
    fs.chmodSync(directory, 0o700);
    return directory;
  } catch (error) {
    console.error('[Permission IPC] Failed to prepare the socket directory, falling back to a private temp directory:', error);
    // A new random name: with a predictable one, another user could create it first and keep this server from starting.
    return fs.mkdtempSync(path.join(os.tmpdir(), 'pane-perm-'));
  }
}

export class PermissionIpcServer {
  private server: net.Server | null = null;
  private clients: Map<string, net.Socket> = new Map();
  private readonly usesFilesystemSocket = process.platform !== 'win32';
  private socketPath = '';

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socketPath = getPermissionIpcEndpoint(
        process.platform,
        process.pid,
        this.usesFilesystemSocket ? createPrivateSocketDirectory() : '',
      );

      // Clean up any existing socket file (skip on Windows: named pipes are not filesystem entries)
      if (this.usesFilesystemSocket && fs.existsSync(this.socketPath)) {
        fs.unlinkSync(this.socketPath);
      }

      this.server = net.createServer((client) => {
        const clientId = `${Date.now()}-${Math.random()}`;
        this.clients.set(clientId, client);
        

        client.on('data', async (data) => {
          try {
            const message = JSON.parse(data.toString());
            
            if (message.type === 'permission-request') {
              const { requestId, sessionId, toolName, input } = message;
              
              
              try {
                // Request permission from the frontend
                const response = await PermissionManager.getInstance().requestPermission(
                  sessionId,
                  toolName,
                  input
                );
                
                // Send response back to MCP bridge
                client.write(JSON.stringify({
                  type: 'permission-response',
                  requestId,
                  response
                }));
              } catch (error) {
                // Send error response
                client.write(JSON.stringify({
                  type: 'permission-response',
                  requestId,
                  response: {
                    behavior: 'deny',
                    message: error instanceof Error ? error.message : 'Permission denied'
                  }
                }));
              }
            }
          } catch (error) {
            console.error('[Permission IPC] Error handling message:', error);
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
        try {
          if (this.usesFilesystemSocket) fs.chmodSync(this.socketPath, 0o600);
          resolve();
        } catch (error) {
          this.server?.close();
          reject(error);
        }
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
        // Clean up socket file (skip on Windows: named pipes are not filesystem entries)
        if (this.usesFilesystemSocket && fs.existsSync(this.socketPath)) {
          try {
            fs.unlinkSync(this.socketPath);
          } catch {
            // Already unlinked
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
