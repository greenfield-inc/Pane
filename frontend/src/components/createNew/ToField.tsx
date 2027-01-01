import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '../../utils/cn';
import { usePortalContainer } from '../../contexts/PortalContainerContext';
import { filterSessionChoices, type SessionChoice } from '../../../../shared/newSession/sessionChoices';
import { ProfileAvatar } from '../profiles/ProfileAvatar';
import { isImeComposing } from '../../utils/ime';

const GROUP_LABELS = { agents: 'Agents', profiles: 'Profiles', other: 'Other agents' } satisfies Record<SessionChoice['group'], string>;

interface ToFieldProps {
  choices: readonly SessionChoice[];
  value: SessionChoice | undefined;
  onPick: (choice: SessionChoice) => void;
  /** Focus goes on after a pick (to the Session name). */
  onPicked: () => void;
  /** Profiles are being read, or why there are none; shown under their heading. */
  profilesStatus?: string | null;
  disabled?: boolean;
  /** The list opened or closed: the dialog keeps Esc for it while it's open. */
  onOpenChange?: (open: boolean) => void;
  /** `chip`: the New Session page's compact picker, sized to the choice, with a wider list (round 6). */
  variant?: 'field' | 'chip';
  /** The list is at least this wide, when the window has the room. */
  minListWidth?: number;
}

/**
 * Create New's To (T-63): one type-ahead, not chips, since a Session talks to one agent. It shows
 * the chosen agent or profile; typing filters the list, ↑↓ move, Return picks and focus moves on,
 * and Esc or leaving the field puts the choice back.
 */
