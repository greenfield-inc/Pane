import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { File as FileIcon } from 'lucide-react';
import type { PageLinkHover } from '../../../../shared/types/approvalPage';
import type { SavedFile, SavedFileContent, SavedSession } from '../../../../shared/types/paneCloud';
import { documentFileSize } from '../../../../shared/utils/documentFile';
import { cn } from '../../utils/cn';
import { isWebLink } from '../../utils/openLink';
import { reportActionFailure } from '../../stores/errorStore';
import { SavedPage } from '../approvals/ApprovalPageFrame';
import { MachineDocView } from '../approvals/MachineContext';
import { ChatBlocksContext } from '../chatTab/chatRendering';
import { Markdown } from '../chatTab/ChatTurns';
import { textsToLeavePlain } from '../chatTab/formatLimit';
import { closeLinkPopover, hoverLink, leaveLink, useLinkPopoverStore } from '../links/linkPopoverState';
import { endsSession, ProblemNote, readSaved, type SavedProblem } from './savedReads';
import '../agentChat/agentChat.css';
import '../chatTab/chatTab.css';

interface SavedFilesProps {
  organization: string;
  session: SavedSession;
  files: readonly SavedFile[];
  /** The file a search found. */
  first?: string;
  onProblem: (problem: SavedProblem) => void;
}

/** A saved Session's files beside the one that is open, in the viewer for files from other computers. */
export function SavedFiles({ organization, session, files, first, onProblem }: SavedFilesProps) {
  const [picked, setPicked] = useState(first);
  const file = files.find(item => item.id === picked) ?? files[0];
  if (!file) return <p className="m-auto text-[13px] text-text-tertiary">No files were saved.</p>;
  return (
    <div className="flex min-h-0 flex-1">
      <ul aria-label="Files" className="w-56 shrink-0 overflow-y-auto border-r border-border-primary p-2">
        {files.map(item => (
          <li key={item.id}>
            <button type="button" title={item.path} aria-current={item === file || undefined} onClick={() => setPicked(item.id)}
              className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-text-primary hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle', item === file && 'bg-surface-selected')}>
              <FileIcon className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{item.path}</span>
              <span className="shrink-0 text-[12px] tabular-nums text-text-tertiary">{documentFileSize(item.size)}</span>
            </button>
          </li>
        ))}
      </ul>
      <OpenFile key={file.id} organization={organization} session={session} file={file} onProblem={onProblem} />
    </div>
  );
}

/** The address of the link under the pointer, and never another link's meanwhile. */
function showAddress(link: PageLinkHover): void {
  if (link && link.url !== useLinkPopoverStore.getState().target?.url) closeLinkPopover();
  if (link && isWebLink(link.url)) hoverLink({ url: link.url, x: link.x, y: link.y + 12, flipY: link.y - 12 });
  else leaveLink();
}

function SavedMarkdown({ text }: { text: string }) {
  const rendering = useMemo(() => ({ saved: textsToLeavePlain([{ role: 'assistant', text }]) }), [text]);
  return <ChatBlocksContext.Provider value={rendering}><Markdown text={text} live={false} /></ChatBlocksContext.Provider>;
}

function OpenFile({ organization, session, file, onProblem }: Pick<SavedFilesProps, 'organization' | 'session' | 'onProblem'> & { file: SavedFile }) {
  const [content, setContent] = useState<SavedFileContent | null>(null);
  const [problem, setProblem] = useState<SavedProblem | null>(null);
  const live = useRef(true);
  const read = useCallback(async () => {
    setProblem(null);
    const answer = await readSaved(window.electronAPI?.paneCloud?.file({ organization, session: session.id, file }));
    if (!live.current) return;
    if ('data' in answer) setContent(answer.data);
    else if (endsSession(answer.problem)) onProblem(answer.problem);
    else setProblem(answer.problem);
  }, [organization, session.id, file, onProblem]);
  useEffect(() => {
    live.current = true;
    void read();
    return () => { live.current = false; };
  }, [read]);
  const data = content?.kind === 'file' ? content.data : undefined;
  const bytes = useCallback(() => Promise.resolve(data), [data]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="saved-file">
      {problem ? <ProblemNote problem={problem} organization={organization} onRetry={() => void read()} />
        : content?.kind === 'html'
          ? <SavedPage html={content.html} title={file.path} testId="saved-page"
            onLinkHover={showAddress}
            onMessage={message => {
              if (message.kind !== 'open-link' || !isWebLink(message.url)) return;
              closeLinkPopover();
              void reportActionFailure('Could not open the link', window.electronAPI.openExternal(message.url));
            }} />
          : content?.kind === 'text' && /\.(md|markdown)$/iu.test(file.path)
            ? <div className="agent-chat chat-tab min-h-0 flex-1 select-text overflow-y-auto px-6 py-4" data-link-pane="">
              <SavedMarkdown text={content.text} />
            </div>
            : <MachineDocView doc={content} label={file.path} path={file.path} machine={session.computer} readBytes={bytes} />}
    </div>
  );
}
