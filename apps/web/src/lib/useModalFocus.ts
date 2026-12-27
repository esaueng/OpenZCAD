import { useLayoutEffect, useRef, type RefObject } from 'react';
import { menuOpenerFor } from './useMenuKeyboard';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ');

/**
 * Tab stops also include a disclosure's toggle ("Details"), which the
 * browser tabs to but never takes first focus on open.
 */
const TAB_STOPS = `${FOCUSABLE}, details > summary:not([tabindex^="-"])`;

/**
 * Inside a closed `<details>`, only its own summary is shown: anything else
 * in it is no Tab stop until it opens.
 */
function hiddenInClosedDetails(element: HTMLElement): boolean {
  for (
    let node = element.parentElement;
    node !== null;
    node = node.parentElement
  ) {
    if (node instanceof HTMLDetailsElement && !node.open) {
      const summary = node.querySelector(':scope > summary');
      if (!summary || !summary.contains(element)) return true;
    }
  }
  return false;
}

/** The first control focus may land on: none inside a closed disclosure. */
function firstFocusable(dialog: HTMLElement): HTMLElement | null {
  return (
    Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).find(
      (element) => !hiddenInClosedDetails(element)
    ) ?? null
  );
}

interface ModalFocusOptions {
  /** Keep the hook mounted in an owner component while the dialog is closed. */
  enabled?: boolean;
  /** Move focus into the dialog on open. Skip when a child already autofocuses. */
  autoFocus?: boolean;
  /** Preferred initial target. Falls back to the first focusable control. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /**
   * Let the workspace keymap keep handling keys while this dialog is on top.
   * Only for an overlay the map itself drives (the shortcut sheet).
   */
  workspaceKeys?: boolean;
  /**
   * Where focus goes on close when the control that opened the dialog has
   * unmounted meanwhile (a layout switch replaced it with its twin). Read
   * at close time, so it can find the control mounted then.
   */
  returnFocusFallback?: () => HTMLElement | null;
}

interface InertState {
  element: HTMLElement;
  hadInertAttribute: boolean;
  ariaHidden: string | null;
}

interface ModalRegistration {
  dialog: HTMLElement;
  autoFocus: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
  workspaceKeys: boolean;
  restoreBackground?: () => void;
  removeKeyListener?: () => void;
  stopWaitingForContent?: () => void;
}

// Async conflict detection can open a dialog while another modal is mounted.
// Only the visually top registration may inert siblings; otherwise one
// backdrop can make the dialog painted above it reject pointer and keyboard
// events. Registration order is not enough because an earlier DOM sibling may
// mount after a later one.
const modalStack: ModalRegistration[] = [];
let activeModal: ModalRegistration | null = null;
let stackOpener: HTMLElement | null = null;

function inertBackground(dialog: HTMLElement): () => void {
  const changed: InertState[] = [];
  let branch: HTMLElement | null = dialog;
  while (branch?.parentElement && branch !== document.body) {
    const parent: HTMLElement = branch.parentElement;
    for (const sibling of Array.from(parent.children)) {
      if (!(sibling instanceof HTMLElement) || sibling === branch) {
        continue;
      }
      changed.push({
        element: sibling,
        hadInertAttribute: sibling.hasAttribute('inert'),
        ariaHidden: sibling.getAttribute('aria-hidden')
      });
      sibling.setAttribute('inert', '');
      sibling.setAttribute('aria-hidden', 'true');
    }
    branch = parent;
  }
  return () => {
    for (const state of changed.reverse()) {
      if (!state.hadInertAttribute) {
        state.element.removeAttribute('inert');
      }
      if (state.ariaHidden === null) {
        state.element.removeAttribute('aria-hidden');
      } else {
        state.element.setAttribute('aria-hidden', state.ariaHidden);
      }
    }
  };
}

/**
 * Moves focus to the dialog's first control once its content mounts.
 *
 * Gives up as soon as focus has moved anywhere on its own — the arriving
 * content may autofocus a field of its own, and a viewer who has already
 * tabbed or clicked somewhere should not be yanked back.
 */
function waitForContent(registration: ModalRegistration): void {
  const { dialog, initialFocusRef } = registration;
  const observer = new MutationObserver(() => {
    if (document.activeElement !== dialog) {
      registration.stopWaitingForContent?.();
      return;
    }
    const target = initialFocusRef?.current ?? firstFocusable(dialog);
    if (target) {
      registration.stopWaitingForContent?.();
      target.focus();
    }
  });
  observer.observe(dialog, { childList: true, subtree: true });
  registration.stopWaitingForContent = () => {
    observer.disconnect();
    registration.stopWaitingForContent = undefined;
  };
}

