import { ipcMain, session, type Session } from 'electron';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import {
  APPROVAL_PAGE_PARTITION, APPROVAL_PAGE_REGISTER_CHANNEL, APPROVAL_PAGE_RELEASE_CHANNEL, APPROVAL_PAGE_SCHEME,
} from '../../../shared/types/approvalPage';
import { PaneError } from '../../../shared/paneError';
import { NOTIFY_PAGE_LIMIT_BYTES } from '../../../shared/types/notify';
import { approvalPageRequestAllowed, approvalPageResponse, registerApprovalPage, releaseApprovalPage } from './approvalPageRules';

/** Approval pages' browser session and the renderer's channels to register them (D-680; the rules are in approvalPageRules.ts). */

let pageSession: Session | undefined;

/** The session approval pages load in, set up once. */
export function approvalPageSession(): Session {
  if (pageSession) return pageSession;
  const pagesSession = session.fromPartition(APPROVAL_PAGE_PARTITION, { cache: false });
  pagesSession.protocol.handle(APPROVAL_PAGE_SCHEME, request => approvalPageResponse(request.url));
  pagesSession.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !approvalPageRequestAllowed(details.url) }));
  // No camera, microphone, notifications, clipboard reads or any other permission; no downloads.
  pagesSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  pagesSession.setPermissionCheckHandler(() => false);
  pagesSession.on('will-download', event => event.preventDefault());
  pageSession = pagesSession;
  return pagesSession;
}

/** Register and release pages for the renderer. */
let ipcRegistered = false;

export function registerApprovalPageIpc(): void {
  // The window is made again on macOS activate: the handlers are registered once.
  if (ipcRegistered) return;
  ipcRegistered = true;
  ipcMain.handle(APPROVAL_PAGE_REGISTER_CHANNEL, (_event, html: string) => {
    const page = decodeBoundary(html, boundary.string);
    // A page is never bigger than what a machine sends whole, plus Pane's own policy around it.
    if (page.length > NOTIFY_PAGE_LIMIT_BYTES * 2) throw new PaneError('ERR_APPROVAL_PAGE_TOO_LARGE', 'This page is too large to show here. Nothing was shown.', 'Open the file on the machine that holds it.');
    approvalPageSession();
    return registerApprovalPage(page);
  });
  ipcMain.handle(APPROVAL_PAGE_RELEASE_CHANNEL, (_event, url: string) => {
    releaseApprovalPage(decodeBoundary(url, boundary.string));
  });
}
