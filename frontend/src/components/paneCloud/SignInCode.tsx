import { useState } from 'react';
import { ArrowUpRight, Copy } from 'lucide-react';
import { reportActionFailure } from '../../stores/errorStore';
import { copyTerminalText } from '../../utils/terminalClipboard';
import { Button } from '../ui/Button';

/** The code to enter on GitHub. `next` says what happens then. */
export function SignInCode({ code: { code, url }, next, className }: { code: { code: string; url: string }; next: string; className?: string }) {
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <div className={`flex flex-wrap items-center justify-end gap-3 rounded-lg border border-border-primary p-4 ${className ?? ''}`} data-testid="pane-cloud-code">
      <div className="min-w-[230px] flex-1">
        <p className="text-sm text-text-secondary">Enter this code on GitHub. {next}</p>
        <p className="mt-2 select-text font-mono text-xl font-semibold tracking-widest text-text-primary">{code}</p>
      </div>
      <div className="flex gap-2">
        <Button type="button" variant="secondary" size="sm" icon={<Copy className="h-4 w-4" />} className="w-24" onClick={() => { void copyTerminalText(code).then(() => setCopied(code)); }}>{copied === code ? 'Copied' : 'Copy'}</Button>
        <Button type="button" size="sm" icon={<ArrowUpRight className="h-4 w-4" />} onClick={() => void reportActionFailure('Could not open the page', window.electronAPI?.openExternal(url))}>Open GitHub</Button>
      </div>
    </div>
  );
}
