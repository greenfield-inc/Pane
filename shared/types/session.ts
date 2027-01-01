import type { PermissionMode } from './config';
import type { TerminalPausedMark } from './panels';
import type { SessionStatus } from './sessionStatus';
import type { JsonObject } from '../validation/boundaryDecoder';

/**
 * A Pane as both processes see it. Each process adds its own `createdAt`,
 * `lastActivity` and `jsonMessages`: main holds Dates, and the renderer gets
 * the ISO strings they serialize to (main/src/types/session.ts,
 * frontend/src/types/session.ts).
 */
export interface SessionBase {
  id: string;
  name: string;
  worktreePath: string;
  prompt: string;
  /** Whether the Pane is running is read from here alone. An archived Pane is never starting or running. */
  status: SessionStatus;
  statusMessage?: string;
  pid?: number;
  output: string[];
  error?: string;
  lastViewedAt?: string;
  projectId?: number;
  folderId?: string;
  permissionMode?: PermissionMode;
  runStartedAt?: string;
  isMainRepo?: boolean;
  worktreeOwnership?: 'pane' | 'external';
  displayOrder?: number;
  isFavorite?: boolean;
  favoritePinnedAt?: string;
  toolType?: 'claude' | 'none';
  archived?: boolean;
  /** Set while every terminal tab of the Pane is paused: the latest tab's pause mark. Computed, never stored. */
  paused?: TerminalPausedMark;
  isHidden?: boolean;
  gitStatus?: GitStatus;
  baseCommit?: string;
  baseBranch?: string;
  activateOnCreate?: boolean;
  createDefaultTerminalOnCreate?: boolean;
  /** Echoes the creating request's clientRequestId, so only that client switches to the new Pane. */
  clientRequestId?: string;
}

export interface GitStatus {
  state: 'clean' | 'modified' | 'untracked' | 'ahead' | 'behind' | 'diverged' | 'conflict' | 'unknown';
  ahead?: number;
  behind?: number;
  additions?: number; // Uncommitted additions
  deletions?: number; // Uncommitted deletions
  filesChanged?: number; // Uncommitted files changed
  lastChecked?: string;
  /** When the base branch was last fetched (ISO time); absent when unknown. */
  lastFetchedAt?: string;
  // Enhanced status information
  isReadyToMerge?: boolean; // True when ahead of base branch with no uncommitted changes and not diverged (not behind)
  hasUncommittedChanges?: boolean;
  hasUntrackedFiles?: boolean;
  // Allow tracking multiple states for better clarity
  secondaryStates?: Array<'modified' | 'untracked' | 'ahead' | 'behind'>;
  // Commit statistics (for all commits ahead of main)
  commitAdditions?: number;
  commitDeletions?: number;
  commitFilesChanged?: number;
  // Total commits in branch (not just ahead of main)
  totalCommits?: number;
  // PR information (fetched lazily from GitHub)
  prNumber?: number;
  prUrl?: string;
  prTitle?: string;
  prState?: string; // 'OPEN' | 'MERGED' | 'CLOSED'
  prIsDraft?: boolean;
  prBody?: string;
}

/** `sessions:create` as the renderer sends it. */
export interface CreateSessionRequest {
  prompt: string;
  worktreeTemplate?: string;
  count?: number;
  permissionMode?: PermissionMode;
  projectId?: number;
  folderId?: string;
  isMainRepo?: boolean;
  baseBranch?: string;
  startPinned?: boolean;
  /** Orchestration Session each new Pane joins once it exists. */
  associateSessionId?: string;
  /** Chosen by the creating client and echoed on session:created. */
  clientRequestId?: string;
  toolType?: 'claude' | 'none';
  claudeConfig?: {
    model?: string;
    permissionMode?: PermissionMode;
    ultrathink?: boolean;
  };
}

// Claude message content types
interface TextContent {
  type: 'text';
  text: string;
}

interface ToolUseContent {
  type: 'tool_use';
  id: string;
  name: string;
  input: JsonObject;
}

interface ToolResultContent {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

export type MessageContent = TextContent | ToolUseContent | ToolResultContent;

// Tool definition interface
interface ToolDefinition {
  name: string;
  description?: string;
  input_schema?: JsonObject;
}

// MCP server definition interface
interface McpServerDefinition {
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

// JSON message structure from Claude
export interface ClaudeJsonMessage {
  id?: string;
  type: 'user' | 'assistant' | 'system' | 'tool_use' | 'tool_result' | 'result' | 'thinking' | 'session';
  role?: 'user' | 'assistant' | 'system';
  content?: string | MessageContent[];
  message?: {
    content?: string | MessageContent[];
  };
  timestamp: string;
  name?: string;
  input?: JsonObject;
  tool_use_id?: string;
  parent_tool_use_id?: string;
  session_id?: string;
  text?: string;
  subtype?: string;
  cwd?: string;
  model?: string;
  tools?: ToolDefinition[];
  mcp_servers?: McpServerDefinition[];
  permissionMode?: string;
  summary?: string;
  error?: string;
  details?: string;
  raw_output?: string;
  is_error?: boolean;
  result?: string;
  duration_ms?: number;
  total_cost_usd?: number;
  num_turns?: number;
  cost_usd?: number;
  thinking?: string;
  data?: JsonObject;
}
