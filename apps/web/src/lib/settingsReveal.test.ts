import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearFoundSetting,
  focusFoundSetting,
  revealSetting
} from './settingsReveal';

const PAGE = `
  <div class="setting-row"><strong class="setting-title">Grid</strong>
    <div class="setting-control"><input id="grid" /></div></div>
  <details class="settings-more" data-fold="Fine tuning">
    <div class="setting-row"><strong class="setting-title">Dead zone</strong>
      <div class="setting-control"><input id="zone" /></div></div>
  </details>
  <div data-keymap-command="view-fit"><dt><strong>Fit view</strong></dt></div>`;

describe('revealing a found setting', () => {
  let content: HTMLElement;
  const scrolled = vi.fn();
  beforeEach(() => {
    document.body.innerHTML = `<div id="content">${PAGE}</div>`;
    content = document.getElementById('content')!;
    scrolled.mockClear();
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(
      function (this: HTMLElement) {
        scrolled(this);
      }
    );
  });

  it('opens the group around the row, marks it, and puts focus on its control', () => {
    const row = revealSetting(content, { title: 'Dead zone' });
    expect(content.querySelector('details')!.open).toBe(true);
    expect(row).toHaveAttribute('data-found');
    expect(scrolled).toHaveBeenCalledWith(row);
    focusFoundSetting(content);
    expect(document.getElementById('zone')).toHaveFocus();

    // One mark at a time.
    revealSetting(content, { title: 'Fit view' });
    expect(row).not.toHaveAttribute('data-found');
    clearFoundSetting(content);
    expect(content.querySelector('[data-found]')).toBeNull();
  });

  it('falls back to a row that says the words, never one shut away', () => {
    expect(revealSetting(content, { words: 'grid' })?.textContent).toContain(
      'Grid'
    );
    content.scrollTop = 40;
    expect(revealSetting(content, { words: 'dead' })).toBeNull();
    expect(content.querySelector('details')!.open).toBe(false);
    // Nothing to show: the page starts at its top.
    expect(content.scrollTop).toBe(0);
  });
});
