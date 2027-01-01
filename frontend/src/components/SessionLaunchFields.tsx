import { CustomResumeFields } from './CustomResumeFields';
import type { CustomCommandResume } from '../../../shared/types/customCommandResume';
import type { SessionInstructionMode } from '../../../shared/types/sessionProfile';
import { useId, useRef, useState } from 'react';
import type { AppConfig } from '../../../shared/types/config';
import { Input } from './ui/Input';
import { Textarea } from './ui/Textarea';
import { Button } from './ui/Button';
import { Modal, ModalBody, ModalFooter, ModalHeader } from './ui/Modal';

const menuModes = ['standard', 'minimal'] as const;
const modes = {
  standard: { label: 'Standard', detail: 'Use the full Pane workflow, including status pages, approvals and cleanup.' },
  minimal: { label: 'Minimal', detail: 'Use a short workflow for assigning work, checking results and handling blockers. Close unused agent tabs and archive clean Panes after PRs merge or close.' },
  custom: { label: 'Custom', detail: 'Keep Pane’s coordination and approval rules. Describe your workflow below, including any installed skills or guide paths the agent should read.' },
};

interface SessionLaunchFieldsProps {
  resume?: CustomCommandResume | null;
  onResumeChange?: (resume: CustomCommandResume | null) => void;
  command: string;
  profile: string;
  instructionMode: SessionInstructionMode;
  customCommands?: AppConfig['customCommands'];
  onCommandChange: (command: string) => void;
  onProfileChange: (values: { profile: string; instructionMode: SessionInstructionMode }) => void | Promise<boolean>;
}

export function SessionLaunchFields({ resume, onResumeChange, command, profile, instructionMode, customCommands = [], onCommandChange, onProfileChange }: SessionLaunchFieldsProps) {
  const [editingProfile, setEditingProfile] = useState(false);
  const [draftProfile, setDraftProfile] = useState(profile);
  const [draftMode, setDraftMode] = useState(instructionMode);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'failed'>('idle');
  const saving = saveState === 'saving';
  const modeId = useId();
  const selectId = useId();
  const commandInput = useRef<HTMLInputElement>(null);
  const [customSelected, setCustomSelected] = useState(false);
  const commands = customCommands.filter(item => item.name && item.command);
  const selectedIndex = commands.findIndex(item => item.command === command);

  return (
    <div className="space-y-4">
      <div>
        <label htmlFor={selectId} className="mb-2 block text-sm font-medium text-text-primary">Launch command</label>
        <select
          id={selectId}
          value={customSelected ? 'custom' : !command ? 'builtin' : selectedIndex >= 0 ? String(selectedIndex) : 'custom'}
          onChange={event => {
            const value = event.target.value;
            setCustomSelected(value === 'custom');
            if (value === 'custom') commandInput.current?.focus();
            if (value === 'builtin') { onCommandChange(''); onResumeChange?.(null); }
            else if (value !== 'custom') { onCommandChange(commands[Number(value)].command); onResumeChange?.(commands[Number(value)].resume ?? null); }
          }}
          className="w-full rounded-md border border-border-primary bg-surface-primary px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-2 focus:ring-interactive"
        >
          <option value="builtin">Selected agent default</option>
          {commands.map((item, index) => <option key={`${index}-${item.name}`} value={index}>{item.name}</option>)}
          <option value="custom">Custom command</option>
        </select>
      </div>
      <Input
        ref={commandInput}
        label="Custom command and arguments"
        value={command}
        onChange={event => { setCustomSelected(false); onCommandChange(event.target.value); }}
        placeholder="claude --model sonnet"
        helperText="Leave empty to use the selected agent’s default command."
        fullWidth
      />
      {onResumeChange && <CustomResumeFields command={command} value={resume} onChange={onResumeChange} />}
      <div className="flex items-center justify-between gap-4 border-t border-border-primary pt-4">
        <div>
          <p className="text-sm font-medium text-text-primary">Session behavior</p>
          <p className="text-xs text-text-secondary">{modes[instructionMode].label} orchestration</p>
        </div>
        <Button type="button" variant="secondary" size="sm" onClick={() => {
          setDraftProfile(profile);
          setDraftMode(instructionMode);
          setSaveState('idle');
          setEditingProfile(true);
        }}>Edit behavior…</Button>
      </div>
      <Modal isOpen={editingProfile} onClose={() => { if (!saving) setEditingProfile(false); }} size="lg" ariaLabel="Edit Session behavior">
        <ModalHeader title="Session behavior" className="shrink-0" />
        <ModalBody className="min-h-0 space-y-3">
          <label htmlFor={modeId} className="block text-sm font-medium text-text-primary">Orchestration instructions</label>
          <select
            id={modeId}
            disabled={saving}
            value={draftMode}
            onChange={event => {
              const mode = menuModes.find(value => value === event.target.value);
              if (mode) setDraftMode(mode);
            }}
            className="w-full rounded-md border border-border-primary bg-surface-primary px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-2 focus:ring-interactive"
          >
            {/* Keep a saved CLI mode selected until the user chooses a visible mode. */}
            {draftMode === 'custom' && <option hidden disabled value="custom">{modes.custom.label}</option>}
            {menuModes.map(mode => <option key={mode} value={mode}>{modes[mode].label}</option>)}
          </select>
          <p className="text-sm text-text-secondary">{modes[draftMode].detail}</p>
          <Textarea
            label="Session behavior"
            disabled={saving}
            value={draftProfile}
            onChange={event => setDraftProfile(event.target.value)}
            rows={10}
            className="max-h-[35vh]"
            autoFocus
            fullWidth
          />
          {saveState === 'failed' && <p role="alert" className="text-sm text-status-error">Pane couldn’t save this behavior. Your draft is still here. Try saving again.</p>}
        </ModalBody>
        <ModalFooter className="shrink-0">
          <Button type="button" variant="secondary" disabled={saving} onClick={() => setEditingProfile(false)}>Back</Button>
          <Button type="button" loading={saving} onClick={async () => {
            setSaveState('saving');
            const saved = await onProfileChange({ profile: draftProfile, instructionMode: draftMode });
            if (saved === false) {
              setSaveState('failed');
              return;
            }
            setSaveState('idle');
            setEditingProfile(false);
          }}>Save behavior</Button>
        </ModalFooter>
      </Modal>
    </div>
  );
}
