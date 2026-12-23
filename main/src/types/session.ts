import type {
  CreateSessionRequest as RendererCreateSessionRequest,
  GitStatus,
  SessionBase,
} from '../../../shared/types/session';

export interface Session extends SessionBase {
  createdAt: Date;
  lastActivity?: Date;
  jsonMessages: unknown[];
  model?: string;
  pr_renamed?: boolean;
}

export interface CreateSessionRequest extends RendererCreateSessionRequest {
  model?: string;
}

export interface SessionUpdate {
  status?: Session['status'];
  statusMessage?: string;
  lastActivity?: Date;
  error?: string;
  run_started_at?: string | null;
  model?: string;
  gitStatus?: GitStatus;
  skip_continue_next?: boolean;
}

export interface SessionOutput {
  sessionId: string;
  type: 'stdout' | 'stderr' | 'json' | 'error';
  data: unknown; // Can be string for stdout/stderr, or JSON object for json/error types
  timestamp: Date;
  panelId?: string;
}
