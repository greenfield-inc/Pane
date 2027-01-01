import { PermissionOverride } from './settings/SettingsControls';
import { useState, useEffect, useRef } from 'react';
import { Save, Trash2, FolderIcon, GitBranch, Settings, Code2, BrainCircuit } from 'lucide-react';
import { API } from '../utils/api';
import { ipcErrorMessage } from '../utils/ipcErrorMessage';
import type { Project } from '../types/project';
import type { DetectedProjectConfig } from '../../../shared/types/projectConfig';
import { Modal, ModalHeader, ModalBody, ModalFooter } from './ui/Modal';
import { Input, Textarea } from './ui/Input';
import { Button } from './ui/Button';
import { EnhancedInput } from './ui/EnhancedInput';
import { FieldWithTooltip } from './ui/FieldWithTooltip';
import { Card } from './ui/Card';
import { Skeleton, SkeletonSwap, TextBone, LoadingStatus } from './ui/Skeleton';
import { Toggle } from './ui/Toggle';
import { useConfigStore } from '../stores/configStore';
import { BUILT_IN_IDES, nextDefaultIdeCommand } from '../../../shared/utils/ideCommands';
import { ProjectEnvVarsSection } from './ProjectEnvVarsSection';
import { DELETE_PROJECT_EFFECT, deleteProject } from './archiveConfirm';
import { projectEnvInputsFrom, projectEnvRowProblem, projectEnvRowsFrom, secretProjectFor, type ProjectEnvRow } from './projectEnvRows';

/** The editable fields, as the form holds them: an unset setting is ''. */
interface SettingsForm {
  name: string;
  path: string;
  permissionMode: NonNullable<Project['default_permission_mode']> | '';
  systemPrompt: string;
  runScript: string;
  buildScript: string;
  archiveScript: string;
  openIdeCommand: string;
  worktreeFolder: string;
  extraDirectories: NonNullable<Project['extra_directories']>;
}

const EMPTY_FORM: SettingsForm = {
  name: '', path: '', permissionMode: '', systemPrompt: '', runScript: '', buildScript: '', archiveScript: '', openIdeCommand: '', worktreeFolder: '', extraDirectories: [],
};

function formFromProject(project: Project): SettingsForm {
  return {
    name: project.name,
    path: project.path,
    permissionMode: project.default_permission_mode ?? '',
    systemPrompt: project.system_prompt || '',
    runScript: project.run_script || '',
    buildScript: project.build_script || '',
    archiveScript: project.archive_script || '',
    openIdeCommand: project.open_ide_command || '',
    worktreeFolder: project.worktree_folder || '',
    extraDirectories: project.extra_directories ?? [],
  };
}

const FORM_FIELDS: readonly (keyof SettingsForm)[] = [
  'name', 'path', 'permissionMode', 'systemPrompt', 'runScript', 'buildScript', 'archiveScript', 'openIdeCommand', 'worktreeFolder', 'extraDirectories',
];

interface ProjectSettingsProps {
  project: Project;
  isOpen: boolean;
  onClose: () => void;
  onUpdate: () => void;
  onDelete: () => void;
}

