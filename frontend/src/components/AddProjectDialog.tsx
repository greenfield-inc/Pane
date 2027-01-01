import { useRef, useState } from 'react';
import { FolderPlus, GitBranch } from 'lucide-react';
import { Modal, ModalHeader, ModalBody, ModalFooter } from './ui/Modal';
import { Button } from './ui/Button';
import { EnhancedInput } from './ui/EnhancedInput';
import { FieldWithTooltip } from './ui/FieldWithTooltip';
import { Card } from './ui/Card';
import { Skeleton, SkeletonSwap, TextBone, LoadingStatus } from './ui/Skeleton';
import { API } from '../utils/api';
import { showActionError } from '../stores/errorStore';
import { useNavigationStore } from '../stores/navigationStore';
import type { CreateProjectRequest } from '../types/project';

interface AddProjectDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export function AddProjectDialog({ isOpen, onClose }: AddProjectDialogProps) {
  const [newProject, setNewProject] = useState<CreateProjectRequest>({ name: '', path: '', buildScript: '', runScript: '' });
  const [detectedBranch, setDetectedBranch] = useState<string | null>(null);
  const [branchDetectionFailed, setBranchDetectionFailed] = useState(false);
  const [showValidationErrors, setShowValidationErrors] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  // An answer is used only while the path, or the opening of the dialog, it was asked for is current.
  const branchRequest = useRef(0);
  const opening = useRef(0);

  const navigateToProject = useNavigationStore(s => s.navigateToProject);

  const detectCurrentBranch = async (path: string) => {
    const request = ++branchRequest.current;
    if (!path) {
      setDetectedBranch(null);
      setBranchDetectionFailed(false);
      return;
    }
    setDetectedBranch(null);
    setBranchDetectionFailed(false);
    try {
      const response = await API.projects.detectBranch(path);
      if (request !== branchRequest.current) return;
      if (response.success && response.data) {
        setDetectedBranch(response.data);
        setBranchDetectionFailed(false);
      } else {
        setDetectedBranch(null);
        setBranchDetectionFailed(true);
      }
    } catch {
      if (request !== branchRequest.current) return;
      setDetectedBranch(null);
      setBranchDetectionFailed(true);
    }
  };

  const handleCreateProject = async () => {
    if (!newProject.name || !newProject.path) {
      setShowValidationErrors(true);
      return;
    }
    const openedAs = opening.current;
    setIsCreating(true);
    try {
      const projectToCreate = {
        ...newProject,
        active: false,
      };

      const response = await API.projects.create(projectToCreate);
      if (!response.success || !response.data) {
        console.error('Failed to create project:', response.error);
        showActionError('Could not add the project', response.error);
        return;
      }

      // Dispatch event for ProjectSessionList to refresh
      window.dispatchEvent(new Event('project-changed'));

      // The dialog was closed, and may be open again for another project: leave it and the view alone.
      if (openedAs !== opening.current) return;

      // Reset form state and close
      resetAndClose();

      // Navigate to the new project
      navigateToProject(response.data.id);
    } catch (e) {
      console.error('Failed to create project:', e);
      showActionError('Could not add the project', e);
    } finally {
      // The dialog may be open again for another project, which has its own Create.
      if (openedAs === opening.current) setIsCreating(false);
    }
  };

  const resetAndClose = () => {
    branchRequest.current += 1;
    opening.current += 1;
    setIsCreating(false);
    setNewProject({ name: '', path: '', buildScript: '', runScript: '' });
    setDetectedBranch(null);
    setBranchDetectionFailed(false);
    setShowValidationErrors(false);
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={resetAndClose}
      size="lg"
    >
      <ModalHeader title="Add New Repository" icon={<FolderPlus className="w-5 h-5" />} />
      <ModalBody>
        <div className="space-y-6">
          <FieldWithTooltip
            label="Project Name"
            tooltip="A display name for this project in the sidebar"
          >
            <EnhancedInput
              type="text"
              value={newProject.name}
              onChange={(e) => {
                setNewProject({ ...newProject, name: e.target.value });
                if (showValidationErrors) setShowValidationErrors(false);
              }}
              placeholder="Enter project name"
              size="lg"
              fullWidth
              required
              showRequiredIndicator={showValidationErrors}
            />
          </FieldWithTooltip>

          <FieldWithTooltip
            label="Repository Path"
            tooltip="Path to a git repository. ~ and relative paths are expanded to an absolute path."
          >
            <div className="space-y-2">
              <EnhancedInput
                type="text"
                value={newProject.path}
                onChange={(e) => {
                  setNewProject({ ...newProject, path: e.target.value });
                  detectCurrentBranch(e.target.value);
                  if (showValidationErrors) setShowValidationErrors(false);
                }}
                placeholder="/path/to/your/repository"
                size="lg"
                fullWidth
                required
                showRequiredIndicator={showValidationErrors}
              />
              <div className="flex justify-end">
                <Button
                  onClick={async () => {
                    // SAFETY: The named IPC/API channel contract establishes this response payload type.
                    const result = await window.electron?.invoke('dialog:open-directory') as { success: boolean; data?: string } | undefined;
                    if (result?.success && result.data) {
                      setNewProject({ ...newProject, path: result.data });
                      detectCurrentBranch(result.data);
                    }
                  }}
                  variant="secondary"
                  size="sm"
                >
                  Browse
                </Button>
              </div>
            </div>
          </FieldWithTooltip>

          {newProject.path && (
            <FieldWithTooltip
              label="Detected Branch"
              tooltip="The main branch Pane will use as the base for worktrees"
            >
              <Card variant="bordered" padding="md">
                <div className="flex items-center gap-2 text-sm text-text-secondary">
                  <GitBranch className="w-4 h-4" />
                  {branchDetectionFailed ? (
                    <span className="font-mono text-status-error">{detectedBranch ?? 'Could not detect a git branch'}</span>
                  ) : (
                    <SkeletonSwap loading={detectedBranch === null} skeleton={
                      <>
                        <LoadingStatus label="Detecting the git branch" />
                        <Skeleton className="font-mono"><TextBone text="main" /></Skeleton>
                      </>
                    }>
                      <span className="font-mono">{detectedBranch}</span>
                    </SkeletonSwap>
                  )}
                </div>
              </Card>
            </FieldWithTooltip>
          )}

        </div>
      </ModalBody>
      <ModalFooter>
        <Button
          onClick={resetAndClose}
          variant="ghost"
          size="md"
        >
          Cancel
        </Button>
        <Button
          onClick={handleCreateProject}
          disabled={isCreating || !newProject.name || !newProject.path}
          loading={isCreating}
          loadingText="Creating..."
          variant="primary"
          size="md"
        >
          Create
        </Button>
      </ModalFooter>
    </Modal>
  );
}
