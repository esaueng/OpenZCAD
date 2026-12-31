import { afterEach, describe, expect, it } from 'vitest';
import { fitRail, railNameParts } from './useRailMore';

describe('railNameParts', () => {
  it('takes the key and the state out of a rail button’s name', () => {
    expect(railNameParts('Toggle grid (G)')).toEqual({
      label: 'Toggle grid',
      shortcut: 'G',
      now: null
    });
    expect(
      railNameParts('Orthographic projection (P) — now: Perspective')
    ).toEqual({
      label: 'Orthographic projection',
      shortcut: 'P',
      now: 'Perspective'
    });
    expect(railNameParts('Revisions')).toEqual({
      label: 'Revisions',
      shortcut: null,
      now: null
    });
  });
});

describe('fitRail', () => {
  afterEach(() => document.body.replaceChildren());

  /** Undo, then a to e in two groups, then "…". One button is 10 tall. */
  function rail(on: string[] = []) {
    const tool = (id: string) =>
      `<button data-rail-tool="${id}" aria-label="${id}" aria-pressed="${on.includes(id)}"></button>`;
    document.body.innerHTML = `<div id="rail">
      <button aria-label="Undo"></button>
      <span class="rail-divider"></span>
      ${['a', 'b', 'c'].map(tool).join('')}
      <span class="rail-divider"></span>
      ${['d', 'e'].map(tool).join('')}
      <button id="more" hidden></button>
      <div data-rail-flyout>${tool('inside')}</div>
    </div>`;
    const element = document.querySelector('#rail')!;
    for (const button of element.querySelectorAll('button')) {
      Object.defineProperty(button, 'offsetHeight', { value: 10 });
    }
    const more = document.querySelector<HTMLButtonElement>('#more')!;
    const drawn = () =>
      [
        ...element.querySelectorAll<HTMLElement>(
          ':scope > button:not([data-rail-overflow])'
        )
      ].filter((button) => !button.hidden);
    const fit = (places: number, held: string | null = null, opening = false) =>
      fitRail(element, more, {
        order: ['e', 'd', 'c', 'b', 'a'],
        held,
        opening,
        overBy: () => (drawn().length - places) * 10
      }).map((row) => row.tool);
    return {
      element,
      more,
      fit,
      drawn: () =>
        drawn().map((button) => button.getAttribute('aria-label') ?? '…')
    };
  }

  it('leaves a rail that fits alone, with no "…" on it', () => {
    const { fit, drawn, more } = rail();
    expect(fit(6)).toEqual([]);
    expect(more.hidden).toBe(true);
    expect(drawn()).toEqual(['Undo', 'a', 'b', 'c', 'd', 'e']);
  });

  it('puts the least used away first and names them in the rail’s order', () => {
    const { fit, drawn, more } = rail();
    expect(fit(4)).toEqual(['c', 'd', 'e']);
    expect(more.hidden).toBe(false);
    expect(drawn()).toEqual(['Undo', 'a', 'b', '…']);
  });

  it('keeps what is on over what is off, and the tool just switched on longest', () => {
    const { fit, drawn } = rail(['e']);
    fit(4);
    expect(drawn()).toEqual(['Undo', 'a', 'e', '…']);
    fit(3, 'd', true);
    expect(drawn()).toEqual(['Undo', 'd', '…']);
  });

  it('keeps the tool used last under the finger, though not for one still on', () => {
    const { fit, drawn } = rail(['e']);
    fit(4, 'd');
    expect(drawn()).toEqual(['Undo', 'd', 'e', '…']);
    fit(3, 'd');
    expect(drawn()).toEqual(['Undo', 'e', '…']);
  });

  it('keeps no place for a view setting, on or just used', () => {
    const { fit, drawn, element } = rail(['c', 'e']);
    element
      .querySelector('[data-rail-tool="e"]')!
      .setAttribute('data-rail-tool', 'grid');
    // Its place in the order is its own; being on or pressed adds nothing.
    const places = () =>
      fitRail(element, document.querySelector('#more')!, {
        order: ['grid', 'd', 'c', 'b', 'a'],
        held: 'grid',
        overBy: () => (drawn().length - 3) * 10
      }).map((row) => row.tool);
    fit(6);
    expect(places()).toEqual(['a', 'b', 'd', 'grid']);
    expect(drawn()).toEqual(['Undo', 'c', '…']);
  });

  it('gives an open flyout’s button the last place, and "…" when it closes', () => {
    const { fit, drawn, element } = rail();
    const button = element.querySelector('[data-rail-tool="b"]')!;
    const cell = document.createElement('span');
    cell.className = 'rail-views-anchor';
    button.replaceWith(cell);
    cell.append(button);
    // Undo and one more: `drawn` counts the rail's own buttons, not b.
    fit(1, 'b', true);
    expect(cell).not.toHaveAttribute('data-rail-overflow');
    expect(drawn()).toEqual(['Undo']);
    button.setAttribute('aria-expanded', 'true');
    fit(1, 'b');
    expect(cell).not.toHaveAttribute('data-rail-overflow');
    expect(drawn()).toEqual(['Undo']);
    button.setAttribute('aria-expanded', 'false');
    fit(1, 'b');
    expect(cell).toHaveAttribute('data-rail-overflow');
    expect(drawn()).toEqual(['Undo', '…']);
  });

  it('never puts away a button it was not given: Undo stays', () => {
    const { fit, drawn } = rail(['a']);
    fit(0);
    expect(drawn()).toEqual(['Undo', '…']);
  });

  it('draws no line with nothing beyond it', () => {
    const { fit, element } = rail();
    const lines = () =>
      [...element.querySelectorAll('.rail-divider')].map((line) =>
        line.hasAttribute('data-rail-overflow')
      );
    // happy-dom draws no stylesheet: what is marked is hidden here.
    for (const button of element.querySelectorAll('button')) {
      button.checkVisibility = () =>
        !button.hidden && !button.hasAttribute('data-rail-overflow');
    }
    fit(2);
    expect(lines()).toEqual([false, true]);
    fit(6);
    expect(lines()).toEqual([false, false]);
  });
});
