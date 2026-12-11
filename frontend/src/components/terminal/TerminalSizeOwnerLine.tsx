/** Says whose screen a terminal is drawn for while another one sets its size, and takes the size back. */
export function TerminalSizeOwnerLine({ label, touch = false, onFit }: { label: string | undefined; touch?: boolean; onFit: () => void }) {
  return <button
    type="button"
    data-testid="terminal-size-owner"
    onClick={onFit}
    className={`block w-full truncate bg-surface-secondary px-3 text-left text-xs text-text-secondary hover:text-text-primary ${touch ? 'min-h-11 py-2' : 'py-2'}`}
  >
    Sized to fit {label || 'another screen'}. {touch ? 'Tap to fit this screen.' : 'Click to fit this window.'}
  </button>;
}
