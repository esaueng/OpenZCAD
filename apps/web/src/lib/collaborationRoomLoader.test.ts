import { describe, expect, it } from 'vitest';
import { listedRoomChunkUrl } from './collaborationRoomLoader';

/** A page whose index.html lists these on-demand chunks. */
function page(list: string | null): Document {
  const doc = document.implementation.createHTMLDocument('OpenZCAD');
  if (list !== null) {
    const script = doc.createElement('script');
    script.type = 'application/json';
    script.id = 'oz-lazy-chunks';
    script.textContent = list;
    doc.head.append(script);
  }
  return doc;
}

describe('the room chunk named from the build’s list (#2861)', () => {
  it('finds the room chunk among the listed files, under the app’s base', () => {
    const doc = page(
      JSON.stringify([
        'assets/AboutDialog-BV6HecFk.js',
        'assets/collaborationRoomExtra-Zz9.js',
        'assets/collaborationRoom-DH5kRpYW.js'
      ])
    );
    expect(listedRoomChunkUrl(doc, '/')?.pathname).toBe(
      '/assets/collaborationRoom-DH5kRpYW.js'
    );
    expect(listedRoomChunkUrl(doc, '/app/')?.pathname).toBe(
      '/app/assets/collaborationRoom-DH5kRpYW.js'
    );
  });

  it('names nothing without a list, without the chunk, or with a broken list', () => {
    expect(listedRoomChunkUrl(page(null), '/')).toBeNull();
    expect(
      listedRoomChunkUrl(page(JSON.stringify(['assets/a-1.js'])), '/')
    ).toBeNull();
    expect(listedRoomChunkUrl(page('{not json'), '/')).toBeNull();
  });
});