export const ToField = forwardRef<HTMLInputElement, ToFieldProps>(function ToField({ choices, value, onPick, onPicked, profilesStatus, disabled, onOpenChange, variant = 'field', minListWidth = 0 }, ref) {
  const listboxId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // SAFETY: the input is always rendered, so the ref is set before a parent reads it after mount.
  useImperativeHandle(ref, () => inputRef.current as HTMLInputElement);
  const [open, setOpenState] = useState(false);
  // Read by the keys: a second Esc in the same tick sees the list already closed (QA #1809).
  const openRef = useRef(false);
  const setOpen = (next: boolean) => { openRef.current = next; setOpenState(next); };
  const fieldRef = useRef<HTMLDivElement>(null);
  // Inside a dialog the list floats in its portal layer, so the dialog neither clips it nor scrolls.
  const portal = usePortalContainer();
  const [place, setPlace] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!open || !portal) return;
    const measure = () => {
      const field = fieldRef.current?.getBoundingClientRect();
      if (!field) return;
      const layer = portal.getBoundingClientRect();
      const left = field.left - layer.left;
      // All the room below To, down to the window's edge, without growing past a comfortable list.
      setPlace({
        top: field.bottom - layer.top + 4,
        left,
        width: Math.max(field.width, Math.min(minListWidth, layer.width - left - 16)),
        maxHeight: Math.max(160, Math.min(variant === 'chip' ? 560 : 440, window.innerHeight - field.bottom - 16)),
      });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open, portal, minListWidth, variant]);
  useEffect(() => { onOpenChange?.(open); }, [open, onOpenChange]);
  const [query, setQuery] = useState('');
  const [showMoreProfiles, setShowMoreProfiles] = useState(false);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const filtered = useMemo(() => filterSessionChoices(choices, query), [choices, query]);
  const hiddenSecondaryCount = useMemo(
    () => (query || showMoreProfiles ? 0 : filtered.filter(choice => choice.group === 'profiles' && choice.secondary).length),
    [filtered, query, showMoreProfiles],
  );
  const shown = useMemo(
    () => (query || showMoreProfiles ? filtered : filtered.filter(choice => !(choice.group === 'profiles' && choice.secondary))),
    [filtered, query, showMoreProfiles],
  );
  const active = shown.find(choice => choice.key === activeKey) ?? (query ? shown[0] : shown.find(choice => choice.key === value?.key) ?? shown[0]);
  const optionId = (choice: SessionChoice) => `${listboxId}-${choice.key.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  // The choice shown can change while the field is focused (the remembered profile arrives once
  // the profiles are read, and its Agent Farm title replaces the name made from its ref); keep it
  // selected so typing still replaces it.
  useEffect(() => {
    const input = inputRef.current;
    if (input && document.activeElement === input && !query) input.select();
  }, [value?.key, value?.label, query]);

  useEffect(() => {
    if (!open || !active || !listRef.current) return;
    const container = listRef.current;
    const target = container.querySelector<HTMLElement>(`#${CSS.escape(optionId(active))}`);
    if (!target) return;
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    if (targetRect.top < containerRect.top) container.scrollTop -= containerRect.top - targetRect.top;
    else if (targetRect.bottom > containerRect.bottom) container.scrollTop += targetRect.bottom - containerRect.bottom;
  });

  const close = () => { setOpen(false); setQuery(''); setActiveKey(null); };
  const pick = (choice: SessionChoice | undefined) => {
    if (!choice || choice.disabledReason) return;
    onPick(choice);
    close();
    onPicked();
  };
  const move = (step: number) => {
    if (!open) { setOpen(true); return; }
    if (!active || shown.length === 0) return;
    setActiveKey(shown[(shown.indexOf(active) + step + shown.length) % shown.length].key);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      move(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (open) pick(active);
      else onPicked();
    } else if (event.key === 'Escape' && openRef.current) {
      // Esc closes the list first; the dialog closes on the next one.
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Backspace' && !query && !open) {
      setOpen(true);
    }
  };

  const chip = variant === 'chip';
  // The chip's list is a roomier floating panel: more padding and bigger photos (round 6 polish).
  const heading = (group: SessionChoice['group']) => (
    <div key={`h-${group}`} role="presentation" className={cn('pb-1 text-[11px] font-semibold uppercase tracking-[0.04em] text-text-tertiary', chip ? 'px-4 pt-3' : 'px-3 pt-2')}>{GROUP_LABELS[group]}</div>
  );
  const statusRow = profilesStatus && <div key="profiles-status" role="presentation" className={cn('text-[12px] text-text-tertiary', chip ? 'px-4 py-2' : 'px-3 py-1.5')}>{profilesStatus}</div>;
  const option = (choice: SessionChoice) => {
    const selected = choice === active;
    return (
      <div
        key={choice.key}
        id={optionId(choice)}
        role="option"
        aria-selected={selected}
        aria-disabled={choice.disabledReason ? true : undefined}
        data-testid={`to-choice-${choice.key}`}
        onMouseMove={() => { if (!selected) setActiveKey(choice.key); }}
        onMouseDown={event => { event.preventDefault(); pick(choice); }}
        className={cn(
          'flex cursor-default items-center',
          chip ? 'mx-2 gap-3 rounded-xl px-2.5 py-2' : 'mx-1 gap-2.5 rounded-md px-2 py-1.5',
          selected && 'bg-surface-hover',
          choice.disabledReason && 'opacity-60',
        )}
      >
        <ProfileAvatar profileRef={choice.profileRef} agent={choice.agent} size={chip ? 32 : 22} />
        <span className="flex min-w-0 flex-1 flex-col leading-[1.3]">
          <span className="flex items-center gap-1.5 min-w-0">
            <span className={cn('truncate text-text-primary', chip ? 'text-[14px] font-medium' : 'text-[13px]')}>{choice.label}</span>
            {choice.recommended && (
              <span className="flex-none rounded-full bg-surface-selected px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.03em] text-text-secondary">Recommended</span>
            )}
          </span>
          <span className={cn('truncate text-text-tertiary', chip ? 'text-[12.5px]' : 'text-[11.5px]')}>{choice.disabledReason ?? choice.detail}</span>
        </span>
        {choice.key === value?.key && <Check className="h-3.5 w-3.5 flex-none text-text-tertiary" aria-hidden="true" />}
      </div>
    );
  };
  // Claude and Codex on their own are always first and in view: they never scroll away under a long
  // list or a selected profile, and they stay when the profiles fail to load (round 6).
  const agentChoices = shown.filter(choice => choice.group === 'agents');
  const restRows: React.ReactNode[] = [];
  const headed = new Set<SessionChoice['group']>();
  const rest = shown.filter(choice => choice.group !== 'agents');
  // No profiles to list: say why under their heading, before the other agents.
  if (!query && !rest.some(choice => choice.group === 'profiles') && statusRow) {
    restRows.push(heading('profiles'), statusRow);
    headed.add('profiles');
  }
  let moreProfilesInserted = false;
  for (const choice of rest) {
    if (choice.group !== 'profiles' && hiddenSecondaryCount > 0 && !moreProfilesInserted) {
      moreProfilesInserted = true;
      restRows.push(
        <button
          key="more-profiles"
          type="button"
          data-testid="to-more-profiles"
          onMouseDown={event => { event.preventDefault(); setShowMoreProfiles(true); }}
          className={cn('w-full text-left text-text-tertiary hover:text-text-primary transition-colors', chip ? 'px-4 py-1.5 text-[12.5px]' : 'px-3 py-1 text-[11.5px]')}
        >
          More profiles ({hiddenSecondaryCount})…
        </button>,
      );
    }
    // One heading per group, so no two rows share a key.
    if (!headed.has(choice.group)) {
      restRows.push(heading(choice.group));
      headed.add(choice.group);
    }
    restRows.push(option(choice));
  }
  if (hiddenSecondaryCount > 0 && !moreProfilesInserted) {
    restRows.push(
      <button
        key="more-profiles"
        type="button"
        data-testid="to-more-profiles"
        onMouseDown={event => { event.preventDefault(); setShowMoreProfiles(true); }}
        className={cn('w-full text-left text-text-tertiary hover:text-text-primary transition-colors', chip ? 'px-4 py-1.5 text-[12.5px]' : 'px-3 py-1 text-[11.5px]')}
      >
        More profiles ({hiddenSecondaryCount})…
      </button>,
    );
  }
  // Typed before the profiles arrive: say they're still coming rather than that nothing matches.
  if (query && statusRow) restRows.push(statusRow);

  const list = (
    <div
      id={listboxId}
      role="listbox"
      aria-label="Agents and profiles"
      hidden={!open}
      data-testid="to-list"
      style={portal ? place ?? undefined : undefined}
      className={cn(
        // The hidden attribute alone loses to a display class.
        open ? 'flex' : 'hidden',
        chip && 'composer-menu origin-top-left',
        'z-20 flex-col overflow-hidden bg-surface-primary',
        chip ? 'rounded-2xl shadow-[0_16px_48px_rgba(0,0,0,0.16),0_2px_8px_rgba(0,0,0,0.06)] ring-1 ring-border-secondary' : 'rounded-lg border border-border-primary shadow-lg',
        portal ? 'pointer-events-auto absolute' : 'absolute inset-x-0 top-full mt-1 max-h-96',
      )}
    >
      {agentChoices.length > 0 && (
        <div role="presentation" data-testid="to-list-agents" className={cn('flex-none', chip ? 'pb-2 pt-1.5' : 'pb-1 pt-1', restRows.length > 0 && (chip ? 'border-b border-border-secondary' : 'border-b border-border-primary'))}>
          {heading('agents')}
          {agentChoices.map(option)}
        </div>
      )}
      <div ref={listRef} role="presentation" data-testid="to-list-scroll" className={cn('min-h-0 flex-1 overflow-y-auto', restRows.length > 0 && (chip ? 'pb-2 pt-1' : 'py-1'))}>
        {restRows}
        {shown.length === 0 && !(query && statusRow) && <div className="px-3 py-3 text-center text-[13px] text-text-tertiary">No agent or profile matches “{query}”</div>}
      </div>
    </div>
  );

  // Not typing, the field reads as the chosen agent or profile; typing replaces it.
  const shownText = query || (open ? '' : value?.label ?? '');
  const placeholder = value?.label ?? 'Pick an agent or profile';
  const input = (
    <input
      ref={inputRef}
      // The chip sizes to its text (below), not to an input's default width.
      size={chip ? 1 : undefined}
      type="text"
      role="combobox"
      aria-label="To"
      aria-autocomplete="list"
      aria-expanded={open}
      aria-controls={listboxId}
      aria-activedescendant={open && active ? optionId(active) : undefined}
      autoComplete="off"
      spellCheck={false}
      disabled={disabled}
      value={shownText}
      placeholder={placeholder}
      onChange={event => { setQuery(event.target.value); setActiveKey(null); setOpen(true); }}
      onFocus={event => event.currentTarget.select()}
      onBlur={close}
      onClick={() => setOpen(true)}
      onKeyDown={handleKeyDown}
      className={cn(
        'h-full min-w-0 bg-transparent text-text-primary focus:outline-none',
        chip ? 'placeholder:text-text-tertiary' : 'placeholder:text-text-muted',
        chip ? 'col-start-1 row-start-1 w-full text-sm font-medium' : 'flex-1 text-[13.5px]',
      )}
    />
  );
  // The plugin a profile comes from, beside its name on the chip.
  const plugin = chip && !query && !open && value?.profileRef ? value.profileRef.split('/')[0] : undefined;

  return (
    <div className={cn('relative min-w-0', chip ? 'flex-none' : 'flex-1')}>
      {/* A press on the picker outside its text (the photo, plugin or chevron) keeps focus in To and toggles the list (QA #1809). */}
      <div ref={fieldRef} data-testid={chip ? 'to-chip' : undefined} onMouseDown={event => {
        if (!chip || disabled || event.target === inputRef.current) return;
        event.preventDefault();
        inputRef.current?.focus();
        // Closing drops what was typed, so To shows its choice again rather than an unpicked query (#1809 F-3).
        if (openRef.current) close();
        else setOpen(true);
      }} className={cn(
        'flex items-center gap-2 transition-colors',
        // The field keeps Pane's field look (as on main) until the theme pass (T-160); the chip is a quiet,
        // borderless chip above the composer that sizes to its choice (build 17).
        'h-9 focus-within:ring-2 focus-within:ring-interactive',
        chip ? 'composer-picker max-w-[28rem] cursor-text rounded-lg pl-1.5 pr-2 hover:bg-surface-hover' : 'rounded-md border border-border-primary bg-bg-primary px-2.5 focus-within:border-interactive',
        disabled && 'opacity-60',
      )}>
        {!query && value && <ProfileAvatar profileRef={value.profileRef} agent={value.agent} size={chip ? 22 : 20} />}
        {chip ? (
          // The chip is as wide as what it shows: an invisible copy of the text sizes the input.
          <span className="inline-grid h-full min-w-[4rem] items-center">
            <span aria-hidden="true" className="invisible col-start-1 row-start-1 truncate whitespace-pre text-sm font-medium">{shownText || placeholder}</span>
            {input}
          </span>
        ) : input}
        {plugin && <span className="flex-none truncate text-[13px] text-text-tertiary">{plugin}</span>}
        {chip && <ChevronDown className="composer-chevron h-4 w-4 flex-none text-text-tertiary" aria-hidden="true" />}
      </div>
      {portal ? createPortal(list, portal) : list}
    </div>
  );
});
