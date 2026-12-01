import type { AndroidSymbol, SFSymbol } from 'expo-symbols';
import { create } from 'zustand';

import { failureHaptic } from './feedback';

/**
 * The app's one way to say something happened, or failed, without stopping the person: a toast
 * above the bottom of the screen. A failed action says so here; a field's own error stays beside
 * the field, and a choice that can't be undone still asks in a dialog.
 */
export interface Toast {
  message: string;
  /** `danger` for a failure. A note by default. */
  tone?: 'note' | 'danger' | 'success';
  /** One button at its end, such as Undo. */
  action?: { label: string; onPress: () => void };
  /** Milliseconds it stays; 0 keeps it until it is replaced or dismissed. */
  duration?: number;
}

/** How long a toast stays: long enough to read an error or reach its button. */
export function toastDuration(toast: Toast): number {
  if (toast.duration !== undefined) return toast.duration;
  return toast.tone === 'danger' || toast.action ? 6000 : 2500;
}

/** "Couldn’t close the tab. The computer is offline.": what failed, then why when it is known. */
export function failureMessage(what: string, error: unknown): string {
  const why = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const title = /[.!?]$/.test(what) ? what : `${what}.`;
  return why ? `${title} ${why}` : title;
}

interface ToastState {
  /** The toast on screen, with a number that changes for each one shown. */
  shown: (Toast & { id: number }) | null;
}

export const useToastStore = create<ToastState>(() => ({ shown: null }));
let lastToast = 0;

/** Shows a toast, in place of the one on screen. */
export function showToast(toast: Toast): void {
  lastToast += 1;
  useToastStore.setState({ shown: { ...toast, id: lastToast } });
}

/** A failed action, as a toast with the failure buzz: what failed and why. */
export function toastFailure(what: string, error?: unknown): void {
  failureHaptic();
  showToast({ message: failureMessage(what, error), tone: 'danger' });
}

export function dismissToast(id?: number): void {
  if (id === undefined || useToastStore.getState().shown?.id === id) useToastStore.setState({ shown: null });
}

export interface MenuAction {
  label: string;
  icon?: { ios: SFSymbol; android: AndroidSymbol };
  destructive?: boolean;
  onPress: () => void;
}

/** A long press's menu: what it is about, then what can be done to it. Cancel is always offered. */
export interface ActionMenu {
  title?: string;
  message?: string;
  actions: readonly MenuAction[];
}

/** The menu as the iPhone's action sheet takes it: its actions, then Cancel. */
export function actionSheetOptions(menu: ActionMenu) {
  const destructive = menu.actions.findIndex(action => action.destructive);
  return {
    title: menu.title,
    message: menu.message,
    options: [...menu.actions.map(action => action.label), 'Cancel'],
    destructiveButtonIndex: destructive < 0 ? undefined : destructive,
    cancelButtonIndex: menu.actions.length,
  };
}

/** The menu open on Android, which draws its own (ActionMenuHost). */
export const useActionMenuStore = create<{ menu: ActionMenu | null }>(() => ({ menu: null }));
