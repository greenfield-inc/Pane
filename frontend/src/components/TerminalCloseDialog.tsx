import { ConfirmDialog } from './ConfirmDialog';
import { useCloseStore } from './terminalClose';

export function TerminalCloseDialog() {
  const request = useCloseStore(state => state.request);
  if (!request) return null;
  return (
    <ConfirmDialog
      isOpen
      defaultToCancel
      title={`Close “${request.title}”?`}
      message={request.message}
      confirmText="Close tab"
      onConfirm={() => request.resolve(true)}
      onClose={() => {
        useCloseStore.setState({ request: null });
        request.resolve(false);
      }}
    />
  );
}
