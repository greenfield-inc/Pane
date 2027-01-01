import { useLayoutEffect, useRef, useState } from 'react';
import { EDIT_NOTICE, type MessageEdit } from '../../../../shared/chatTabEdit';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';

export function EditMessageDialog({ edit, disabled, onSend, onClose }: {
  edit: MessageEdit; disabled: boolean; onSend: (text: string) => Promise<void>; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState(edit.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const send = async () => {
    setBusy(true);
    setError(undefined);
    try { await onSend(text); onClose(); }
    catch (failure) {
      setError(ipcErrorMessage(failure, 'Could not continue from this message.'));
      setBusy(false);
    }
  };
  return <dialog ref={dialog} className="chat-picker chat-edit" aria-label="Edit and continue"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="chat-picker-head">
      <p className="chat-picker-title">Edit and continue</p>
      <p className="chat-picker-subline" id="edit-notice">{EDIT_NOTICE}{edit.images && ' Attached images will be sent again.'}</p>
      <textarea className="chat-picker-filter" rows={5} aria-label="Edited message" aria-describedby="edit-notice"
        autoFocus value={text} disabled={busy} onChange={event => setText(event.target.value)} />
    </div>
    {error && <p role="alert" className="chat-picker-error">{error}</p>}
    <div className="chat-picker-foot">
      <button type="button" className="chat-button chat-button-outline" disabled={busy} onClick={onClose}>Cancel</button>
      <button type="button" className="chat-button chat-button-primary" disabled={busy || disabled || !text.trim()} onClick={() => void send()}>
        {busy ? 'Opening conversation...' : 'Send edit'}
      </button>
    </div>
  </dialog>;
}
