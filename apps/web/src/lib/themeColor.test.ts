import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { THEME_COLORS } from './themeColor';

describe('the iPhone and iPad launch screen', () => {
  it('is drawn in the page’s own colours', () => {
    const set = JSON.parse(
      readFileSync(
        resolve(
          import.meta.dirname,
          '../../../ipad/Resources/Assets.xcassets/LaunchBackground.colorset/Contents.json'
        ),
        'utf8'
      )
    ) as {
      colors: {
        appearances?: { value: string }[];
        color: { components: Record<'red' | 'green' | 'blue', string> };
      }[];
    };
    const hex = (dark: boolean) => {
      const { components } = set.colors.find(
        (entry) => Boolean(entry.appearances) === dark
      )!.color;
      return `#${[components.red, components.green, components.blue]
        .map((part) => part.replace('0x', ''))
        .join('')
        .toLowerCase()}`;
    };
    expect(hex(false)).toBe(THEME_COLORS.light);
    expect(hex(true)).toBe(THEME_COLORS.dark);
  });
});
