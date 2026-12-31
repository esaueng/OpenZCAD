import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RichText } from './RichText';

describe('RichText', () => {
  it('numbers a loose list 1, 2, 3 rather than 1, 1, 1', () => {
    const { container } = render(
      <RichText text={'1. Sketch\n\n2. Draw\n\n3. Cut'} />
    );
    const lists = container.querySelectorAll('ol');
    expect(lists).toHaveLength(1);
    expect(lists[0]!.querySelectorAll('li')).toHaveLength(3);
  });

  it('starts a list split by prose at its source number', () => {
    const { container } = render(
      <RichText text={'1. Sketch\n\nThen:\n\n2. Draw\n3. Cut'} />
    );
    const lists = container.querySelectorAll('ol');
    expect(lists).toHaveLength(2);
    expect(lists[0]!.hasAttribute('start')).toBe(false);
    expect(lists[1]!.getAttribute('start')).toBe('2');
  });

  it('renders snake_case names without italics', () => {
    const { container } = render(
      <RichText text="Set plate_length to 2*3*4 and keep _this_ in italics." />
    );
    expect(
      Array.from(container.querySelectorAll('em')).map((em) => em.textContent)
    ).toEqual(['this']);
    expect(container.textContent).toContain('plate_length to 2*3*4');
  });

  it('renders a table with header cells, in a box that scrolls and takes focus', () => {
    const { container } = render(
      <RichText
        text={
          '| Part | Width |\n|---|---:|\n| **Plate** | `80` |\n| Boss |\n| <img src=x> | <b>12</b> |'
        }
      />
    );
    const table = container.querySelector('.assistant-table > table')!;
    expect(table.parentElement!.tabIndex).toBe(0);
    expect(
      Array.from(table.querySelectorAll('thead th')).map((cell) => [
        cell.getAttribute('scope'),
        cell.textContent,
        (cell as HTMLElement).style.textAlign
      ])
    ).toEqual([
      ['col', 'Part', ''],
      ['col', 'Width', 'right']
    ]);
    const rows = Array.from(table.querySelectorAll('tbody tr'));
    expect(rows).toHaveLength(3);
    expect(rows[0]!.innerHTML).toBe(
      '<td><strong>Plate</strong></td><td style="text-align: right;"><code>80</code></td>'
    );
    // Values keep to their line; a cell of prose is marked to wrap.
    expect(table.querySelector('[data-prose]')).toBeNull();
    // The columns a short row leaves out are one empty cell.
    expect(rows[1]!.children).toHaveLength(2);
    // Markup in a reply is text, in a cell as anywhere.
    expect(table.querySelector('img, b')).toBeNull();
    expect(rows[2]!.textContent).toBe('<img src=x><b>12</b>');
  });

  it('marks a cell of prose, which wraps where a value does not', () => {
    const { container } = render(
      <RichText
        text={
          '| Part | Note |\n|---|---|\n| Plate | Stands on **the back edge** of it |'
        }
      />
    );
    expect(
      Array.from(container.querySelectorAll('[data-prose]')).map(
        (cell) => cell.textContent
      )
    ).toEqual(['Stands on the back edge of it']);
  });
});
