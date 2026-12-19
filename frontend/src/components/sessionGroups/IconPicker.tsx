import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ImageUp, Search } from 'lucide-react';
import { SESSION_GROUP_COLORS, SESSION_GROUP_GLYPHS, SESSION_GROUP_IMAGE_MAX_BYTES, sessionGroupGlyph, type SessionGroup, type SessionGroupIconInput } from '../../../../shared/types/sessionGroups';
import { usePortalContainer } from '../../contexts/PortalContainerContext';
import { isLightTheme, useTheme } from '../../contexts/ThemeContext';
import { cn } from '../../utils/cn';
import { GROUP_EMOJI, GROUP_GLYPHS, shownGroupColor } from './groupIcons';

const TABS = ['Icons', 'Emoji', 'Upload'] as const;
const COLUMNS = 9;
const CELL = 'flex h-[34px] w-full items-center justify-center rounded-md hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive';
/** One whole emoji: its skin tone, and any others joined to it (👩🏽‍💻). */
const EMOJI = /^\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*(?:\u200D\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*)*/u;

/** Picks a group's icon and colour. Each choice applies at once and the picker stays open. */
export function IconPicker({ group, anchor, side, onChange, onClose }: {
  group: Pick<SessionGroup, 'icon' | 'glyph' | 'color'>;
  anchor: HTMLElement;
  side: 'below' | 'right';
  onChange: (change: { icon?: SessionGroupIconInput; color?: string }) => void;
  onClose: () => void;
}) {
  const container = usePortalContainer();
  const { theme } = useTheme();
  const light = isLightTheme(theme);
  const [tab, setTab] = useState<typeof TABS[number]>(group.icon.kind === 'emoji' ? 'Emoji' : group.icon.kind === 'image' ? 'Upload' : 'Icons');
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const at = anchor.getBoundingClientRect();
    const box = panel.getBoundingClientRect();
    const left = side === 'below' ? at.left : at.right + 10;
    const top = side === 'below' ? at.bottom + 8 : at.top - 6;
    setPlace({ left: Math.max(10, Math.min(left, window.innerWidth - box.width - 10)), top: Math.max(10, Math.min(top, window.innerHeight - box.height - 10)) });
  }, [anchor, side]);

  useEffect(() => {
    // Read before a dialog's or the page's own Esc and outside click, so only the picker closes.
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeRef.current();
      anchor.focus();
    };
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && (panelRef.current?.contains(event.target) || anchor.contains(event.target))) return;
      closeRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, [anchor]);

  const query = filter.trim().toLowerCase();
  const chosenGlyph = sessionGroupGlyph(group);
  const color = shownGroupColor(group.color, light);
  const glyphs = SESSION_GROUP_GLYPHS.filter(name => name.replace(/-/g, ' ').includes(query));
  // An emoji typed or pasted into the filter is offered itself.
  const typed = EMOJI.exec(filter.trim())?.[0];
  const emoji = typed ? [[typed, typed] as const] : GROUP_EMOJI.filter(([, words]) => words.includes(query));

  const chooseFile = (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|svg\+xml)$/.test(file.type)) { setError('Choose a PNG, JPG or SVG.'); return; }
    // Pane stores an SVG as it is, and refuses a larger one.
    if (file.type === 'image/svg+xml' && file.size > SESSION_GROUP_IMAGE_MAX_BYTES) { setError('That SVG is over 400 KB. Choose a smaller one, or a PNG or JPG of it.'); return; }
    squareIcon(file)
      .then(dataUrl => { setError(null); onChange({ icon: { kind: 'image', dataUrl } }); })
      .catch(() => setError('Pane could not read that image. Choose a PNG, JPG or SVG.'));
  };

  const grid = (cells: Array<{ key: string; label: string; chosen: boolean; icon: SessionGroupIconInput; mark: React.ReactNode }>) => (
    cells.length === 0
      ? <p className="px-1 py-3 text-[13px] text-text-tertiary">Nothing matches “{filter.trim()}”.</p>
      : (
        <div className="mt-1.5 grid grid-cols-9" onKeyDown={moveInGrid}>
          {cells.map((cell, index) => (
            <button key={cell.key} type="button" aria-label={cell.label} aria-pressed={cell.chosen} title={cell.label}
              // One Tab stop; the arrow keys move inside.
              tabIndex={index === Math.max(0, cells.findIndex(item => item.chosen)) ? 0 : -1}
              onClick={() => onChange({ icon: cell.icon })}
              className={cn(CELL, cell.chosen && 'bg-surface-selected')}>
              {cell.mark}
            </button>
          ))}
        </div>
      )
  );

  return createPortal(
    <div ref={panelRef} role="dialog" aria-label="Choose an icon" data-testid="session-group-icon-picker"
      className="pane-glass pointer-events-auto fixed z-[10001] w-[312px] p-3" style={place ?? { left: 0, top: 0, visibility: 'hidden' }}>
      <div role="tablist" aria-label="Icon kind" className="flex gap-0.5">
        {TABS.map(name => (
          <button key={name} type="button" role="tab" aria-selected={tab === name} onClick={() => { setTab(name); setFilter(''); setError(null); }}
            className={cn('rounded-md px-2.5 py-1 text-[13px] font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive', tab === name ? 'bg-surface-selected text-text-primary' : 'text-text-secondary hover:bg-surface-hover')}>
            {name}
          </button>
        ))}
      </div>
      {tab !== 'Upload' && (
        <label className="mt-2 flex h-[34px] items-center gap-2 rounded-md bg-surface-hover px-2.5 text-text-tertiary">
          <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <input key={tab} autoFocus value={filter} onChange={event => setFilter(event.target.value)}
            aria-label={tab === 'Icons' ? 'Filter icons' : 'Filter emoji'} placeholder={tab === 'Icons' ? 'Filter icons' : 'Filter emoji'}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-text-primary placeholder:text-text-tertiary focus:outline-none" />
        </label>
      )}
      {tab === 'Icons' && (
        <>
          <div role="radiogroup" aria-label="Color" className="mt-2.5 grid grid-cols-9 justify-items-center">
            {SESSION_GROUP_COLORS.map(option => {
              const shown = option[light ? 'light' : 'dark'];
              return (
                <button key={option.name} type="button" role="radio" aria-checked={shown === color} aria-label={option.name} title={option.name}
                  onClick={() => onChange({ color: option.light })}
                  className="flex h-6 w-6 items-center justify-center rounded-full border-[1.5px] border-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive"
                  style={shown === color ? { borderColor: shown } : undefined}>
                  <span className="h-[18px] w-[18px] rounded-full" style={{ backgroundColor: shown }} />
                </button>
              );
            })}
          </div>
          {grid(glyphs.map(name => {
            const Glyph = GROUP_GLYPHS[name];
            return { key: name, label: name.replace(/-/g, ' '), chosen: name === chosenGlyph, icon: { kind: 'glyph', glyph: name }, mark: <Glyph size={19} style={{ color }} aria-hidden="true" /> };
          }))}
        </>
      )}
      {tab === 'Emoji' && grid(emoji.map(([mark, words]) => (
        { key: mark, label: words, chosen: group.icon.kind === 'emoji' && group.icon.emoji === mark, icon: { kind: 'emoji', emoji: mark }, mark: <span className="text-[19px] leading-none">{mark}</span> }
      )))}
      {tab === 'Upload' && (
        <div className="mt-2">
          <button type="button" onClick={() => fileRef.current?.click()}
            className="flex w-full flex-col items-center gap-1.5 rounded-md bg-surface-hover px-3 py-6 text-[13px] text-text-secondary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
            <ImageUp className="h-5 w-5" aria-hidden="true" />Choose a picture…
          </button>
          <p className="mt-2 text-[12px] text-text-tertiary">PNG, JPG or SVG, cropped to a square.</p>
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/svg+xml" className="hidden" onChange={event => { chooseFile(event.target.files?.[0]); event.target.value = ''; }} />
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-[12px] text-status-error">{error}</p>}
    </div>,
    container ?? document.body,
  );
}

function moveInGrid(event: KeyboardEvent<HTMLDivElement>) {
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -COLUMNS, ArrowDown: COLUMNS }[event.key];
  if (!step) return;
  event.preventDefault();
  const cells = [...event.currentTarget.querySelectorAll('button')];
  cells[cells.findIndex(cell => cell === document.activeElement) + step]?.focus();
}

const ICON_PIXELS = 256;

/** A picture as a group icon: an SVG as it is; a PNG or JPG cropped to its centre square and shrunk to 256 px. */
async function squareIcon(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('unreadable'));
    reader.readAsDataURL(file);
  });
  if (file.type === 'image/svg+xml') return dataUrl;
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  const side = Math.min(image.naturalWidth, image.naturalHeight);
  const size = Math.min(side, ICON_PIXELS);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no canvas');
  context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, size, size);
  return canvas.toDataURL('image/png');
}
