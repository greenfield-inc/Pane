import { useId, type KeyboardEvent } from 'react';
import { Check, ChevronDown, Plus, RefreshCw, SlidersHorizontal, Upload } from 'lucide-react';
import type { AgentChatConfigOption } from '../../../../shared/types/agentChat';
import { modelSummary, onOffValues, triggerLabels, type ComposerControls } from '../../../../shared/chatComposerControls';
import { formatKeyDisplay } from '../../utils/hotkeyUtils';
import { Dropdown } from '../ui/Dropdown';
import { Tooltip } from '../ui/Tooltip';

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

function Choices({ control, disabled, configure, segmented = false, close }: Pick<Settings, 'disabled' | 'configure'> & {
  control: AgentChatConfigOption;
  segmented?: boolean;
  close?: () => void;
}) {
  const menu = !!close;
  const selected = control.options.findIndex(option => option.value === control.currentValue);
  const focusIndex = menu ? -1 : Math.max(0, selected);
  return <div className="chat-field" role={menu ? 'group' : 'radiogroup'} aria-label={control.name}
    aria-orientation={menu ? undefined : segmented ? 'horizontal' : 'vertical'}>
    <div className="chat-field-name">{control.name}</div>
    <div className={segmented ? 'chat-segments' : undefined}>
      {control.options.map((option, index) => <Tooltip key={option.value} content={<span className="chat-tip">{control.name} · {option.name}</span>}>
        <button type="button" role={menu ? 'menuitemradio' : 'radio'} aria-checked={index === selected} disabled={disabled}
          tabIndex={index === focusIndex ? 0 : -1}
          data-autofocus={index === focusIndex ? '' : undefined}
          className={segmented ? 'chat-segment' : 'chat-choice'}
          onClick={() => {
            if (index !== selected) configure(control.id, option.value);
            close?.();
          }}>
          <span>{option.name}</span>
          {!segmented && index === selected && <Check size={15} aria-hidden />}
        </button>
      </Tooltip>)}
    </div>
  </div>;
}

export function AgentChatConfiguration({ controls, disabled, configure }: Settings) {
  const summaryId = useId();
  const { model, effort } = triggerLabels(controls);
  const fields = [controls.model, controls.effort, ...controls.more, controls.mode].filter((control): control is AgentChatConfigOption => !!control?.options.length);
  if (!fields.length) return null;
  const summary = modelSummary(controls);
  return <Dropdown className="chat-anchor chat-anchor-model" width="auto" items={[]} formLabel={configuration} menuClassName="chat-popover chat-model-menu"
    trigger={<Tooltip aria-describedby={summaryId} content={<span className="chat-tip">{configuration} · {summary}</span>}>
      <button type="button" disabled={disabled} aria-label={configuration} className="chat-chip chat-model">
        <span id={summaryId} hidden>{summary}</span>
        <SlidersHorizontal className="chat-model-icon" size={16} aria-hidden />
        {(model || !effort) && <span className="chat-model-name">{model ?? summary}</span>}
        {effort && <span className="chat-model-effort">{effort}</span>}
        <ChevronDown className="chat-model-chevron" size={12} aria-hidden />
      </button>
    </Tooltip>}
    footer={({ close }) => <div onKeyDownCapture={event => dismiss(event, close)} onKeyDown={event => navigate(event, close)}>
      {fields.map(control => <Choices key={control.id} control={control} disabled={disabled} configure={configure}
        segmented={control === controls.effort ? control.options.length <= 5 : !!onOffValues(control)} />)}
    </div>} />;
}

export function AgentChatActions({ controls, disabled, configure, upload, files, refresh }: Settings & {
  upload?: () => void;
  files?: boolean;
  refresh?: () => void;
}) {
  const label = 'Composer actions';
  const extra = [controls.mode, ...controls.more].filter((control): control is AgentChatConfigOption => !!control?.options.length);
  const unavailable = !refresh && !upload && (disabled || !extra.length);
  return <Dropdown className="chat-anchor chat-anchor-plus" width="auto" position="bottom-left" items={[]} menuLabel={label}
    menuClassName="chat-popover chat-plus-menu"
    trigger={<Tooltip content={label}>
      <button type="button" className="chat-icon chat-plus" aria-label={label} disabled={unavailable}><Plus size={18} aria-hidden /></button>
    </Tooltip>}
    footer={({ close }) => <div onKeyDownCapture={event => dismiss(event, close)}>
      {upload && <Tooltip content={files ? 'Attach photos or files' : <span className="chat-tip">Attach a PNG, JPEG, WebP or GIF up to 5 MiB</span>}>
        <button type="button" className="chat-choice" role="menuitem" aria-keyshortcuts="Meta+U Control+U" onClick={() => { upload(); close(); }}>
          <Upload size={15} aria-hidden /><span>{files ? 'Upload files' : 'Upload image'}</span>
          <kbd aria-hidden>{formatKeyDisplay('mod+u')}</kbd>
        </button>
      </Tooltip>}
      {refresh && <Tooltip content={<span className="chat-tip">Reload messages and settings from the host</span>}>
        <button type="button" className="chat-choice" role="menuitem" onClick={() => { refresh(); close(); }}>
          <RefreshCw size={15} aria-hidden /><span>Refresh conversation</span>
        </button>
      </Tooltip>}
      {extra.map(control => {
        const values = onOffValues(control);
        if (!values) return <Choices key={control.id} control={control} disabled={disabled} configure={configure} close={close} />;
        const checked = control.currentValue === values.on;
        return <Tooltip key={control.id} content={<span className="chat-tip">Turn {control.name} {checked ? 'off' : 'on'}</span>}>
          <button type="button" className="chat-choice" role="menuitemcheckbox" aria-checked={checked} disabled={disabled}
            onClick={() => { configure(control.id, checked ? values.off : values.on); close(); }}>
            <SlidersHorizontal size={15} aria-hidden /><span>{control.name}</span>{checked && <Check size={15} aria-hidden />}
          </button>
        </Tooltip>;
      })}
    </div>} />;
}