function isGroupedRadio(element: Element | null): element is HTMLInputElement {
  return (
    element instanceof HTMLInputElement &&
    element.type === 'radio' &&
    element.name !== ''
  );
}

/** Whether two controls are one Tab stop: a radio group is a single stop. */
function sameTabStop(a: Element | null, b: HTMLElement): boolean {
  return (
    a === b ||
    (isGroupedRadio(a) &&
      isGroupedRadio(b) &&
      a.name === b.name &&
      a.form === b.form)
  );
}

/**
 * The dialog's Tab stops in order. Only the checked radio of a group takes
 * Tab, so its unchecked siblings are dropped: counting the unchecked first
 * radio as the first stop let Shift+Tab from the checked one leave the dialog.
 */
export function tabStops(dialog: HTMLElement): HTMLElement[] {
  // A control under a `hidden` ancestor (an inactive tab's panel) is not
  // a Tab stop: aiming the wrap at it left focus where it was.
  const candidates = Array.from(
    dialog.querySelectorAll<HTMLElement>(TAB_STOPS)
  ).filter(
    (element) => !element.closest('[hidden]') && !hiddenInClosedDetails(element)
  );
  return candidates.filter(
    (element) =>
      !isGroupedRadio(element) ||
      element.checked ||
      !candidates.some(
        (other) =>
          isGroupedRadio(other) && other.checked && sameTabStop(element, other)
      )
  );
}

/** Focuses `target` when it is still a live control in `dialog`. */
function returnFocusInto(
  dialog: HTMLElement,
  target: HTMLElement | null
): boolean {
  if (!target?.isConnected || !dialog.contains(target)) {
    return false;
  }
  target.focus();
  return document.activeElement === target;
}

function activateModal(
  registration: ModalRegistration,
  returnFocus: HTMLElement | null = null
): void {
  const { dialog, autoFocus, initialFocusRef } = registration;
  registration.restoreBackground = inertBackground(dialog);

  // A modal opened from a control in here has closed: the keyboard goes back
  // to that control, not to this dialog's first one (Settings → Privacy →
  // Delete… → Escape landed on the top of Settings).
  const returned = returnFocusInto(dialog, returnFocus);
  if (!returned && autoFocus && !dialog.contains(document.activeElement)) {
    const first = firstFocusable(dialog);
    const target = initialFocusRef?.current ?? first;
    (target ?? dialog).focus();
    if (!target) {
      // A dialog whose body is code-split mounts empty for as long as its
      // chunk takes to arrive, so there is nothing to focus yet. Parking focus
      // on the container keeps the keyboard inside the modal meanwhile; this
      // hands it to the first real control the moment one exists, which is
      // where an eagerly rendered dialog would have put it. Without this the
      // dialog opens and the keyboard has nowhere to go.
      waitForContent(registration);
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      // A button that disables itself while its request runs (Create link,
      // Revoke, Resolve, Import) drops focus to <body>, where the dialog's
      // own Escape handler never hears the key, and the workspace is held
      // off by modalHoldsKeyboard: Escape did nothing until the user clicked
      // back in. Hand the key to the dialog so its own handler, with its own
      // busy guards, still decides.
      const target = event.target;
      if (target instanceof Node && !dialog.contains(target)) {
        event.preventDefault();
        event.stopPropagation();
        dialog.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true
          })
        );
      }
      return;
    }
    if (event.key !== 'Tab') {
      return;
    }
    const focusable = tabStops(dialog);
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    const current = document.activeElement;
    const outside = !dialog.contains(current);
    if (event.shiftKey && (sameTabStop(current, first) || outside)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (sameTabStop(current, last) || outside)) {
      event.preventDefault();
      first.focus();
    }
  };

  // Capture phase so the trap wins over the workspace's own key handling.
  document.addEventListener('keydown', onKeyDown, true);
  registration.removeKeyListener = () =>
    document.removeEventListener('keydown', onKeyDown, true);
}

function deactivateModal(registration: ModalRegistration): void {
  registration.stopWaitingForContent?.();
  registration.removeKeyListener?.();
  registration.removeKeyListener = undefined;
  registration.restoreBackground?.();
  registration.restoreBackground = undefined;
}

/**
 * Re-picks the visually top registration. `returnFocus` is the opener of a
 * modal that just closed, handed to the one below when it was opened from it.
 */
