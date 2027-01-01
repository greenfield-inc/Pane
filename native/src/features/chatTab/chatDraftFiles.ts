import { Directory, File, Paths } from 'expo-file-system';

import { keepClosedChats } from '@shared/chatTabViewer';

import { ChatDrafts, type ChatDraftFiles } from './chatDrafts';

/** In the app's documents, since the system may empty the cache at any time. */
const folder = new Directory(Paths.document, 'chat-drafts');

const files: ChatDraftFiles = {
  read: (host, name) => {
    try {
      const file = new File(folder, host, name);
      return file.exists ? file.textSync() : null;
    } catch {
      return null;
    }
  },
  write: (host, name, text) => {
    try {
      new Directory(folder, host).create({ intermediates: true, idempotent: true });
      new File(folder, host, name).write(text);
      return true;
    } catch {
      return false;
    }
  },
  remove: (host, name) => {
    try {
      const entry = name === undefined ? new Directory(folder, host) : new File(folder, host, name);
      if (entry.exists) entry.delete();
    } catch {
      // Nothing to delete.
    }
  },
};

/** Every chat's unsent message on this phone. */
export const chatDrafts = new ChatDrafts(files);

/** Going back to any of the last 15 chats shows its messages at once. */
keepClosedChats(15);
