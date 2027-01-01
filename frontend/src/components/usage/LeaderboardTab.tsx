import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Loader2, RefreshCw, Send, Trophy, UserMinus, UserPlus } from 'lucide-react';
import { API } from '../../utils/api';
import {
  leaderboardAutoSubmitDue,
  type LeaderboardEntry,
  type LeaderboardResponse,
  type LeaderboardStatus,
  type LeaderboardSubmitResult,
  type LeaderboardWindow,
} from '../../../../shared/types/leaderboard';
import { formatTimeAgo } from '../../../../shared/utils/timestampUtils';
import { formatTokens, formatUsd } from '../ui/charts/chartScales';
import { Bone, Skeleton, TextBone, useSkeletonHold, LoadingStatus } from '../ui/Skeleton';
import { reportActionFailure } from '../../stores/errorStore';

const WINDOWS: readonly LeaderboardWindow[] = ['7d', '30d'];

function updatedAgo(ms: number): string {
  // The time is the server's, whose clock can run ahead of this one.
  return `updated ${formatTimeAgo(new Date(Math.min(ms, Date.now())).toISOString())}`;
}

/** What joining covers, shown whichever host the window shows. */
function ThisComputerNote() {
  return (
    <p className="mt-1 text-xs text-text-secondary">
      Pane sends only this computer's usage, also while it is connected to another one.
      Other computers join from their own Pane.
    </p>
  );
}

function JoinBanner({
  status,
  onJoin,
  joining,
}: {
  status: LeaderboardStatus;
  onJoin: () => void;
  joining: boolean;
}) {
  return (
    <div className="rounded border border-border-primary bg-surface-secondary p-4">
      <h3 className="text-sm font-medium text-text-primary">Join the leaderboard</h3>
      <p className="mt-1 text-xs text-text-secondary">
        Share your aggregate usage with runpane.com to see where you rank.
        Your GitHub name is used when <code className="font-mono text-[11px]">gh</code> is logged in;
        otherwise you appear under an anonymous name. Names and figures are shown as each Pane
        reports them, without proof that the GitHub account is theirs.
      </p>
      <ThisComputerNote />
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div>
          <h4 className="text-[10px] font-medium uppercase tracking-wider text-text-tertiary">Pane sends</h4>
          <ul className="mt-1 space-y-0.5 text-[11px] text-text-secondary">
            <li><span className="font-medium text-text-primary">GitHub username</span> or a one-way hash of your git email</li>
            <li><span className="font-medium text-text-primary">Token totals</span>: input, output, cache read, cache write</li>
            <li><span className="font-medium text-text-primary">Message count</span> and estimated cost at API prices</li>
            <li><span className="font-medium text-text-primary">Daily totals per model</span> for the last 30 days, and the Pane version</li>
            <li><span className="font-medium text-text-primary">Random ids</span> for this install and a one-way hash of this computer's id, so its usage counts once</li>
          </ul>
        </div>
        <div>
          <h4 className="text-[10px] font-medium uppercase tracking-wider text-text-tertiary">Pane never sends</h4>
          <ul className="mt-1 space-y-0.5 text-[11px] text-text-secondary">
            <li><span className="font-medium text-text-primary">Prompts, responses</span>, or any session content</li>
            <li><span className="font-medium text-text-primary">File paths</span>, project or folder names</li>
            <li><span className="font-medium text-text-primary">Transcripts</span>, session ids, message ids</li>
            <li><span className="font-medium text-text-primary">Your email address</span></li>
          </ul>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onJoin}
          disabled={joining || status.doNotTrack}
          className="inline-flex items-center gap-1.5 rounded bg-interactive px-3 py-1.5 text-xs font-medium text-text-on-interactive transition-colors hover:bg-interactive-hover disabled:opacity-50"
        >
          {joining ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
          ) : (
            <Trophy className="h-3 w-3" aria-hidden="true" />
          )}
          Join the leaderboard
        </button>
        <button
          type="button"
          onClick={() => { void reportActionFailure('Could not open the link', window.electronAPI?.openExternal('https://runpane.com/leaderboard')); }}
          className="inline-flex items-center gap-1 rounded px-2 py-1.5 text-xs text-text-secondary transition-colors hover:bg-surface-hover"
        >
          See it on runpane.com
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>
      {status.doNotTrack && (
        <p className="mt-2 text-[11px] text-status-warning">
          DO_NOT_TRACK is set in your environment — leaderboard submissions are blocked while it is active.
        </p>
      )}
    </div>
  );
}

