import { expect, test } from '@playwright/test';
import type { ChatTabView } from '../shared/types/chatTab';
import { boundary, decodeBoundary, type JsonValue } from '../shared/validation/boundaryDecoder';
import { dropRemoteConnection, emitRemoteHostEvent, openConnectedRemotePwa, restoreRemoteConnection } from './remotePwaMock';

test('the remote chat keeps a draft and reconciles host settings after reconnecting', async ({ page }) => {
  await openConnectedRemotePwa(page, { sessionNames: ['Workspace'], panelTitles: ['shell', 'Claude'], panelTypes: ['terminal', 'chat'] });
  const panelId = 'anim-panel-1';
  const model = { id: 'engine', name: 'Model', category: 'model', currentValue: 'v1', options: [
    { name: 'Sonnet', value: 'v1' }, { name: 'Opus', value: 'provider/opus' },
  ] };
  const view: ChatTabView = {
    panelId, agent: 'claude', generation: 2, status: 'idle', canAttachImages: true, controls: [model],
    permissions: [], questions: [], queue: [], commands: [], messageCount: 1,
    transcript: { panelId, generation: 2, revision: 1, start: 0, messages: [
      { id: 'reply', role: 'assistant', parts: [{ type: 'text', text: 'Ready to review.' }] },
    ] },
  };
  const changes: JsonValue[][] = [];
  await page.route('http://anim-pane.test/**', async route => {
    const request = route.request();
    if (request.method() !== 'POST') return route.fallback();
    const { channel, args } = decodeBoundary(request.postDataJSON(), boundary.object({ channel: boundary.string, args: boundary.array(boundary.json) }));
    if (channel === 'chat-tab:get') return route.fulfill({ json: { ok: true, result: view } });
    if (channel !== 'chat-tab:configure') return route.fallback();
    changes.push(args);
    model.currentValue = decodeBoundary(args[2], boundary.string);
    await route.fulfill({ json: { ok: true, result: null } });
    await emitRemoteHostEvent(page, 'chat-tab:view', decodeBoundary(view, boundary.json));
  });

  await page.getByRole('tab', { name: 'Claude' }).click();
  const editor = page.getByRole('textbox', { name: 'Message Claude' });
  const trigger = page.getByRole('button', { name: 'Conversation configuration' });
  await expect(page.getByText('Ready to review.')).toBeVisible();
  await editor.fill('Review the latest build');
  await trigger.click();
  await page.getByRole('radio', { name: 'Opus' }).click();
  await expect(trigger).toHaveAccessibleDescription('Opus');
  expect(changes).toEqual([[panelId, 'engine', 'provider/opus']]);
  await page.getByText('Ready to review.').click();
  await expect(page.getByRole('dialog', { name: 'Conversation configuration' })).toBeHidden();

  await dropRemoteConnection(page);
  await expect(trigger).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Send message' })).toBeDisabled();
  model.currentValue = 'v1';
  await restoreRemoteConnection(page);
  await expect(trigger).toBeEnabled();
  await expect(trigger).toHaveAccessibleDescription('Sonnet');
  await expect(editor).toHaveValue('Review the latest build');
  await expect(page.getByRole('button', { name: 'Send message' })).toBeEnabled();

  // The message is still there after a reload.
  await page.waitForTimeout(500);
  await page.reload();
  await page.getByRole('tab', { name: 'Claude' }).click();
  await expect(editor).toHaveValue('Review the latest build');
});
