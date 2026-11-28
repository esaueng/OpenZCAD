import { describe, expect, it } from 'vitest';
import type { BodyId } from '@openzcad/shared';
import { exportScope } from './exportScope';
import {
  exactExportControls,
  exactExportScope,
  exactRowExportBodies,
  meshReferenceOmissionMessage,
  meshReferenceOnlyMessage
} from './exactExportScope';

const id = (value: string) => value as BodyId;
const names: Record<string, string> = {
  a: 'Plate',
  b: 'Rib',
  m: 'Scan',
  n: 'Scan 2'
};
const name = (bodyId: BodyId) => names[bodyId] ?? bodyId;
const meshes = new Set(['m', 'n']);
const isMesh = (bodyId: BodyId) => meshes.has(bodyId);

function scopeOf(
  ids: string[],
  selected: string | null = null,
  hidden: string[] = []
) {
  return exportScope(
    ids.map((bodyId) => ({
      bodyId,
      exportable: true,
      hidden: hidden.includes(bodyId),
      withheld: false
    })),
    selected
  );
}

describe('exact export scope (#2097, #2102)', () => {
  it('leaves mesh references out of a mixed scope and names them', () => {
    const exact = exactExportScope(scopeOf(['a', 'm', 'b']), isMesh, name);
    expect(exact.bodyIds).toEqual(['a', 'b']);
    expect(exact.meshReferenceIds).toEqual(['m']);
    expect(exact.meshReferenceNames).toEqual(['Scan']);
    expect(exact.unavailableReason).toBeNull();
    expect(exact.note).toBe(meshReferenceOmissionMessage(['Scan']));
    expect(exact.scopeLabel).toBe(
      'exact bodies (2, 1 mesh reference left out)'
    );
  });

  it('counts hidden bodies and several references in the label', () => {
    const exact = exactExportScope(
      scopeOf(['a', 'b', 'm', 'n'], null, ['b']),
      isMesh,
      name
    );
    expect(exact.scopeLabel).toBe(
      'visible exact bodies (1, 1 hidden, 2 mesh references left out)'
    );
    expect(exact.note).toBe(
      '2 mesh references (“Scan”, “Scan 2”) are left out of STEP and IGES: they have no exact solid. Export them as STL from Export mesh… instead.'
    );
  });

  it('is unavailable, with the reason, when every body is a mesh reference', () => {
    const exact = exactExportScope(scopeOf(['m', 'n']), isMesh, name);
    expect(exact.bodyIds).toEqual([]);
    expect(exact.note).toBeNull();
    expect(exact.scopeLabel).toBeNull();
    expect(exact.unavailableReason).toBe(
      meshReferenceOnlyMessage(['Scan', 'Scan 2'])
    );
    expect(
      exactExportScope(scopeOf(['a', 'm'], 'm'), isMesh, name).unavailableReason
    ).toBe(
      'STEP and IGES need an exact solid, and “Scan” is a mesh reference. Export it as STL from Export mesh… instead.'
    );
  });

  it('changes nothing without mesh references, or for an exact selection', () => {
    for (const scope of [
      scopeOf(['a', 'b']),
      scopeOf(['a', 'm'], 'a'),
      scopeOf([])
    ])
      expect(exactExportScope(scope, isMesh, name)).toEqual({
        bodyIds: scope.bodyIds,
        meshReferenceIds: [],
        meshReferenceNames: [],
        note: null,
        unavailableReason: null,
        scopeLabel: null
      });
  });

  it('waits, saying so, while a row still has to say what a body is', () => {
    const exact = exactExportScope(
      scopeOf(['a', 'm', 'b']),
      (bodyId) => (bodyId === 'm' ? { buildingRow: 'Wide' } : false),
      name
    );
    expect(exact.unavailableReason).toBe(
      'Building configuration “Wide” — try again in a moment.'
    );
    expect(exact.note).toBeNull();
    expect(exact.scopeLabel).toBeNull();
    expect(exactExportControls(exact)?.unavailableReason).toBe(
      exact.unavailableReason
    );
  });

  it('refuses, naming the row and its error, when a row it reads failed to build', () => {
    const exact = exactExportScope(
      scopeOf(['a', 'm', 'b']),
      (bodyId) =>
        bodyId === 'a'
          ? { buildingRow: 'Tall' }
          : bodyId === 'm'
            ? { failedRow: 'Wide', error: 'Sketch “Profile” did not solve.' }
            : false,
      name
    );
    // A failure outlasts a build still running, so it is said first.
    expect(exact.unavailableReason).toBe(
      'STEP and IGES need configuration “Wide”, which could not be built: Sketch “Profile” did not solve.'
    );
    expect(exact.note).toBeNull();
    expect(exactExportControls(exact)?.unavailableReason).toBe(
      exact.unavailableReason
    );
  });

  it('hands the controls only what they say', () => {
    expect(exactExportControls(null)).toBeNull();
    expect(
      exactExportControls(exactExportScope(scopeOf(['a']), isMesh, name))
    ).toBeNull();
    expect(
      exactExportControls(exactExportScope(scopeOf(['a', 'm']), isMesh, name))
    ).toEqual({
      unavailableReason: null,
      note: meshReferenceOmissionMessage(['Scan']),
      scopeLabel: 'exact bodies (1, 1 mesh reference left out)'
    });
  });

  it("splits a row's kernel-listed bodies the same way", () => {
    expect(
      exactRowExportBodies([
        { bodyId: id('a'), name: 'Plate' },
        { bodyId: id('m'), name: 'Scan', meshReference: true }
      ])
    ).toEqual({ bodyIds: ['a'], omittedMeshReferences: ['Scan'] });
    expect(exactRowExportBodies([])).toEqual({
      bodyIds: [],
      omittedMeshReferences: []
    });
    expect(() =>
      exactRowExportBodies([
        { bodyId: id('m'), name: 'Scan', meshReference: true }
      ])
    ).toThrow(meshReferenceOnlyMessage(['Scan']));
  });
});