function JoinedBanner({
  status,
  rank,
  onLeave,
  onSendNow,
  leaving,
  sending,
}: {
  status: LeaderboardStatus;
  rank: { value: number; windowDays: number } | null;
  onLeave: () => void;
  onSendNow: () => void;
  leaving: boolean;
  sending: boolean;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 rounded border border-interactive/30 bg-interactive/5 p-4">
      <div>
        <h3 className="text-sm font-medium text-text-primary">
          You're on the leaderboard
          {rank != null && (
            <span className="tabular-nums"> · ranked #{rank.value} ({rank.windowDays}d)</span>
          )}
          {status.lastDisplayName && (
            <span> as <code className="font-mono text-[11px]">{status.lastDisplayName}</code></span>
          )}
        </h3>
        <ThisComputerNote />
        {status.lastSubmittedAtMs && (
          <p className="mt-0.5 text-[11px] text-text-tertiary">
            Last sent {new Date(status.lastSubmittedAtMs).toLocaleString()}
          </p>
        )}
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onSendNow}
          disabled={sending || status.doNotTrack}
          className="inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 text-xs text-text-secondary transition-colors hover:bg-surface-hover disabled:opacity-50"
        >
          {sending ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
          ) : (
            <Send className="h-3 w-3" aria-hidden="true" />
          )}
          Send now
        </button>
        <button
          type="button"
          onClick={onLeave}
          disabled={leaving}
          className="inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 text-xs text-status-error transition-colors hover:bg-status-error/10 hover:text-text-primary disabled:opacity-50"
        >
          {leaving ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
          ) : (
            <UserMinus className="h-3 w-3" aria-hidden="true" />
          )}
          Leave
        </button>
      </div>
    </div>
  );
}

/** The GitHub account an entry names. An older server sends it only as the `@handle`. */
function githubHandle(entry: LeaderboardEntry): string | null {
  return entry.githubUsername ?? (entry.displayName.startsWith('@') ? entry.displayName.slice(1) : null);
}

