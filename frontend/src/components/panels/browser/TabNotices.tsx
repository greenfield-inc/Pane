import React from 'react';
import { AppWindow, Download, ExternalLink, KeyRound, LogIn, X } from 'lucide-react';
import { browserLoginLine, type BrowserTabNotice, type StoppedSignIn } from '../../../../../shared/types/browser';

export interface ShownTabNotice {
  key: string;
  notice: BrowserTabNotice;
}

interface TabNoticesProps {
  notices: ShownTabNotice[];
  onOpenApp: (key: string, id: string) => void;
  /** Open this page in your browser: the page whose sign-in refused Pane. */
  onOpenSignIn: (key: string, url: string) => void;
  onShowInFolder: (file: string) => void;
  onDismiss: (key: string) => void;
}

const ACTION = 'flex-shrink-0 rounded px-1.5 py-0.5 font-medium text-interactive hover:bg-surface-hover hover:text-interactive-hover';

/** Lines under a browser tab's address bar: an app link to confirm, a sign-in that refuses apps, a finished download, a secret an agent filled. */
export const TabNotices: React.FC<TabNoticesProps> = ({ notices, onOpenApp, onOpenSignIn, onShowInFolder, onDismiss }) => (
  <>
    {notices.map(({ key, notice }) => (
      <div key={key} role="status" className="flex items-center gap-1.5 border-b border-border-primary bg-bg-primary px-2 py-1 text-xs text-text-secondary">
        {notice.kind === 'app' && <>
          <AppWindow className="h-3.5 w-3.5 flex-shrink-0 text-text-tertiary" />
          <span className="min-w-0 flex-1 truncate" title={`${notice.scheme}: link`}>This page wants to open {notice.app ?? 'an app outside Pane'}.</span>
          <button type="button" className={ACTION} onClick={() => onOpenApp(key, notice.id)}>Open</button>
          <button type="button" className={ACTION} onClick={() => onDismiss(key)}>Cancel</button>
        </>}
        {notice.kind === 'sign-in' && <SignInLine signIn={notice} onOpen={() => onOpenSignIn(key, notice.url)} />}
        {notice.kind === 'downloaded' && <>
          <Download className="h-3.5 w-3.5 flex-shrink-0 text-status-success" />
          <span className="min-w-0 truncate" title={notice.file}>{notice.agent ? `${notice.agent} downloaded ${notice.name}` : `Downloaded ${notice.name}`}</span>
          <span aria-hidden className="text-text-tertiary">·</span>
          <button type="button" className={ACTION} onClick={() => onShowInFolder(notice.file)}>Show in folder</button>
          <span className="flex-1" />
        </>}
        {notice.kind === 'login' && <>
          <KeyRound className="h-3.5 w-3.5 flex-shrink-0 text-text-tertiary" />
          <span className="min-w-0 flex-1 truncate" title={browserLoginLine(notice)}>{browserLoginLine(notice)}</span>
        </>}
        {notice.kind !== 'app' && (
          <button type="button" onClick={() => onDismiss(key)} className="flex-shrink-0 rounded p-0.5 hover:bg-surface-hover hover:text-text-primary" title="Dismiss" aria-label="Dismiss">
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
    ))}
  </>
);

/** Why a sign-in stopped, and "Open this page in your browser": a tab's own line, and a stream's. */
export const SignInLine: React.FC<{ signIn: StoppedSignIn; onOpen: () => void }> = ({ signIn, onOpen }) => (
  <>
    <LogIn className="h-3.5 w-3.5 flex-shrink-0 text-text-tertiary" />
    {/* The whole sentence is the message, so a narrow tab wraps it rather than cutting it. */}
    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-x-1.5">
      <span className={signIn.passkey ? 'min-w-0 flex-[1_1_20rem]' : 'min-w-0 flex-1'}>
        {signIn.passkey
          ? "This site asked for a passkey. Pane's browser can't reach 1Password or iCloud Keychain passkeys. Sign in with a password, or open this page in Chrome."
          : `${signIn.site} won't sign in here.`}
      </span>
      <button type="button" className={ACTION} onClick={onOpen}>
        <span className="inline-flex items-center gap-1">Open this page in your browser <ExternalLink className="h-3 w-3" aria-hidden /></span>
      </button>
    </div>
  </>
);
