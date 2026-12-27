import { FileText, Image as ImageIcon, ImageOff, WifiOff } from 'lucide-react';
import type { AttachedFile } from '../../../../shared/attachedFiles';
import type { NotifyItem } from '../../../../shared/types/notify';
import { ImagePreview } from '../agentChat/ComposerAttachments';
import { useCommentPictures, type ChipPicture } from './commentImages';
import type { ViewerImage } from './imageViewer/approvalImages';
import '../agentChat/agentChat.css';
import '../chatTab/chatTab.css';
import './commentFiles.css';

/** Opens a comment's pictures in the image viewer, at the one clicked. */
export type OpenCommentImages = (item: NotifyItem, images: ViewerImage[], at: number) => void;

/** The files sent with a comment, as chips like the comment box's. A picture's opens it; Pane has no viewer for the others. */
export function CommentFiles({ item, files, onOpen }: { item?: NotifyItem; files: readonly AttachedFile[]; onOpen?: OpenCommentImages }) {
  const pictures = useCommentPictures(item, files);
  if (files.length === 0) return null;
  const shown = files.filter((file) => file.image && pictures.get(file.path)?.kind !== 'none');
  const open = (file: AttachedFile) => item && onOpen?.(item, shown.map(({ path, name }) => ({ src: '', caption: name, tab: '', tabKey: path, original: { file: path } })), shown.indexOf(file));
  return (
    <div className="comment-files" data-testid="comment-files">
      {files.map((file) => {
        const picture = pictures.get(file.path);
        const why = picture?.kind === 'none' && picture.why === 'offline' ? `${item?.machine ?? 'Its computer'} is offline` : picture?.kind === 'none' ? picture.why : undefined;
        const inside = (
          <>
            <ChipMark picture={picture} />
            <span className="chat-attachment-name">{file.name}</span>
            {why && <span className="chat-attachment-status">{why}</span>}
          </>
        );
        const chip = { className: 'chat-attachment', 'data-kind': file.image ? 'image' : 'file', 'data-testid': 'comment-file', title: file.name };
        return onOpen && shown.includes(file)
          ? <button key={file.path} type="button" {...chip} aria-label={`Open ${file.name}`} onClick={() => open(file)}>{inside}</button>
          : <span key={file.path} {...chip}>{inside}</span>;
      })}
    </div>
  );
}

function ChipMark({ picture }: { picture?: ChipPicture }) {
  if (picture?.kind === 'ready' && picture.file) return <ImagePreview file={picture.file} />;
  if (picture?.kind === 'ready' && picture.src) return <img className="chat-attachment-preview" src={picture.src} alt="" />;
  const Icon = !picture ? FileText : picture.kind !== 'none' || !picture.why ? ImageIcon : picture.why === 'offline' ? WifiOff : ImageOff;
  // The picture's own box, so the chip keeps its size when the picture comes.
  return <span className="chat-attachment-icon" data-picture={picture && (picture.kind !== 'none' || undefined)} aria-hidden="true"><Icon /></span>;
}
