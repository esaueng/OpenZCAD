import { describe, expect, it } from 'vitest';
import type { FeatureId, SketchId } from '@openzcad/shared';
import {
  MAX_SAVED_VIEWS,
  SAVED_VIEWS_STORAGE_KEY,
  deleteSavedView,
  forgetSavedViews,
  loadSavedViews,
  renameSavedView,
  SAVED_VIEW_NAME_MAX,
  saveView,
  savedViewInUnits,
  stampSavedViewUnits
} from './savedViews';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    data
  };
}

const pose = (x: number) => ({
  camera: {
    position: [x, 2, 3] as [number, number, number],
    target: [0, 0, 0] as [number, number, number],
    orthographicZoom: 1.5
  },
  projection: 'orthographic' as const,
  displayMode: 'wireframe' as const
});

describe('saved views (ZC-115)', () => {
  it('renames a view, keeping the name on a blank one and capping its length', () => {
    const storage = memoryStorage();
    saveView('p1', pose(1), { storage, now: 10, id: 'a' });
    expect(renameSavedView('p1', 'a', '  Bolt side ', storage)?.[0]?.name).toBe(
      'Bolt side'
    );
    expect(renameSavedView('p1', 'a', '   ', storage)?.[0]?.name).toBe(
      'Bolt side'
    );
    expect(
      renameSavedView('p1', 'a', 'x'.repeat(80), storage)?.[0]?.name
    ).toHaveLength(SAVED_VIEW_NAME_MAX);
    expect(loadSavedViews('p1', storage)[0]?.name).toHaveLength(
      SAVED_VIEW_NAME_MAX
    );
  });

  it('saves numbered views per project and reads them back exactly', () => {
    const storage = memoryStorage();
    const first = saveView('p1', pose(1), { storage, now: 10, id: 'a' });
    const second = saveView(
      'p1',
      { ...pose(2), sectionView: { plane: 'XY', offset: 4 } },
      { storage, now: 20, id: 'b' }
    );
    expect(first.ok && first.view.name).toBe('View 1');
    expect(second.ok && second.view.name).toBe('View 2');
    expect(loadSavedViews('p1', storage)).toEqual([
      { ...pose(1), id: 'a', name: 'View 1', savedAt: 10 },
      {
        ...pose(2),
        sectionView: { plane: 'XY', offset: 4 },
        id: 'b',
        name: 'View 2',
        savedAt: 20
      }
    ]);
    // Another project's views are separate.
    expect(loadSavedViews('p2', storage)).toEqual([]);
  });

  it('reuses the lowest free number after a delete', () => {
    const storage = memoryStorage();
    saveView('p1', pose(1), { storage, id: 'a' });
    saveView('p1', pose(2), { storage, id: 'b' });
    expect(deleteSavedView('p1', 'a', storage)?.map((v) => v.name)).toEqual([
      'View 2'
    ]);
    const again = saveView('p1', pose(3), { storage, id: 'c' });
    expect(again.ok && again.view.name).toBe('View 1');
  });

  it(`refuses a view past ${MAX_SAVED_VIEWS} and leaves the stored set alone`, () => {
    const storage = memoryStorage();
    for (let i = 0; i < MAX_SAVED_VIEWS; i += 1)
      expect(saveView('p1', pose(i), { storage }).ok).toBe(true);
    const before = storage.data.get(SAVED_VIEWS_STORAGE_KEY);
    const refused = saveView('p1', pose(99), { storage });
    expect(refused).toEqual({
      ok: false,
      reason: 'Limit is 8 saved views. Delete one to save another.'
    });
    expect(storage.data.get(SAVED_VIEWS_STORAGE_KEY)).toBe(before);
  });

  it('ignores corrupt storage and drops malformed entries', () => {
    const storage = memoryStorage();
    storage.setItem(SAVED_VIEWS_STORAGE_KEY, '{not json');
    expect(loadSavedViews('p1', storage)).toEqual([]);
    storage.setItem(
      SAVED_VIEWS_STORAGE_KEY,
      JSON.stringify({
        p1: [{ id: 'x' }, { ...pose(1), id: 'a', name: 'View 1', savedAt: 1 }]
      })
    );
    expect(loadSavedViews('p1', storage).map((v) => v.id)).toEqual(['a']);
    // Vectors and zoom that would give the camera NaN transforms are dropped.
    const valid = { ...pose(1), name: 'View 1', savedAt: 1 };
    storage.setItem(
      SAVED_VIEWS_STORAGE_KEY,
      JSON.stringify({
        p1: [
          {
            ...valid,
            id: 'short',
            camera: { ...valid.camera, position: [1, 2] }
          },
          {
            ...valid,
            id: 'text',
            camera: { ...valid.camera, target: ['0', 0, 0] }
          },
          {
            ...valid,
            id: 'zero',
            camera: { ...valid.camera, orthographicZoom: 0 }
          },
          {
            ...valid,
            id: 'inf',
            camera: { ...valid.camera, orthographicZoom: null }
          },
          { ...valid, id: 'ok' }
        ]
      })
    );
    expect(loadSavedViews('p1', storage).map((v) => v.id)).toEqual(['ok']);
    expect(saveView('p1', pose(1), { storage: null })).toMatchObject({
      ok: false
    });
  });
});

