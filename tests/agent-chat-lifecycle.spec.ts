import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

for (const olderPage of [false,true]) test(`restores actual reading position after asynchronous reload; olderPage=${olderPage}`,async({page},testInfo)=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 const fixture = path.resolve('tests/fixtures/agent-chat-lifecycle.tsx');
 await page.route('**/agent-chat-lifecycle.html', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
 await page.goto('/agent-chat-lifecycle.html');
 const viewport=page.getByRole('region',{name:'Conversation messages'});
 await expect(page.getByText('Historical reply 599',{exact:true})).toBeInViewport();
 await page.getByRole('textbox',{name:'Message agent'}).fill('Retained QA draft');
 if(olderPage){await page.getByRole('button',{name:/^Earlier messages/}).click();await expect(page.getByText('Historical reply 399',{exact:true})).toBeAttached();}
 await viewport.hover();await page.mouse.wheel(0,-700);
 await expect.poll(()=>viewport.evaluate(e=>e.scrollHeight-e.clientHeight-e.scrollTop)).toBeGreaterThan(400);
 const capture=()=>viewport.evaluate(e=>{const rect=e.getBoundingClientRect();const ps=[...e.querySelectorAll('p')];const anchor=ps.find(p=>p.getBoundingClientRect().top>=rect.top&&p.getBoundingClientRect().bottom<=rect.bottom);return {top:e.scrollTop,height:e.scrollHeight,client:e.clientHeight,anchor:anchor?.textContent,y:anchor?anchor.getBoundingClientRect().top-rect.top:null}});
 const before=await capture();expect(before.top).toBeGreaterThan(500);expect(before.anchor).toBeTruthy();
 await page.screenshot({path:testInfo.outputPath('before-detach.png')});
 await page.getByRole('button',{name:'Detach viewer',exact:true}).click();await expect(viewport).not.toBeAttached();
 const detached=await page.evaluate(()=>{const s=window.qaViewer.snapshot();return {top:window.qaViewer.scrollTop,transcriptReleased:!s.view?.transcript,windowEnd:s.windowEnd,draft:s.draft}});
 expect(detached.transcriptReleased).toBe(true);
 await page.getByRole('button',{name:'Restore viewer',exact:true}).click();await expect(viewport).toBeAttached();
 await expect.poll(()=>page.evaluate(()=>window.qaReadCount())).toBe(2);
 await expect(viewport.locator('p').filter({hasText:/Historical reply/})).toHaveCount(0);
 await page.screenshot({path:testInfo.outputPath('reload-held.png')});
 await page.getByRole('button',{name:'Release transcript',exact:true}).click();
 await expect(page.getByText(olderPage?'Historical reply 399':'Historical reply 599',{exact:true})).toBeAttached();
 // Allow asynchronous runtime synchronization and browser scroll effects to settle.
 await page.waitForTimeout(500);
 const after=await capture();
 await testInfo.attach('actual-dom-state',{body:JSON.stringify({before,detached,after,errors},null,2),contentType:'application/json'});
 await page.screenshot({path:testInfo.outputPath('after-reload.png')});
 await expect(page.getByRole('textbox',{name:'Message agent'})).toHaveValue('Retained QA draft');
 expect(errors).toEqual([]);expect(after.anchor).toBe(before.anchor);expect(Math.abs(after.top-before.top)).toBeLessThanOrEqual(2);expect(Math.abs((after.y??0)-(before.y??0))).toBeLessThanOrEqual(2);
});


test('keeps resource and future content visible after transcript replay', async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const fixture = path.resolve('tests/fixtures/agent-chat-lifecycle.tsx');
  await page.route('**/agent-chat-content.html*', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
  await page.goto('/agent-chat-content.html?content');
  for (const replay of [false, true]) {
    if (replay) {
      await page.getByRole('button', { name: 'Detach viewer', exact: true }).click();
      await page.getByRole('button', { name: 'Restore viewer', exact: true }).click();
      await expect.poll(() => page.evaluate(() => window.qaReadCount())).toBe(2);
      await page.getByRole('button', { name: 'Release transcript', exact: true }).click();
    }
    for (const [label, value] of [['Resource: Report', 'file:///workspace/report.md'], ['Resource content', 'Embedded resource text'], ['Content: future-content', 'Future provider value']]) {
      const details = page.locator('details').filter({ has: page.locator('summary', { hasText: label }) });
      await expect(details.locator('summary')).toBeVisible();
      await details.locator('summary').click();
      await expect(details.locator('[aria-label="Content details"]')).toBeVisible();
      await expect(details.locator('[aria-label="Content details"]')).toContainText(value);
    }
    expect(await page.evaluate(() => window.qaViewer.snapshot().view?.transcript?.messages.map(message => message.id))).toEqual(['resource-link', 'embedded-resource', 'future-content']);
    await page.screenshot({ path: testInfo.outputPath(`content-replay-${replay}.png`) });
  }
  expect(errors).toEqual([]);
});

