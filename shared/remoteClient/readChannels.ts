// Retry only reviewed reads. A command name or runtime ID cannot prove that
// replaying it is safe after the host applied it but its response was lost.
export const REMOTE_READ_CHANNELS = new Set([
  'agent-chat:get',
  'agent-chat:receipt',
  'chat-tab:get',
  'chat-tab:history',
  'chat-tab:receipt',
  'chat-tab:keys',
  // A tab's sent and received messages (T-105), read with its chat; nothing on the host changes.
  'agent-messages:for-panel',
  // The host's chat agent catalog; nothing on the host changes.
  'chat-tab:agents',
  // The host's Agent Farm profiles (T-63); nothing on the host changes.
  'chat-tab:profiles',
  // Those profiles' pictures, for a phone's New Session: nothing on the host changes, and about 1 MB
  // is too large to keep as a write's answer.
  'profiles:photos',
  // The host's profile sync records (T-63 PR 6); reading them only records what changed there already.
  'profile-sync:state',
  // Lists the folder's past conversations for the picker; nothing on the host changes.
  'chat-tab:conversations',
  'chat-tab:files',
  // Linked files and their pictures (channel names kept from Autopilot); nothing on the host changes.
  'autopilot:read-doc',
  'autopilot:doc-preview',
  // An approval's Explainer page, read or written from its card; nothing on the host changes.
  'notify:summary-page',
  // The original of an image an approval's page shows shrunk; nothing on the host changes.
  'notify:page-image',
  // A picture sent with a comment on an approval; nothing on the host changes.
  'notify:comment-image',
  // Another local page a link in an approval's page names; nothing on the host changes.
  'notify:linked-page',
  'runpane:update:progress',
  // Machine health (Resources) on a linked machine; nothing on the host changes.
  'resource-monitor:machine-health',
  'resource-monitor:machine-inventory',
  'resource-monitor:machine-finished-panes',
  'resource-monitor:machine-relief',
  'resource-monitor:machine-cleanup-history',
  'resource-monitor:machine-apps',
  // A computer's Claude and ChatGPT accounts and what their tools say; no account or sign-in changes.
  'accounts:list',
  'accounts:status',
  'accounts:own:list',
  'accounts:own:status',
  // A machine's usage (Usage & Limits, the leaderboard); nothing on the host changes.
  'usage:get-report',
  'usage:get-leaderboard-snapshot',
  // A device tab's screen, controls, log and frame rate: a remote tab reads them twice a second;
  // a frame is too large to keep as a write's answer, and nothing on the host changes.
  'devices:frame',
  'devices:controls',
  'devices:logs',
  'devices:frame-rate',
  // A screen saying it shows a browser tab, every 5 s: repeating a report changes nothing more.
  'browser:watch',
  // A browser tab's newest frame and state for another screen: nothing on the host changes, and a
  // frame is too large to keep as a write's answer.
  'browser:frame',
  'browser:view',
  // The person's pointer passing over a streamed page: a repeated move changes nothing.
  'browser:pointer',
  'config:get',
  'config:get-session-preferences',
  'ui-state:get-expanded',
  'ui-state:get-navigation-memory',
  'ui-state:get-session-workspace-layout',
  'ui-state:get-pane-layout',
  'sessions:get-all',
  'sessions:get-all-with-projects',
  'sessions:get-output',
  'sessions:get-conversation',
  'sessions:get-conversation-messages',
  'sessions:get-json-messages',
  'panels:get-layout',
  'panels:get-conversation-messages',
  'panels:get-json-messages',
  'panels:get-prompts',
  'orchestration-sessions:list',
  'orchestration-sessions:get',
  'orchestration-sessions:overview',
  // Session Groups for the phone's tiles; nothing on the host changes.
  'session-groups:list',
  'session-groups:enabled',
  'session-groups:projects',
  // The files a Session's approvals, to-dos and status file record; nothing on the host changes.
  'orchestration-sessions:files',
  'orchestration-sessions:runtimes',
  'orchestration-sessions:archive-preview',
  // Host snapshots: reads only, creates no tab and starts no agent.
  'orchestration-sessions:snapshots',
  // Reads a Session's view, tabs, layout and chat; creates no tab and starts no agent.
  'orchestration-sessions:peek',
  'projects:get-all',
  'projects:get-running-script',
  'terminal:getAltScreenState',
  'terminal:getScrollbackClean',
  'sessions:get',
  'panels:list',
  'panels:getActive',
  'panels:agent-statuses',
  // Every agent's screen as text; a read-only viewer reads a terminal's size from it.
  'mission-control:snapshots',
  'orchestration-sessions:activity-list',
  'panels:checkInitialized',
  'panels:get-output',
  'ports:list',
  'projects:list-branches',
  'projects:detect-branch',
  'remote:pwa-affordances',
  'remote:host-settings:get',
  'mobile:push-status',
  // A computer's last two hours as letters, for the phone's Status board widget; nothing on the host changes.
  'mobile:status-history',
  'runpane:workspace:state',
  'runpane:workspaces:machines',
  'runpane:todos:list',
  'runpane:todos:show',
  'todos:snapshot',
  'todos:detail',
  'orchestration-sessions:preview-schedule',
  'notes:context',
  'notes:list',
  'permission:getPending',
  'notify:remote-snapshot',
  'sessions:get-archived-with-projects',
  'terminal:getState',
  // Cleans up a dictation's text; the host keeps nothing, so a lost answer can be asked again.
  'voice:finalize-streaming',
  // Read a terminal's screen or saved output; glasses poll the screen every second.
  'runpane:panels:screen',
  'runpane:panels:output',
  // Worktree and browser file reads can be retried without retaining their bytes as write receipts.
  'file:list',
  'file:search',
  'file:read',
  'file:download',
  'panels:read-browser-file',
  // Read a branch's changes; the phone's and the PWA's Diff tabs.
  'sessions:get-diff-manifest',
  'sessions:get-file-diff',
  // A Pane's git status, for the chat's PR item: returns the cached status and starts a refresh, safe to resend.
  'sessions:get-git-status',
  // What the window reads about a host while it restores a switch to it; each only reads the host's state.
  'sessions:get-pane-order',
  'sessions:get-resumable',
  'archive:get-progress',
  'ssh-hosts:list',
  'terminal:get-shell-settings',
  'pane-chat:intro-offer',
]);


