import { IpcMain, IpcMainInvokeEvent } from 'electron';
import { dirname, join } from 'path';
import { existsSync } from 'fs';
import { mkdir } from 'fs/promises';
import { exec, execFileSync, execSync, type ExecFileSyncOptionsWithStringEncoding, type ExecSyncOptionsWithStringEncoding } from 'child_process';
import { promisify } from 'util';
import type { AppServices } from './types';
import { getAppDirectory } from '../utils/appDirectory';
import { CommandRunner } from '../utils/commandRunner';
import { getShellPath } from '../utils/shellPath';
import type { PaneCommandValue } from '../daemon/commandRegistry';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { toPaneDaemonError } from '../../../shared/paneError';
import type { PaneDaemonError } from '../../../shared/types/daemon';
import type { FirstRunAgent, FirstStepsState } from '../../../shared/types/onboarding';
import { agentPresetsForPlatform } from '../../../shared/constants/agentLaunchPresets';
import { getDefaultWSLDistribution } from '../utils/wslUtils';
import { checkRepoFolder, findHostRepoContext, findWslRepos } from '../services/repoFinder';
import { samePath } from '../services/paneChatMigrateOffer';
import { configuredAgent } from '../../../shared/agents';
import { windowsProgramToStart } from '../utils/windowsProgram';

/** Returns exec options that include the user's full shell PATH (Homebrew, nvm, etc.). */
function shellExecOpts<Options extends object>(extra: Options): Options & { env: NodeJS.ProcessEnv } {
  return { ...extra, env: { ...process.env, PATH: getShellPath() } };
}

const execAsync = promisify(exec);

/**
 * Runs a probe without blocking the main process: the renderer checks the
 * environment on launch, and gh may wait on the network.
 */
async function runProbe(command: string, timeout?: number): Promise<string> {
  return (await execAsync(command, shellExecOpts({ encoding: 'utf-8', timeout, windowsHide: true }))).stdout;
}

/** The agents the first-run screen offers on this platform, and whether a login shell finds each CLI. */
async function findFirstRunAgents(): Promise<FirstRunAgent[]> {
  const presets = agentPresetsForPlatform(process.platform)
    .filter(preset => configuredAgent(preset.id).onboarding);
  return Promise.all(presets.map(async preset => {
    const binary = preset.command.split(' ')[0];
    const found = await runProbe(process.platform === 'win32' ? `where $PATH:${binary}` : `command -v ${binary}`, 10_000)
      .then(output => output.trim().length > 0, () => false);
    return { id: preset.id, found };
  }));
}

const PANE_REPO = 'greenfield-inc/Pane';
const PANE_REPO_URL = `https://github.com/${PANE_REPO}.git`;
const SUPPORT_GITHUB_USER = 'parsakhaz';
const GITHUB_HOST = 'github.com';
const REQUIRED_GITHUB_SCOPES = ['user'] as const;

interface EnvironmentInfo {
  gitInstalled: boolean;
  ghInstalled: boolean;
  ghAuthenticated: boolean;
  ghReady: boolean;
  missingGhScopes: string[];
}

async function detectEnvironment(): Promise<EnvironmentInfo> {
  const result: EnvironmentInfo = {
    gitInstalled: false,
    ghInstalled: false,
    ghAuthenticated: false,
    ghReady: false,
    missingGhScopes: [...REQUIRED_GITHUB_SCOPES],
  };

  // Check git (use shell-aware PATH so packaged apps find Homebrew/nvm binaries)
  try {
    await runProbe('git --version');
    result.gitInstalled = true;
  } catch {
    return result;
  }

  // Check gh CLI
  try {
    await runProbe('gh --version');
    result.ghInstalled = true;
  } catch {
    return result;
  }

  // Check gh authentication
  let authStatusOutput = '';
  try {
    authStatusOutput = await runProbe(`gh auth status -h ${GITHUB_HOST}`);
    result.ghAuthenticated = true;
  } catch {
    // gh installed but not authenticated
    return result;
  }

  result.missingGhScopes = getMissingGitHubScopes(await getGitHubCliScopes(authStatusOutput));
  result.ghReady = result.missingGhScopes.length === 0;

  return result;
}