async function openComposer(page: Page) {
  const fixture = path.resolve('tests/fixtures/agent-chat-lifecycle.tsx');
  await page.route('**/agent-chat-configuration.html*', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
  await page.goto('/agent-chat-configuration.html?configuration');
  await expect(page.getByRole('button', { name: 'Conversation configuration' })).toBeEnabled();
}

test('configures model and effort by keyboard without changing a draft or host values', async ({ page }, testInfo) => {
  if (testInfo.project.name === 'phone') await page.setViewportSize({ width: 320, height: 844 });
  await openComposer(page);
  const editor = page.getByRole('textbox', { name: 'Message agent' });
  await editor.fill('Retained configuration draft');
  const trigger = page.getByRole('button', { name: 'Conversation configuration' });
  await trigger.hover();
  await expect(page.getByRole('tooltip')).toContainText('Conversation configuration');
  await expect(trigger).toHaveAccessibleDescription('Sonnet 5.5 · High');
  await expect(trigger).toContainText('Sonnet 5.5', { useInnerText: true });
  await trigger.click();
  const menu = page.getByRole('dialog', { name: 'Conversation configuration' });
  await expect(menu).toBeInViewport({ ratio: 1 });
  const model = menu.getByRole('radiogroup', { name: 'Model' });
  const effort = menu.getByRole('radiogroup', { name: 'Effort' });
  await expect(model.getByRole('radio', { name: 'Sonnet 5.5', checked: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  const opus = model.getByRole('radio', { name: 'Opus 5.5' });
  await expect(opus).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(opus).toBeChecked();
  await expect(trigger).toHaveAccessibleDescription('Opus 5.5 · High');
  await page.keyboard.press('Tab');
  await expect(effort.getByRole('radio', { name: 'High', checked: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(opus).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowRight');
  const low = effort.getByRole('radio', { name: 'Low' });
  await expect(low).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(low).toBeChecked();
  await expect(trigger).toHaveAccessibleDescription('Opus 5.5 · Low');
  expect(await page.evaluate(() => window.qaConfigurationCalls)).toEqual([
    { panel: 'qa-dom', generation: 1, id: 'model', value: 'opus' },
    { panel: 'qa-dom', generation: 1, id: 'effort', value: 'low' },
  ]);
  await page.screenshot({ path: testInfo.outputPath('combined-configuration-open.png') });
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(opus).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: 'Composer actions' })).toBeFocused();
  await trigger.click();
  await page.keyboard.press('Tab');
  await expect(low).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Send message' })).toBeFocused();
  await expect(editor).toHaveValue('Retained configuration draft');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('combined-configuration-closed.png') });
});

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('uploads an image from the menu or editor shortcut and retries an unconfirmed delivery unchanged', async ({ page }) => {
  await openComposer(page);
  const editor = page.getByRole('textbox', { name: 'Message agent' });
  const send = page.getByRole('button', { name: 'Send message' });
  const image = { name: 'drawing.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') };
  await expect(send).toBeDisabled();
  await page.getByRole('button', { name: 'Composer actions' }).click();
  const upload = page.getByRole('menuitem', { name: 'Upload image' });
  await expect(upload).toBeFocused();
  const picker = page.waitForEvent('filechooser');
  await upload.press('Enter');
  await (await picker).setFiles(image);
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(page.getByText('drawing.png', { exact: true })).toBeVisible();
  await expect(send).toBeEnabled();
  await page.getByRole('button', { name: 'Remove attachment' }).click();
  await expect(send).toBeDisabled();

  const shortcut = page.waitForEvent('filechooser');
  await editor.press(test.info().project.name === 'phone' ? 'Control+u' : 'Meta+u');
  await (await shortcut).setFiles(image);
  await editor.fill('Review this');
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Refresh conversation' }).click();
  await expect.poll(() => page.evaluate(() => window.qaReadCount())).toBe(2);
  await expect(editor).toHaveValue('Review this');
  await expect(page.getByRole('button', { name: 'Remove attachment' })).toBeVisible();
  await send.click();
  await expect(editor).toHaveValue('Review this');
  await expect(editor).not.toBeEditable();
  await expect(send).toBeDisabled();
  await expect(page.getByRole('img', { name: 'Attachment awaiting delivery confirmation' })).toBeVisible();
  await page.getByRole('button', { name: 'Check delivery' }).click();
  await expect(page.getByRole('alert')).toContainText('no receipt yet');
  await page.getByRole('button', { name: 'Retry same delivery' }).click();
  await expect(editor).toBeEditable();
  await expect(editor).toHaveValue('');
  const deliveries = await page.evaluate(() => window.qaDeliveries);
  expect(deliveries).toHaveLength(2);
  expect(deliveries[0]).toEqual({ generation: 1, operationId: expect.any(String), text: 'Review this', images: [{ mimeType: 'image/png', data: png }] });
  expect(deliveries[1]).toEqual(deliveries[0]);
});

test('reports rejected drops and pastes while keeping valid images, the draft and Send available', async ({ page }, testInfo) => {
  if (testInfo.project.name === 'phone') await page.setViewportSize({ width: 320, height: 568 });
  await openComposer(page);
  const editor = page.getByRole('textbox', { name: 'Message agent' });
  const draft = 'Review the attached images.\n'.repeat(8);
  await editor.fill(draft);
  const drop = await page.evaluateHandle(encoded => {
    const data = new DataTransfer();
    const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    for (let i = 1; i <= 8; i++) data.items.add(new File([bytes], `drawing-${i}.png`, { type: 'image/png' }));
    data.items.add(new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'too-big.png', { type: 'image/png' }));
    return data;
  }, png);
  await editor.dispatchEvent('dragenter', { dataTransfer: drop });
  await editor.dispatchEvent('drop', { dataTransfer: drop });
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('too-big.png was not attached. Choose an image up to 5 MiB');
  await expect(page.getByRole('button', { name: 'Remove attachment' })).toHaveCount(8);
  await expect(page.getByRole('button', { name: 'Send message' })).toBeInViewport({ ratio: 1 });
  await editor.evaluate(input => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(['unsupported'], 'photo.heic', { type: 'image/heic' }));
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  await expect(alert).toContainText('photo.heic was not attached. Choose a PNG, JPEG, WebP or GIF');
  await alert.getByRole('button', { name: 'Dismiss' }).click();
  await expect(alert).toBeHidden();
  await expect(page.getByRole('button', { name: 'Remove attachment' })).toHaveCount(8);
  await expect(editor).toHaveValue(draft);
});