export default function ProjectSettings({ project, isOpen, onClose, onUpdate, onDelete }: ProjectSettingsProps) {
  const [form, setForm] = useState<SettingsForm>(EMPTY_FORM);
  // The project the form edits, and its saved values. A field still equal to them is untouched.
  const savedForm = useRef<{ projectId: number; form: SettingsForm } | null>(null);
  const [detectedConfig, setDetectedConfig] = useState<DetectedProjectConfig | null>(null);
  const [currentBranch, setCurrentBranch] = useState<string | null>(null);
  const [useIdeForAllProjects, setUseIdeForAllProjects] = useState(false);
  // "Use for all projects" when the dialog opened: only turning the toggle off clears the default.
  const ideSharedAtOpen = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [envRows, setEnvRows] = useState<ProjectEnvRow[]>([]);
  // Null until loaded, so a failed load never saves an empty list over the stored one.
  const [loadedEnvRows, setLoadedEnvRows] = useState<ProjectEnvRow[] | null>(null);
  const defaultIdeCommand = useConfigStore(state => state.config?.defaultIdeCommand)?.trim() || undefined;
  const updateConfig = useConfigStore(state => state.updateConfig);

  const { name, path, systemPrompt, runScript, buildScript, archiveScript, openIdeCommand, worktreeFolder } = form;
  const setField = (field: keyof SettingsForm) => (value: string) => setForm(current => ({ ...current, [field]: value }));
  const setName = setField('name');
  const setPath = setField('path');
  const setSystemPrompt = setField('systemPrompt');
  const setRunScript = setField('runScript');
  const setBuildScript = setField('buildScript');
  const setArchiveScript = setField('archiveScript');
  const setOpenIdeCommand = setField('openIdeCommand');
  const setWorktreeFolder = setField('worktreeFolder');

  const folders = form.extraDirectories;
  const setFolders = (extraDirectories: SettingsForm['extraDirectories']) => setForm(current => ({ ...current, extraDirectories }));

  // The branch and config file shown beside the scripts, read from the project's path.
  // Detection is best-effort: if a call fails the badges simply don't appear, which is
  // fine because the config-file fallback still happens at runtime in the main process.
  // A reply for an earlier project or path is dropped.
  const detection = useRef(0);
  const detectProject = (target: Project) => {
    const request = ++detection.current;
    setCurrentBranch(null);
    setDetectedConfig(null);
    if (target.path) {
      window.electronAPI.git.detectBranch(target.path).then((result) => {
        if (request === detection.current && result.success && result.data) setCurrentBranch(result.data);
      });
    }
    window.electronAPI.projects.detectConfig(target.id.toString()).then((result) => {
      if (request === detection.current && result.success && result.data) setDetectedConfig(result.data);
    }).catch(() => {
      // Config detection is optional; don't block the UI
    });
  };

  useEffect(() => {
    if (!isOpen || !project) {
      savedForm.current = null;
      return;
    }
    const previous = savedForm.current?.projectId === project.id ? savedForm.current.form : null;
    const saved = formFromProject(project);
    savedForm.current = { projectId: project.id, form: saved };
    if (previous) {
      // Settings saved elsewhere while the dialog is open (runpane, MCP, another window)
      // update the fields the user hasn't edited and keep the ones they have.
      setForm(current => {
        const next = { ...current };
        for (const field of FORM_FIELDS) {
          if (current[field] === previous[field]) Object.assign(next, { [field]: saved[field] });
        }
        return next;
      });
      if (saved.path !== previous.path) detectProject(project);
      return;
    }
    // Opened, or switched to another project (the active Pane moved to another repo):
    // start over so no edit made for one project is saved onto another.
    setForm(saved);
    const savedDefault = useConfigStore.getState().config?.defaultIdeCommand?.trim();
    ideSharedAtOpen.current = Boolean(savedDefault) && project.open_ide_command?.trim() === savedDefault;
    setUseIdeForAllProjects(ideSharedAtOpen.current);
    setError(null);
    detectProject(project);
    setEnvRows([]);
    setLoadedEnvRows(null);
    const projectId = project.id;
    window.electronAPI.projects.getEnvVars(projectId).then((result) => {
      if (savedForm.current?.projectId !== projectId) return;
      if (result.success && result.data) {
        const rows = projectEnvRowsFrom(result.data);
        setEnvRows(rows);
        setLoadedEnvRows(rows);
      } else {
        setError(result.error || 'Pane could not load this project\'s environment variables.');
      }
    }).catch((err) => {
      if (savedForm.current?.projectId !== projectId) return;
      setError(ipcErrorMessage(err, 'Pane could not load this project\'s environment variables.'));
    });
  }, [isOpen, project]);

  const handleSave = async () => {
    setIsSaving(true);
    setError(null);

    try {
      const envProblem = envRows.map((row, index) => projectEnvRowProblem(row, envRows.slice(0, index))).find(Boolean);
      if (envProblem) throw new Error(`${envProblem} Nothing was saved.`);
      if (loadedEnvRows !== null && envRows !== loadedEnvRows) {
        const envResponse = await window.electronAPI.projects.setEnvVars(project.id, projectEnvInputsFrom(envRows, secretProjectFor(project.name)));
        if (!envResponse.success || !envResponse.data) {
          throw new Error(envResponse.error || 'Pane could not save the environment variables.');
        }
        // Typed values are now Pane secrets; show the saved references.
        const savedRows = projectEnvRowsFrom(envResponse.data);
        setEnvRows(savedRows);
        setLoadedEnvRows(savedRows);
      }

      // Save only the fields edited here, so a save never undoes a change made
      // elsewhere while the dialog was open.
      const saved = savedForm.current?.form ?? EMPTY_FORM;
      const edited = (field: keyof SettingsForm) => form[field] !== saved[field];
      const updates: Partial<Project> = {};
      if (edited('name')) updates.name = name;
      if (edited('path')) updates.path = path;
      if (edited('permissionMode')) updates.default_permission_mode = form.permissionMode || null;
      if (edited('systemPrompt')) updates.system_prompt = systemPrompt || null;
      if (edited('runScript')) updates.run_script = runScript || null;
      if (edited('buildScript')) updates.build_script = buildScript || null;
      if (edited('archiveScript')) updates.archive_script = archiveScript || null;
      if (edited('openIdeCommand')) updates.open_ide_command = openIdeCommand || null;
      if (edited('extraDirectories')) updates.extra_directories = folders;
      if (edited('worktreeFolder')) updates.worktree_folder = worktreeFolder || null;

      if (Object.keys(updates).length > 0) {
        const response = await API.projects.update(project.id.toString(), updates);
        if (!response.success) {
          throw new Error(response.error || 'Failed to update project');
        }
      }

      const nextDefault = nextDefaultIdeCommand({
        projectCommand: openIdeCommand,
        wasShared: ideSharedAtOpen.current,
        shared: useIdeForAllProjects,
        currentDefault: defaultIdeCommand,
      });
      let defaultError: string | null = null;
      if (nextDefault !== undefined) {
        try {
          await updateConfig({ defaultIdeCommand: nextDefault });
        } catch (err) {
          defaultError = `The project was saved, but the Default Open IDE Command was not ${nextDefault ? 'set' : 'cleared'}: `
            + `${err instanceof Error ? err.message : 'Pane could not save it.'} Try again, or change it in Settings > Worktrees & Git.`;
        }
      }

      onUpdate();
      // Notify other components (e.g. PanelTabBar) that project settings changed so they
      // can re-resolve run scripts and refresh any config-derived state without a full
      // page reload.  Listeners subscribe via `window.addEventListener('project-settings-updated')`.
      window.dispatchEvent(new Event('project-settings-updated'));
      if (defaultError) {
        setError(defaultError);
        return;
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update project');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    setIsDeleting(true);
    try {
      await deleteProject(project.id);
      onDelete();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete project');
      setShowDeleteConfirm(false);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    // A click beside the dialog leaves what was typed in it.
    <Modal isOpen={isOpen} onClose={onClose} size="xl" showCloseButton={false} closeOnOverlayClick={false}>
      <ModalHeader 
        title="Project Settings" 
        icon={<Settings className="w-5 h-5" />}
        onClose={onClose}
        actions={
          <Button
            onClick={handleSave}
            disabled={isSaving || !name || !path}
            variant="primary"
            size="sm"
            icon={<Save className="w-4 h-4" />}
            loading={isSaving}
            loadingText="Saving..."
          >
            Save Changes
          </Button>
        }
      />

      <ModalBody>
        {error && (
          <div className="mb-6 p-4 bg-status-error/10 border border-status-error/30 rounded-lg text-text-primary">
            {error}
          </div>
        )}

        <div className="space-y-8">
          <div className="space-y-6">
            <div className="pane-glass-divider flex items-center gap-2 pb-3 border-b border-border-primary">
              <FolderIcon className="w-5 h-5 text-interactive" />
              <div>
                <h3 className="text-heading-3 font-semibold text-text-primary">Project Overview</h3>
                <p className="text-sm text-text-tertiary">Basic project information and repository details</p>
              </div>
            </div>
            
            <FieldWithTooltip
              label="Project Name"
              tooltip="Display name for this project in Pane's interface."
            >
              <EnhancedInput
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="My Project"
                size="lg"
                fullWidth
              />
            </FieldWithTooltip>

            <FieldWithTooltip
              label="Repository Path"
              tooltip="Local path to the git repository where Pane will manage worktrees."
            >
              <div className="space-y-3">
                <EnhancedInput
                  type="text"
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  placeholder="/path/to/your/repository"
                  size="lg"
                  fullWidth
                />
                {!!project.wsl_enabled && project.wsl_distribution && (
                  <div className="flex items-center gap-2 px-3 py-1.5 rounded-md bg-blue-500/10 border border-blue-500/20 text-blue-400 text-sm">
                    <span className="font-semibold">WSL</span>
                    <span className="text-blue-300/70">|</span>
                    <span>{project.wsl_distribution}</span>
                  </div>
                )}
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={async () => {
                      const result = await API.dialog.openDirectory({
                        title: 'Select Repository Directory',
                        buttonLabel: 'Select',
                      });
                      if (result.success && result.data) {
                        setPath(result.data);
                      }
                    }}
                  >
                    Browse
                  </Button>
                </div>
              </div>
            </FieldWithTooltip>

            <section aria-label="Extra folders" className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <h4 className="text-sm font-medium text-text-primary">Extra folders</h4>
                <Button variant="secondary" size="sm" onClick={async () => {
                  const result = await API.dialog.openDirectory({ title: 'Add an extra folder', buttonLabel: 'Add folder' });
                  const path = result.success && result.data;
                  if (path && !folders.some(folder => folder.path === path)) setFolders([...folders, { path, editable: false }]);
                }}>Add folder</Button>
              </div>
              <p className="text-sm text-text-tertiary">
                New agent tabs use these folders in place. Type @ in chat to find their files.
                Pane requests write access only for editable folders. Shell commands and agents with full access can still change files.
              </p>
              {folders.map((folder, index) => (
                <div key={folder.path} className="flex items-center gap-3">
                  <span className="min-w-0 flex-1 break-all font-mono text-sm text-text-primary">{folder.path}</span>
                  <select aria-label={`Access to ${folder.path}`} value={folder.editable ? 'edit' : 'read'}
                    className="rounded-md border border-border-primary bg-surface-secondary px-2 py-1 text-sm text-text-primary"
                    onChange={event => setFolders(folders.map((item, i) => i === index ? { ...item, editable: event.target.value === 'edit' } : item))}>
                    <option value="read">Read-only</option>
                    <option value="edit">Editable</option>
                  </select>
                  <Button variant="secondary" size="sm" aria-label={`Remove ${folder.path}`}
                    onClick={() => setFolders(folders.filter((_, i) => i !== index))}>Remove</Button>
                </div>
              ))}
            </section>

            <FieldWithTooltip
              label="Current Branch"
              tooltip="The currently checked out branch in your repository. This is auto-detected."
            >
              <Card variant="bordered" padding="md" className="bg-surface-secondary">
                <div className="flex items-center gap-2">
                  <GitBranch className="w-4 h-4 text-text-tertiary" />
                  <SkeletonSwap loading={!currentBranch} skeleton={
                    <>
                      <LoadingStatus label="Detecting the current branch" />
                      <Skeleton className="font-mono"><TextBone text="main" /></Skeleton>
                    </>
                  }>
                    <span className="font-mono text-text-primary">{currentBranch}</span>
                  </SkeletonSwap>
                  <span className="ml-auto px-2 py-1 text-xs bg-surface-tertiary text-text-tertiary rounded">
                    Auto-detected
                  </span>
                </div>
              </Card>
            </FieldWithTooltip>
          </div>

          <div className="space-y-6">
            <div className="pane-glass-divider flex items-center gap-2 pb-3 border-b border-border-primary">
              <GitBranch className="w-5 h-5 text-interactive" />
              <div>
                <h3 className="text-heading-3 font-semibold text-text-primary">Worktree Configuration</h3>
                <p className="text-sm text-text-tertiary">Settings for git worktree creation and management</p>
              </div>
            </div>

            <FieldWithTooltip
              label="Worktree Folder"
              tooltip="Directory where git worktrees will be created. Can be relative to the project or an absolute path."
            >
              <div className="space-y-3">
                <EnhancedInput
                  type="text"
                  value={worktreeFolder}
                  onChange={(e) => setWorktreeFolder(e.target.value)}
                  placeholder="worktrees"
                  size="lg"
                  fullWidth
                />
                <div className="flex justify-between items-center">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-1 text-xs bg-surface-tertiary text-text-tertiary rounded">
                      Default: worktrees/
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={async () => {
                      const result = await API.dialog.openDirectory({
                        title: 'Select Worktree Directory',
                        buttonLabel: 'Select',
                      });
                      if (result.success && result.data) {
                        setWorktreeFolder(result.data);
                      }
                    }}
                  >
                    Browse
                  </Button>
                </div>
              </div>
            </FieldWithTooltip>
          </div>

          <div className="space-y-6">
            <div className="pane-glass-divider flex items-center gap-2 pb-3 border-b border-border-primary">
              <Code2 className="w-5 h-5 text-interactive" />
              <div>
                <h3 className="text-heading-3 font-semibold text-text-primary">Pane Behavior</h3>
                <p className="text-sm text-text-tertiary">Commands and scripts that run during Claude panes</p>
              </div>
            </div>

            <FieldWithTooltip
              label="Open IDE Command"
              tooltip="Command to open the worktree in your IDE. The command will be executed in the worktree directory."
            >
              <Input
                value={openIdeCommand}
                onChange={(e) => setOpenIdeCommand(e.target.value)}
                placeholder={defaultIdeCommand ?? BUILT_IN_IDES[0].command}
                className="font-mono text-sm"
              />
              {defaultIdeCommand && !openIdeCommand.trim() && (
                <p className="mt-1 text-xs text-text-secondary">
                  Empty uses the Default Open IDE Command from Settings: <span className="font-mono">{defaultIdeCommand}</span>
                </p>
              )}
              <div className="mt-2 flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-text-primary">Use for all projects</div>
                  <div className="mt-0.5 text-xs text-text-secondary">
                    Makes this the Default Open IDE Command, used by every project without its own command.
                  </div>
                </div>
                <Toggle
                  checked={useIdeForAllProjects && Boolean(openIdeCommand.trim())}
                  disabled={!openIdeCommand.trim()}
                  aria-label="Use for all projects"
                  size="sm"
                  onChange={setUseIdeForAllProjects}
                />
              </div>
              <p className="mt-1 text-xs text-text-tertiary">
                <span className="text-text-secondary font-semibold">Common Examples:</span>
                <br />
                <span className="font-mono text-text-secondary">• code . </span><span className="text-text-tertiary">(VS Code)</span>
                <br />
                <span className="font-mono text-text-secondary">• cursor . </span><span className="text-text-tertiary">(Cursor)</span>
                <br />
                <span className="font-mono text-text-secondary">• subl . </span><span className="text-text-tertiary">(Sublime Text)</span>
                <br />
                <span className="font-mono text-text-secondary">• idea . </span><span className="text-text-tertiary">(IntelliJ IDEA)</span>
                <br />
                <span className="font-mono text-text-secondary">• open -a "PyCharm" . </span><span className="text-text-tertiary">(PyCharm on macOS)</span>
                <br />
                <br />
                <span className="text-text-secondary font-semibold">Troubleshooting:</span>
                <br />
                <span className="text-text-tertiary">• If the command is not found, use the full path (e.g., </span><span className="font-mono text-text-secondary">/usr/local/bin/code .</span><span className="text-text-tertiary">)</span>
                <br />
                <span className="text-text-tertiary">• For VS Code and Cursor, install the shell command from the Command Palette:</span>
                <br />
                <span className="text-text-tertiary ml-2">→ VS Code: "Shell Command: Install 'code' command in PATH"</span>
                <br />
                <span className="text-text-tertiary ml-2">→ Cursor: "Shell Command: Install 'cursor' command in PATH"</span>
                <br />
                <span className="text-text-tertiary">• The command runs with your shell's environment, inheriting your PATH</span>
              </p>
            </FieldWithTooltip>

            {detectedConfig && (
              <div className="rounded-lg border border-border-secondary bg-surface-secondary/30 px-3 py-2.5 text-xs text-text-tertiary">
                <p className="font-medium text-text-secondary mb-1">
                  Auto-detected: <span className="font-mono text-interactive">{detectedConfig.source}</span>
                </p>
                <p className="leading-relaxed">
                  Pane found a config file in your repo root and will use its scripts as defaults.
                  Values you set below override the config file.
                  {detectedConfig.source === 'pane.json' || detectedConfig.source === 'conductor.json'
                    ? ' This file uses the pane.json format: { "scripts": { "setup": "...", "run": "...", "archive": "..." } }'
                    : ''}
                </p>
                <p className="mt-1 text-[10px] text-text-muted">
                  Detection priority: pane.json → conductor.json → .gitpod.yml → devcontainer.json
                </p>
              </div>
            )}

            <FieldWithTooltip
              label="Build Script"
              tooltip="Commands that run once when creating a new worktree. Use for setup tasks like installing dependencies. If left empty, Pane checks for pane.json, conductor.json, .gitpod.yml, or devcontainer.json in your repo."
            >
              <Card variant="bordered" padding="sm" className="bg-surface-secondary/50">
                <Textarea
                  value={buildScript}
                  onChange={(e) => setBuildScript(e.target.value)}
                  rows={4}
                  placeholder="npm install"
                  className="font-mono text-sm bg-transparent border-0 p-3 focus:ring-0 resize-none"
                  fullWidth
                />
              </Card>
              {/* "From <source>" badge — shown only when the user has not set an explicit
                  override AND `detectProjectConfig` found a value in a config file.
                  The badge previews what Pane will automatically use at runtime.
                  The same pattern is repeated for the Run Commands and Archive Script fields. */}
              {!buildScript && detectedConfig?.setup && (
                <div className="flex items-center gap-2 mt-1 text-xs text-text-tertiary">
                  <span className="px-2 py-0.5 bg-surface-tertiary rounded">
                    From {detectedConfig.source}
                  </span>
                  <span className="truncate">{detectedConfig.setup}</span>
                </div>
              )}
            </FieldWithTooltip>

            <FieldWithTooltip
              label="Run Commands"
              tooltip="Commands for the Play button (dev servers, test watchers). If left empty, Pane uses your repo's pane.json, conductor.json, .gitpod.yml, or devcontainer.json — or falls back to Claude-generated setup."
            >
              <Card variant="bordered" padding="sm" className="bg-surface-secondary/50">
                <Textarea
                  value={runScript}
                  onChange={(e) => setRunScript(e.target.value)}
                  rows={4}
                  placeholder="npm run dev"
                  className="font-mono text-sm bg-transparent border-0 p-3 focus:ring-0 resize-none"
                  fullWidth
                />
              </Card>
              {!runScript && detectedConfig?.run && (
                <div className="flex items-center gap-2 mt-1 text-xs text-text-tertiary">
                  <span className="px-2 py-0.5 bg-surface-tertiary rounded">
                    From {detectedConfig.source}
                  </span>
                  <span className="truncate">{detectedConfig.run}</span>
                </div>
              )}
            </FieldWithTooltip>

            <FieldWithTooltip
              label="Archive Script"
              tooltip="Cleanup commands that run before a worktree is removed when archiving a session. If left empty, Pane checks your repo's config files for a scripts.archive entry."
            >
              <Card variant="bordered" padding="sm" className="bg-surface-secondary/50">
                <Textarea
                  value={archiveScript}
                  onChange={(e) => setArchiveScript(e.target.value)}
                  rows={4}
                  placeholder="npm run cleanup"
                  className="font-mono text-sm bg-transparent border-0 p-3 focus:ring-0 resize-none"
                  fullWidth
                />
              </Card>
              {!archiveScript && detectedConfig?.archive && (
                <div className="flex items-center gap-2 mt-1 text-xs text-text-tertiary">
                  <span className="px-2 py-0.5 bg-surface-tertiary rounded">
                    From {detectedConfig.source}
                  </span>
                  <span className="truncate">{detectedConfig.archive}</span>
                </div>
              )}
            </FieldWithTooltip>

          </div>

          {loadedEnvRows !== null && (
            <ProjectEnvVarsSection rows={envRows} onChange={setEnvRows} defaultProject={secretProjectFor(project.name)} />
          )}

          <div className="space-y-6">
            <div className="pane-glass-divider flex items-center gap-2 pb-3 border-b border-border-primary">
              <BrainCircuit className="w-5 h-5 text-interactive" />
              <div>
                <h3 className="text-heading-3 font-semibold text-text-primary">Claude Code</h3>
                <p className="text-sm text-text-tertiary">Permissions and instructions for this repository</p>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-sm font-medium text-text-primary">Claude permissions</div>
              <PermissionOverride value={form.permissionMode} inherit="App default" onChange={setField('permissionMode')} />
            </div>

            <FieldWithTooltip
              label="Project System Prompt"
              tooltip="Custom instructions that will be added to every Claude pane for this project. Use this to provide context about your codebase, coding standards, or preferred approaches."
            >
              <Card variant="bordered" padding="sm" className="bg-surface-secondary/50">
                <Textarea
                  value={systemPrompt}
                  onChange={(e) => setSystemPrompt(e.target.value)}
                  rows={6}
                  placeholder="This project uses TypeScript and follows strict ESLint rules..."
                  className="font-mono text-sm bg-transparent border-0 p-3 focus:ring-0 resize-none"
                  fullWidth
                />
              </Card>
            </FieldWithTooltip>
          </div>

          <div className="border-t border-status-error/20 pt-6">
            <div className="pane-glass-divider flex items-center gap-2 pb-3 border-b border-status-error/20">
              <Trash2 className="w-5 h-5 text-status-error" />
              <div>
                <h3 className="text-heading-3 font-semibold text-status-error">Danger Zone</h3>
                <p className="text-sm text-text-tertiary">Irreversible actions for this project</p>
              </div>
            </div>
            
            <div className="mt-4">
              {!showDeleteConfirm ? (
                <Button
                  onClick={() => setShowDeleteConfirm(true)}
                  variant="danger"
                  icon={<Trash2 className="w-4 h-4" />}
                >
                  Delete Project
                </Button>
              ) : (
                <div className="space-y-4">
                  <Card variant="bordered" padding="md" className="bg-status-error/5 border-status-error/20">
                    <p className="text-sm text-text-secondary mb-3">
                      Delete this project? {DELETE_PROJECT_EFFECT}
                    </p>
                    <div className="flex space-x-3">
                      <Button
                        onClick={handleDelete}
                        variant="danger"
                        size="sm"
                        loading={isDeleting}
                        loadingText="Stopping agents and deleting..."
                      >
                        Yes, Delete Project
                      </Button>
                      <Button
                        onClick={() => setShowDeleteConfirm(false)}
                        variant="secondary"
                        size="sm"
                        disabled={isDeleting}
                      >
                        Cancel
                      </Button>
                    </div>
                  </Card>
                </div>
              )}
            </div>
          </div>
        </div>
      </ModalBody>

      <ModalFooter>
        <Button
          onClick={onClose}
          variant="ghost"
          size="md"
        >
          Cancel
        </Button>
        <Button
          onClick={handleSave}
          disabled={isSaving || !name || !path}
          variant="primary"
          size="md"
          icon={<Save className="w-4 h-4" />}
          loading={isSaving}
          loadingText="Saving..."
        >
          Save Changes
        </Button>
      </ModalFooter>
    </Modal>
  );
}
