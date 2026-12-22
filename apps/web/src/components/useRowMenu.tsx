import { useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';

/** One action of a row, with what it runs. */
export interface RowMenuItem extends ContextMenuItem {
  run(): void;
}

/** A row's menu: which row, what it is called, and what it offers. */
export interface RowMenuFor {
  id: string;
  heading: string;
  items: RowMenuItem[];
}

/** Where a field's own menu (Paste, spelling) belongs, not the row's. */
const FIELDS = 'input, textarea, select, [contenteditable="true"]';

/**
 * The menu a panel's rows open on a right-click, on the keyboard's menu key
 * or Shift+F10 (which reach it as the same event), or from their More
 * button: Objects, Parameters and Revisions share it, so what History offers
 * one panel over is found the same way in each.
 *
 * The actions stay the row's own: each one here has its button or its key
 * elsewhere too. A row with nothing to offer keeps the browser's menu.
 */
export function useRowMenu(): {
  /** The row whose menu is open. */
  openId: string | null;
  openAt(event: MouseEvent<HTMLElement>, row: RowMenuFor): void;
  /** Opens under a More button. */
  openBelow(button: HTMLElement, row: RowMenuFor): void;
  menu: ReactNode;
} {
  const [shown, setShown] = useState<
    (RowMenuFor & { x: number; y: number }) | null
  >(null);
  const show = (x: number, y: number, row: RowMenuFor) => {
    if (row.items.length === 0) return false;
    setShown({ ...row, x, y });
    return true;
  };
  return {
    openId: shown?.id ?? null,
    openAt(event, row) {
      const target = event.target;
      if (target instanceof Element && target.closest(FIELDS)) return;
      // The menu key and Shift+F10 report no point: the row's own corner.
      const keyboard = event.clientX === 0 && event.clientY === 0;
      const box = event.currentTarget.getBoundingClientRect();
      const opened = keyboard
        ? show(box.left + 24, box.bottom, row)
        : show(event.clientX, event.clientY, row);
      if (opened) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    openBelow(button, row) {
      const box = button.getBoundingClientRect();
      show(box.right, box.bottom + 2, row);
    },
    // In the body: a panel's list scrolls and clips.
    menu: shown
      ? createPortal(
          <ContextMenu
            menu={{
              x: shown.x,
              y: shown.y,
              heading: shown.heading,
              items: shown.items.map(({ run: _run, ...item }) => item)
            }}
            onSelect={(id) => shown.items.find((item) => item.id === id)?.run()}
            onClose={() => setShown(null)}
          />,
          document.body
        )
      : null
  };
}
