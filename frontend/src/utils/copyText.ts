/**
 * Copies text: the Clipboard API where the page may use it, else the older copy
 * command (the PWA over plain HTTP has no Clipboard API).
 */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.append(field);
  field.select();
  try {
    if (!document.execCommand('copy')) throw new Error('This browser did not allow copying.');
  } finally {
    field.remove();
  }
}

/**
 * Copies text that is still loading. The clipboard write starts inside the click, with the text
 * as a promised Blob, because Safari drops the click's permission across an await; without
 * ClipboardItem it copies once the text arrives.
 */
export function copyLoading(text: Promise<string>): Promise<void> {
  if (navigator.clipboard?.write && window.isSecureContext && 'ClipboardItem' in window) {
    return navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then(value => new Blob([value], { type: 'text/plain' })) })]);
  }
  return text.then(copyText);
}
