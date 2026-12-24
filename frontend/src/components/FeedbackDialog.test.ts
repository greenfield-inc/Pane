import { describe, expect, it, vi } from 'vitest';
import type { SubmitFeedbackRequest } from '../../../shared/types/feedback';
import {
  canSubmitFeedback,
  createInitialFeedbackDialogState,
  executeFeedbackSubmission,
  feedbackDialogReducer,
  openFeedbackUrl,
} from './feedbackDialogState';

const request: SubmitFeedbackRequest = {
  type: 'bug',
  title: 'Pasted title',
  body: 'Pasted **Markdown** body',
  includeAppDetails: true,
  appDetails: { version: '2.4.48', gitCommit: 'e3c4fa7 (modified)' },
};

describe('FeedbackDialog state', () => {
  it('keeps submit disabled until feedback is present and while submitting', () => {
    const empty = createInitialFeedbackDialogState();
    expect(canSubmitFeedback(empty)).toBe(false);

    const filled = feedbackDialogReducer(empty, { type: 'set-body', value: request.body });
    expect(canSubmitFeedback(filled)).toBe(true);
    const sending = feedbackDialogReducer(filled, { type: 'submit-start' });
    expect(canSubmitFeedback(sending)).toBe(false);
    expect(canSubmitFeedback(feedbackDialogReducer(sending, { type: 'set-title', value: 'One more word' }))).toBe(false);
  });

  it('moves to success after the mocked renderer API returns an issue URL', async () => {
    const submit = vi.fn().mockResolvedValue({
      success: true,
      data: { issueUrl: 'https://github.com/greenfield-inc/Pane/issues/999' },
    });

    const action = await executeFeedbackSubmission(request, submit);

    expect(submit).toHaveBeenCalledWith(request);
    expect(action).toEqual({
      type: 'submit-success',
      issueUrl: 'https://github.com/greenfield-inc/Pane/issues/999',
    });
  });

  it('preserves the form and exposes the browser fallback after failure', async () => {
    const fallbackUrl = 'https://github.com/greenfield-inc/Pane/issues/new?title=Pasted+title';
    const action = await executeFeedbackSubmission(request, vi.fn().mockResolvedValue({
      success: false,
      error: 'GitHub CLI is not authenticated.',
      data: { fallbackUrl },
    }));
    const filled = {
      ...createInitialFeedbackDialogState(),
      title: request.title,
      body: request.body,
    };
    expect(action).toBeDefined();
    if (!action) return;
    const failed = feedbackDialogReducer(filled, action);

    expect(failed.title).toBe(request.title);
    expect(failed.body).toBe(request.body);
    expect(failed.status).toBe('error');
    expect(failed.fallbackUrl).toBe(fallbackUrl);
  });

  it('opens on text that was never sent, and empty once it may already be an issue', () => {
    const opened = (...actions: Parameters<typeof feedbackDialogReducer>[1][]) => [...actions, { type: 'open' as const }].reduce(feedbackDialogReducer, createInitialFeedbackDialogState());
    const typed = { type: 'set-body', value: request.body } as const;
    const failed = { type: 'submit-error', error: 'GitHub CLI is not authenticated.', fallbackUrl: 'https://github.com/greenfield-inc/Pane/issues/new?title=Pasted+title&body=Pasted' } as const;

    expect(opened(typed)).toMatchObject({ body: request.body, status: 'idle' });
    expect(opened(typed, { type: 'submit-start' }, failed)).toMatchObject({ body: request.body, status: 'idle', error: undefined });
    // Closed while it was on its way: nobody heard whether GitHub took it.
    expect(opened(typed, { type: 'submit-start' }).body).toBe('');
    expect(opened(typed, { type: 'submit-start' }, { type: 'submit-success', issueUrl: 'https://github.com/greenfield-inc/Pane/issues/999' }).body).toBe('');
    expect(opened(typed, failed, { type: 'handed-off' }).body).toBe('');
    expect(opened(typed, failed, { type: 'handed-off' }, { type: 'set-body', value: 'Another bug' }).body).toBe('Another bug');
    // Changed while it was on its way: the first text may still become an issue, so it is not offered again.
    expect(opened(typed, { type: 'submit-start' }, { type: 'set-body', value: 'Pasted, and one word more' }).body).toBe('');
    // It was sent, and only the link to its issue didn't open.
    const sent = [typed, { type: 'submit-start' }, { type: 'submit-success', issueUrl: 'https://github.com/greenfield-inc/Pane/issues/999' }, { type: 'submit-error', error: 'Browser launch failed' }] as const;
    expect(sent.reduce(feedbackDialogReducer, createInitialFeedbackDialogState())).toMatchObject({ status: 'success', error: 'Browser launch failed' });
    expect(opened(...sent).body).toBe('');
    // Too long for GitHub's page, which opened empty.
    expect(opened(typed, { ...failed, fallbackUrl: 'https://github.com/greenfield-inc/Pane/issues/new' }, { type: 'handed-off' }).body).toBe(request.body);
  });

  it('ignores a submission response after the dialog closes', async () => {
    const abortController = new AbortController();
    let resolveSubmission: ((value: {
      success: true;
      data: { issueUrl: string };
    }) => void) | undefined;
    const submit = vi.fn().mockReturnValue(new Promise(resolve => {
      resolveSubmission = resolve;
    }));
    const actionPromise = executeFeedbackSubmission(request, submit, abortController.signal);

    abortController.abort();
    resolveSubmission?.({
      success: true,
      data: { issueUrl: 'https://github.com/greenfield-inc/Pane/issues/999' },
    });

    await expect(actionPromise).resolves.toBeUndefined();
  });

  it('surfaces resolved failures from the system browser IPC', async () => {
    await expect(openFeedbackUrl(
      'https://github.com/greenfield-inc/Pane/issues/new',
      vi.fn().mockResolvedValue({ success: false, error: 'Browser launch failed' }),
    )).resolves.toBe('Browser launch failed');
  });
});
