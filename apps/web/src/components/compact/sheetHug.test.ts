import { afterEach, describe, expect, it } from 'vitest';
import { sheetContentHeight } from './sheetHug';

const rect = (top: number, height: number) =>
  ({ top, height, bottom: top + height }) as DOMRect;

/** A sheet as laid out: a 52px head, a scrolling body, perhaps a keypad. */
function sheet({
  children,
  scrollTop = 0,
  maxHeight = '',
  foot = 0
}: {
  children: [top: number, height: number][];
  scrollTop?: number;
  maxHeight?: string;
  foot?: number;
}) {
  const root = document.createElement('section');
  const body = document.createElement('div');
  body.style.paddingBottom = '12px';
  body.style.maxHeight = maxHeight;
  Object.defineProperty(body, 'offsetTop', { value: 52 });
  body.getBoundingClientRect = () => rect(300, 200);
  body.scrollTop = scrollTop;
  for (const [top, height] of children) {
    const child = document.createElement('div');
    child.getBoundingClientRect = () => rect(top - scrollTop, height);
    body.append(child);
  }
  root.append(body);
  if (foot) {
    const pad = document.createElement('div');
    pad.className = 'compact-sheet-foot';
    Object.defineProperty(pad, 'offsetHeight', { value: foot });
    root.append(pad);
  }
  document.body.append(root);
  return sheetContentHeight(root, body);
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('sheetContentHeight', () => {
  it('is the head, the content and the padding under it', () => {
    expect(sheet({ children: [[300, 80]] })).toBe(52 + 80 + 12);
  });

  it('reads short content as short though the body stands taller', () => {
    // Exploded view's two controls in a 200px body.
    expect(
      sheet({
        children: [
          [300, 44],
          [350, 20]
        ]
      })
    ).toBe(52 + 70 + 12);
  });

  it('is the same wherever the body is scrolled to', () => {
    const children: [number, number][] = [[300, 900]];
    expect(sheet({ children, scrollTop: 400 })).toBe(sheet({ children }));
  });

  it('leaves out what is not drawn', () => {
    expect(
      sheet({
        children: [
          [300, 80],
          [900, 0]
        ]
      })
    ).toBe(52 + 80 + 12);
  });

  it('adds a keypad docked at the foot, over a body held short for it', () => {
    expect(
      sheet({ children: [[300, 900]], maxHeight: '148px', foot: 290 })
    ).toBe(52 + 148 + 290);
  });
});
