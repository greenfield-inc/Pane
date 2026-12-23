import { useEffect, useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { copyLoading, copyText } from '../../utils/copyText';

/**
 * A copy button whose icon turns into a check (or a cross, if copying failed) for a moment.
 * `text` may load what it copies; if that rejects, nothing is copied.
 */
export function ChatCopyButton({ label, text, className = 'chat-copy', showLabel = false }: { label: string; text: () => string | Promise<string>; className?: string; showLabel?: boolean }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), 1500);
    return () => clearTimeout(timer);
  }, [state]);
  const Icon = state === 'copied' ? Check : state === 'failed' ? X : Copy;
  const status = state === 'copied' ? 'Copied' : state === 'failed' ? 'Could not copy' : label;
  return <button type="button" className={className} data-state={state} aria-label={label} title={status}
    onClick={() => {
      let copying: Promise<void>;
      try {
        const content = text();
        copying = content instanceof Promise ? copyLoading(content) : copyText(content);
      } catch (error) {
        copying = Promise.reject(error);
      }
      copying.then(() => setState('copied'), () => setState('failed'));
    }}>
    <span className="chat-copy-icon"><Icon aria-hidden="true" /></span>
    {showLabel && <span>{status}</span>}
    <span className="sr-only" role="status">{state === 'idle' ? '' : status}</span>
  </button>;
}