function refreshActiveModal(
  returnFocus: HTMLElement | null = null,
  fallback?: () => HTMLElement | null
): void {
  let next: ModalRegistration | null = null;
  for (const candidate of modalStack) {
    if (!candidate.dialog.isConnected) {
      continue;
    }
    if (
      !next ||
      next.dialog.compareDocumentPosition(candidate.dialog) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ) {
      next = candidate;
    }
  }
  if (next === activeModal) {
    // A lower registration can mount or unmount without changing which dialog
    // is on top. Refresh its inert snapshot so the new sibling cannot keep
    // receiving input behind the active modal.
    if (next) {
      deactivateModal(next);
      activateModal(next);
    }
    return;
  }

  const previous = activeModal;
  if (previous) {
    deactivateModal(previous);
  }
  activeModal = next;

  if (next) {
    activateModal(next, returnFocus);
  } else if (stackOpener?.isConnected) {
    stackOpener.focus();
  } else if (fallback) {
    // The opener is gone: leaving focus on the body loses the keyboard's
    // place, so hand it to the control that stands in for the opener.
    const target = fallback();
    if (target?.isConnected) target.focus();
  }
  if (modalStack.length === 0) {
    stackOpener = null;
  }
}

/**
 * Whether the dialog on top keeps the keyboard from the workspace behind it.
 *
 * `inert` stops pointer and focus reaching the background, but the workspace
 * keymap listens on the window, so a key pressed on a dialog button — or with
 * focus dropped on the body — still reached it: Ctrl+Z rewound the model
 * behind an open export or named-save dialog.
 */
export function modalHoldsKeyboard(): boolean {
  return activeModal !== null && !activeModal.workspaceKeys;
}

/**
 * Whether any modal dialog is open. A file dropped on the workspace behind
 * one used to import there while the dialog still waited on its own answer,
 * so the drop target refuses files until every modal has closed.
 */
export function modalIsOpen(): boolean {
  return modalStack.length > 0;
}

/**
 * Whether the dialog on top hands its keys to the workspace keymap.
 *
 * Such a dialog still inerts the workspace behind it like any modal, so a
 * keymap that stands down for an inert workspace (one held behind its
 * restoration screen) must not stand down for this one: the shortcut sheet
 * closes through the map, and Escape left it open.
 */
export function modalLendsWorkspaceKeys(): boolean {
  return activeModal?.workspaceKeys === true;
}

/**
 * Gives a modal dialog the focus behaviour its `aria-modal` promises: focus
 * starts inside, Tab cannot escape to the workspace behind it, and whatever was
 * focused before the dialog opened gets focus back on close.
 */
export function useModalFocus(
  ref: RefObject<HTMLElement | null>,
  {
    enabled = true,
    autoFocus = false,
    initialFocusRef,
    workspaceKeys = false,
    returnFocusFallback
  }: ModalFocusOptions = {}
): void {
  const registrationRef = useRef<ModalRegistration | null>(null);
  // Read when the dialog closes, not when it opens, and kept out of the
  // registration effect's dependencies so a new function each render does
  // not re-register the dialog.
  const fallbackRef = useRef(returnFocusFallback);
  useLayoutEffect(() => {
    fallbackRef.current = returnFocusFallback;
  });
  useLayoutEffect(() => {
    if (!enabled) {
      return;
    }
    const dialog = ref.current;
    if (!dialog) {
      return;
    }
    // Each modal keeps its own opener as well as the stack's: one opened
    // from inside another hands focus back to that control when it closes.
    // A dialog opened from a menu item returns to the menu's opener: the
    // item unmounts with the menu before the dialog closes.
    const focused = document.activeElement as HTMLElement | null;
    const opener = menuOpenerFor(focused) ?? focused;
    if (modalStack.length === 0) {
      stackOpener = opener;
    }
    const registration: ModalRegistration = {
      dialog,
      autoFocus,
      initialFocusRef,
      workspaceKeys
    };
    modalStack.push(registration);
    registrationRef.current = registration;
    refreshActiveModal();

    return () => {
      registrationRef.current = null;
      const index = modalStack.indexOf(registration);
      if (index !== -1) {
        modalStack.splice(index, 1);
      }
      refreshActiveModal(opener, () => fallbackRef.current?.() ?? null);
    };
  }, [autoFocus, enabled, initialFocusRef, ref, workspaceKeys]);

  // The ref can be handed a new element while the hook stays mounted: an
  // owner that renders the dialog in another branch (Settings over the start
  // screen, then over the workspace a restored project opens) replaces the
  // node, not the ref. Left on the detached one, the registration stopped
  // counting, so the background stayed live and the next modal to mount
  // inerted this one. Follow the ref to whatever element it holds now.
  useLayoutEffect(() => {
    const registration = registrationRef.current;
    const dialog = ref.current;
    if (!registration || !dialog || registration.dialog === dialog) {
      return;
    }
    if (registration === activeModal) {
      // Give the old node's background back before inerting the new one's.
      deactivateModal(registration);
      activeModal = null;
    }
    registration.dialog = dialog;
    refreshActiveModal();
  });
}
