import { useEffect, useState } from 'react';
import { CheckCircle2, Monitor, MousePointer2 } from 'lucide-react';
import type { RemoteScreenNoticeState } from '../../../../shared/types/remoteScreenNotice';
import { watchTheme } from '../notify/NotifyWindow';

/**
 * The window at the top right of this Mac while a phone or the person's other computer shows its screen (screen.html): first the
 * two macOS switches with Turn on, then "<device> is using this Mac" with Stop for as long as it does.
 */
export function ScreenNotice() {
  const [state, setState] = useState<RemoteScreenNoticeState | null>(null);
  useEffect(() => watchTheme(), []);
  useEffect(() => {
    const api = window.electronAPI?.remoteScreenNotice;
    if (!api) return;
    void api.getState().then(setState);
    return api.onState(setState);
  }, []);
  if (!state) return null;
  const act = window.electronAPI?.remoteScreenNotice?.act;

  if (state.kind === 'viewing') {
    const since = new Date(state.since).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return (
      <div className="p-3">
        <div data-testid="screen-notice" className="flex items-center gap-3 rounded-2xl bg-surface-primary px-4 py-3 shadow-modal ring-1 ring-border-secondary">
          <Monitor className="h-5 w-5 shrink-0 text-text-secondary" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-semibold text-text-primary">{state.phone} is using this Mac</div>
            <div className="text-[12px] text-text-tertiary">Since {since}</div>
          </div>
          <button type="button" data-testid="screen-notice-stop" onClick={() => act?.('stop')}
            className="rounded-lg bg-status-error px-3.5 py-1.5 text-[13px] font-semibold text-text-on-primary hover:opacity-90">
            Stop
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-3">
      <div data-testid="screen-setup" className="rounded-2xl bg-surface-primary p-4 shadow-modal ring-1 ring-border-secondary">
        <div className="text-[15px] font-semibold text-text-primary">Open this Mac’s screen on another device</div>
        <p className="mt-1 text-[12.5px] leading-snug text-text-tertiary">
          {state.phone} is asking. macOS asks you to turn on two things for Pane, once. Only your own phones and computers linked with Full access can use it.
        </p>
        <div className="mt-3 divide-y divide-border-secondary rounded-xl ring-1 ring-border-secondary">
          <Row icon={<Monitor className="h-4 w-4" />} title="Screen Recording" detail="Shows this screen there"
            on={state.permissions.screenRecording} onTurnOn={() => act?.('screenRecording')} testID="screen-setup-recording" />
          <Row icon={<MousePointer2 className="h-4 w-4" />} title="Accessibility" detail="Lets you click and type from there"
            on={state.permissions.accessibility} onTurnOn={() => act?.('accessibility')} testID="screen-setup-accessibility" />
        </div>
      </div>
    </div>
  );
}

function Row({ icon, title, detail, on, onTurnOn, testID }: { icon: React.ReactNode; title: string; detail: string; on: boolean; onTurnOn: () => void; testID: string }) {
  return (
    <div className="flex items-center gap-3 px-3 py-2.5">
      <span className="text-text-secondary">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-text-primary">{title}</div>
        <div className="text-[11.5px] text-text-tertiary">{detail}</div>
      </div>
      {on
        ? <span data-testid={`${testID}-on`} className="inline-flex items-center gap-1 text-[12.5px] text-status-success"><CheckCircle2 className="h-4 w-4" />On</span>
        : <button type="button" data-testid={testID} onClick={onTurnOn} className="rounded-lg bg-interactive px-3 py-1 text-[12.5px] font-semibold text-text-on-primary hover:bg-interactive-hover">Turn on</button>}
    </div>
  );
}
