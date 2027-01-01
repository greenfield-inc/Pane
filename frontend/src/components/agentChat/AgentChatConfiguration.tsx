import { useId, useImperativeHandle, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { Check, ChevronDown, Plus, RefreshCw, SlidersHorizontal, Upload } from 'lucide-react';
import type { AgentChatConfigOption } from '../../../../shared/types/agentChat';
import { modelSummary, onOffValues, triggerLabels, type ComposerControls } from '../../../../shared/chatComposerControls';
import { formatKeyDisplay } from '../../utils/hotkeyUtils';
import { Dropdown } from '../ui/Dropdown';
import { ComposerTooltip } from './ComposerTooltip';

type Settings = {
  controls: ComposerControls;
  disabled: boolean;
  configure: (id: string, value: string) => void;
};

const configuration = 'Conversation configuration';

/** Escape also closes the popover when a focused choice is showing its tooltip. */
function dismiss(event: KeyboardEvent, close: () => void) {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  close();
}

/** Tab visits one choice per field. Up/down are Dropdown's, left/right stay in a segment. */
function navigate(event: KeyboardEvent<HTMLElement>, close: () => void) {
  const field = event.target instanceof Element && event.target.closest('[role="radiogroup"]');
  if (!field) return;
  if (event.key === 'Tab') {
    event.preventDefault();
    event.stopPropagation();
    const fields = [...event.currentTarget.querySelectorAll('[role="radiogroup"]')];
    const next = fields[fields.indexOf(field) + (event.shiftKey ? -1 : 1)];
    if (next) next.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
    else close();
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    const options = [...field.querySelectorAll('button')];
    const current = options.findIndex(option => option === event.target);
    options[(current + (event.key === 'ArrowLeft' ? -1 : 1) + options.length) % options.length]?.focus();
  }
}

function Choices({ control, disabled, configure, segmented, initial }: Pick<Settings, 'disabled' | 'configure'> & {
  control: AgentChatConfigOption;
  segmented: boolean;
  initial: boolean;
}) {
  const selected = control.options.findIndex(option => option.value === control.currentValue);
  const focusIndex = Math.max(0, selected);
  return <div className="chat-field" role="radiogroup" aria-label={control.name}
    aria-orientation={segmented ? 'horizontal' : 'vertical'}>
    <div className="chat-field-name">{control.name}</div>
    <div className={segmented ? 'chat-segments' : undefined}>
      {control.options.map((option, index) => <ComposerTooltip key={option.value} content={`${control.name} · ${option.name}`}>
        <button type="button" role="radio" aria-checked={index === selected} disabled={disabled}
          tabIndex={index === focusIndex ? 0 : -1}
          data-autofocus={initial && index === focusIndex ? '' : undefined}
          className={segmented ? 'chat-segment' : 'chat-choice'}
          onClick={() => { if (index !== selected) configure(control.id, option.value); }}>
          <span>{option.name}</span>
          {!segmented && index === selected && <Check size={15} aria-hidden />}
        </button>
      </ComposerTooltip>)}
    </div>
  </div>;
}

export function AgentChatConfiguration({ controls, disabled, configure, openModeRef }: Settings & { openModeRef?: Ref<() => void> }) {
  const summaryId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [focusMode, setFocusMode] = useState(false);
  // The permission shield is a shortcut into this same dialog, anchored to the model button.
  useImperativeHandle(openModeRef, () => () => {
    setFocusMode(true);
    trigger.current?.click();
  }, []);
  const { model, effort } = triggerLabels(controls);
  const fields = [controls.model, controls.effort, ...controls.more, controls.mode].filter((control): control is AgentChatConfigOption => !!control?.options.length);
  if (!fields.length) return null;
  const summary = modelSummary(controls);
  return <Dropdown className="chat-anchor chat-anchor-model" width="auto" items={[]} formLabel={configuration} menuClassName="composer-menu chat-popover chat-model-menu"
    onOpenChange={open => { if (!open) setFocusMode(false); }}
    trigger={<ComposerTooltip aria-describedby={summaryId} content={`${configuration} · ${summary}`}>
      <button ref={trigger} type="button" disabled={disabled} aria-label={configuration} className="chat-chip chat-model">
        <span id={summaryId} hidden>{summary}</span>
        <SlidersHorizontal className="chat-model-icon" size={16} aria-hidden />
        {(model || !effort) && <span className="chat-model-name">{model ?? summary}</span>}
        {effort && <span className="chat-model-effort">{effort}</span>}
        <ChevronDown className="chat-model-chevron composer-chevron" size={12} aria-hidden />
      </button>
    </ComposerTooltip>}
    footer={({ close }) => <div onKeyDownCapture={event => dismiss(event, close)} onKeyDown={event => navigate(event, close)}>
      {fields.map(control => <Choices key={control.id} control={control} disabled={disabled} configure={configure}
        initial={control === (focusMode ? controls.mode : fields[0])}
        segmented={control === controls.effort ? control.options.length <= 5 : !!onOffValues(control)} />)}
    </div>} />;
}

/** The picker lives outside the menu so it can receive files after the menu closes. */
export function ComposerActions({ disabled, upload, children }: {
  disabled: boolean;
  upload?: { label: string; open: () => void; blocked?: string; tip?: string };
  children: (close: () => void) => ReactNode;
}) {
  const label = 'Composer actions';
  return <Dropdown className="chat-anchor chat-anchor-plus" width="auto" position="top-left" items={[]} menuLabel={label}
    menuClassName="composer-menu chat-popover chat-plus-menu"
    trigger={<ComposerTooltip content={label}>
      <button type="button" className="chat-icon chat-plus" aria-label={label} disabled={disabled}><Plus size={18} aria-hidden /></button>
    </ComposerTooltip>}
    footer={({ close }) => <div onKeyDownCapture={event => dismiss(event, close)}>
      {upload && <ComposerTooltip side="right" content={upload.blocked ?? upload.tip ?? 'PNG, JPEG, WebP or GIF · 5 MiB max'}>
        <button type="button" className="chat-choice" role="menuitem" disabled={!!upload.blocked}
          aria-keyshortcuts="Meta+U Control+U" onClick={() => { upload.open(); close(); }}>
          <Upload size={15} aria-hidden /><span>{upload.label}</span>
          <kbd aria-hidden>{formatKeyDisplay('mod+u')}</kbd>
        </button>
      </ComposerTooltip>}
      {children(close)}
    </div>} />;
}

export function AgentChatActions({ upload, files, refresh }: {
  upload?: () => void;
  files?: boolean;
  refresh?: () => void;
}) {
  return <ComposerActions disabled={!upload && !refresh} upload={upload && {
    open: upload, label: files ? 'Upload files' : 'Upload image', tip: files ? 'Attach photos or files' : undefined,
  }}>
    {close => refresh && <ComposerTooltip side="right" content="Reload messages and settings">
      <button type="button" className="chat-choice" role="menuitem" onClick={() => { refresh(); close(); }}>
        <RefreshCw size={15} aria-hidden /><span>Refresh conversation</span>
      </button>
    </ComposerTooltip>}
  </ComposerActions>;
}
