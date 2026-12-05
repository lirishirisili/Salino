import { create } from 'zustand';
import type { ToastBubbleVariant } from '../components/brand/ToastBubble';

/**
 * The bottom "undo" bar on the shopping list. Global so another screen (e.g. the
 * paste preview) can add items, go back, and still offer Undo on the list.
 */
export interface UndoBarEntry {
  key: number;
  message: string;
  /** null = a plain notice without an Undo action. */
  undo: (() => Promise<unknown> | void) | null;
  variant?: ToastBubbleVariant;
}

interface UndoBarState {
  entry: UndoBarEntry | null;
  show: (
    message: string,
    undo: (() => Promise<unknown> | void) | null,
    options?: { variant?: ToastBubbleVariant },
  ) => void;
  clear: () => void;
}

export const useUndoBarStore = create<UndoBarState>((set) => ({
  entry: null,
  show: (message, undo, options) =>
    set({ entry: { key: Date.now(), message, undo, variant: options?.variant } }),
  clear: () => set({ entry: null }),
}));