function getMissingGitHubScopes(scopes: string[]): string[] {
  const granted = new Set(scopes.map(scope => scope.toLowerCase()));
  return REQUIRED_GITHUB_SCOPES.filter(scope => !granted.has(scope.toLowerCase()));
}

async function getGitHubCliScopes(authStatusOutput: string): Promise<string[]> {
  try {
    const apiOutput = await runProbe(`gh api -i /user --silent --hostname ${GITHUB_HOST}`, 15000);
    const scopes = parseScopesFromHeaders(apiOutput);
    if (scopes.length > 0) return scopes;
  } catch {
    // Fall back to auth status output below.
  }

  return parseScopesFromAuthStatus(authStatusOutput);
}

function parseScopesFromHeaders(output: string): string[] {
  const line = output
    .split(/\r?\n/)
    .find(headerLine => /^x-oauth-scopes:/i.test(headerLine));
  if (!line) return [];

  return parseScopeList(line.slice(line.indexOf(':') + 1));
}

function parseScopesFromAuthStatus(output: string): string[] {
  const line = output
    .split(/\r?\n/)
    .find(statusLine => /Token scopes:/i.test(statusLine));
  if (!line) return [];

  return parseScopeList(line.slice(line.indexOf(':') + 1));
}

function parseScopeList(value: string): string[] {
  return value
    .split(',')
    .map(scope => scope.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);
}

function starPaneRepo(): boolean {
  try {
    execSync(`gh api -X PUT /user/starred/${PANE_REPO}`, shellExecOpts({ stdio: 'ignore', timeout: 15000, windowsHide: true }));
    return true;
  } catch {
    return false;
  }
}

function followSupportUser(): boolean {
  try {
    execSync(`gh api -X PUT /user/following/${SUPPORT_GITHUB_USER}`, shellExecOpts({ stdio: 'ignore', timeout: 15000, windowsHide: true }));
    return true;
  } catch {
    return false;
  }
}

/** Checks that the path is a git repo related to Pane (canonical or a fork cloned via `gh repo clone`). */
function isPaneRepo(repoPath: string): boolean {
  if (!existsSync(join(repoPath, '.git'))) return false;
  try {
    // The clone is a repository like any other: git comes from the PATH, never from inside it.
    const git = windowsProgramToStart('git', { cwd: repoPath, path: getShellPath() });
    execFileSync(git, ['rev-parse', '--is-inside-work-tree'], shellExecOpts({ cwd: repoPath, stdio: 'ignore' }));
    const execOpts = shellExecOpts({ cwd: repoPath, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] } satisfies ExecFileSyncOptionsWithStringEncoding);
    const canonicalPattern = /[/:](?:greenfield-inc|dcouple|dcouple-inc)\/pane(\.git)?$/i;
    // Fork pattern: any GitHub-hosted repo named exactly "Pane" (gh repo clone sets origin to user's fork)
    const forkPattern = /github\.com[/:][\w.-]+\/pane(\.git)?$/i;

    // Check origin — accept canonical or any GitHub fork named "Pane"
    const origin = execFileSync(git, ['remote', 'get-url', 'origin'], execOpts).trim();
    if (canonicalPattern.test(origin) || forkPattern.test(origin)) return true;

    // Also check upstream remote (gh sometimes sets this for forks)
    try {
      const upstream = execFileSync(git, ['remote', 'get-url', 'upstream'], execOpts).trim();
      if (canonicalPattern.test(upstream)) return true;
    } catch {
      // No upstream remote
    }

    return false;
  } catch {
    return false;
  }
}

/** Pane's own sample repo, cloned by the first screen's sample link. */
function sampleRepoPath(): string {
  return join(getAppDirectory(), 'projects', 'Pane');
}

/** The IPC answer for a failure: the message and its next step read as one sentence pair in the dialog. */
function failure(error: PaneDaemonError & { code: string }) {
  return { success: false, code: error.code, error: [error.message, error.next].filter(Boolean).join(' ') };
}