describe('saved view upkeep', () => {
  it('keeps a captured FOV, accepts legacy views, and rejects invalid angles', () => {
    const storage = memoryStorage();
    const valid = { ...pose(1), name: 'View 1', savedAt: 1 };
    storage.setItem(
      SAVED_VIEWS_STORAGE_KEY,
      JSON.stringify({
        p1: [
          { ...valid, id: 'captured', fieldOfView: 45 },
          { ...valid, id: 'legacy' },
          ...[-1, 0, 180, null, '45'].map((fieldOfView, index) => ({
            ...valid,
            id: `invalid-${index}`,
            fieldOfView
          }))
        ]
      })
    );
    expect(loadSavedViews('p1', storage).map((view) => view.id)).toEqual([
      'captured',
      'legacy'
    ]);
    expect(loadSavedViews('p1', storage)[0]).toHaveProperty('fieldOfView', 45);
  });

  it('rejects an out-of-range angle stored inside the camera pose', () => {
    const storage = memoryStorage();
    const valid = { ...pose(1), name: 'View 1', savedAt: 1, fieldOfView: 45 };
    storage.setItem(
      SAVED_VIEWS_STORAGE_KEY,
      JSON.stringify({
        p1: [
          { ...valid, id: 'ok', camera: { ...valid.camera, fieldOfView: 45 } },
          ...[179, 5, Number.NaN, '45'].map((fieldOfView, index) => ({
            ...valid,
            id: `invalid-${index}`,
            camera: { ...valid.camera, fieldOfView }
          }))
        ]
      })
    );
    expect(loadSavedViews('p1', storage).map((view) => view.id)).toEqual([
      'ok'
    ]);
  });

  it('keeps a view saved upside down and drops one with a malformed up', () => {
    const storage = memoryStorage();
    const valid = { ...pose(1), name: 'View 1', savedAt: 1 };
    storage.setItem(
      SAVED_VIEWS_STORAGE_KEY,
      JSON.stringify({
        p1: [
          {
            ...valid,
            id: 'upside-down',
            camera: { ...valid.camera, up: [0, 0, -1] }
          },
          { ...valid, id: 'legacy' },
          ...[[0, 0, 0], [0, 1], [0, null, 1], 'down'].map((up, index) => ({
            ...valid,
            id: `invalid-${index}`,
            camera: { ...valid.camera, up }
          }))
        ]
      })
    );
    const views = loadSavedViews('p1', storage);
    expect(views.map((view) => view.id)).toEqual(['upside-down', 'legacy']);
    expect(views[0]?.camera.up).toEqual([0, 0, -1]);
  });

  it('drops entries with an unknown display mode or a malformed section', () => {
    const storage = memoryStorage();
    const valid = { ...pose(1), name: 'View 1', savedAt: 1 };
    storage.setItem(
      SAVED_VIEWS_STORAGE_KEY,
      JSON.stringify({
        p1: [
          { ...valid, id: 'mode', displayMode: 'xray' },
          { ...valid, id: 'plane', sectionView: { plane: 'xy', offset: 1 } },
          {
            ...valid,
            id: 'offset',
            sectionView: { plane: 'XY', offset: null }
          },
          {
            ...valid,
            id: 'flipped',
            sectionView: { plane: 'YZ', offset: -2.5, flipped: true }
          },
          {
            ...valid,
            id: 'invalid-flip',
            sectionView: { plane: 'YZ', offset: -2.5, flipped: 'yes' }
          },
          { ...valid, id: 'cut', sectionView: { plane: 'YZ', offset: -2.5 } },
          { ...valid, id: 'plain' }
        ]
      })
    );
    expect(loadSavedViews('p1', storage).map((v) => v.id)).toEqual([
      'flipped',
      'cut',
      'plain'
    ]);
  });

  it('round-trips a cut on a face with its source and basis', () => {
    const storage = memoryStorage();
    const sectionView = {
      plane: 'XY' as const,
      offset: -0.5,
      flipped: true,
      source: {
        kind: 'reference' as const,
        ref: {
          type: 'datum' as const,
          datumFeatureId: 'feat_datum' as FeatureId
        },
        label: 'Datum plane 1'
      },
      basis: {
        origin: [0, 5, 5] as [number, number, number],
        normal: [0, -0.6, 0.8] as [number, number, number]
      }
    };
    saveView('p1', { ...pose(1), sectionView }, { storage, id: 'face' });
    const reloaded = JSON.parse(
      JSON.stringify(loadSavedViews('p1', storage))
    ) as unknown;
    expect(reloaded).toEqual([expect.objectContaining({ sectionView })]);
    expect(loadSavedViews('p1', storage)[0]?.sectionView).toEqual(sectionView);
  });

  it('drops a view whose face cut is malformed and keeps older cuts', () => {
    const storage = memoryStorage();
    const valid = { ...pose(1), name: 'View 1', savedAt: 1 };
    const basis = { origin: [0, 5, 5], normal: [0, 0, 1] };
    const source = {
      kind: 'sketch',
      sketchId: 'sketch_1',
      label: 'Sketch 1'
    };
    storage.setItem(
      SAVED_VIEWS_STORAGE_KEY,
      JSON.stringify({
        p1: [
          {
            ...valid,
            id: 'no-basis',
            sectionView: { plane: 'XY', offset: 0, source }
          },
          {
            ...valid,
            id: 'flat-normal',
            sectionView: {
              plane: 'XY',
              offset: 0,
              source,
              basis: { ...basis, normal: [0, 0, 0] }
            }
          },
          {
            ...valid,
            id: 'unknown-kind',
            sectionView: {
              plane: 'XY',
              offset: 0,
              source: { ...source, kind: 'edge' },
              basis
            }
          },
          {
            ...valid,
            id: 'sketch',
            sectionView: { plane: 'XY', offset: 0, source, basis }
          },
          { ...valid, id: 'older', sectionView: { plane: 'YZ', offset: 2 } }
        ]
      })
    );
    expect(loadSavedViews('p1', storage).map((v) => v.id)).toEqual([
      'sketch',
      'older'
    ]);
  });

  it('reads back every view it accepts, a cut without its basis on its axis', () => {
    const storage = memoryStorage();
    const sketch = {
      kind: 'sketch' as const,
      sketchId: 'sketch_1' as SketchId,
      label: 'Sketch 1'
    };
    const reference = {
      kind: 'reference' as const,
      ref: { type: 'datum' as const, datumFeatureId: 'feat_d' as FeatureId },
      label: 'Datum plane 1'
    };
    const cuts = [
      { plane: 'XY' as const, offset: 3 },
      { plane: 'XZ' as const, offset: -1, flipped: true },
      // A sketch or datum the viewport could not resolve: it shows the axis.
      { plane: 'XY' as const, offset: 2, flipped: true, source: sketch },
      { plane: 'YZ' as const, offset: 1, source: reference },
      {
        plane: 'XY' as const,
        offset: 0,
        source: sketch,
        basis: {
          origin: [0, 0, 0] as [number, number, number],
          normal: [0, 0, 0] as [number, number, number]
        }
      },
      // Finite numbers whose cut is not: origin + offset overflows.
      {
        plane: 'XY' as const,
        offset: Number.MAX_VALUE,
        source: reference,
        basis: {
          origin: [0, 0, Number.MAX_VALUE] as [number, number, number],
          normal: [0, 0, 1] as [number, number, number]
        }
      },
      {
        plane: 'XY' as const,
        offset: 0.5,
        source: sketch,
        basis: {
          origin: [1, 2, 3] as [number, number, number],
          normal: [0, 0.6, 0.8] as [number, number, number]
        }
      }
    ];
    const accepted = cuts.flatMap((sectionView, index) => {
      const result = saveView(
        'p1',
        { ...pose(index + 1), sectionView },
        { storage, now: index, id: `v${index}` }
      );
      return result.ok ? [result.view] : [];
    });
    expect(accepted).toHaveLength(cuts.length);
    const loaded = loadSavedViews('p1', storage);
    expect(loaded).toEqual(accepted);
    expect(loaded.map((view) => view.sectionView)).toEqual([
      cuts[0],
      cuts[1],
      { plane: 'XY', offset: 2, flipped: true },
      { plane: 'YZ', offset: 1 },
      { plane: 'XY', offset: 0 },
      { plane: 'XY', offset: Number.MAX_VALUE },
      cuts[6]
    ]);
  });

  it('refuses a view it would never read back, keeping the rest', () => {
    const storage = memoryStorage();
    saveView('p1', pose(1), { storage, id: 'a' });
    const result = saveView(
      'p1',
      {
        ...pose(2),
        sectionView: { plane: 'XY', offset: Number.NaN }
      },
      { storage, id: 'nan' }
    );
    // A cut with no usable offset is no cut: the view is kept without it.
    expect(result.ok).toBe(true);
    expect(loadSavedViews('p1', storage).map((view) => view.id)).toEqual([
      'a',
      'nan'
    ]);
    expect(loadSavedViews('p1', storage)[1]).not.toHaveProperty('sectionView');
    const broken = saveView(
      'p1',
      {
        ...pose(3),
        camera: { ...pose(3).camera, orthographicZoom: 0 }
      },
      { storage, id: 'zoom' }
    );
    expect(broken.ok).toBe(false);
    expect(loadSavedViews('p1', storage).map((view) => view.id)).toEqual([
      'a',
      'nan'
    ]);
  });

  it('keeps X-ray with the view and drops a malformed flag', () => {
    const storage = memoryStorage();
    saveView('p1', { ...pose(1), xray: true }, { storage, now: 1, id: 'x' });
    expect(loadSavedViews('p1', storage)[0]?.xray).toBe(true);
    const valid = { ...pose(1), name: 'View 1', savedAt: 1 };
    storage.setItem(
      SAVED_VIEWS_STORAGE_KEY,
      JSON.stringify({
        p1: [
          { ...valid, id: 'bad', xray: 'on' },
          { ...valid, id: 'older' }
        ]
      })
    );
    expect(loadSavedViews('p1', storage).map((v) => v.id)).toEqual(['older']);
  });

  it('reports a refused delete and keeps the stored list', () => {
    const storage = memoryStorage();
    saveView('p1', pose(1), { storage, id: 'a' });
    const refusing = {
      getItem: storage.getItem,
      setItem: () => {
        throw new Error('quota');
      }
    };
    expect(deleteSavedView('p1', 'a', refusing)).toBeNull();
    expect(loadSavedViews('p1', storage).map((v) => v.id)).toEqual(['a']);
  });

  it('forgets every view of a permanently deleted project only', () => {
    const storage = memoryStorage();
    saveView('p1', pose(1), { storage });
    saveView('p2', pose(2), { storage });
    forgetSavedViews('p1', storage);
    expect(loadSavedViews('p1', storage)).toEqual([]);
    expect(loadSavedViews('p2', storage)).toHaveLength(1);
    expect(storage.data.get(SAVED_VIEWS_STORAGE_KEY)).not.toContain('"p1"');
  });
});