/** A computer tells another whether its person is there, so phone alerts wait. The host's HTTP server answers it (`httpApiServer.ts`). */
export const PERSON_ACTIVE_CHANNEL = 'presence:active';

/**
 * Writes sent once, with no request id, and never resent after a drop; the person acts again.
 * A click or key on a streamed browser page could land minutes late on a page that changed. A
 * command could run twice: a host that restarted has forgotten the request ids it already served.
 * "The person is active" would be out of date.
 */
export const REMOTE_SEND_ONCE_CHANNELS = new Set(['browser:input', 'browser:driver', 'runpane:panels:run', 'runpane:panels:run-again', PERSON_ACTIVE_CHANNEL]);

/** Mutations the host de-duplicates by the operation ID they carry, so a retry cannot apply twice. */
export const REMOTE_DEDUPLICATED_CHANNELS = new Set(['agent-chat:send', 'chat-tab:send']);

/**
 * Idempotent device bookkeeping a phone sends to every saved computer without opening its
 * workspace stream: push registration (an upsert per install) and shared-key sync (newest wins).
 */
export const REMOTE_STREAMLESS_CHANNELS = new Set([
  'credentials:shared:get', 'credentials:shared:apply',
  'mobile:push-register', 'mobile:push-controls', 'mobile:push-revoke', 'mobile:push-grant',
  // QR pairing: linking computers and refreshing "Your computers" reach computers the phone isn't on.
  // A repeat mints one more token or saves the same link again.
  'relay:client:computer', 'relay:client:computers', 'relay:client:mint-link', 'relay:client:save-link',
  'relay:client:preview-address',
]);

/**
 * Idempotent viewer bookkeeping required to restore a connected workspace. `panels:initialize` starts a terminal only once;
 * `sessions:set-active-session` only tells the host which Pane to refresh git status for first.
 * `ports:phone-address` gives a web port a phone address once; a browser tab shown while the workspace comes back asks for it on mount.
 */
export const REMOTE_RESTORE_CHANNELS = new Set([
  'panels:initialize', 'terminal:resize', 'panels:resize-terminal', 'terminal:setVisibility',
  'terminal:ack', 'terminal:resetFlowControl', 'sessions:mark-viewed',
  'panels:set-active', 'terminal:reply', 'sessions:set-active-session', 'ports:phone-address',
]);

/** A host that runs each request id once refuses a write with this code, before running it, while its memory of answers is full; resending is safe. */
export const REMOTE_WRITES_BUSY_CODE = 'ERR_REMOTE_WRITES_BUSY';