export function registerOnboardingHandlers(ipcMain: IpcMain, services: AppServices): void {
  const { databaseService, sessionManager, analyticsManager } = services;

  ipcMain.handle('onboarding:find-repos', async () => {
    try {
      const data = await findHostRepoContext({ excluded: [sampleRepoPath()], getDefaultWslDistro: () => getDefaultWSLDistribution() });
      return { success: true, data };
    } catch (error) {
      console.error('[Onboarding] Failed to find repos:', error);
      return failure(toPaneDaemonError(error, 'ONBOARDING_FIND_REPOS_FAILED'));
    }
  });

  ipcMain.handle('onboarding:find-wsl-repos', async (_event: IpcMainInvokeEvent, distro: PaneCommandValue) => {
    try {
      return { success: true, data: await findWslRepos(decodeBoundary(distro, boundary.nonEmptyString)) };
    } catch (error) {
      console.error('[Onboarding] Failed to find WSL repos:', error);
      return failure(toPaneDaemonError(error, 'ONBOARDING_FIND_WSL_REPOS_FAILED'));
    }
  });

  // Home's "Your first steps" and the first-archive Support prompt ignore the sample repo, as Pane Chat's migrate offer does.
  ipcMain.handle('onboarding:first-steps', () => {
    try {
      const sample = sampleRepoPath();
      const sampleProjectIds = databaseService.getAllProjects().filter(project => samePath(project.path, sample)).map(project => project.id);
      // Two archived Panes are enough to tell none, the first, and more.
      const data: FirstStepsState = { sampleProjectIds, archivedPaneIds: databaseService.getArchivedSessionIds(2, sampleProjectIds) };
      return { success: true, data };
    } catch (error) {
      console.error('[Onboarding] Failed to read first steps:', error);
      return failure(toPaneDaemonError(error, 'ONBOARDING_FIRST_STEPS_FAILED'));
    }
  });

  ipcMain.handle('onboarding:find-agents', async () => {
    try {
      return { success: true, data: await findFirstRunAgents() };
    } catch (error) {
      console.error('[Onboarding] Failed to find agents:', error);
      return failure(toPaneDaemonError(error, 'ONBOARDING_FIND_AGENTS_FAILED'));
    }
  });

  ipcMain.handle('onboarding:check-folder', async (_event: IpcMainInvokeEvent, folder: PaneCommandValue) => {
    try {
      return { success: true, data: await checkRepoFolder(decodeBoundary(folder, boundary.nonEmptyString)) };
    } catch (error) {
      return failure(toPaneDaemonError(error, 'ONBOARDING_CHECK_FOLDER_FAILED'));
    }
  });

  // Detect git/gh environment
  ipcMain.handle('onboarding:detect-environment', async () => {
    try {
      const env = await detectEnvironment();
      return { success: true, data: env };
    } catch (error) {
      console.error('[Onboarding] Failed to detect environment:', error);
      return { success: false, error: 'Failed to detect environment' };
    }
  });

  // Fork+clone or clone the Pane repo, register as project
  ipcMain.handle('onboarding:setup-default-repo', async () => {
    try {
      const clonePath = sampleRepoPath();
      const projectsDir = dirname(clonePath);

      // Ensure projects directory exists
      await mkdir(projectsDir, { recursive: true });

      // Check if already cloned and valid
      const alreadyCloned = isPaneRepo(clonePath);

      if (!alreadyCloned) {
        // If directory exists but isn't a valid Pane repo, refuse to overwrite
        if (existsSync(clonePath)) {
          return {
            success: false,
            error: `The directory ${clonePath} already exists but does not appear to be a Pane repository. Please remove or rename it and try again.`,
          };
        }

        const env = await detectEnvironment();

        if (!env.gitInstalled) {
          return { success: false, error: 'Git is not installed' };
        }

        if (env.ghReady) {
          // Try fork + clone
          try {
            const commandRunner = new CommandRunner({ path: projectsDir, wsl_enabled: false, wsl_distribution: null });
            await commandRunner.execAsync(
              `gh repo fork ${PANE_REPO} --clone -- "${clonePath}"`,
              projectsDir,
              { timeout: 300000 }
            );
          } catch (forkError) {
            const errorMsg = forkError instanceof Error ? forkError.message : String(forkError);

            if (errorMsg.includes('already exists')) {
              // Fork exists on GitHub — find it and clone
              try {
                // Use --jq (long form) with double quotes for Windows cmd.exe compatibility
                const jqFilter = `.[] | select(.parent.nameWithOwner == \\"${PANE_REPO}\\") | .nameWithOwner`;
                const forkName = execSync(
                  `gh repo list --fork --limit 1000 --json nameWithOwner,parent --jq "${jqFilter}"`,
                  shellExecOpts({ encoding: 'utf-8', timeout: 30000, windowsHide: true } satisfies ExecSyncOptionsWithStringEncoding)
                ).trim();

                if (forkName) {
                  const commandRunner = new CommandRunner({ path: projectsDir, wsl_enabled: false, wsl_distribution: null });
                  await commandRunner.execAsync(
                    `gh repo clone ${forkName} "${clonePath}"`,
                    projectsDir,
                    { timeout: 300000 }
                  );
                } else {
                  // Couldn't find fork, fall back to plain clone
                  const commandRunner = new CommandRunner({ path: projectsDir, wsl_enabled: false, wsl_distribution: null });
                  await commandRunner.execAsync(
                    `git clone ${PANE_REPO_URL} "${clonePath}"`,
                    projectsDir,
                    { timeout: 300000 }
                  );
                }
              } catch {
                // Last resort: plain clone
                const commandRunner = new CommandRunner({ path: projectsDir, wsl_enabled: false, wsl_distribution: null });
                await commandRunner.execAsync(
                  `git clone ${PANE_REPO_URL} "${clonePath}"`,
                  projectsDir,
                  { timeout: 300000 }
                );
              }
            } else {
              // Fork failed for another reason — fall back to plain clone
              const commandRunner = new CommandRunner({ path: projectsDir, wsl_enabled: false, wsl_distribution: null });
              await commandRunner.execAsync(
                `git clone ${PANE_REPO_URL} "${clonePath}"`,
                projectsDir,
                { timeout: 300000 }
              );
            }
          }
        } else {
          // git only — plain clone
          const commandRunner = new CommandRunner({ path: projectsDir, wsl_enabled: false, wsl_distribution: null });
          await commandRunner.execAsync(
            `git clone ${PANE_REPO_URL} "${clonePath}"`,
            projectsDir,
            { timeout: 300000 }
          );
        }
      }

      // Check if project already exists in database
      const existingProjects = databaseService.getAllProjects();
      const existingPaneProject = existingProjects.find(p => p.path === clonePath);

      if (existingPaneProject) {
        // Already registered — just activate it
        databaseService.setActiveProject(existingPaneProject.id);
        sessionManager.setActiveProject(existingPaneProject);
        return {
          success: true,
          data: {
            projectId: existingPaneProject.id,
            projectPath: clonePath,
            wasAlreadyRegistered: true,
            wasAlreadyCloned: alreadyCloned,
          }
        };
      }

      // Create project in database
      const project = databaseService.createProject(
        'Pane',
        clonePath,
        undefined, // systemPrompt
        undefined, // runScript
        undefined, // buildScript
        undefined, // default_permission_mode
        undefined, // openIdeCommand
      );

      if (!project) {
        return { success: false, error: 'Failed to create project in database' };
      }

      // Set as active project
      databaseService.setActiveProject(project.id);
      sessionManager.setActiveProject(project);
      sessionManager.emit('project:list-changed');

      return {
        success: true,
        data: {
          projectId: project.id,
          projectPath: clonePath,
          wasAlreadyRegistered: false,
          wasAlreadyCloned: alreadyCloned,
        }
      };
    } catch (error) {
      console.error('[Onboarding] Failed to setup default repo:', error);
      const errorMsg = error instanceof Error ? error.message : 'Failed to setup default repository';

      // Provide user-friendly error for common cases
      if (errorMsg.includes('Could not resolve host') || errorMsg.includes('Connection timed out')) {
        return { success: false, error: "Pane couldn't reach GitHub" };
      }

      return { success: false, error: errorMsg };
    }
  });

  // Support Pane via gh API: star the repo and follow the maintainer.
  ipcMain.handle('onboarding:support-project', async () => {
    const results = {
      starred: starPaneRepo(),
      followed: followSupportUser(),
    };

    if (results.starred || results.followed) {
      if (analyticsManager) {
        analyticsManager.track('onboarding_project_supported', results);
      }

      return { success: true, data: results };
    }

    return { success: false, error: 'gh_api_failed', data: results };
  });
}
