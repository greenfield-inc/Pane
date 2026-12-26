import type {
  FeedbackType,
  SubmitFeedbackFailure,
  SubmitFeedbackRequest,
  SubmitFeedbackSuccess,
} from '../../../shared/types/feedback';

export interface FeedbackDialogState {
  type: FeedbackType;
  title: string;
  body: string;
  includeAppDetails: boolean;
  status: 'idle' | 'submitting' | 'success' | 'error';
  issueUrl?: string;
  error?: string;
  fallbackUrl?: string;
  /** Its text went to GitHub's own page in the browser. */
  handedOff?: boolean;
}

export type FeedbackDialogAction =
  | { type: 'reset' }
  | { type: 'open' }
  | { type: 'handed-off' }
  | { type: 'set-type'; value: FeedbackType }
  | { type: 'set-title'; value: string }
  | { type: 'set-body'; value: string }
  | { type: 'set-include-details'; value: boolean }
  | { type: 'submit-start' }
  | { type: 'submit-success'; issueUrl: string }
  | { type: 'submit-error'; error: string; fallbackUrl?: string };

export function createInitialFeedbackDialogState(): FeedbackDialogState {
  return {
    type: 'bug',
    title: '',
    body: '',
    includeAppDetails: true,
    status: 'idle',
  };
}

/** A report not on its way to GitHub: what was said about the last attempt no longer holds. */
const EDITED = { status: 'idle', error: undefined, fallbackUrl: undefined, handedOff: undefined } as const;

/** An edit starts the report over, but not while it is being sent: the text already on its way must not go twice. */
function edited(state: FeedbackDialogState, change: Partial<FeedbackDialogState>): FeedbackDialogState {
  const edited = { ...state, ...change };
  return state.status === 'submitting' ? edited : { ...edited, ...EDITED };
}

export function feedbackDialogReducer(
  state: FeedbackDialogState,
  action: FeedbackDialogAction,
): FeedbackDialogState {
  switch (action.type) {
    case 'reset':
      return createInitialFeedbackDialogState();
    case 'open':
      // Text that was never sent is still there. After a send, or one cut off by closing, it may already be a public issue.
      return state.status === 'submitting' || state.status === 'success' || state.handedOff ? createInitialFeedbackDialogState() : { ...state, ...EDITED };
    case 'handed-off':
      // GitHub's page opens empty for a report too long to send: the only copy is still this one.
      return { ...state, handedOff: state.fallbackUrl !== undefined && new URL(state.fallbackUrl).searchParams.has('body') };
    case 'set-type':
      return edited(state, { type: action.value });
    case 'set-title':
      return edited(state, { title: action.value });
    case 'set-body':
      return edited(state, { body: action.value });
    case 'set-include-details':
      return { ...state, includeAppDetails: action.value };
    case 'submit-start':
      return { ...state, status: 'submitting', error: undefined, fallbackUrl: undefined };
    case 'submit-success':
      return { ...state, status: 'success', issueUrl: action.issueUrl };
    case 'submit-error':
      // Only the link to its issue didn't open: it was sent, and sending it again would post it twice.
      if (state.status === 'success') return { ...state, error: action.error };
      return { ...state, status: 'error', error: action.error, fallbackUrl: action.fallbackUrl };
  }
}

export function canSubmitFeedback(state: FeedbackDialogState): boolean {
  return Boolean(state.body.trim()) && state.status !== 'submitting';
}

interface FeedbackResponse {
  success: boolean;
  data?: SubmitFeedbackSuccess | SubmitFeedbackFailure;
  error?: string;
}

export async function executeFeedbackSubmission(
  request: SubmitFeedbackRequest,
  submit: (request: SubmitFeedbackRequest) => Promise<FeedbackResponse>,
  signal?: AbortSignal,
): Promise<FeedbackDialogAction | undefined> {
  try {
    const response = await submit(request);
    if (signal?.aborted) return undefined;
    if (response.success && response.data && 'issueUrl' in response.data) {
      return { type: 'submit-success', issueUrl: response.data.issueUrl };
    }
    const fallbackUrl = response.data && 'fallbackUrl' in response.data
      ? response.data.fallbackUrl
      : undefined;
    return {
      type: 'submit-error',
      error: response.error || 'Pane could not create the GitHub issue.',
      fallbackUrl,
    };
  } catch (error) {
    if (signal?.aborted) return undefined;
    return {
      type: 'submit-error',
      error: error instanceof Error ? error.message : 'Pane could not create the GitHub issue.',
    };
  }
}

interface OpenExternalResponse {
  success: boolean;
  error?: string;
}

export async function openFeedbackUrl(
  url: string,
  openExternal: (url: string) => Promise<OpenExternalResponse>,
): Promise<string | undefined> {
  try {
    const response = await openExternal(url);
    return response.success ? undefined : response.error || 'Could not open the browser.';
  } catch (error) {
    return error instanceof Error ? error.message : 'Could not open the browser.';
  }
}
