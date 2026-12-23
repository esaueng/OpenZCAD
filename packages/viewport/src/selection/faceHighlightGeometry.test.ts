import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createFaceHighlightGeometry } from './faceHighlightGeometry';

describe('createFaceHighlightGeometry', () => {
  it('slices one face while sharing the body position and normal buffers', () => {
    const source = new THREE.BufferGeometry();
    const position = new THREE.Float32BufferAttribute(
      [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0],
      3
    );
    const normal = new THREE.Float32BufferAttribute(
      [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
      3
    );
    source.setAttribute('position', position);
    source.setAttribute('normal', normal);
    source.setIndex([0, 1, 2, 2, 1, 3]);
    const object = new THREE.Mesh(source, new THREE.MeshPhongMaterial());

    const highlight = createFaceHighlightGeometry(object, {
      triangleStart: 1,
      triangleCount: 1
    });

    expect(highlight?.getAttribute('position')).toBe(position);
    expect(highlight?.getAttribute('normal')).toBe(normal);
    expect(Array.from(highlight?.getIndex()?.array ?? [])).toEqual([2, 1, 3]);
  });

  it('fails closed when the source has no published normal buffer', () => {
    const source = new THREE.BufferGeometry();
    source.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)
    );
    source.setIndex([0, 1, 2]);

    expect(
      createFaceHighlightGeometry(
        new THREE.Mesh(source, new THREE.MeshPhongMaterial()),
        { triangleStart: 0, triangleCount: 1 }
      )
    ).toBeNull();
  });
});

describe('createFaceHighlightGeometry over a wall held in pieces', () => {
  function bodyWithTriangles(count: number) {
    const source = new THREE.BufferGeometry();
    const position = new THREE.Float32BufferAttribute(
      new Array((count + 2) * 3).fill(0),
      3
    );
    source.setAttribute('position', position);
    source.setAttribute('normal', position.clone());
    source.setIndex(
      Array.from({ length: count }, (_, at) => [at, at + 1, at + 2]).flat()
    );
    return new THREE.Mesh(source, new THREE.MeshPhongMaterial());
  }

  it('joins every piece into one slice', () => {
    const highlight = createFaceHighlightGeometry(bodyWithTriangles(4), [
      { triangleStart: 0, triangleCount: 1 },
      { triangleStart: 2, triangleCount: 2 }
    ]);

    expect(Array.from(highlight?.getIndex()?.array ?? [])).toEqual([
      0, 1, 2, 2, 3, 4, 3, 4, 5
    ]);
  });

  it('fails closed when one piece lies outside the installed buffers', () => {
    expect(
      createFaceHighlightGeometry(bodyWithTriangles(2), [
        { triangleStart: 0, triangleCount: 1 },
        { triangleStart: 1, triangleCount: 2 }
      ])
    ).toBeNull();
  });
  it('skips a piece the tessellation left without triangles', () => {
    const highlight = createFaceHighlightGeometry(bodyWithTriangles(2), [
      { triangleStart: 1, triangleCount: 0 },
      { triangleStart: 1, triangleCount: 1 }
    ]);

    expect(Array.from(highlight?.getIndex()?.array ?? [])).toEqual([1, 2, 3]);
    expect(
      createFaceHighlightGeometry(bodyWithTriangles(2), [
        { triangleStart: 1, triangleCount: 0 }
      ])
    ).toBeNull();
  });
});
