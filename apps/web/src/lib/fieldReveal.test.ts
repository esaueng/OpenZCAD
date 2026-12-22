import { afterEach, describe, expect, it, vi } from 'vitest';
import { installFieldReveal, revealInside } from './fieldReveal';

describe('revealInside', () => {
  const box = (top: number, bottom: number) =>
    ({
      top,
      bottom,
      left: 0,
      right: 0,
      width: 0,
      height: bottom - top
    }) as DOMRect;
  function scroller(view: DOMRect, item: DOMRect, scrollTop = 100) {
    const outer = document.createElement('div');
    const inner = document.createElement('input');
    outer.append(inner);
    outer.scrollTop = scrollTop;
    vi.spyOn(outer, 'getBoundingClientRect').mockReturnValue(view);
    vi.spyOn(inner, 'getBoundingClientRect').mockReturnValue(item);
    revealInside(outer, inner);
    return outer.scrollTop;
  }

  it('scrolls only as far as the element needs', () => {
    expect(scroller(box(0, 200), box(50, 80))).toBe(100);
    expect(scroller(box(0, 200), box(190, 230))).toBe(142);
    expect(scroller(box(0, 200), box(-30, 0))).toBe(58);
    // Taller than the view: its top stays in view.
    expect(scroller(box(0, 100), box(150, 400))).toBe(238);
  });
});

describe('installFieldReveal', () => {
  let notify: () => void = () => undefined;
  let watched: Element[] = [];
  class FakeResizeObserver {
    constructor(callback: () => void) {
      notify = callback;
    }
    observe(element: Element) {
      watched.push(element);
    }
    disconnect() {
      watched = [];
    }
  }
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
    watched = [];
  });

  /** A panel 300 px tall with a field 260 px down it, in a plain wrapper. */
  function panel() {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    let height = 300;
    const scroller = document.createElement('div');
    scroller.style.overflowY = 'auto';
    const row = document.createElement('div');
    const field = document.createElement('input');
    row.append(field);
    scroller.append(row);
    document.body.append(scroller);
    Object.defineProperty(scroller, 'clientHeight', { get: () => height });
    const at = (top: number, bottom: number) =>
      ({ top, bottom, height: bottom - top }) as DOMRect;
    scroller.getBoundingClientRect = () => at(0, height);
    field.getBoundingClientRect = () =>
      at(260 - scroller.scrollTop, 286 - scroller.scrollTop);
    return {
      scroller,
      field,
      resize(next: number) {
        height = next;
        notify();
      }
    };
  }

  it('brings the focused field back when its panel gets shorter', () => {
    const { scroller, field, resize } = panel();
    const uninstall = installFieldReveal();
    field.focus();
    expect(watched).toEqual([scroller]);
    resize(150);
    // Its foot, 286, and the margin under it are at the panel's end.
    expect(scroller.scrollTop).toBe(148);
    uninstall();
  });

  it('leaves a panel that grew, or one with no field in use, alone', () => {
    const { scroller, field, resize } = panel();
    const uninstall = installFieldReveal();
    field.focus();
    resize(320);
    expect(scroller.scrollTop).toBe(0);
    field.blur();
    expect(watched).toEqual([]);
    uninstall();
    field.focus();
    expect(watched).toEqual([]);
  });

  it('watches nothing for a control that raises no keyboard', () => {
    const { scroller } = panel();
    const button = document.createElement('button');
    scroller.append(button);
    const uninstall = installFieldReveal();
    button.focus();
    expect(watched).toEqual([]);
    uninstall();
  });
});