function LeaderboardTable({
  board: { entries, total, windowDays },
  currentDisplayName,
}: {
  board: LeaderboardResponse;
  currentDisplayName: string | null;
}) {
  return (
    <div className="rounded border border-border-primary bg-surface-secondary p-3">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border-primary">
              <th className="px-2 py-2 text-left text-[10px] font-medium uppercase tracking-wider text-text-tertiary w-10">#</th>
              <th className="px-2 py-2 text-left text-[10px] font-medium uppercase tracking-wider text-text-tertiary">User</th>
              <th className="px-2 py-2 text-right text-[10px] font-medium uppercase tracking-wider text-text-tertiary">Est. cost ({windowDays}d)</th>
              <th className="px-2 py-2 text-right text-[10px] font-medium uppercase tracking-wider text-text-tertiary">Output tokens</th>
              <th className="px-2 py-2 text-right text-[10px] font-medium uppercase tracking-wider text-text-tertiary">Messages</th>
              <th className="px-2 py-2 text-left text-[10px] font-medium uppercase tracking-wider text-text-tertiary">Top model</th>
            </tr>
          </thead>
          <tbody>
            {entries.map(entry => {
              const isMe = currentDisplayName != null && entry.displayName === currentDisplayName;
              const handle = githubHandle(entry);
              const githubUrl = handle ? `https://github.com/${encodeURIComponent(handle)}` : null;
              return (
                <tr
                  key={`${entry.rank}-${entry.displayName}`}
                  title={updatedAgo(entry.updatedAtMs)}
                  className={`border-b border-border-primary last:border-b-0 ${
                    isMe ? 'bg-interactive/8' : ''
                  }`}
                >
                  <td className="px-2 py-2 tabular-nums text-text-muted">{entry.rank}</td>
                  <td className="px-2 py-2">
                    {githubUrl ? (
                      <button
                        type="button"
                        onClick={() => { void reportActionFailure('Could not open the link', window.electronAPI.openExternal(githubUrl)); }}
                        className={`font-medium hover:underline ${isMe ? 'text-interactive' : 'text-text-primary'}`}
                        title={`Open ${entry.displayName} on GitHub`}
                      >
                        {entry.displayName}
                      </button>
                    ) : (
                      <span className={`font-medium ${isMe ? 'text-interactive' : 'text-text-primary'}`}>
                        {entry.displayName}
                      </span>
                    )}
                    {entry.verified && (
                      <span className="ml-1 text-[10px] text-status-success" title="GitHub verified">✓</span>
                    )}
                    {entry.suspect && (
                      <span className="ml-1 text-[10px] text-status-warning" role="img" aria-label="Unverified figures" title="Unverified figures">⚠</span>
                    )}
                    {isMe && (
                      <span className="ml-1.5 text-[10px] text-text-muted">you</span>
                    )}
                    {entry.installs > 1 && (
                      <span className="ml-1.5 text-[10px] text-text-muted">{entry.installs} machines</span>
                    )}
                    {githubUrl && !isMe && (
                      <button
                        type="button"
                        onClick={() => { void reportActionFailure('Could not open the link', window.electronAPI.openExternal(githubUrl)); }}
                        className="ml-2 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary"
                        aria-label={`Follow ${entry.displayName} on GitHub`}
                        title="Open GitHub profile to follow"
                      >
                        <UserPlus className="h-2.5 w-2.5" aria-hidden="true" />
                        Follow
                      </button>
                    )}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums text-text-secondary">
                    {/* The marker hangs in the cell's padding, so amounts stay aligned. */}
                    <span className="relative">
                      {formatUsd(entry.estimatedCostUsd)}
                      {entry.costIncomplete && (
                        <span className="absolute left-full text-text-muted" title="Some models have no published API price">~</span>
                      )}
                    </span>
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums text-text-secondary">
                    {formatTokens(entry.outputTokens)}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums text-text-secondary">
                    {entry.messageCount.toLocaleString()}
                  </td>
                  <td className="px-2 py-2 text-text-tertiary">
                    {entry.topModel ?? '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {total > entries.length && (
        <p className="mt-2 text-center text-[10px] text-text-muted">
          Showing top {entries.length} of {total} users
        </p>
      )}
    </div>
  );
}

export function LeaderboardTab() {
  const [status, setStatus] = useState<LeaderboardStatus | null>(null);
  const [span, setSpan] = useState<LeaderboardWindow>('30d');
  const [boards, setBoards] = useState<Partial<Record<LeaderboardWindow, LeaderboardResponse>>>({});
  const [loading, setLoading] = useState(true);
  const { holding, reveal } = useSkeletonHold(loading);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // The other span's board stays up, under its own heading, until the chosen one arrives.
  const board = boards[span] ?? boards[span === '7d' ? '30d' : '7d'];
  const ownName = status?.lastDisplayName ?? null;
  // The banner's rank is live from the board shown, or else the 30-day rank of the last submission.
  const liveRank = ownName ? board?.entries.find(entry => entry.displayName === ownName)?.rank : undefined;
  const rank = liveRank != null && board
    ? { value: liveRank, windowDays: board.windowDays }
    : status?.lastRank != null ? { value: status.lastRank, windowDays: 30 } : null;

  const loadBoard = useCallback(async (wanted: LeaderboardWindow) => {
    const res = await API.leaderboard.fetch(wanted);
    const data = res.data;
    if (!res.success || !data) throw new Error(res.error);
    setBoards(prev => ({ ...prev, [wanted]: data }));
  }, []);

  /** After this person's entry changed: both spans are out of date. */
  const reloadBoards = useCallback(async () => {
    await Promise.all(WINDOWS.map(loadBoard));
  }, [loadBoard]);

  const showSubmitted = useCallback((result: LeaderboardSubmitResult | undefined) => {
    setStatus(prev => prev && {
      ...prev,
      optIn: true,
      lastRank: result?.rank ?? prev.lastRank,
      lastDisplayName: result?.displayName ?? prev.lastDisplayName,
      lastSubmittedAtMs: Date.now(),
    });
  }, []);

  useEffect(() => {
    const loadStatus = async () => {
      const res = await API.leaderboard.getStatus();
      if (!res.success || !res.data) throw new Error(res.error);
      setStatus(res.data);
      return res.data;
    };
    void Promise.all([loadStatus(), loadBoard('30d')]).then(([loaded]) => loaded, err => {
      setError(err instanceof Error ? err.message : 'Failed to load leaderboard');
      return null;
    }).then(async loaded => {
      setLoading(false);
      if (!loaded?.optIn || loaded.doNotTrack || !leaderboardAutoSubmitDue(loaded.lastSubmittedAtMs, Date.now())) return;
      // Silent: Pane refuses while it is still reading usage, and submits after that scan itself.
      const res = await API.leaderboard.sendNow();
      if (!res.success) return;
      showSubmitted(res.data);
      await reloadBoards();
    }).catch(() => {});
  }, [loadBoard, reloadBoards, showSubmitted]);

  const handleJoin = useCallback(async () => {
    setJoining(true);
    try {
      const res = await API.leaderboard.join();
      if (!res.success) throw new Error(res.error);
      setError(null);
      showSubmitted(res.data);
      await reloadBoards();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to join');
    } finally {
      setJoining(false);
    }
  }, [reloadBoards, showSubmitted]);

  const handleLeave = useCallback(async () => {
    setLeaving(true);
    try {
      const res = await API.leaderboard.leave();
      if (!res.success) throw new Error(res.error);
      setError(null);
      setStatus(prev => prev && {
        ...prev,
        optIn: false,
        lastRank: null,
        lastDisplayName: null,
        lastSubmittedAtMs: null,
      });
      await reloadBoards();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to leave');
    } finally {
      setLeaving(false);
    }
  }, [reloadBoards]);

  const handleSendNow = useCallback(async () => {
    setSending(true);
    try {
      const res = await API.leaderboard.sendNow();
      if (!res.success) {
        const msg = res.error ?? '';
        if (msg.includes('429') || msg.toLowerCase().includes('rate limit')) {
          setError('Already sent recently — try again in a few minutes.');
          return;
        }
        throw new Error(msg);
      }
      setError(null);
      showSubmitted(res.data);
      await reloadBoards();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send');
    } finally {
      setSending(false);
    }
  }, [reloadBoards, showSubmitted]);

  const refresh = useCallback(async (wanted: LeaderboardWindow) => {
    setRefreshing(true);
    try {
      await loadBoard(wanted);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load leaderboard');
    } finally {
      setRefreshing(false);
    }
  }, [loadBoard]);

  if (holding) return <LeaderboardSkeleton />;

  return (
    <div className={`mx-auto flex max-w-4xl flex-col gap-4${reveal ? ' skeleton-reveal' : ''}`}>
      {error && (
        <div className="rounded border border-status-error/30 bg-status-error/10 p-3 text-xs text-text-primary">
          {error}
        </div>
      )}

      {status && !status.optIn && (
        <JoinBanner status={status} onJoin={handleJoin} joining={joining} />
      )}

      {status?.optIn && (
        <JoinedBanner
          status={status}
          rank={rank}
          onLeave={handleLeave}
          onSendNow={handleSendNow}
          leaving={leaving}
          sending={sending}
        />
      )}

      <div className="flex items-center justify-between">
        <p className="text-[10px] text-text-muted">
          Last {board?.windowDays ?? 30} days · all providers · top 100
          {board && <> · {updatedAgo(board.generatedAtMs)}</>}
        </p>
        <div className="flex items-center gap-2">
          <fieldset className="flex items-center gap-1">
            <legend className="sr-only">Leaderboard window</legend>
            {WINDOWS.map(option => (
              <button
                key={option}
                type="button"
                aria-pressed={span === option}
                onClick={() => { setSpan(option); void refresh(option); }}
                className={`rounded px-2 py-0.5 text-[11px] transition-colors ${
                  span === option
                    ? 'bg-interactive text-text-on-interactive'
                    : 'text-text-secondary hover:bg-surface-hover'
                }`}
              >
                {option}
              </button>
            ))}
          </fieldset>
          <button
            type="button"
            onClick={() => { void refresh(span); }}
            disabled={refreshing}
            aria-label="Refresh leaderboard"
            className="rounded p-1 transition-colors hover:bg-surface-hover disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-text-tertiary ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
        </div>
      </div>

      {board && board.entries.length > 0 ? (
        <LeaderboardTable
          board={board}
          currentDisplayName={ownName}
        />
      ) : board ? (
        <div className="rounded border border-border-primary bg-surface-secondary p-6 text-center text-xs text-text-muted">
          {board.windowDays === 7 ? 'No usage in the last 7 days yet.' : 'No entries yet. Be the first to join!'}
        </div>
      ) : null}

      <p className="text-[10px] text-text-muted">
        Ranked by estimated cost at API prices, which the server works out the same way for everyone.
      </p>
    </div>
  );
}

const SKELETON_HEADINGS: ReadonlyArray<[string, string]> = [
  ['#', 'w-10'], ['User', ''], ['Est. cost (30d)', 'text-right'], ['Output tokens', 'text-right'], ['Messages', 'text-right'], ['Top model', ''],
];

/** The leaderboard while status and board load: a banner, the meta row, and the table's first rows. */
function LeaderboardSkeleton() {
  return (
    <>
      <Skeleton className="mx-auto flex max-w-4xl flex-col gap-4">
        <div className="rounded border border-border-primary bg-surface-secondary p-4">
          <div className="flex h-5 items-center"><Bone className="h-3.5 w-48" /></div>
          <div className="mt-0.5 flex h-[15px] items-center"><Bone className="h-2.5 w-40" /></div>
        </div>
        <div className="flex items-center justify-between">
          <p className="text-[10px]"><TextBone text="Last 30 days · all providers · top 100" /></p>
          <span className="flex items-center gap-2">
            <Bone className="h-5 w-16" />
            <span className="p-1"><Bone className="h-3.5 w-3.5" /></span>
          </span>
        </div>
        <div className="rounded border border-border-primary bg-surface-secondary p-3">
          <table className="w-full min-w-[640px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border-primary">
                {SKELETON_HEADINGS.map(([label, className]) => (
                  <th key={label} className={`px-2 py-2 text-[10px] font-medium uppercase tracking-wider ${className}`}><TextBone text={label} /></th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[28, 36, 22, 32, 26, 30].map((user, index) => (
                <tr key={index} className="border-b border-border-primary last:border-b-0">
                  <td className="px-2 py-2"><TextBone text="00" /></td>
                  <td className="px-2 py-2"><Bone className="h-3 max-w-full" style={{ width: `${user * 4}px` }} /></td>
                  <td className="px-2 py-2 text-right"><TextBone text="$0,000.00" /></td>
                  <td className="px-2 py-2 text-right"><TextBone text="00.0M" /></td>
                  <td className="px-2 py-2 text-right"><TextBone text="00,000" /></td>
                  <td className="px-2 py-2"><TextBone text="claude-opus-0" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Skeleton>
      <LoadingStatus label="Loading leaderboard" />
    </>
  );
}