describe('I03: saved views follow the stored unit', () => {
  const millimetreView = {
    camera: {
      position: [254, 0, 127] as [number, number, number],
      target: [25.4, 0, 0] as [number, number, number],
      orthographicZoom: 1.5,
      orthographicHalfHeight: 50.8
    },
    projection: 'orthographic' as const,
    displayMode: 'shaded' as const,
    sectionView: { plane: 'YZ' as const, offset: -12.7, flipped: true }
  };

  it('keeps the unit a view was saved in and rescales it to another', () => {
    const storage = memoryStorage();
    saveView('p1', { ...millimetreView, units: 'mm' }, { storage, id: 'a' });
    const [saved] = loadSavedViews('p1', storage);
    expect(saved?.units).toBe('mm');
    expect(savedViewInUnits(saved!, 'mm')).toBe(saved);
    const inches = savedViewInUnits(saved!, 'inch');
    expect(inches.units).toBe('inch');
    expect(inches.camera.position[0]).toBeCloseTo(10, 12);
    expect(inches.camera.target[0]).toBeCloseTo(1, 12);
    expect(inches.camera.orthographicHalfHeight).toBeCloseTo(2, 12);
    expect(inches.camera.orthographicZoom).toBe(1.5);
    expect(inches.sectionView).toEqual({
      plane: 'YZ',
      offset: expect.closeTo(-0.5, 12) as number,
      flipped: true
    });
    // Back again, as an undo shows it.
    expect(savedViewInUnits(inches, 'mm').camera.position[0]).toBeCloseTo(
      254,
      9
    );
  });

  it("rescales a face cut's basis origin and keeps its normal and source", () => {
    const storage = memoryStorage();
    const source = {
      kind: 'sketch' as const,
      sketchId: 'sketch_1' as SketchId,
      label: 'Sketch 1'
    };
    saveView(
      'p1',
      {
        ...millimetreView,
        sectionView: {
          plane: 'XY',
          offset: 25.4,
          source,
          basis: { origin: [254, -50.8, 0], normal: [0, 0.6, 0.8] }
        },
        units: 'mm'
      },
      { storage, id: 'a' }
    );
    const inches = savedViewInUnits(loadSavedViews('p1', storage)[0]!, 'inch');
    expect(inches.sectionView?.offset).toBeCloseTo(1, 12);
    expect(inches.sectionView?.source).toEqual(source);
    expect(inches.sectionView?.basis?.origin[0]).toBeCloseTo(10, 12);
    expect(inches.sectionView?.basis?.origin[1]).toBeCloseTo(-2, 12);
    expect(inches.sectionView?.basis?.origin[2]).toBe(0);
    expect(inches.sectionView?.basis?.normal).toEqual([0, 0.6, 0.8]);
  });

  it('stamps views saved before units were recorded with the unit being left', () => {
    const storage = memoryStorage();
    saveView('p1', millimetreView, { storage, id: 'legacy' });
    saveView('p1', { ...millimetreView, units: 'cm' }, { storage, id: 'cm' });
    saveView('p2', millimetreView, { storage, id: 'other' });
    // Unstamped, a legacy view is taken to be in the project's unit.
    const [legacy] = loadSavedViews('p1', storage);
    expect(savedViewInUnits(legacy!, 'inch')).toBe(legacy);

    expect(stampSavedViewUnits('p1', 'mm', storage)).toBe(true);
    const [stamped, cm] = loadSavedViews('p1', storage);
    expect(stamped?.units).toBe('mm');
    expect(cm?.units).toBe('cm');
    expect(savedViewInUnits(stamped!, 'inch').camera.position[0]).toBeCloseTo(
      10,
      12
    );
    // Another project's views are untouched.
    expect(loadSavedViews('p2', storage)[0]?.units).toBeUndefined();
  });

  it('drops a view naming an unknown unit', () => {
    const storage = memoryStorage();
    storage.setItem(
      SAVED_VIEWS_STORAGE_KEY,
      JSON.stringify({
        p1: [
          { ...millimetreView, id: 'a', name: 'A', savedAt: 1, units: 'ft' },
          { ...millimetreView, id: 'b', name: 'B', savedAt: 1, units: 'inch' }
        ]
      })
    );
    expect(loadSavedViews('p1', storage).map((view) => view.id)).toEqual(['b']);
  });
});

describe('I03: a saved view whose unit cannot be told', () => {
  it('is marked unknown, shown as saved, and never stamped later', () => {
    const storage = memoryStorage();
    saveView('p1', pose(254), { storage, id: 'legacy' });
    // First open: converted elsewhere, nothing known here.
    expect(stampSavedViewUnits('p1', 'unknown', storage)).toBe(true);
    const [marked] = loadSavedViews('p1', storage);
    expect(marked?.units).toBe('unknown');
    expect(savedViewInUnits(marked!, 'inch')).toBe(marked);
    // A later open, after the inch copy was cached here, would offer inch.
    stampSavedViewUnits('p1', 'inch', storage);
    expect(loadSavedViews('p1', storage)[0]?.units).toBe('unknown');
  });
});
