import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react';
import { StrictMode, useEffect, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { InPlaceCommandBar } from '../components/InPlaceCommandBar';
import { cancelCommandChipEntry } from '../lib/inPlace/chipCancel';
import { describe, expect, it, vi } from 'vitest';
import type { PathCurve2, PlaneBasis } from '@openzcad/geometry';
import type {
  BodyId,
  FaceTopologyReferenceV5,
  FeatureId,
  FeatureWarning,
  ProjectDocument,
  SketchId
} from '@openzcad/shared';
import type { InPlaceEditSeed } from '../lib/inPlace/edit';
import { editTargetMissingSentence } from '../lib/refusalLanguage';
import {
  mergeSweptFaces,
  useInPlaceCommand,
  type InPlaceBuiltCommand,
  type InPlacePreviewedFrame,
  type UseInPlaceCommandOptions
} from './useInPlaceCommand';
import type {
  BodyPick,
  FacePick,
  InPlaceRequest,
  ProfilePick
} from '../lib/inPlace/tools';
import { keptSavedReference } from '../lib/inPlace/tools';
import { GROUND_FRAME, placementFrame } from '../lib/inPlace/primitives';
import {
  mirrorRefusalMember,
  refusedMirrorMember,
  type MirrorSetMember
} from '../lib/inPlace/mirrorBodies';
import { displayMeshGapsAdvisory } from '../../../../packages/kernel-adapter/src/exact-feature-warnings';

const FRONT: PlaneBasis = {
  origin: { x: 0, y: 0, z: 0 },
  u: { x: 1, y: 0, z: 0 },
  v: { x: 0, y: 0, z: 1 },
  normal: { x: 0, y: -1, z: 0 }
};
const TOP: PlaneBasis = {
  origin: { x: 0, y: 0, z: 30 },
  u: { x: 1, y: 0, z: 0 },
  v: { x: 0, y: 1, z: 0 },
  normal: { x: 0, y: 0, z: 1 }
};
const SKETCH = 'sketch_1' as SketchId;
const OTHER = 'sketch_2' as SketchId;
const BODY = 'body_preview' as BodyId;
const PICK: ProfilePick = {
  sketchId: SKETCH,
  reference: { all: true, sourceEntityIds: ['a', 'b'] },
  regionFingerprint: 7
};
const SECOND: ProfilePick = {
  sketchId: OTHER,
  reference: { all: true, sourceEntityIds: ['c'] },
  regionFingerprint: 9
};

function fakeDocument(withBody: boolean): ProjectDocument {
  return {
    derived: {
      bodyRepresentations: withBody ? { [BODY]: {} } : {},
      warnings: withBody ? [] : ['A line is not a closed profile.']
    }
  } as unknown as ProjectDocument;
}

const RECTANGLE = [
  { x: 14, y: 3 },
  { x: 24, y: 3 },
  { x: 24, y: 15 },
  { x: 14, y: 15 }
];

function setupOptions(
  built: InPlaceRequest[],
  commit: (request: InPlaceRequest, title: string) => void,
  publishPreview: (preview: ProjectDocument | null) => void = vi.fn()
): UseInPlaceCommandOptions {
  return {
    sketchViews: [
      {
        sketchId: SKETCH,
        basis: FRONT,
        regions: [{ regionFingerprint: 7, outer: RECTANGLE }]
      },
      {
        sketchId: OTHER,
        basis: TOP,
        regions: [{ regionFingerprint: 9, outer: RECTANGLE }]
      }
    ],
    datumAxes: undefined,
    datumLabel: () => 'Axis',
    baseDocument: () => fakeDocument(true),
    derive: async (document) => document.derived,
    buildCommand: (request) => {
      built.push(request);
      return {
        validate: () => undefined,
        apply: (document) => document,
        resultBodyId: BODY
      };
    },
    commit,
    publishPreview,
    onStatus: vi.fn()
  };
}

function setup(overrides: Partial<UseInPlaceCommandOptions> = {}) {
  const commit = vi.fn<(request: InPlaceRequest, title: string) => void>();
  const publishPreview = vi.fn();
  const built: InPlaceRequest[] = [];
  const options: UseInPlaceCommandOptions = {
    ...setupOptions(built, commit, publishPreview),
    ...overrides
  };
  const hook = renderHook(() => useInPlaceCommand(options));
  return { hook, commit, publishPreview, built };
}

// Another tool's shortcut used to throw away a finished command unsaid.
describe('useInPlaceCommand: a command another tool took over from', () => {
  it('keeps one with work in it, to start again as it was', () => {
    const { hook } = setup({ baseVersion: 3 });
    act(() => hook.result.current.start('loft', [PICK, SECOND]));
    act(() => hook.result.current.setOption('profileOperation', 'cut'));
    const first = hook.result.current;
    act(() => void hook.result.current.cancel(true));
    act(() => hook.result.current.start('box'));
    const dropped = hook.result.current.takeDropped()!;
    expect(dropped).toMatchObject({ title: 'Loft', picks: 2 });
    // Taken once: the next switch reports only what it ended itself.
    expect(hook.result.current.takeDropped()).toBeNull();

    const clear = vi.fn();
    act(() => {
      expect(hook.result.current.resume(dropped, clear)).toBe(true);
    });
    expect(clear).toHaveBeenCalledOnce();
    expect(hook.result.current.tool).toBe('loft');
    expect(hook.result.current.slots.profiles).toEqual([PICK, SECOND]);
    expect(hook.result.current.options).toEqual(first.options);
    // A gesture begun under the box is not finished by it.
    expect(hook.result.current.sessionId).not.toBe(first.sessionId);
  });

  it('drops one cheap to start over, and one the user cancelled', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('loft', [PICK]));
    act(() => void hook.result.current.cancel(true));
    expect(hook.result.current.takeDropped()).toBeNull();
    act(() => hook.result.current.start('loft', [PICK, SECOND]));
    act(() => void hook.result.current.cancel());
    expect(hook.result.current.takeDropped()).toBeNull();
    // One value set by hand is work enough.
    act(() => hook.result.current.start('box'));
    act(() => void hook.result.current.setValue('width', 40));
    act(() => void hook.result.current.cancel(true));
    expect(hook.result.current.takeDropped()).toMatchObject({
      title: 'Box',
      picks: 0
    });
  });

  it('is not brought back once the model has changed', () => {
    const built: InPlaceRequest[] = [];
    const base = setupOptions(built, vi.fn());
    const hook = renderHook(
      ({ baseVersion }) => useInPlaceCommand({ ...base, baseVersion }),
      { initialProps: { baseVersion: 1 } }
    );
    act(() => hook.result.current.start('loft', [PICK, SECOND]));
    act(() => void hook.result.current.cancel(true));
    const dropped = hook.result.current.takeDropped()!;
    hook.rerender({ baseVersion: 2 });
    const clear = vi.fn();
    act(() => {
      expect(hook.result.current.resume(dropped, clear)).toBe(false);
    });
    expect(clear).not.toHaveBeenCalled();
    expect(hook.result.current.active).toBe(false);
  });
});

describe('useInPlaceCommand: a preview drawn with gaps', () => {
  it('keeps the step clear of it, under its details', async () => {
    const message = `Feature "Preview": ${displayMeshGapsAdvisory(false)}`;
    const { hook } = setup({
      derive: async () => ({
        ...fakeDocument(true).derived,
        warnings: [message],
        featureWarnings: [
          {
            featureId: 'feature_preview' as FeatureId,
            featureName: 'Preview',
            kind: 'advisory' as const,
            message
          }
        ]
      })
    });
    act(() => hook.result.current.start('box'));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(hook.result.current.hint).not.toContain('Note:');
    expect(hook.result.current.previewDetail).toContain(
      'its display mesh has gaps'
    );
  });
});

describe('useInPlaceCommand: preview warning disposition', () => {
  const warning = (kind: FeatureWarning['kind']): FeatureWarning => ({
    featureId: 'feature_preview' as FeatureId,
    featureName: 'Preview',
    kind,
    message: 'Feature "Preview": The crest is under a 0.4 mm extrusion line.'
  });
  const derivedWith = (entries: FeatureWarning[], body = true) => ({
    ...fakeDocument(body).derived,
    warnings: entries.map((entry) => entry.message),
    featureWarnings: entries
  });

  it.each(['box', 'gear'] as const)(
    'allows Done for a %s advisory and keeps the note visible',
    async (tool) => {
      const { hook, commit, publishPreview } = setup({
        derive: async () => derivedWith([warning('advisory')])
      });
      act(() => hook.result.current.start(tool));
      if (tool === 'gear') {
        act(() => {
          hook.result.current.pickPlane({
            kind: 'principal',
            plane: 'XY',
            origin: { x: 0, y: 0, z: 0 },
            normal: { x: 0, y: 0, z: 1 }
          });
        });
      }
      await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
      expect(hook.result.current.refusal).toBeNull();
      expect(hook.result.current.hint).toContain(
        'Note: The crest is under a 0.4 mm extrusion line.'
      );
      expect(publishPreview.mock.lastCall?.[0]).toMatchObject({
        derived: { featureWarnings: [warning('advisory')] }
      });
      act(() => {
        expect(hook.result.current.done()).toBe(true);
      });
      expect(commit).toHaveBeenCalledOnce();
    }
  );

  it.each(['build-failed', 'refusal'] as const)(
    'blocks a %s even when a body and an advisory are also present',
    async (kind) => {
      const failure = {
        ...warning(kind),
        message: 'Feature "Preview": Invalid geometry.'
      };
      const { hook, commit } = setup({
        derive: async () => derivedWith([warning('advisory'), failure])
      });
      act(() => hook.result.current.start('box'));
      await waitFor(() =>
        expect(hook.result.current.refusal).toContain('Invalid geometry')
      );
      expect(hook.result.current.canFinish).toBe(false);
      act(() => {
        expect(hook.result.current.done()).toBe(false);
      });
      expect(commit).not.toHaveBeenCalled();
    }
  );

  it.each(['suppressed', 'history-fork'] as const)(
    'does not turn a %s diagnostic into a refusal',
    async (kind) => {
      const { hook } = setup({
        derive: async () => derivedWith([warning(kind)])
      });
      act(() => hook.result.current.start('box'));
      await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
      expect(hook.result.current.refusal).toBeNull();
    }
  );

  it('still blocks a missing result body when the only message is an advisory', async () => {
    const { hook } = setup({
      derive: async () => derivedWith([warning('advisory')], false)
    });
    act(() => hook.result.current.start('box'));
    await waitFor(() =>
      expect(hook.result.current.refusal).toMatch(/valid body/)
    );
    expect(hook.result.current.canFinish).toBe(false);
  });

  it('counts legacy warning occurrences instead of hiding a new duplicate', async () => {
    const base = fakeDocument(true);
    base.derived.warnings = ['Legacy failure'];
    const { hook } = setup({
      baseDocument: () => base,
      derive: async () => ({
        ...base.derived,
        warnings: ['Legacy failure', 'Legacy failure']
      })
    });
    act(() => hook.result.current.start('box'));
    await waitFor(() =>
      expect(hook.result.current.refusal).toBe('Legacy failure')
    );
    expect(hook.result.current.canFinish).toBe(false);
  });

  it('removes the previous preview advisory as soon as the request changes', async () => {
    let advisory = true;
    const { hook } = setup({
      derive: async () => derivedWith(advisory ? [warning('advisory')] : [])
    });
    act(() => hook.result.current.start('box'));
    await waitFor(() => expect(hook.result.current.hint).toContain('Note:'));
    advisory = false;
    act(() => {
      hook.result.current.setValue('width', 31);
    });
    expect(hook.result.current.hint).not.toContain('Note:');
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(hook.result.current.hint).not.toContain('Note:');
  });
});

describe('useInPlaceCommand: revolve', () => {
  it('walks profile → axis → angle in its hint', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('revolve'));
    expect(hook.result.current.hint).toMatch(/profile/);
    act(() => hook.result.current.pickProfile(PICK));
    expect(hook.result.current.hint).toMatch(/axis/);
    expect(hook.result.current.axisCandidates.map((c) => c.id)).toEqual([
      'sketch-horizontal',
      'sketch-vertical'
    ]);
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    expect(hook.result.current.hint).toMatch(/angle/);
  });

  it('places one angle handle about the axis, aimed at the region', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    const [handle] = hook.result.current.handles;
    expect(handle).toMatchObject({
      valueId: 'angle',
      kind: 'angle',
      params: {
        center: { x: 0, y: 0, z: 9 },
        startDirection: { x: 1, y: 0, z: 0 }
      }
    });
  });

  it('previews as soon as the axis is picked and finishes with the profile', async () => {
    const { hook, commit, publishPreview, built } = setup();
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    const published = publishPreview.mock.calls.at(-1)?.[0] as
      ProjectDocument | undefined;
    expect(published?.derived.bodyRepresentations[BODY]).toBeDefined();
    // A full turn is stored as an absent angle.
    const full = {
      tool: 'revolve',
      sketchId: SKETCH,
      profile: PICK.reference,
      axis: { axis: 'vertical' }
    };
    expect(built.at(-1)).toEqual(full);
    act(() => {
      hook.result.current.done();
    });
    expect(commit).toHaveBeenCalledWith(
      full,
      'Revolve',
      null,
      expect.any(Function),
      // No base version given: no frame can be shown to be current.
      null
    );
    expect(hook.result.current.active).toBe(false);
    expect(publishPreview).toHaveBeenLastCalledWith(null);
  });

  it('rebuilds for a new axis and holds Done until that frame lands', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    const before = built.length;
    act(() => hook.result.current.pickAxis('sketch-horizontal'));
    // The old axis's frame no longer counts.
    expect(hook.result.current.canFinish).toBe(false);
    await waitFor(() => expect(built.length).toBeGreaterThan(before));
    expect(built.at(-1)).toMatchObject({ axis: { axis: 'horizontal' } });
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
  });

  it('ends quietly when another action closes it', () => {
    const onStatus = vi.fn();
    const { hook } = setup({ onStatus });
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => {
      hook.result.current.cancel(true);
    });
    expect(hook.result.current.active).toBe(false);
    expect(onStatus).not.toHaveBeenCalled();
  });

  it('commits a typed expression rather than its value', async () => {
    const { hook, commit } = setup();
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    act(() => {
      hook.result.current.setValue('angle', 270, 'sweep * 3');
    });
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.done();
    });
    expect(commit.mock.calls[0]![0]).toMatchObject({ angleDeg: 'sweep * 3' });
  });

  it('refuses a typed expression outside the range instead of clamping it', async () => {
    const { hook, commit } = setup();
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.setValue('angle', 400, 'sweep * 5');
    });
    expect(hook.result.current.refusal).toMatch(/sweep \* 5 is 400/);
    expect(hook.result.current.values.angle ?? 360).toBe(360);
    // Nothing is committed while the refusal stands, the refused value
    // least of all.
    act(() => {
      expect(hook.result.current.done()).toBe(false);
    });
    expect(commit).not.toHaveBeenCalled();
  });

  it('reads a typed expression again when the model changes under it', () => {
    let sweep = 90;
    const commit = vi.fn();
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], commit),
      evaluate: (value) => (value === 'sweep * 3' ? sweep * 3 : null),
      baseVersion: 1
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => {
      hook.result.current.setValue('angle', 270, 'sweep * 3');
    });
    expect(hook.result.current.values.angle).toBe(270);
    // A collaborator sets sweep to 100: the next version reads 300.
    sweep = 100;
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.values.angle).toBe(300);
  });

  it('refuses a typed count outside its whole range rather than rounding it', () => {
    const { hook } = setup();
    act(() =>
      hook.result.current.start(
        'linear-pattern',
        [],
        [],
        [
          {
            bodyId: BODY,
            min: { x: 0, y: 0, z: 0 },
            max: { x: 10, y: 10, z: 10 }
          }
        ]
      )
    );
    let accepted = true;
    act(() => {
      accepted = hook.result.current.setValue('count', 4.5, undefined);
    });
    expect(accepted).toBe(false);
    expect(hook.result.current.refusal).toMatch(/takes/);
    act(() => {
      accepted = hook.result.current.setValue('count', 101, undefined);
    });
    expect(accepted).toBe(false);
    act(() => {
      accepted = hook.result.current.setValue('count', 6, undefined);
    });
    expect(accepted).toBe(true);
    expect(hook.result.current.values.count).toBe(6);
  });

  it('refuses a typed number outside the range instead of clamping it', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('box'));
    act(() => {
      expect(hook.result.current.setValue('width', -5)).toBe(false);
    });
    expect(hook.result.current.refusal).toBe(
      '-5; Box width takes at least 0.001.'
    );
    expect(hook.result.current.values.width).toBe(30);
  });

  it('says the limit in the document units, as the keypad does', () => {
    for (const [units, limit] of [
      ['mm', '0.001 mm'],
      ['inch', '0.001 in']
    ] as const) {
      const { hook } = setup({ units });
      act(() => hook.result.current.start('box'));
      act(() => void hook.result.current.setValue('width', -5));
      expect(hook.result.current.refusal).toBe(
        `-5; Box width takes at least ${limit}.`
      );
    }
  });

  it('keeps a sub-degree revolve', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => {
      hook.result.current.setValue('angle', 0.5);
    });
    expect(hook.result.current.values.angle).toBe(0.5);
  });

  it('rebuilds the preview when undo or redo replaces the base', async () => {
    let baseVersion = 1;
    const commit = vi.fn<(request: InPlaceRequest, title: string) => void>();
    const built: InPlaceRequest[] = [];
    const hook = renderHook(() =>
      useInPlaceCommand({
        ...setupOptions(built, commit),
        baseVersion
      })
    );
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    const before = built.length;
    baseVersion = 2;
    hook.rerender();
    await waitFor(() => expect(built.length).toBeGreaterThan(before));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
  });

  it('clamps a dragged value to its range', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => hook.result.current.previewValue('angle', 999));
    expect(hook.result.current.values.angle).toBe(360);
  });

  it('does not finish on a frame built before the model moved', async () => {
    const releases: (() => void)[] = [];
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      derive: (document) =>
        new Promise((resolve) => {
          releases.push(() => resolve(document.derived));
        })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    await waitFor(() => expect(releases).toHaveLength(1));
    // A collaborator's edit lands while the first frame is still building.
    hook.rerender({ ...options, baseVersion: 2 });
    act(() => releases[0]!());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(hook.result.current.canFinish).toBe(false);
    // The frame on the new base is the one Done may finish on.
    await waitFor(() => expect(releases.length).toBeGreaterThan(1));
    act(() => releases.at(-1)!());
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
  });

  it('finishes on the frame of a value dragged back to', async () => {
    const releases: (() => void)[] = [];
    // Each build adds a body under a new id, as the real command does: the
    // cached frame must be judged by its own body, not the newest build's.
    let builds = 0;
    const { hook } = setup({
      buildCommand: () => {
        const bodyId = `body_preview_${(builds += 1)}` as BodyId;
        return {
          validate: () => undefined,
          apply: (document) =>
            ({
              ...document,
              derived: {
                ...document.derived,
                bodyRepresentations: { [bodyId]: {} }
              }
            }) as ProjectDocument,
          resultBodyId: bodyId
        };
      },
      derive: (document) =>
        new Promise((resolve) => {
          releases.push(() => resolve(document.derived));
        })
    });
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    await waitFor(() => expect(releases).toHaveLength(1));
    act(() => releases[0]!());
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => hook.result.current.previewValue('angle', 180));
    await waitFor(() => expect(releases).toHaveLength(2));
    act(() => hook.result.current.previewValue('angle', 360));
    // Every request is its own generation, so the drag back rebuilds rather
    // than republishing: the superseded frame settles, then the new one.
    act(() => releases[1]!());
    await waitFor(() => expect(releases).toHaveLength(3));
    expect(hook.result.current.canFinish).toBe(false);
    act(() => releases[2]!());
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
  });

  it('cannot finish while the preview is refused, and says why', async () => {
    const { hook, commit } = setup({ baseDocument: () => fakeDocument(false) });
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    await waitFor(() =>
      expect(hook.result.current.refusal).toMatch(/not a closed profile/)
    );
    expect(hook.result.current.canFinish).toBe(false);
    act(() => {
      expect(hook.result.current.done()).toBe(false);
    });
    expect(commit).not.toHaveBeenCalled();
  });

  it('takes the last good frame down when a later value is refused', async () => {
    let builds = true;
    const { hook, publishPreview } = setup({
      buildCommand: () => ({
        validate: () => undefined,
        apply: () => fakeDocument(builds),
        resultBodyId: BODY
      })
    });
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(publishPreview).toHaveBeenLastCalledWith(expect.anything());
    builds = false;
    act(() => {
      hook.result.current.setValue('angle', 90);
    });
    await waitFor(() =>
      expect(hook.result.current.refusal).toMatch(/not a closed profile/)
    );
    expect(publishPreview).toHaveBeenLastCalledWith(null);
  });

  it('keeps the axis for another region of the same sketch', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    act(() =>
      hook.result.current.pickProfile({ ...PICK, regionFingerprint: 8 })
    );
    expect(hook.result.current.slots.axis?.id).toBe('sketch-vertical');
    act(() => hook.result.current.pickProfile(SECOND));
    expect(hook.result.current.slots.axis).toBeNull();
  });

  // QA 2026-11-14 #16: a 10 x 10 grid pattern previewed for 72 s, then its
  // Done rebuilt the same candidate for another 70 s.
  it('hands Done the frame it shows, with the command that built it', async () => {
    const commit = vi.fn();
    const commands: InPlaceBuiltCommand[] = [];
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], commit),
      baseVersion: 4,
      buildCommand: () => {
        const command = {
          validate: () => undefined,
          apply: (document: ProjectDocument) => document,
          resultBodyId: BODY
        };
        commands.push(command);
        return command;
      }
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.done();
    });
    expect(commit).toHaveBeenCalledOnce();
    const [request, title, edit, , handed] = commit.mock.calls[0]! as [
      InPlaceRequest,
      string,
      InPlaceEditSeed | null,
      () => boolean,
      InPlacePreviewedFrame | null
    ];
    expect(request).toMatchObject({ tool: 'revolve' });
    expect(title).toBe('Revolve');
    expect(edit).toBeNull();
    expect(handed?.built).toBe(commands.at(-1));
    expect(handed?.derived).toEqual(fakeDocument(true).derived);
    expect(handed?.baseVersion).toBe(4);
  });

  it("stops the running frame's rebuild when the command closes", async () => {
    const signals: AbortSignal[] = [];
    const { hook } = setup({
      derive: (_document, signal) => {
        if (signal) signals.push(signal);
        return new Promise<never>(() => undefined);
      }
    });
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    await waitFor(() => expect(signals).toHaveLength(1));
    expect(signals[0]!.aborted).toBe(false);
    act(() => {
      hook.result.current.cancel();
    });
    expect(signals[0]!.aborted).toBe(true);
  });

  it('cancels without committing and clears the preview', () => {
    const { hook, commit, publishPreview } = setup();
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => {
      hook.result.current.cancel();
    });
    expect(hook.result.current.active).toBe(false);
    expect(commit).not.toHaveBeenCalled();
    expect(publishPreview).toHaveBeenLastCalledWith(null);
  });
});

describe('useInPlaceCommand: loft', () => {
  it('collects sections in click order and toggles a repeat off', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('loft'));
    act(() => hook.result.current.pickProfile(PICK));
    expect(hook.result.current.hint).toMatch(/next section/);
    act(() => hook.result.current.pickProfile(SECOND));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(built.at(-1)).toEqual({
      tool: 'loft',
      sections: [
        { sketchId: SKETCH, profile: PICK.reference },
        { sketchId: OTHER, profile: SECOND.reference }
      ],
      mode: 'ruled'
    });
    act(() => hook.result.current.pickProfile(PICK));
    expect(hook.result.current.slots.profiles).toEqual([SECOND]);
    expect(hook.result.current.canFinish).toBe(false);
  });
});

describe('useInPlaceCommand: sweep', () => {
  it('needs a profile and a path, and keeps a path in one sketch', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('sweep', [PICK]));
    expect(hook.result.current.hint).toMatch(/path/);
    act(() =>
      hook.result.current.pickCurve({ sketchId: OTHER, entityId: 'p1' })
    );
    act(() =>
      hook.result.current.pickCurve({ sketchId: OTHER, entityId: 'p2' })
    );
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(built.at(-1)).toMatchObject({
      tool: 'sweep',
      path: { sketchId: OTHER, entityIds: ['p1', 'p2'] }
    });
    // A curve from another sketch starts the path over.
    act(() =>
      hook.result.current.pickCurve({ sketchId: SKETCH, entityId: 'q' })
    );
    expect(hook.result.current.slots.path).toEqual([
      { sketchId: SKETCH, entityId: 'q' }
    ]);
    // Clicking a picked curve takes it back out.
    act(() =>
      hook.result.current.pickCurve({ sketchId: SKETCH, entityId: 'q' })
    );
    expect(hook.result.current.slots.path).toEqual([]);
  });

  it('takes a re-checked path in place of the one it held', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('sweep', [PICK]));
    act(() =>
      hook.result.current.pickCurve({ sketchId: OTHER, entityId: 'p1' })
    );
    act(() =>
      hook.result.current.pickCurve({ sketchId: OTHER, entityId: 'p2' })
    );
    // p1 left the model: the re-check keeps p2 alone, and the profile stays.
    act(() =>
      hook.result.current.setPicks({
        path: [{ sketchId: OTHER, entityId: 'p2' }]
      })
    );
    expect(hook.result.current.slots.path).toEqual([
      { sketchId: OTHER, entityId: 'p2' }
    ]);
    expect(hook.result.current.slots.profiles).toEqual([PICK]);
  });
});

describe('useInPlaceCommand: helical sweep', () => {
  it('walks profile → axis → height, and coils through the profile', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('helical-sweep'));
    expect(hook.result.current.hint).toMatch(/profile/);
    act(() => hook.result.current.pickProfile(PICK));
    // The axis is the user's pick: none is taken for them.
    expect(hook.result.current.slots.axis).toBeNull();
    expect(hook.result.current.hint).toMatch(/axis/);
    expect(hook.result.current.canFinish).toBe(false);
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    expect(hook.result.current.hint).toMatch(/stretch.*end.*turns/);
    // The rectangle is 12 tall: each turn climbs 15, three turns stand 45.
    await waitFor(() =>
      expect(hook.result.current.values.height).toBeCloseTo(45)
    );
    expect(hook.result.current.handles.map((handle) => handle.valueId)).toEqual(
      ['height', 'turns']
    );
    await waitFor(() =>
      expect((built.at(-1) as { pitch: number }).pitch).toBeCloseTo(15)
    );
    expect(built.at(-1)).toMatchObject({
      tool: 'helical-sweep',
      // The coil runs through the profile: its middle is 19 off the axis.
      radius: 19,
      turns: 3,
      axisDirection: { x: 0, y: 0, z: 1 }
    });
  });

  it('winds turns on at the same spacing, stretches with the arrow, and follows a new axis', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('helical-sweep', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    // The arrow stretches three turns over 30: 10 apart.
    act(() => {
      hook.result.current.setValue('height', 30);
    });
    // Its end dragged out to six turns keeps them 10 apart: it stands 60.
    act(() => {
      hook.result.current.previewValue('turns', 6);
    });
    expect(hook.result.current.values.height).toBeCloseTo(60);
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({ turns: 6, pitch: 10 })
    );
    // The turns ride the coil's end, which starts level with the profile.
    const end = hook.result.current.handles.find(
      (handle) => handle.valueId === 'turns'
    );
    expect(end).toMatchObject({
      kind: 'coil',
      params: {
        center: { x: 0, y: 0, z: 9 },
        axis: { x: 0, y: 0, z: 1 },
        radius: 19,
        pitch: 10
      }
    });
    expect(built.at(-1)).toMatchObject({ axisOrigin: { x: 0, y: 0, z: 9 } });
    act(() => hook.result.current.pickAxis('sketch-horizontal'));
    // The rectangle's middle is 9 above the horizontal axis.
    await waitFor(() => expect(built.at(-1)).toMatchObject({ radius: 9 }));
  });

  it('offers only the axes beside the profile', () => {
    const { hook } = setup({
      sketchViews: [
        {
          sketchId: SKETCH,
          basis: FRONT,
          // Straddling the sketch's horizontal axis, clear of its vertical one.
          regions: [
            {
              regionFingerprint: 7,
              outer: [
                { x: 14, y: -3 },
                { x: 24, y: -3 },
                { x: 24, y: 3 },
                { x: 14, y: 3 }
              ]
            }
          ]
        }
      ]
    });
    act(() => hook.result.current.start('helical-sweep', [PICK]));
    expect(hook.result.current.axisCandidates.map((c) => c.id)).toEqual([
      'sketch-vertical'
    ]);
    // Revolve keeps both: a revolve may turn about its profile's own edge.
    act(() => {
      void hook.result.current.cancel();
    });
    act(() => hook.result.current.start('revolve', [PICK]));
    expect(hook.result.current.axisCandidates.map((c) => c.id)).toEqual([
      'sketch-horizontal',
      'sketch-vertical'
    ]);
  });

  it('switches to pitch & turns without changing the coil', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('helical-sweep', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    act(() => {
      hook.result.current.setValue('height', 30);
    });
    act(() => hook.result.current.setOption('size', 'pitch'));
    expect(hook.result.current.values.pitch).toBeCloseTo(10);
    expect(hook.result.current.handles.map((handle) => handle.valueId)).toEqual(
      ['pitch', 'turns']
    );
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({ pitch: 10, turns: 3 })
    );
  });

  it('keeps a pitch that runs against the axis through the sizing switch', async () => {
    // #2191: Height has no sign, so the switch built +4.2 from a −4.2 pitch
    // and the coil turned round with no direction edit.
    const { hook, built } = setup();
    act(() => hook.result.current.start('helical-sweep', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    act(() => hook.result.current.setOption('size', 'pitch'));
    act(() => {
      hook.result.current.setValue('pitch', -4.2);
    });
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({ pitch: -4.2, turns: 3 })
    );
    const axis = (built.at(-1) as { axisDirection: unknown }).axisDirection;
    act(() => hook.result.current.setOption('size', 'height'));
    // The height reads as a size; the coil still runs the way it did.
    expect(hook.result.current.values.height).toBeCloseTo(12.6);
    await waitFor(() =>
      expect((built.at(-1) as { pitch: number }).pitch).toBeCloseTo(-4.2)
    );
    // Stretched by its height, it grows the same way.
    act(() => {
      hook.result.current.setValue('height', 21);
    });
    await waitFor(() =>
      expect((built.at(-1) as { pitch: number }).pitch).toBeCloseTo(-7)
    );
    // And back: the pitch row shows the sign it kept.
    act(() => hook.result.current.setOption('size', 'pitch'));
    expect(hook.result.current.values.pitch).toBeCloseTo(-7);
    await waitFor(() =>
      expect((built.at(-1) as { pitch: number }).pitch).toBeCloseTo(-7)
    );
    expect(built.at(-1)).toMatchObject({ axisDirection: axis, turns: 3 });
  });
});

describe('useInPlaceCommand: thread', () => {
  // An M6 boss 12 tall up +Z, clicked on its side near the top.
  const BOSS: FacePick = {
    bodyId: 'body_a' as BodyId,
    hash: 31,
    topologyId: 'f31',
    surfaceType: 'cylinder',
    cylinder: {
      axisStart: { x: 0, y: 0, z: 0 },
      axisEnd: { x: 0, y: 0, z: 12 },
      radius: 3
    },
    point: { x: 0, y: -3, z: 10 }
  };

  it('takes the face, runs it whole, and stops short where its end is dragged', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('thread'));
    expect(hook.result.current.hint).toMatch(/cylindrical face/);
    let taken = false;
    act(() => {
      taken = hook.result.current.pickFace(BOSS);
    });
    expect(taken).toBe(true);
    expect(hook.result.current.hint).toMatch(/Drag the arrow/);
    // The face gives the length: the whole of it, until the end moves.
    await waitFor(() => expect(hook.result.current.values.length).toBe(12));
    expect(hook.result.current.handles).toEqual([
      expect.objectContaining({
        valueId: 'length',
        kind: 'linear',
        params: {
          origin: { x: 0, y: -3, z: 12 },
          direction: { x: -0, y: -0, z: -1 }
        },
        max: 12
      })
    ]);
    await waitFor(() =>
      expect(built.at(-1)).toEqual({
        tool: 'thread',
        thread: {
          targetBodyId: 'body_a',
          faceHash: 31,
          profile: 'printable',
          clearance: 0.1,
          // Picked near the top: it starts there, whole or not.
          anchor: 'end',
          chamferStart: true,
          chamferEnd: true
        }
      })
    );
    // The arrow dragged 4 up from the bottom: 8 threaded down from the top.
    act(() => {
      hook.result.current.previewValue('length', 8);
    });
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({
        thread: { length: 8, anchor: 'end' }
      })
    );
    expect(
      (built.at(-1) as { thread: { chamferStart?: true } }).thread.chamferStart
    ).toBeUndefined();
    // And back out to the end: whole again.
    act(() => {
      hook.result.current.previewValue('length', 12);
    });
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({
        thread: { chamferStart: true, chamferEnd: true }
      })
    );
    expect(
      (built.at(-1) as { thread: { length?: number } }).thread.length
    ).toBeUndefined();
    // Whole, it still starts at the top it was picked near.
    expect(built.at(-1)).toMatchObject({ thread: { anchor: 'end' } });
  });

  it('refuses a typed length past the face end instead of threading the whole face', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('thread', [], [BOSS]));
    await waitFor(() => expect(hook.result.current.values.length).toBe(12));
    let taken = true;
    act(() => {
      taken = hook.result.current.setValue('length', 20);
    });
    expect(taken).toBe(false);
    expect(hook.result.current.refusal).toMatch(
      /^20; A thread here runs at most 12/
    );
    expect(hook.result.current.canFinish).toBe(false);
    expect(hook.result.current.values.length).toBe(12);
    // As an expression too.
    act(() => {
      taken = hook.result.current.setValue('length', 15, 'boss_h + 3');
    });
    expect(taken).toBe(false);
    expect(hook.result.current.refusal).toMatch(/^boss_h \+ 3 is 15; /);
    // The far end itself is taken, and runs the whole face.
    act(() => {
      taken = hook.result.current.setValue('length', 12);
    });
    expect(taken).toBe(true);
    expect(hook.result.current.refusal).toBeNull();
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({
        thread: { chamferStart: true, chamferEnd: true, anchor: 'end' }
      })
    );
    expect(
      (built.at(-1) as { thread: { length?: number } }).thread.length
    ).toBeUndefined();
  });

  it('refuses an offset that would push a set length past the face end (re-check #1)', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('thread', [], [BOSS]));
    await waitFor(() => expect(hook.result.current.values.length).toBe(12));
    let taken = false;
    act(() => {
      taken = hook.result.current.setValue('length', 10);
    });
    expect(taken).toBe(true);
    // 3 + 10 overshoots the 12 face: refused, never a quiet 9 mm thread.
    act(() => {
      taken = hook.result.current.setValue('offset', 3);
    });
    expect(taken).toBe(false);
    expect(hook.result.current.refusal).toMatch(
      /^3; With the length at 10, the offset can be at most 2\./
    );
    expect(hook.result.current.values.offset).toBe(0);
    expect(hook.result.current.values.length).toBe(10);
    // An offset that fits is taken, and the length kept as set.
    act(() => {
      taken = hook.result.current.setValue('offset', 1);
    });
    expect(taken).toBe(true);
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({
        thread: { length: 10, offset: 1, anchor: 'end' }
      })
    );
  });

  it('runs a whole-face thread on to the far end as its offset moves', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('thread', [], [BOSS]));
    await waitFor(() => expect(hook.result.current.values.length).toBe(12));
    // Untouched, the length follows the offset.
    act(() => {
      hook.result.current.setValue('offset', 3);
    });
    await waitFor(() => expect(hook.result.current.values.length).toBe(9));
    expect(hook.result.current.refusal).toBeNull();
    // Dragged back out to the end, it still runs there when the offset moves.
    act(() => {
      hook.result.current.previewValue('length', 9);
    });
    act(() => {
      hook.result.current.setValue('offset', 5);
    });
    expect(hook.result.current.values.length).toBe(7);
    expect(hook.result.current.refusal).toBeNull();
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({ thread: { offset: 5 } })
    );
    expect(
      (built.at(-1) as { thread: { length?: number } }).thread.length
    ).toBeUndefined();
  });

  it('keeps an Options refusal and holds Done while the row applies (re-check #2)', async () => {
    const { hook } = setup();
    act(() => hook.result.current.start('thread', [], [BOSS]));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    let taken = true;
    act(() => {
      taken = hook.result.current.setValue('offset', 12);
    });
    expect(taken).toBe(false);
    // The offset has no handle, only its Options row: the reason stays.
    expect(hook.result.current.handles.map((h) => h.valueId)).toEqual([
      'length'
    ]);
    expect(hook.result.current.refusal).toMatch(
      /^12; The face is only 12 long\./
    );
    expect(hook.result.current.canFinish).toBe(false);
    act(() => {
      taken = hook.result.current.setValue('offset', 2);
    });
    expect(taken).toBe(true);
    expect(hook.result.current.refusal).toBeNull();
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
  });

  /** The thread command wired to its Options bar, as the app wires it. */
  function ThreadWithOptions(props: {
    options: UseInPlaceCommandOptions;
    edit?: InPlaceEditSeed;
  }) {
    const command = useInPlaceCommand(props.options);
    const started = useRef(false);
    useEffect(() => {
      if (started.current) return;
      started.current = true;
      if (props.edit) command.edit('thread', props.edit);
      else command.start('thread', [], [BOSS]);
    }, [command, props.edit]);
    const offset = command.values.offset ?? 0;
    return (
      <>
        {/* The length's chip keypad, as the app routes a typed entry. */}
        {[13, 8].map((length) => (
          <button
            key={length}
            type="button"
            onClick={() => command.setValue('length', length)}
          >
            {`Chip length ${length}`}
          </button>
        ))}
        <InPlaceCommandBar
          title="Thread"
          hint={command.hint}
          refusal={command.refusal}
          entryRefusals={command.entryRefusals}
          sessionId={command.sessionId}
          slots={command.slots}
          canFinish={command.canFinish}
          values={[
            {
              id: 'length',
              label: 'Length',
              text: String(command.values.length ?? 0),
              value: command.values.length ?? 0,
              min: 0
            },
            {
              id: 'offset',
              label: 'Offset',
              text: String(offset),
              value: offset,
              step: 0.1,
              min: 0
            }
          ]}
          onValueCommit={(id, text) => {
            // Unreadable, it is refused as the app refuses it.
            if (Number.isFinite(Number(text)))
              return command.setValue(id, Number(text));
            command.refuseValue(
              id,
              'Length was not applied: it does not read.'
            );
            return false;
          }}
          onValueRestore={command.dropRefusal}
          onDone={vi.fn()}
          onCancel={vi.fn()}
        />
      </>
    );
  }

  it('keeps a chip refusal when another Options entry is abandoned (third re-check)', async () => {
    render(<ThreadWithOptions options={setupOptions([], vi.fn())} />);
    const done = screen.getByRole('button', { name: /Done/ });
    const bar = () =>
      screen.getByRole('group', { name: 'Thread command' }).textContent ?? '';
    await waitFor(() => expect(done).toBeEnabled());
    // 1. Length 13 on its chip: refused, Done held.
    fireEvent.click(screen.getByRole('button', { name: 'Chip length 13' }));
    await waitFor(() => expect(done).toBeDisabled());
    expect(bar()).toContain('A thread here runs at most 12');
    // 2. Offset 12 typed in Options, refused, then abandoned by leaving.
    const field = screen.getByRole('textbox', { name: 'Offset' });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '12' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(bar()).toContain('The face is only 12 long');
    fireEvent.blur(field);
    expect(field).toHaveValue('0');
    // #2211: the field says why its entry was put back, and only there.
    const restored = screen.getByRole('alert');
    expect(restored).toHaveTextContent(
      'The face is only 12 long. 12 was not applied; Offset is 0 again.'
    );
    const barRefusal = () => bar().replace(restored.textContent ?? '', '');
    // 3. The length's refusal still stands: shown, and Done held.
    await waitFor(() =>
      expect(barRefusal()).toContain('A thread here runs at most 12')
    );
    expect(barRefusal()).not.toContain('The face is only 12 long');
    expect(done).toBeDisabled();
    // The length fixed on its chip: nothing refused, Done back.
    fireEvent.click(screen.getByRole('button', { name: 'Chip length 8' }));
    await waitFor(() => expect(done).toBeEnabled());
    expect(bar()).not.toContain('runs at most');
  });

  it('lets a refused Options entry go when its field is put back (second re-check #1)', async () => {
    render(<ThreadWithOptions options={setupOptions([], vi.fn())} />);
    const done = screen.getByRole('button', { name: /Done/ });
    await waitFor(() => expect(done).toBeEnabled());
    const field = screen.getByRole('textbox', { name: 'Offset' });
    const refuse = () => {
      fireEvent.focus(field);
      fireEvent.change(field, { target: { value: '12' } });
      fireEvent.keyDown(field, { key: 'Enter' });
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(done).toBeDisabled();
      expect(
        screen.getByRole('group', { name: 'Thread command' }).textContent
      ).toContain('The face is only 12 long');
    };
    // Escape puts the field back to 0: Done no longer waits on the 12.
    refuse();
    fireEvent.keyDown(field, { key: 'Escape' });
    fireEvent.blur(field);
    expect(field).toHaveValue('0');
    await waitFor(() => expect(done).toBeEnabled());
    // Leaving the field drops the refused entry the same way.
    refuse();
    fireEvent.blur(field);
    expect(field).toHaveValue('0');
    await waitFor(() => expect(done).toBeEnabled());
    // The held value entered again clears it too, though nothing changes.
    refuse();
    fireEvent.change(field, { target: { value: '0' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).not.toHaveAttribute('aria-invalid');
    await waitFor(() => expect(done).toBeEnabled());
  });

  it('says the limit for a length typed two ways, both refused (fourth re-check of #3181)', async () => {
    render(<ThreadWithOptions options={setupOptions([], vi.fn())} />);
    const done = screen.getByRole('button', { name: /Done/ });
    await waitFor(() => expect(done).toBeEnabled());
    const field = screen.getByRole('textbox', { name: 'Length' });
    fireEvent.focus(field);
    for (const text of ['12.01', '12.010']) {
      fireEvent.change(field, { target: { value: text } });
      fireEvent.keyDown(field, { key: 'Enter' });
      expect(done).toBeDisabled();
    }
    fireEvent.blur(field);
    expect(screen.getByRole('alert')).toHaveTextContent(
      "A thread here runs at most 12, to the face's far end. 12.010 was not applied; Length is 12 again."
    );
    await waitFor(() => expect(done).toBeEnabled());
  });

  /** An edit of a thread held 10 long on the 12 long boss. */
  const THREAD_EDIT: InPlaceEditSeed = {
    featureId: 'feat_t' as FeatureId,
    nodeId: 'node_t',
    name: 'Thread 1',
    data: {
      featureKind: 'thread',
      targetBodyId: BOSS.bodyId
    } as InPlaceEditSeed['data'],
    resultBodyId: BODY,
    ownBodyIds: [BODY],
    slots: {
      profiles: [],
      axisId: null,
      path: [],
      guide: [],
      faces: [BOSS],
      bodies: [],
      plane: null,
      edges: []
    },
    values: { length: 10, offset: 0 },
    raws: {},
    touched: ['length'],
    options: {},
    axes: [],
    choices: {},
    lockedOptions: [],
    notice: null
  };

  it("says a length's own reason once its body is gone (fourth re-check of #3181)", () => {
    const seed = THREAD_EDIT;
    let live = seed;
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      geometrySettled: true,
      reseed: () => ({ tool: 'thread', seed: live })
    };
    const { rerender } = render(
      <ThreadWithOptions options={options} edit={seed} />
    );
    const field = screen.getByRole('textbox', { name: 'Length' });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '2 +' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    live = { ...seed, targetMissing: MISSING_BODY };
    rerender(
      <ThreadWithOptions options={{ ...options, baseVersion: 2 }} edit={seed} />
    );
    const missing = editTargetMissingSentence(MISSING_BODY, 'thread')!;
    const bar = screen.getByRole('group', { name: 'Thread command' });
    expect(bar).toHaveTextContent(missing);
    fireEvent.blur(field);
    const note = screen.getByRole('alert');
    expect(note).toHaveTextContent(
      'Length was not applied: it does not read. 2 + was not applied; Length is 10 again.'
    );
    expect(note).not.toHaveTextContent(missing);
  });

  it('holds Done on a refused chip while its face is rebuilt (fifth re-check of #3181)', async () => {
    const faceAt = (hash: number): FacePick => ({
      ...BOSS,
      hash,
      topologyId: `f${hash}`,
      reference: {
        kind: 'face',
        producingFeatureId: 'feat_boss' as FeatureId,
        lineageName: 'boss.side',
        currentHash: hash,
        witnessVersion: 1,
        witness: {} as FaceTopologyReferenceV5['witness']
      }
    });
    const on = (face: FacePick): InPlaceEditSeed => ({
      ...THREAD_EDIT,
      slots: { ...THREAD_EDIT.slots, faces: [face] }
    });
    let live = on(faceAt(31));
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      geometrySettled: true,
      reseed: () => ({ tool: 'thread', seed: live })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() => hook.result.current.edit('thread', live));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.setValue('length', 13);
    });
    expect(hook.result.current.canFinish).toBe(false);
    live = on(faceAt(77));
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.slots.faces[0]?.hash).toBe(77);
    // Time for the preview of the rebuilt face to land.
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(hook.result.current.refusal).toMatch(/^13; A thread here runs/);
    expect(hook.result.current.canFinish).toBe(false);
    expect(hook.result.current.done()).toBe(false);
  });

  it('holds Done on a refused draft while a collaborator changes the value held (fifth re-check of #3181)', async () => {
    let live = THREAD_EDIT;
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      geometrySettled: true,
      reseed: () => ({ tool: 'thread', seed: live })
    };
    const { rerender } = render(
      <ThreadWithOptions options={options} edit={THREAD_EDIT} />
    );
    const done = screen.getByRole('button', { name: /Done/ });
    await waitFor(() => expect(done).toBeEnabled());
    const field = screen.getByRole('textbox', { name: 'Length' });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '13' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(done).toBeDisabled();
    live = { ...THREAD_EDIT, values: { length: 9, offset: 0 } };
    rerender(
      <ThreadWithOptions
        options={{ ...options, baseVersion: 2 }}
        edit={THREAD_EDIT}
      />
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(field).toHaveValue('13');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(done).toBeDisabled();
    // Given up on leaving, it says what the field holds now, and lets go.
    fireEvent.blur(field);
    expect(screen.getByRole('alert')).toHaveTextContent(
      "A thread here runs at most 12, to the face's far end. 13 was not applied; Length is 9 again."
    );
    await waitFor(() => expect(done).toBeEnabled());
  });

  it('holds Done on a refused length until it is resolved (#2211)', async () => {
    const { hook } = setup();
    act(() => hook.result.current.start('thread', [], [BOSS]));
    await waitFor(() => expect(hook.result.current.values.length).toBe(12));
    act(() => {
      hook.result.current.setValue('length', 13);
    });
    const refused = [
      {
        valueId: 'length',
        message: "13; A thread here runs at most 12, to the face's far end."
      }
    ];
    // Neither the length following its offset nor another face resolves it.
    act(() => {
      hook.result.current.setValue('offset', 3);
    });
    expect(hook.result.current.values.length).toBe(9);
    expect(hook.result.current.entryRefusals).toEqual(refused);
    act(() => {
      hook.result.current.pickFace({ ...BOSS, hash: BOSS.hash + 1 });
    });
    expect(hook.result.current.entryRefusals).toEqual(refused);
    expect(hook.result.current.canFinish).toBe(false);
    // Closing the tool does.
    act(() => void hook.result.current.cancel());
    expect(hook.result.current.entryRefusals).toEqual([]);
  });

  it('drops the refusal of a chip when it is reopened and canceled, and only then (fourth re-check)', async () => {
    const { hook } = setup();
    act(() => hook.result.current.start('thread', [], [BOSS]));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    // Length 13 entered on its chip: refused. The app then puts the chip's
    // baseline back, which leaves the refusal standing.
    act(() => {
      hook.result.current.setValue('length', 13);
    });
    act(() => {
      hook.result.current.restoreValue('length', 12, undefined, false);
    });
    expect(hook.result.current.refusal).toMatch(/^13; A thread here runs/);
    expect(hook.result.current.canFinish).toBe(false);
    // An offset refused in Options as well: its refusal is its own.
    act(() => {
      hook.result.current.setValue('offset', 12);
    });
    expect(hook.result.current.refusal).toMatch(/^12; The face is only/);
    // The length chip reopened and canceled (Escape, untyped): its refusal
    // goes, and only its own; the offset's still holds Done.
    act(() => {
      cancelCommandChipEntry(
        hook.result.current,
        'length',
        12,
        undefined,
        false
      );
    });
    expect(hook.result.current.refusal).toMatch(/^12; The face is only/);
    expect(hook.result.current.canFinish).toBe(false);
    expect(hook.result.current.values.length).toBe(12);
    act(() => {
      hook.result.current.dropRefusal('offset');
    });
    expect(hook.result.current.refusal).toBeNull();
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
  });

  const MISSING_BODY = {
    family: 'reference' as const,
    category: 'invalid_input',
    code: 'target_body_unavailable'
  };
  const BLOCKED_CHAMFER: InPlaceEditSeed = {
    featureId: 'feat_c' as FeatureId,
    nodeId: 'node_c',
    name: 'Chamfer 1',
    data: {
      featureKind: 'chamfer',
      targetBodyId: 'body_gone' as BodyId,
      edgeHashes: [4],
      distance: 1
    },
    resultBodyId: 'body_gone' as BodyId,
    ownBodyIds: [],
    slots: {
      profiles: [],
      axisId: null,
      path: [],
      guide: [],
      faces: [],
      bodies: [],
      plane: null,
      edges: []
    },
    values: { distance: 1, angle: 45, distance2: 1 },
    raws: {},
    touched: ['distance'],
    options: { shape: 'equal' },
    axes: [],
    choices: {},
    lockedOptions: [],
    notice: null,
    targetMissing: MISSING_BODY
  };

  // A chamfer whose body is not built (its typed `target_body_unavailable`):
  // the edit opened in edge-pick mode over a viewport without that body.
  it('opens a chamfer edit with no body as a typed refusal, picking nothing', async () => {
    const missing = MISSING_BODY;
    const seed = BLOCKED_CHAMFER;
    const { hook, built } = setup();
    act(() => hook.result.current.edit('chamfer', seed));
    expect(hook.result.current.refusal).toBe(
      editTargetMissingSentence(missing, 'chamfer')
    );
    expect(hook.result.current.refusal).not.toMatch(/click the edges/i);
    expect(hook.result.current.request).toBeNull();
    expect(hook.result.current.canFinish).toBe(false);
    // No pick mode for the viewer, and a click on another body's edge is
    // refused rather than retargeting the chamfer.
    expect(hook.result.current.spec?.edgeMode).toBeUndefined();
    let taken = true;
    act(() => {
      taken = hook.result.current.pickEdge({
        bodyId: BODY,
        hash: 7,
        topologyId: 'e7'
      });
    });
    expect(taken).toBe(false);
    expect(hook.result.current.slots.edges).toEqual([]);
    expect(hook.result.current.canFinish).toBe(false);
    expect(built).toEqual([]);
  });

  // A blocked edit followed the seed it was armed with for the rest of its
  // session: a body restored while it was open (its feature resumed, the
  // rollback marker moved past it) still showed the refusal until reopened.
  it('unblocks a chamfer edit once its body is built again, and blocks it once lost', () => {
    const edge = { bodyId: BODY, hash: 4, topologyId: 'e4' };
    const restored: InPlaceEditSeed = {
      ...BLOCKED_CHAMFER,
      slots: { ...BLOCKED_CHAMFER.slots, edges: [edge] }
    };
    delete restored.targetMissing;
    let live: InPlaceEditSeed = BLOCKED_CHAMFER;
    const built: InPlaceRequest[] = [];
    const options: UseInPlaceCommandOptions = {
      ...setupOptions(built, vi.fn()),
      baseVersion: 1,
      geometrySettled: true,
      reseed: () => ({ tool: 'chamfer', seed: live })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() => hook.result.current.edit('chamfer', BLOCKED_CHAMFER));
    const blocked = editTargetMissingSentence(MISSING_BODY, 'chamfer');
    expect(hook.result.current.refusal).toBe(blocked);

    // The body's feature is resumed: the model rebuilds with it.
    live = restored;
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.refusal).not.toBe(blocked);
    // The edit picks again, and takes the stored edge the model resolves.
    expect(hook.result.current.spec?.edgeMode).toBe('many');
    expect(hook.result.current.slots.edges).toEqual([edge]);
    expect(hook.result.current.request).not.toBeNull();
    // Still the same edit, not a new one.
    expect(hook.result.current.editing).toBe(BLOCKED_CHAMFER);
    let taken = false;
    act(() => {
      taken = hook.result.current.pickEdge({
        bodyId: BODY,
        hash: 7,
        topologyId: 'e7'
      });
    });
    expect(taken).toBe(true);

    // Suppressed again: the edit blocks once more, without reopening, and
    // the edge just picked builds nothing.
    live = BLOCKED_CHAMFER;
    hook.rerender({ ...options, baseVersion: 3 });
    expect(hook.result.current.refusal).toBe(blocked);
    expect(hook.result.current.request).toBeNull();
    expect(hook.result.current.spec?.edgeMode).toBeUndefined();
  });

  // A model change while Done was validating was skipped (the session holds
  // still) and never read again: refused, the edit stayed open on its old
  // picks and missed a body lost meanwhile until the next model change.
  it('reads a model change made during a refused Done once it settles', async () => {
    const edge = { bodyId: BODY, hash: 4, topologyId: 'e4' };
    const valid: InPlaceEditSeed = {
      ...BLOCKED_CHAMFER,
      slots: { ...BLOCKED_CHAMFER.slots, edges: [edge] }
    };
    delete valid.targetMissing;
    let live: InPlaceEditSeed = valid;
    const commit = vi.fn();
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], commit),
      baseVersion: 1,
      geometrySettled: true,
      reseed: () => ({ tool: 'chamfer', seed: live })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() => hook.result.current.edit('chamfer', valid));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.done();
    });
    expect(commit).toHaveBeenCalledTimes(1);
    // The body's feature is suppressed while Done validates: held still.
    live = BLOCKED_CHAMFER;
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.slots.edges).toEqual([edge]);
    // Refused: the edit stays open, on the model as it is now.
    act(() => hook.result.current.settleEdit(valid, false));
    expect(hook.result.current.editing).toBe(valid);
    expect(hook.result.current.refusal).toBe(
      editTargetMissingSentence(MISSING_BODY, 'chamfer')
    );
    expect(hook.result.current.request).toBeNull();
    expect(hook.result.current.canFinish).toBe(false);
  });

  // A blocked Mirror still offered its plane: a datum plane clicked in
  // History replaced the stored one while the bar said there was nothing to
  // pick, and once the source was resumed the edit committed that plane.
  it('takes no plane or axis pick while blocked', () => {
    const stored = {
      kind: 'datum' as const,
      featureId: 'plane_1' as FeatureId
    };
    const blocked: InPlaceEditSeed = {
      ...BLOCKED_CHAMFER,
      name: 'Mirror 1',
      data: {
        featureKind: 'mirror',
        targetBodyId: 'body_gone' as BodyId,
        plane: { type: 'datum', datumFeatureId: 'plane_1' as FeatureId }
      } as never,
      slots: { ...BLOCKED_CHAMFER.slots, plane: stored },
      values: { offset: 0 },
      touched: [],
      options: {},
      targetMissing: { ...MISSING_BODY, code: 'mirror_source_unavailable' }
    };
    const { hook } = setup();
    act(() => hook.result.current.edit('mirror', blocked));
    expect(hook.result.current.refusal).toBe(
      editTargetMissingSentence(blocked.targetMissing!, 'mirror')
    );
    // The host is offered no plane, axis, curve or profile to route a
    // click to.
    expect(hook.result.current.spec?.wantsPlane).toBeUndefined();
    expect(hook.result.current.spec?.planeFromEdges).toBeUndefined();
    expect(hook.result.current.spec?.axisPicks).toBeUndefined();
    expect(hook.result.current.spec?.wantsAxis).toBe(false);
    expect(hook.result.current.spec?.wantsPath).toBe(false);
    expect(hook.result.current.spec?.profileMode).toBe('none');
    // And a pick routed anyway is refused, the stored plane kept.
    let taken = true;
    act(() => {
      taken = hook.result.current.pickPlane({
        kind: 'datum',
        featureId: 'plane_2' as FeatureId
      });
    });
    expect(taken).toBe(false);
    act(() => {
      taken = hook.result.current.pickPlaneEdge({ refused: 'curved-edge' });
    });
    expect(taken).toBe(false);
    act(() => hook.result.current.pickAxis('world-z'));
    expect(hook.result.current.slots.plane).toEqual(stored);
    expect(hook.result.current.slots.axis).toBeNull();
  });

  /** A stored partial thread, 10 long from 2 up, reopened from History. */
  const STORED: InPlaceEditSeed = {
    featureId: 'feat_t' as FeatureId,
    nodeId: 'node_t',
    name: 'Thread 1',
    data: {
      featureKind: 'thread',
      targetBodyId: 'body_a' as BodyId,
      faceHash: 31,
      profile: 'printable',
      clearance: 0.1,
      length: 10,
      offset: 2
    },
    resultBodyId: BODY,
    ownBodyIds: [BODY],
    slots: {
      profiles: [],
      axisId: null,
      path: [],
      guide: [],
      faces: [{ ...BOSS, point: undefined }],
      bodies: [],
      plane: null,
      edges: []
    },
    values: { length: 10, offset: 2 },
    raws: {},
    touched: ['length', 'offset'],
    options: {
      profile: 'printable',
      size: 'auto',
      fit: 'print',
      chamfer: 'none',
      hand: 'right'
    },
    axes: [],
    choices: {},
    lockedOptions: [],
    notice: null
  };

  it('keeps an existing printing advisory visible while editing its thread', async () => {
    const base = fakeDocument(true);
    const advisory: FeatureWarning = {
      featureId: STORED.featureId,
      featureName: STORED.name,
      kind: 'advisory',
      message: 'Feature "Thread 1": The crest is narrow.'
    };
    base.derived.warnings = [advisory.message];
    base.derived.featureWarnings = [advisory];
    const { hook } = setup({
      baseDocument: () => base,
      derive: async () => base.derived
    });
    act(() => hook.result.current.edit('thread', STORED));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(hook.result.current.hint).toContain('Note: The crest is narrow.');
    expect(hook.result.current.refusal).toBeNull();
  });

  // #2178: a gear's thin-tip and thin-rim advice quoted a bare stored-unit
  // number in the preview note, which an inch view read as inches.
  it.each([
    [
      undefined,
      'Note: The tooth tips are thin (0.0846124 mm wide). · The rim under the teeth is thin (0.51 mm).'
    ],
    [
      'inch',
      'Note: The tooth tips are thin (0.00333 in wide). · The rim under the teeth is thin (0.02008 in).'
    ]
  ] as const)(
    "writes a gear's thin-tip and thin-rim advice with its unit (display %s)",
    async (displayUnits, note) => {
      const advice = (message: string): FeatureWarning => ({
        featureId: 'feature_preview' as FeatureId,
        featureName: 'Gear 1',
        kind: 'advisory',
        message: `Feature "Gear 1": ${message}`
      });
      const entries = [
        advice('The tooth tips are thin (0.0846124 wide).'),
        advice('The rim under the teeth is thin (0.51).')
      ];
      const { hook } = setup({
        units: 'mm',
        ...(displayUnits ? { displayUnits } : {}),
        derive: async () => ({
          ...fakeDocument(true).derived,
          warnings: entries.map((entry) => entry.message),
          featureWarnings: entries
        })
      });
      act(() => hook.result.current.start('gear'));
      act(() => {
        hook.result.current.pickPlane({
          kind: 'principal',
          plane: 'XY',
          origin: { x: 0, y: 0, z: 0 },
          normal: { x: 0, y: 0, z: 1 }
        });
      });
      await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
      expect(hook.result.current.hint).toContain(note);
    }
  );

  it('blocks an edited thread that still has its baseline failure despite a pass-through body', async () => {
    const base = fakeDocument(true);
    const failure: FeatureWarning = {
      featureId: STORED.featureId,
      featureName: STORED.name,
      kind: 'build-failed',
      message: 'Feature "Thread 1": The thread did not build.'
    };
    base.derived.warnings = [failure.message];
    base.derived.featureWarnings = [failure];
    const { hook } = setup({
      baseDocument: () => base,
      derive: async () => base.derived
    });
    act(() => hook.result.current.edit('thread', STORED));
    await waitFor(() =>
      expect(hook.result.current.refusal).toContain('thread did not build')
    );
    expect(hook.result.current.canFinish).toBe(false);
  });

  it('keeps a stored length that reaches the face end, refusing an offset that would cut it (second re-check #2)', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.edit('thread', STORED));
    // Untouched, it goes back as stored.
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({
        thread: { length: 10, offset: 2 }
      })
    );
    let taken = true;
    act(() => {
      taken = hook.result.current.setValue('offset', 3);
    });
    expect(taken).toBe(false);
    expect(hook.result.current.refusal).toMatch(
      /^3; With the length at 10, the offset can be at most 2\./
    );
    expect(hook.result.current.values.length).toBe(10);
    expect(hook.result.current.values.offset).toBe(2);
    // A smaller offset keeps the stored length as stored.
    act(() => {
      taken = hook.result.current.setValue('offset', 1);
    });
    expect(taken).toBe(true);
    expect(hook.result.current.values.length).toBe(10);
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({
        thread: { length: 10, offset: 1 }
      })
    );
  });

  it('refuses an offset a length expression cannot follow, and keeps the expression (second re-check #3)', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('thread', [], [BOSS]));
    await waitFor(() => expect(hook.result.current.values.length).toBe(12));
    let taken = false;
    act(() => {
      taken = hook.result.current.setValue('length', 12, 'face_h');
    });
    expect(taken).toBe(true);
    // Typed as an expression, it is stored as written, even at the end.
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({ thread: { length: 'face_h' } })
    );
    act(() => {
      taken = hook.result.current.setValue('offset', 3);
    });
    expect(taken).toBe(false);
    expect(hook.result.current.refusal).toMatch(
      /^3; The length is face_h \(12\), so the offset can be at most 0; change the length too\./
    );
    expect(hook.result.current.values.length).toBe(12);
    expect(hook.result.current.raws.length).toBe('face_h');
    expect(built.at(-1)).toMatchObject({ thread: { length: 'face_h' } });
    expect(
      (built.at(-1) as { thread: { offset?: number } }).thread.offset
    ).toBeUndefined();
  });
});

describe('Options-only refusals in another tool (gear)', () => {
  it('keeps a refused Options value until it is taken or its row hides', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('gear'));
    act(() => hook.result.current.setOption('gearType', 'worm'));
    let taken = true;
    act(() => {
      taken = hook.result.current.setValue('starts', 20);
    });
    expect(taken).toBe(false);
    expect(hook.result.current.refusal).toMatch(/^20; /);
    // A choice that hides the row lets the refusal go, as a hidden chip's.
    act(() => hook.result.current.setOption('gearType', 'spur'));
    expect(hook.result.current.refusal).toBeNull();
    // A row that stays shown keeps it until a value is taken.
    act(() => {
      taken = hook.result.current.setValue('pressureAngleDeg', 60);
    });
    expect(taken).toBe(false);
    expect(hook.result.current.refusal).toMatch(/^60; /);
    act(() => {
      taken = hook.result.current.setValue('pressureAngleDeg', 25);
    });
    expect(taken).toBe(true);
    expect(hook.result.current.refusal).toBeNull();
  });
});

// A value whose label opens with the tool's last word is named once:
// "Solid offset", not "Solid offset offset"; "Draft", not "Draft draft".
describe('a refused typed value names its tool once', () => {
  const FACE: FacePick = {
    bodyId: 'body_a' as BodyId,
    hash: 11,
    topologyId: 'f11',
    surfaceType: 'plane',
    normal: { x: 0, y: 0, z: 1 },
    centroid: { x: 10, y: 5, z: 4 },
    point: { x: 12, y: 6, z: 4 }
  };

  it.each([
    ['solid-offset', 'distance', -1, '-1; Solid offset takes more than 0.'],
    ['draft', 'angle', 90, '90; Draft takes more than -90° and less than 90°.']
  ] as const)('%s', (tool, valueId, value, message) => {
    const { hook } = setup();
    act(() => hook.result.current.start(tool, [], [FACE]));
    let accepted = true;
    act(() => {
      accepted = hook.result.current.setValue(valueId, value);
    });
    expect(accepted).toBe(false);
    expect(hook.result.current.refusal).toBe(message);
  });
});

describe('useInPlaceCommand: hole step chips', () => {
  const FACE: FacePick = {
    bodyId: 'body_a' as BodyId,
    hash: 11,
    topologyId: 'f11',
    surfaceType: 'plane',
    normal: { x: 0, y: 0, z: 1 },
    centroid: { x: 10, y: 5, z: 4 },
    point: { x: 12, y: 6, z: 4 }
  };

  it('sizes an unset step from the bore and keeps one the user set', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('hole', [], [FACE]));
    act(() => hook.result.current.setOption('style', 'counterbore'));
    expect(hook.result.current.handles.map((handle) => handle.valueId)).toEqual(
      ['diameter', 'counterboreDiameter', 'counterboreDepth']
    );
    act(() => {
      hook.result.current.setValue('diameter', 4);
    });
    await waitFor(() =>
      expect(hook.result.current.values.counterboreDiameter).toBe(7.2)
    );
    expect(hook.result.current.values.counterboreDepth).toBe(2);
    act(() => {
      hook.result.current.setValue('counterboreDepth', 3, 'cb_depth');
    });
    act(() => {
      hook.result.current.setValue('diameter', 5);
    });
    await waitFor(() =>
      expect(hook.result.current.values.counterboreDiameter).toBe(9)
    );
    expect(hook.result.current.raws.counterboreDepth).toBe('cb_depth');
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({
        state: {
          value: {
            style: 'counterbore',
            diameter: '5',
            counterboreDiameter: '9',
            counterboreDepth: 'cb_depth'
          }
        }
      })
    );
  });

  it('a refused entry holds Done until a value is taken, then clears', async () => {
    const { hook } = setup();
    act(() => hook.result.current.start('hole', [], [FACE]));
    act(() => hook.result.current.setOption('style', 'countersink'));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    let accepted = true;
    act(() => {
      accepted = hook.result.current.setValue('countersinkAngleDeg', 180);
    });
    expect(accepted).toBe(false);
    // The chip is back on the value before; Done must not commit that as
    // if it were what was typed.
    expect(hook.result.current.refusal).toMatch(/takes/);
    expect(hook.result.current.canFinish).toBe(false);
    // The value that was there before, typed again, is taken and clears it.
    act(() => {
      accepted = hook.result.current.setValue(
        'countersinkAngleDeg',
        hook.result.current.values.countersinkAngleDeg ?? 90
      );
    });
    expect(accepted).toBe(true);
    expect(hook.result.current.refusal).toBeNull();
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
  });

  it('another value changing leaves a refused entry holding Done', async () => {
    const { hook } = setup();
    act(() => hook.result.current.start('hole', [], [FACE]));
    act(() => hook.result.current.setOption('style', 'countersink'));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.setValue('countersinkAngleDeg', 180);
    });
    act(() => {
      hook.result.current.setValue('diameter', 8);
    });
    expect(hook.result.current.refusal).toMatch(/countersink angle/);
    expect(hook.result.current.canFinish).toBe(false);
  });

  it('an option that leaves the refused value shown keeps Done held', async () => {
    const { hook } = setup();
    act(() => hook.result.current.start('hole', [], [FACE]));
    act(() => hook.result.current.setOption('style', 'countersink'));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.setValue('countersinkAngleDeg', 180);
    });
    // Blind depth changes the hole but still shows the refused angle.
    act(() => hook.result.current.setOption('depthMode', 'blind'));
    expect(hook.result.current.refusal).toMatch(/countersink angle/);
    expect(hook.result.current.canFinish).toBe(false);
  });

  it('a style that hides the refused value lets Done go', async () => {
    const { hook } = setup();
    act(() => hook.result.current.start('hole', [], [FACE]));
    act(() => hook.result.current.setOption('style', 'countersink'));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.setValue('countersinkAngleDeg', 180);
    });
    expect(hook.result.current.canFinish).toBe(false);
    act(() => hook.result.current.setOption('style', 'simple'));
    expect(hook.result.current.refusal).toBeNull();
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
  });

  it('a countersink shows its diameter and angle chips', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('hole', [], [FACE]));
    act(() => hook.result.current.setOption('style', 'countersink'));
    expect(hook.result.current.handles.map((handle) => handle.valueId)).toEqual(
      ['diameter', 'countersinkDiameter', 'countersinkAngleDeg']
    );
    // The angle is the full included angle, strictly inside 0°–180°.
    let accepted = true;
    act(() => {
      accepted = hook.result.current.setValue(
        'countersinkAngleDeg',
        180,
        '180'
      );
    });
    expect(accepted).toBe(false);
    expect(hook.result.current.refusal).toMatch(
      /more than 0° and less than 180°/
    );
    // Any angle inside the open interval is the card's, decimals included.
    act(() => {
      accepted = hook.result.current.setValue(
        'countersinkAngleDeg',
        0.5,
        '0.5'
      );
    });
    expect(accepted).toBe(true);
    // A typed end of the open range is refused too, not nudged inside it.
    act(() => {
      accepted = hook.result.current.setValue('countersinkAngleDeg', 180);
    });
    expect(accepted).toBe(false);
    expect(hook.result.current.values.countersinkAngleDeg).toBe(0.5);
    expect(hook.result.current.refusal).toBe(
      '180; Hole countersink angle takes more than 0° and less than 180°.'
    );
    // Every value strictly inside the open range is taken as typed.
    act(() => {
      accepted = hook.result.current.setValue(
        'countersinkAngleDeg',
        179.9999995
      );
    });
    expect(accepted).toBe(true);
    expect(hook.result.current.values.countersinkAngleDeg).toBe(179.9999995);
    // A step's sizes take any positive value, as the card did.
    act(() => {
      accepted = hook.result.current.setValue('countersinkDiameter', 0.005);
    });
    expect(accepted).toBe(true);
    expect(hook.result.current.values.countersinkDiameter).toBe(0.005);
  });

  it('a canceled chip entry leaves the step following the bore', async () => {
    const { hook } = setup();
    act(() => hook.result.current.start('hole', [], [FACE]));
    act(() => hook.result.current.setOption('style', 'counterbore'));
    // The keypad previews what is typed, then Escape puts the value back.
    act(() => hook.result.current.previewValue('counterboreDiameter', 14));
    expect(hook.result.current.touched).toContain('counterboreDiameter');
    act(() =>
      hook.result.current.restoreValue(
        'counterboreDiameter',
        10.8,
        undefined,
        false
      )
    );
    act(() => {
      hook.result.current.setValue('diameter', 4);
    });
    await waitFor(() =>
      expect(hook.result.current.values.counterboreDiameter).toBe(7.2)
    );

    // The bore moves while the step's keypad is open, then Escape: the step,
    // still unset, takes the default as it stands now.
    act(() => hook.result.current.previewValue('counterboreDiameter', 14));
    act(() => {
      hook.result.current.setValue('diameter', 5);
    });
    act(() =>
      hook.result.current.restoreValue(
        'counterboreDiameter',
        7.2,
        undefined,
        false
      )
    );
    expect(hook.result.current.values.counterboreDiameter).toBe(9);
  });
});

describe('a draft hinge placed by a click', () => {
  const face = (hash: number, point?: { x: number; y: number; z: number }) => ({
    bodyId: 'body_a' as BodyId,
    hash,
    topologyId: `f${hash}`,
    surfaceType: 'plane',
    normal: { x: 1, y: 0, z: 0 },
    centroid: { x: 0, y: 0, z: hash },
    ...(point ? { point } : {})
  });

  it('a drafted face clicked again takes the hinge instead of leaving', () => {
    const { hook } = setup();
    // As an edit seeds them: the faces, no clicked point.
    act(() => hook.result.current.start('draft', [], [face(1), face(2)]));
    act(() => hook.result.current.setOption('neutral', 'point'));
    act(() => {
      hook.result.current.pickFace(face(2, { x: 5, y: 6, z: 7 }));
    });
    expect(hook.result.current.slots.faces.map((f) => f.hash)).toEqual([1, 2]);
    expect(hook.result.current.slots.faces[1]?.point).toEqual({
      x: 5,
      y: 6,
      z: 7
    });
    // The latest click is the hinge: no other face keeps a point.
    act(() => {
      hook.result.current.pickFace(face(1, { x: 1, y: 1, z: 1 }));
    });
    expect(hook.result.current.slots.faces.map((f) => f.point ?? null)).toEqual(
      [{ x: 1, y: 1, z: 1 }, null]
    );
    // Without a clicked hinge, a picked face clicked again leaves the set.
    act(() => hook.result.current.setOption('neutral', 'base'));
    act(() => {
      hook.result.current.pickFace(face(1, { x: 1, y: 1, z: 1 }));
    });
    expect(hook.result.current.slots.faces.map((f) => f.hash)).toEqual([2]);
  });
});

describe('a box sweep into a face-list command', () => {
  const face = (bodyId: string, hash: number) =>
    ({ bodyId: bodyId as BodyId, hash, topologyId: `f${hash}` }) as FacePick;

  it('keeps the picked body and adds only new faces', () => {
    expect(
      mergeSweptFaces(
        [face('a', 1)],
        [face('a', 1), face('a', 2), face('b', 3), face('b', 4)]
      ).map((f) => f.hash)
    ).toEqual([1, 2]);
  });

  it('takes the body the sweep caught most of when nothing is picked', () => {
    expect(
      mergeSweptFaces([], [face('a', 1), face('b', 2), face('b', 3)]).map(
        (f) => f.hash
      )
    ).toEqual([2, 3]);
  });
});

describe('review: option and plane resets', () => {
  const BODY_PICK = {
    bodyId: 'body_a' as BodyId,
    min: { x: 0, y: 0, z: 0 },
    max: { x: 20, y: 10, z: 4 }
  };
  const YZ = {
    kind: 'principal' as const,
    plane: 'YZ' as const,
    origin: { x: 0, y: 0, z: 0 },
    normal: { x: 1, y: 0, z: 0 }
  };
  const XZ = {
    kind: 'principal' as const,
    plane: 'XZ' as const,
    origin: { x: 0, y: 0, z: 0 },
    normal: { x: 0, y: 1, z: 0 }
  };

  it('a new plane drops a typed offset, not only its value', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('mirror', [], [], [BODY_PICK]));
    act(() => {
      hook.result.current.pickPlane(YZ);
    });
    act(() => {
      hook.result.current.setValue('offset', 5, 'width / 4');
    });
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({
        state: { value: { origin: { x: '(width / 4)' } } }
      })
    );
    act(() => {
      hook.result.current.pickPlane(XZ);
    });
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({
        state: { value: { origin: { x: '0', y: '0', z: '0' } } }
      })
    );
  });

  it("a grid's two directions trade places instead of matching", () => {
    const { hook } = setup();
    act(() => hook.result.current.start('grid-pattern', [], [], [BODY_PICK]));
    act(() => hook.result.current.setOption('axis2', 'x'));
    expect(hook.result.current.options).toMatchObject({
      axis: 'y',
      axis2: 'x'
    });
  });
});

describe("a new pattern's spacing", () => {
  const BLOCK: BodyPick = {
    bodyId: 'body_block' as BodyId,
    min: { x: 0, y: 0, z: 0 },
    max: { x: 30, y: 10, z: 60 }
  };
  const row = () => setup({ units: 'mm' });

  it('is built once, at the spacing that clears the body', async () => {
    const { hook, built } = row();
    act(() => hook.result.current.start('linear-pattern', [], [], [BLOCK]));
    expect(hook.result.current.values).toMatchObject({ spacing: 40, count: 3 });
    expect(hook.result.current.touched).toEqual([]);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    // Never the tool's own 20 first: those copies are one solid to union.
    expect(
      built.map((request) => 'spacing' in request && request.spacing)
    ).toEqual([40]);
  });

  it('is built once for a body picked after the tool too', async () => {
    const { hook, built } = row();
    act(() => hook.result.current.start('grid-pattern'));
    expect(hook.result.current.values).toMatchObject({
      spacing: 20,
      spacing2: 20
    });
    act(() => void hook.result.current.pickBody(BLOCK));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(built).toHaveLength(1);
    expect(built[0]).toMatchObject({ spacing: 40, spacing2: 20 });
  });

  it('starts from 20 mm in any unit before anything is picked', () => {
    for (const [units, spacing] of [
      ['mm', 20],
      ['cm', 2],
      ['inch', 1],
      ['m', 0.02]
    ] as const) {
      const { hook } = setup({ units });
      act(() => hook.result.current.start('linear-pattern'));
      expect(hook.result.current.values).toMatchObject({
        spacing,
        total: 2 * spacing
      });
      act(() => hook.result.current.start('grid-pattern'));
      expect(hook.result.current.values).toMatchObject({
        spacing,
        spacing2: spacing
      });
      act(() => hook.result.current.start('path-pattern'));
      expect(hook.result.current.values).toMatchObject({ spacing });
      hook.unmount();
    }
  });

  it('shares a path out once it is picked, and is built there only', async () => {
    const PATH = 'sketch_path' as SketchId;
    const { hook, built } = setup({
      units: 'mm',
      sketchPath: () => ({
        basis: {
          origin: { x: 0, y: 0, z: 0 },
          u: { x: 1, y: 0, z: 0 },
          v: { x: 0, y: 1, z: 0 },
          normal: { x: 0, y: 0, z: 1 }
        },
        curves: [
          {
            kind: 'line',
            id: 'l_a',
            start: { x: 0, y: -5 },
            end: { x: 120, y: -5 }
          }
        ]
      })
    });
    act(() => hook.result.current.start('path-pattern', [], [], [BLOCK]));
    expect(hook.result.current.values.spacing).toBe(20);
    act(() => {
      hook.result.current.pickCurve({ sketchId: PATH, entityId: 'l_a' });
    });
    expect(hook.result.current.values.spacing).toBe(60);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(
      built.map((request) => 'spacing' in request && request.spacing)
    ).toEqual([60]);
    // One more copy closes them up; a spacing the user sets stays.
    act(() => {
      hook.result.current.setValue('count', 4);
    });
    expect(hook.result.current.values.spacing).toBe(40);
    act(() => {
      hook.result.current.setValue('spacing', 25);
    });
    act(() => {
      hook.result.current.setValue('count', 3);
    });
    expect(hook.result.current.values.spacing).toBe(25);
    // Let go again (its entry canceled), it is the start as it stands now.
    act(() =>
      hook.result.current.restoreValue('spacing', 40, undefined, false)
    );
    expect(hook.result.current.values.spacing).toBe(60);
    expect(hook.result.current.request).toMatchObject({ spacing: 60 });
  });

  it('follows the direction until it is set, then stays', () => {
    const { hook } = row();
    act(() => hook.result.current.start('linear-pattern', [], [], [BLOCK]));
    act(() => hook.result.current.setOption('axis', 'z'));
    expect(hook.result.current.values.spacing).toBe(75);
    act(() => {
      hook.result.current.pickDirection({ x: 0, y: 1, z: 0 });
    });
    expect(hook.result.current.options.axis).toBe('y');
    expect(hook.result.current.values.spacing).toBe(20);
    act(() => {
      hook.result.current.setValue('spacing', 12);
    });
    act(() => hook.result.current.setOption('axis', 'z'));
    expect(hook.result.current.values.spacing).toBe(12);
  });

  it('is shared by Total length, which a count makes longer until it is set', () => {
    const { hook } = row();
    act(() => hook.result.current.start('linear-pattern', [], [], [BLOCK]));
    act(() => hook.result.current.setOption('extent', 'total'));
    expect(hook.result.current.request).toMatchObject({
      spacing: 80,
      spacingMode: 'total'
    });
    act(() => {
      hook.result.current.setValue('count', 5);
    });
    expect(hook.result.current.request).toMatchObject({
      count: 5,
      spacing: 160
    });
    act(() => {
      hook.result.current.setValue('total', 100);
    });
    act(() => {
      hook.result.current.setValue('count', 3);
    });
    expect(hook.result.current.request).toMatchObject({
      count: 3,
      spacing: 100
    });
  });
});

describe('a Path Pattern edit (#2127)', () => {
  // Saved with Other end: the stored order runs from the original at
  // (0, 0), reversed to start at (100, 50).
  const PATH = 'sketch_path' as SketchId;
  const data = {
    featureKind: 'pattern' as const,
    targetBodyId: BODY,
    patternKind: 'path' as const,
    count: 3,
    axis: 'x' as const,
    spacing: 20,
    angleDeg: 360,
    path: { sketchId: PATH, entityIds: ['l_a', 'l_b'], reversed: true }
  };
  const seed: InPlaceEditSeed = {
    featureId: 'feature_path' as FeatureId,
    nodeId: 'node_path',
    name: 'Path pattern 1',
    data,
    resultBodyId: BODY,
    ownBodyIds: [],
    slots: {
      profiles: [],
      axisId: null,
      path: [
        { sketchId: PATH, entityId: 'l_a' },
        { sketchId: PATH, entityId: 'l_b' }
      ],
      guide: [],
      faces: [],
      bodies: [
        {
          bodyId: BODY,
          min: { x: -2, y: -2, z: 0 },
          max: { x: 2, y: 2, z: 4 }
        }
      ],
      plane: null,
      edges: []
    },
    values: { spacing: 20, count: 3 },
    raws: {},
    touched: ['spacing', 'count'],
    options: { repeat: 'body', orient: 'moved' },
    axes: [],
    choices: {},
    lockedOptions: [],
    notice: null
  };
  const sketchPath: UseInPlaceCommandOptions['sketchPath'] = (
    _sketchId,
    entityIds
  ) => ({
    basis: TOP,
    curves: entityIds.map((id) =>
      id === 'l_a'
        ? {
            kind: 'line' as const,
            id,
            start: { x: 0, y: 0 },
            end: { x: 100, y: 0 }
          }
        : {
            kind: 'line' as const,
            id,
            start: { x: 100, y: 0 },
            end: { x: 100, y: 50 }
          }
    )
  });

  it('reopens Start on the end in use, and keeps a choice made over it', () => {
    const { hook } = setup({ sketchPath });
    act(() => hook.result.current.edit('path-pattern', seed));
    expect(hook.result.current.options.start).toBe('far');
    act(() => hook.result.current.setOption('start', 'near'));
    expect(hook.result.current.options.start).toBe('near');
  });

  it('leaves Start to the path while it does not read, even when Near end is clicked', () => {
    let readable = false;
    const { hook } = setup({
      sketchPath: (sketchId, entityIds) =>
        readable ? sketchPath(sketchId, entityIds) : null
    });
    act(() => hook.result.current.edit('path-pattern', seed));
    expect(hook.result.current.options.start).toBeUndefined();
    // Near end is what the row shows: clicking it changes nothing.
    act(() => hook.result.current.setOption('start', 'near'));
    expect(hook.result.current.options.start).toBeUndefined();
    readable = true;
    hook.rerender();
    expect(hook.result.current.options.start).toBe('far');
  });

  it('keeps a Start chosen before the end in use is applied', () => {
    const nearSeed: InPlaceEditSeed = {
      ...seed,
      data: { ...data, path: { ...data.path, reversed: false } }
    };
    const options = { ...setupOptions([], vi.fn()), sketchPath };
    let shown: string | undefined;
    // Chooses Other end in the commit that first reads the path, before
    // that commit's effects apply the end in use (Near end here).
    function Editing() {
      const command = useInPlaceCommand(options);
      const chose = useRef(false);
      useEffect(() => {
        command.edit('path-pattern', nearSeed);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      useLayoutEffect(() => {
        if (command.editing && !chose.current) {
          chose.current = true;
          command.setOption('start', 'far');
        }
      });
      shown = command.options.start;
      return null;
    }
    render(
      <StrictMode>
        <Editing />
      </StrictMode>
    );
    expect(shown).toBe('far');
  });

  it('keeps a Start chosen as the end in use was read, when the path later moves', () => {
    let moved = false;
    const options = {
      ...setupOptions([], vi.fn()),
      // Moved, the stored order starts at (200, 0), away from the original:
      // the saved reversal is then the end nearer it.
      sketchPath: ((sketchId, entityIds) => {
        const read = sketchPath(sketchId, entityIds);
        return moved && read && typeof read !== 'string'
          ? {
              ...read,
              curves: read.curves.map((curve) =>
                curve.id === 'l_a' && curve.kind === 'line'
                  ? { ...curve, start: { x: 200, y: 0 } }
                  : curve
              )
            }
          : read;
      }) as UseInPlaceCommandOptions['sketchPath']
    };
    let shown: string | undefined;
    // Chooses Other end, the end in use, in the commit that first reads the
    // path, before that commit's effects apply the same end.
    function Editing() {
      const command = useInPlaceCommand(options);
      const chose = useRef(false);
      useEffect(() => {
        command.edit('path-pattern', seed);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      useLayoutEffect(() => {
        if (command.editing && !chose.current) {
          chose.current = true;
          command.setOption('start', 'far');
        }
      });
      shown = command.options.start;
      return null;
    }
    const view = render(
      <StrictMode>
        <Editing />
      </StrictMode>
    );
    expect(shown).toBe('far');
    moved = true;
    view.rerender(
      <StrictMode>
        <Editing />
      </StrictMode>
    );
    // The choice was the user's: it stays, wherever the path now starts.
    expect(shown).toBe('far');
  });

  it('takes a live change to an untouched value as the path first reads', () => {
    let spacing = 20;
    let readable = false;
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      sketchPath: (sketchId, entityIds) =>
        readable ? sketchPath(sketchId, entityIds) : null,
      baseVersion: 1,
      reseed: (edit) => ({
        tool: 'path-pattern',
        seed: { ...edit, values: { ...edit.values, spacing } }
      })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options, wrapper: StrictMode }
    );
    act(() => hook.result.current.edit('path-pattern', seed));
    expect(hook.result.current.options.start).toBeUndefined();
    // The model changes the spacing in the commit that first reads the path.
    spacing = 30;
    readable = true;
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.values.spacing).toBe(30);
    expect(hook.result.current.options.start).toBe('far');
  });

  it('keeps a Near end clicked on the panel shown, whatever renders after it', () => {
    let state: 'read' | 'unread' | 'moved' = 'read';
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      sketchPath: (sketchId, entityIds) => {
        if (state === 'unread') return null;
        const read = sketchPath(sketchId, entityIds);
        // Moved, the stored order starts at (200, 0), away from the
        // original: the saved reversal is then the end nearer it.
        return state === 'moved' && read && typeof read !== 'string'
          ? {
              ...read,
              curves: read.curves.map((curve) =>
                curve.id === 'l_a' && curve.kind === 'line'
                  ? { ...curve, start: { x: 200, y: 0 } }
                  : curve
              )
            }
          : read;
      }
    };
    const nearSeed: InPlaceEditSeed = {
      ...seed,
      data: { ...data, path: { ...data.path, reversed: false } }
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options, wrapper: StrictMode }
    );
    act(() => hook.result.current.edit('path-pattern', nearSeed));
    expect(hook.result.current.options.start).toBe('near');
    // The panel drawn while the path read Near end; a render after it does
    // not read the path at all.
    const click = hook.result.current.setOption;
    state = 'unread';
    hook.rerender({ ...options });
    act(() => click('start', 'near'));
    // Near end was chosen on the panel that showed it: the path moving
    // later does not take it.
    state = 'moved';
    hook.rerender({ ...options });
    expect(hook.result.current.options.start).toBe('near');
  });

  it("opens the next edit's Start on its own end when one arms over a pending Start", () => {
    // Saved from the nearer end, unlike the first: it opens on Near end.
    const next: InPlaceEditSeed = {
      ...seed,
      featureId: 'feature_next' as FeatureId,
      nodeId: 'node_next',
      data: { ...data, path: { ...data.path, reversed: false } }
    };
    const options = { ...setupOptions([], vi.fn()), sketchPath };
    let shown: { edit: string | undefined; start: string | undefined } = {
      edit: undefined,
      start: undefined
    };
    // Arms the next edit in the effects of the commit that first reads the
    // first one's path, after its Start was scheduled and before it lands.
    function Editing() {
      const command = useInPlaceCommand(options);
      const armed = useRef(false);
      useEffect(() => {
        command.edit('path-pattern', seed);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      useEffect(() => {
        if (command.editing === seed && !armed.current) {
          armed.current = true;
          command.edit('path-pattern', next);
        }
      });
      shown = {
        edit: command.editing?.featureId,
        start: command.options.start
      };
      return null;
    }
    render(
      <StrictMode>
        <Editing />
      </StrictMode>
    );
    expect(shown).toEqual({ edit: 'feature_next', start: 'near' });
  });
});

describe('review: a sweep guide rail', () => {
  it('curve clicks build the rail while Options say so', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('sweep', [PICK]));
    act(() =>
      hook.result.current.pickCurve({ sketchId: OTHER, entityId: 'p1' })
    );
    // A rail belongs to a saved sampled sweep kept sampled (M04).
    act(() => hook.result.current.setOption('saved', 'sampled'));
    act(() => hook.result.current.setOption('build', 'sampled'));
    act(() => hook.result.current.setOption('curves', 'guide'));
    act(() =>
      hook.result.current.pickCurve({ sketchId: OTHER, entityId: 'g1' })
    );
    expect(hook.result.current.slots.path.map((c) => c.entityId)).toEqual([
      'p1'
    ]);
    expect(hook.result.current.slots.guide.map((c) => c.entityId)).toEqual([
      'g1'
    ]);
    expect(hook.result.current.hint).toMatch(/Rail of 1/);
  });
});

describe('useInPlaceCommand: primitives', () => {
  it('previews the card default at once, and Enter commits it', async () => {
    const { hook, commit, built } = setup();
    act(() => hook.result.current.start('box'));
    expect(hook.result.current.hint).toMatch(/footprint/);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(built.at(-1)).toEqual({
      tool: 'primitive',
      kind: 'box',
      dimensions: { width: 30, height: 18, depth: 24 },
      position: { x: 0, y: 0, z: 0 }
    });
    act(() => {
      hook.result.current.done();
    });
    expect(commit).toHaveBeenCalledWith(
      built.at(-1),
      'Box',
      null,
      expect.any(Function),
      null
    );
  });

  it('takes a footprint: its plane, the press and the drawn sizes', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('box'));
    // A typed width is replaced by the drawn one.
    act(() => {
      hook.result.current.setValue('width', 12, 'w');
    });
    act(() => {
      expect(
        hook.result.current.placeFootprint(
          { frame: placementFrame({ x: 0, y: 0, z: 1 }), signU: 1, signV: 1 },
          { width: 20, depth: 15, x: -10, y: 5, z: 6 }
        )
      ).toBe(true);
    });
    expect(hook.result.current.raws).toEqual({});
    expect(hook.result.current.hint).toMatch(/arrows/);
    await waitFor(() =>
      expect(built.at(-1)).toEqual({
        tool: 'primitive',
        kind: 'box',
        dimensions: { width: 20, height: 15, depth: 24 },
        position: { x: -10, y: 5, z: 6 }
      })
    );
    expect(hook.result.current.handles.map((handle) => handle.valueId)).toEqual(
      ['width', 'depth', 'height']
    );
  });

  it('moves a hung box corner with its height, unless typed', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('box'));
    act(() => {
      hook.result.current.placeFootprint(
        {
          frame: placementFrame({ x: 0, y: 0, z: 1 }),
          signU: 1,
          signV: 1,
          hangs: 'z'
        },
        { width: 10, depth: 6, x: 0, y: 0, z: -4 }
      );
    });
    act(() => {
      hook.result.current.previewValue('height', 10);
    });
    expect(hook.result.current.values.z).toBe(10);
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({
        dimensions: { depth: 10 },
        position: { z: 10 }
      })
    );
    // A canceled entry puts the corner back with the height.
    act(() => {
      hook.result.current.restoreValue('height', 24, undefined, true);
    });
    expect(hook.result.current.values.z).toBe(-4);
    act(() => {
      hook.result.current.previewValue('height', 10);
    });
    // A typed Corner Z is the user's: a height change leaves it.
    act(() => {
      hook.result.current.setValue('z', 3, 'floor');
    });
    act(() => {
      hook.result.current.previewValue('height', 12);
    });
    expect(hook.result.current.raws.z).toBe('floor');
    expect(hook.result.current.values.z).toBe(3);
  });

  it('lets a drawn footprint lift the refusal of the size it replaces', async () => {
    const { hook } = setup();
    act(() => hook.result.current.start('cylinder'));
    act(() => {
      hook.result.current.setValue('radius', -2);
    });
    expect(hook.result.current.refusal).toMatch(/radius takes/);
    act(() => {
      hook.result.current.placeFootprint(
        { frame: GROUND_FRAME, signU: 1, signV: 1 },
        { radius: 4, x: 0, y: 0, z: 0 }
      );
    });
    expect(hook.result.current.refusal).toBeNull();
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
  });

  it('lets one cone end come to a point, never both', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('cone'));
    let accepted = false;
    act(() => {
      accepted = hook.result.current.setValue('topRadius', 0);
    });
    expect(accepted).toBe(true);
    act(() => {
      accepted = hook.result.current.setValue('bottomRadius', 0);
    });
    expect(accepted).toBe(false);
    expect(hook.result.current.refusal).toBe(
      '0; At least one radius must be greater than zero.'
    );
    expect(hook.result.current.values.bottomRadius).toBe(6);
    expect(hook.result.current.canFinish).toBe(false);
    // A drag to zero beside it simply does not take.
    act(() => {
      hook.result.current.previewValue('bottomRadius', 0);
    });
    expect(hook.result.current.values.bottomRadius).toBe(6);
  });

  it('keeps a typed position parametric', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('cylinder'));
    act(() => {
      hook.result.current.setValue('x', 15, 'gap');
    });
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({
        kind: 'cylinder',
        position: { x: 'gap', y: 0, z: 0 }
      })
    );
  });

  it('names each start anew, even of the same tool', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('box'));
    const first = hook.result.current.sessionId;
    act(() => hook.result.current.start('box'));
    expect(hook.result.current.sessionId).not.toBe(first);
    act(() => {
      hook.result.current.cancel(true);
    });
    expect(hook.result.current.sessionId).toBeNull();
  });

  it('refuses a footprint for a command placed some other way', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('revolve'));
    expect(
      hook.result.current.placeFootprint(
        { frame: GROUND_FRAME, signU: 1, signV: 1 },
        { radius: 4 }
      )
    ).toBe(false);
  });
});

describe('U09 phase 6: datums and a picture', () => {
  const PLANE_A = {
    kind: 'plane' as const,
    key: 'canonical:XY',
    source: { type: 'canonical' as const, plane: 'XY' as const, offset: 0 },
    origin: { x: 0, y: 0, z: 0 },
    normal: { x: 0, y: 0, z: 1 }
  };

  it('judges a datum by its check, not by a body', async () => {
    let resolved = false;
    const { hook, commit } = setup({
      buildCommand: () => ({
        validate: () => undefined,
        apply: (document) => document,
        resultBodyId: undefined,
        check: () => {
          if (!resolved) throw new Error('Plane 1 did not resolve.');
        }
      })
    });
    act(() => hook.result.current.start('datum-plane'));
    expect(hook.result.current.pickRef(PLANE_A)).toBe(true);
    await waitFor(() =>
      expect(hook.result.current.refusal).toBe('Plane 1 did not resolve.')
    );
    expect(hook.result.current.canFinish).toBe(false);
    resolved = true;
    act(() => hook.result.current.previewValue('offset', 4));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.done();
    });
    expect(commit).toHaveBeenCalledWith(
      {
        tool: 'datum-plane',
        definition: { kind: 'offset', source: PLANE_A.source, offset: 4 }
      },
      'Plane 1',
      null,
      expect.any(Function),
      null
    );
  });

  it('refuses a source kind the tool does not take', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('revolve'));
    expect(hook.result.current.pickRef(PLANE_A)).toBe(false);
  });

  it('refuses a plane for a picture that has not resolved', () => {
    const { hook } = setup({
      imagePlaneBasis: (plane) => (plane.type === 'datum' ? null : TOP)
    });
    const record = {
      imageId: 'image_1',
      name: 'Drawing',
      pixelWidth: 200,
      pixelHeight: 100,
      width: 100,
      opacity: 0.6
    } as never;
    act(() =>
      hook.result.current.start('reference-image', [], [], [], {
        image: { record, plane: null, center: { u: 0, v: 0 }, calibration: [] }
      })
    );
    act(() => {
      hook.result.current.placeImage({
        plane: { type: 'datum', datumFeatureId: 'datum_1' as never }
      });
    });
    expect(hook.result.current.slots.image?.plane).toBeNull();
    expect(hook.result.current.refusal).toMatch(/has not resolved/);
    expect(hook.result.current.canFinish).toBe(false);
  });

  it('places a picture with no kernel build, and writes the real distance into its width', () => {
    const basis: PlaneBasis = TOP;
    const { hook, commit, built } = setup({ imagePlaneBasis: () => basis });
    const record = {
      imageId: 'image_1',
      name: 'Drawing',
      pixelWidth: 200,
      pixelHeight: 100,
      width: 100,
      opacity: 0.6,
      center: { u: 0, v: 0 },
      rotationDeg: 0
    } as never;
    act(() =>
      hook.result.current.start('reference-image', [], [], [], {
        image: { record, plane: null, center: { u: 0, v: 0 }, calibration: [] }
      })
    );
    expect(hook.result.current.canFinish).toBe(false);
    act(() => {
      hook.result.current.placeImage({
        plane: { type: 'canonical', plane: 'XY', offset: 0 },
        point: { x: 0, y: 0, z: 30 }
      });
    });
    expect(hook.result.current.canFinish).toBe(true);
    act(() => hook.result.current.setOption('clicks', 'scale'));
    act(() => {
      hook.result.current.placeImage({ point: { x: -50, y: 25, z: 30 } });
    });
    act(() => {
      hook.result.current.placeImage({ point: { x: 0, y: 25, z: 30 } });
    });
    // 100 of 200 pixels at width 100: 50 apart.
    expect(hook.result.current.values.span).toBeCloseTo(50);
    let accepted = false;
    act(() => {
      accepted = hook.result.current.setValue('span', 10);
    });
    expect(accepted).toBe(true);
    expect(hook.result.current.values.width).toBeCloseTo(20);
    // A distance that would make it wider than a picture can be is refused,
    // and Done waits until a distance is taken.
    act(() => {
      accepted = hook.result.current.setValue('span', 1e7);
    });
    expect(accepted).toBe(false);
    expect(hook.result.current.refusal).toMatch(/cannot take/);
    expect(hook.result.current.canFinish).toBe(false);
    // An unrelated option leaves it refused.
    act(() => hook.result.current.setOption('opacity', '0.4'));
    expect(hook.result.current.canFinish).toBe(false);
    act(() => {
      accepted = hook.result.current.setValue('span', 10);
    });
    expect(hook.result.current.canFinish).toBe(true);
    act(() => {
      hook.result.current.done();
    });
    expect(built).toEqual([]);
    const [request, title] = commit.mock.calls[0]!;
    expect(title).toBe('Image');
    expect(request).toMatchObject({
      tool: 'reference-image',
      image: { width: 20, opacity: 0.4 }
    });
  });
});

describe('useInPlaceCommand: editing a stored feature', () => {
  const SEED: InPlaceEditSeed = {
    featureId: 'feat_1' as FeatureId,
    nodeId: 'node_1',
    name: 'Cut 2',
    data: {
      featureKind: 'boolean',
      operation: 'subtract',
      targetBodyIds: ['body_a' as BodyId, 'body_b' as BodyId]
    },
    resultBodyId: BODY,
    ownBodyIds: [BODY],
    slots: {
      profiles: [],
      axisId: null,
      path: [],
      guide: [],
      faces: [],
      bodies: [
        {
          bodyId: 'body_a' as BodyId,
          min: { x: 0, y: 0, z: 0 },
          max: { x: 1, y: 1, z: 1 }
        },
        {
          bodyId: 'body_b' as BodyId,
          min: { x: 0, y: 0, z: 0 },
          max: { x: 1, y: 1, z: 1 }
        }
      ],
      plane: null,
      edges: []
    },
    values: {},
    raws: {},
    touched: [],
    options: { operation: 'subtract', keepOriginals: 'none' },
    axes: [],
    choices: {},
    lockedOptions: ['keepOriginals'],
    notice: null
  };

  it('previews and commits the edit, under its own name', async () => {
    const buildCommand = vi.fn<UseInPlaceCommandOptions['buildCommand']>(
      () => ({
        validate: () => undefined,
        apply: (document) => document,
        resultBodyId: BODY
      })
    );
    const { hook, commit } = setup({ buildCommand });
    act(() => hook.result.current.edit('subtract', SEED));
    expect(hook.result.current.editing).toBe(SEED);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(buildCommand).toHaveBeenLastCalledWith(
      {
        tool: 'boolean',
        operation: 'subtract',
        targetBodyIds: ['body_a', 'body_b']
      },
      'Subtract',
      SEED
    );
    act(() => {
      hook.result.current.done();
    });
    expect(commit).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'subtract' }),
      'Cut 2',
      SEED,
      expect.any(Function),
      // An edit rebuilds as the edit, never from a new feature's frame.
      null
    );
  });

  it("reads an edited plane's written fields again when the model changes", () => {
    let offset = 5;
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      evaluate: (value) =>
        value === 'gap'
          ? offset
          : typeof value === 'number'
            ? value
            : Number(value),
      baseVersion: 1
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() =>
      hook.result.current.edit('mirror', {
        ...SEED,
        data: {
          featureKind: 'mirror',
          targetBodyId: 'body_a' as BodyId,
          plane: {
            origin: { x: 'gap', y: 0, z: 0 },
            normal: { x: 1, y: 0, z: 0 }
          }
        } as never,
        slots: {
          ...SEED.slots,
          bodies: [],
          plane: {
            kind: 'saved',
            origin: { x: 5, y: 0, z: 0 },
            normal: { x: 1, y: 0, z: 0 },
            fields: {
              origin: { x: 'gap', y: '0', z: '0' },
              normal: { x: '1', y: '0', z: '0' }
            }
          }
        }
      })
    );
    offset = 8;
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.slots.plane).toMatchObject({
      kind: 'saved',
      origin: { x: 8, y: 0, z: 0 }
    });
  });

  it('takes an edited plane retyped by someone else as the feature stores it now', () => {
    const mirror = (x: number) => ({
      featureKind: 'mirror',
      targetBodyId: 'body_a' as BodyId,
      plane: { origin: { x, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }
    });
    let stored = mirror(5);
    const base = () =>
      ({
        nodes: {
          node_1: {
            id: 'node_1',
            kind: 'feature',
            featureId: SEED.featureId,
            name: 'Mirror',
            data: stored
          }
        },
        derived: { bodyRepresentations: { [BODY]: {} }, warnings: [] }
      }) as unknown as ProjectDocument;
    let document = base();
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseDocument: () => document,
      evaluate: (value) => Number(value),
      baseVersion: 1
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() =>
      hook.result.current.edit('mirror', {
        ...SEED,
        data: stored as never,
        slots: {
          ...SEED.slots,
          bodies: [],
          plane: {
            kind: 'saved',
            origin: { x: 5, y: 0, z: 0 },
            normal: { x: 1, y: 0, z: 0 },
            fields: {
              origin: { x: '5', y: '0', z: '0' },
              normal: { x: '1', y: '0', z: '0' }
            }
          }
        }
      })
    );
    stored = mirror(12);
    document = base();
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.slots.plane).toMatchObject({
      kind: 'saved',
      origin: { x: 12, y: 0, z: 0 },
      fields: { origin: { x: '12' } }
    });
  });

  it('takes a value changed by someone else unless the user changed it', () => {
    let live: Record<string, number> = { planeOX: 5, planeOY: 0 };
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      evaluate: (value) => Number(value),
      baseVersion: 1,
      reseed: (edit) => ({
        tool: 'mirror',
        seed: { ...edit, values: { ...live }, raws: {} }
      })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() =>
      hook.result.current.edit('mirror', {
        ...SEED,
        values: { planeOX: 5, planeOY: 0 },
        options: { planeMode: 'typed' }
      })
    );
    act(() => {
      hook.result.current.setValue('planeOY', 3);
    });
    live = { planeOX: 12, planeOY: 9 };
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.values).toMatchObject({
      planeOX: 12,
      planeOY: 3
    });
    // The feature coming to match the user's value does not make it the
    // feature's again.
    live = { planeOX: 12, planeOY: 3 };
    hook.rerender({ ...options, baseVersion: 3 });
    live = { planeOX: 12, planeOY: 7 };
    hook.rerender({ ...options, baseVersion: 4 });
    expect(hook.result.current.values.planeOY).toBe(3);
  });

  it('follows whether the feature stores a value at all', () => {
    let live: { values: Record<string, number>; touched: string[] } = {
      values: { depth: 8 },
      touched: ['depth']
    };
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      reseed: (edit) => ({
        tool: 'subtract',
        seed: { ...edit, values: live.values, raws: {}, touched: live.touched }
      })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() =>
      hook.result.current.edit('subtract', {
        ...SEED,
        values: { depth: 8 },
        touched: ['depth']
      })
    );
    // A collaborator stores a size that was absent: it is the feature's own.
    live = { values: { depth: 8, step: 3 }, touched: ['depth', 'step'] };
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.touched).toContain('step');
    // And drops it again: absent once more, for its default to follow.
    live = { values: { depth: 8 }, touched: ['depth'] };
    hook.rerender({ ...options, baseVersion: 3 });
    expect(hook.result.current.touched).not.toContain('step');
    expect(hook.result.current.values).not.toHaveProperty('step');
  });

  it('takes an option changed by someone else unless the user changed it', () => {
    let live: Record<string, string> = {
      planeMode: 'typed',
      keepOriginal: 'no'
    };
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      reseed: (edit) => ({
        tool: 'split',
        seed: { ...edit, options: { ...live } }
      })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() =>
      hook.result.current.edit('split', {
        ...SEED,
        values: {},
        options: { planeMode: 'typed', keepOriginal: 'no' }
      })
    );
    act(() => {
      hook.result.current.setOption('planeMode', 'picked');
    });
    live = { planeMode: 'typed', keepOriginal: 'yes' };
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.options).toMatchObject({
      planeMode: 'picked',
      keepOriginal: 'yes'
    });
  });

  // M11 (schema v170): a Split's held tools follow the feature too, so an
  // edit that never touched them does not write a replaced tool back.
  it("takes a Split's held tools changed by someone else unless the user changed them", () => {
    const tool = (x: string) => ({
      fields: {
        origin: { x, y: '0', z: '0' },
        normal: { x: '1', y: '0', z: '0' }
      },
      label: `X = ${x}`
    });
    let held = [tool('5')];
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      reseed: (edit) => ({
        tool: 'split',
        seed: { ...edit, slots: { ...edit.slots, splitTools: held } }
      })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() =>
      hook.result.current.edit('split', {
        ...SEED,
        values: {},
        options: { planeMode: 'typed', keepOriginal: 'no' },
        slots: { ...SEED.slots, splitTools: [tool('5')] }
      })
    );
    // A collaborator moves the held tool to x = 7: the untouched edit follows.
    held = [tool('7')];
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.slots.splitTools?.map((t) => t.label)).toEqual([
      'X = 7'
    ]);
    // Once the user lets it go, a later change does not bring it back.
    act(() => {
      hook.result.current.removeSplitTool(0);
    });
    held = [tool('8')];
    hook.rerender({ ...options, baseVersion: 3 });
    expect(hook.result.current.slots.splitTools).toBeUndefined();
  });

  // Re-check finding: two held tools with the same label ("Plane") are told
  // apart by their planes, both for a collaborator's move and the user's own.
  it("tells a Split's held tools apart by their planes, not their labels", () => {
    const slanted = (at: string) => ({
      fields: {
        origin: { x: at, y: '0', z: '0' },
        normal: { x: '1', y: '1', z: '0' }
      },
      label: 'Plane'
    });
    let held = [slanted('8')];
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      reseed: (edit) => ({
        tool: 'split',
        seed: { ...edit, slots: { ...edit.slots, splitTools: held } }
      })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() =>
      hook.result.current.edit('split', {
        ...SEED,
        values: {},
        options: { planeMode: 'typed', keepOriginal: 'no' },
        slots: { ...SEED.slots, splitTools: [slanted('8')] }
      })
    );
    const origin = () =>
      hook.result.current.slots.splitTools?.map((t) => t.fields.origin.x);
    // A collaborator moves the untouched plane: the edit follows it.
    held = [slanted('12')];
    hook.rerender({ ...options, baseVersion: 2 });
    expect(origin()).toEqual(['12']);
    // The user's own replacement, also labelled "Plane", is theirs: a later
    // change by someone else does not take it back.
    act(() => {
      hook.result.current.removeSplitTool(0);
    });
    act(() => {
      hook.result.current.pickPlane({
        kind: 'saved',
        origin: { x: 10, y: 0, z: 0 },
        normal: { x: 1, y: 1, z: 0 },
        fields: {
          origin: { x: '10', y: '0', z: '0' },
          normal: { x: '1', y: '1', z: '0' }
        }
      });
    });
    act(() => {
      hook.result.current.setOption('planeMode', 'picked');
    });
    act(() => {
      hook.result.current.holdSplitTool();
    });
    expect(origin()).toEqual(['10']);
    held = [slanted('4')];
    hook.rerender({ ...options, baseVersion: 3 });
    expect(origin()).toEqual(['10']);
  });

  it('takes picks re-pointed by someone else unless the user repicked them', () => {
    const body = (bodyId: string, size = 1) => ({
      bodyId: bodyId as BodyId,
      min: { x: 0, y: 0, z: 0 },
      max: { x: size, y: size, z: size }
    });
    let bodies = [body('body_a'), body('body_b')];
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      reseed: (edit) => ({
        tool: 'subtract',
        seed: { ...edit, slots: { ...edit.slots, bodies } }
      })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() =>
      hook.result.current.edit('subtract', {
        ...SEED,
        slots: { ...SEED.slots, bodies: [body('body_a'), body('body_b')] }
      })
    );
    // The same bodies measured again are not a change.
    bodies = [body('body_a', 2), body('body_b')];
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.slots.bodies[0]?.max.x).toBe(1);
    // An undo re-points the cutter: the untouched list follows.
    bodies = [body('body_a'), body('body_c')];
    hook.rerender({ ...options, baseVersion: 3 });
    expect(hook.result.current.slots.bodies.map((b) => b.bodyId)).toEqual([
      'body_a',
      'body_c'
    ]);
    // Once the user picks, the list is theirs.
    act(() => {
      hook.result.current.pickBody(body('body_d'));
    });
    bodies = [body('body_a'), body('body_e')];
    hook.rerender({ ...options, baseVersion: 4 });
    expect(hook.result.current.slots.bodies.map((b) => b.bodyId)).toContain(
      'body_d'
    );
  });

  it('re-arms with the command that now makes the feature', () => {
    let live: { tool: 'subtract' | 'union' | 'scale'; seed: InPlaceEditSeed } =
      {
        tool: 'subtract',
        seed: SEED
      };
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      reseed: () => live
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() => hook.result.current.edit('subtract', SEED));
    // Another Boolean operation is this command's option, not a new one.
    live = {
      tool: 'union',
      seed: { ...SEED, options: { ...SEED.options, operation: 'union' } }
    };
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.tool).toBe('union');
    expect(hook.result.current.editing).toBe(SEED);
    // A feature another command makes now re-arms that command.
    const scaled = { ...SEED, options: { pivot: 'origin', copy: 'no' } };
    live = { tool: 'scale', seed: scaled };
    hook.rerender({ ...options, baseVersion: 3 });
    expect(hook.result.current.tool).toBe('scale');
    expect(hook.result.current.editing).toBe(scaled);
  });

  it('ends an edit of a feature no in-place command edits any more', () => {
    let live: { tool: 'subtract'; seed: InPlaceEditSeed } | null = {
      tool: 'subtract',
      seed: SEED
    };
    const onStatus = vi.fn();
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      onStatus,
      baseVersion: 1,
      reseed: () => live
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() => hook.result.current.edit('subtract', SEED));
    live = null;
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.editing).toBeNull();
    expect(onStatus).toHaveBeenCalledWith(
      expect.stringMatching(/no longer edited here/)
    );
  });

  // A boolean edit opened before the model settled read none of its
  // operands as missing and opened with the generic re-pick notice; the
  // reseed once it settled found them, but the notice naming them was
  // shown only at open, so they stayed unnamed until the edit was reopened.
  it('names the missing operands a reseed finds once the model settles', () => {
    const named =
      "Subtract 1: Block and Peg aren't built at this point in the history · restore their features in History, or pick other bodies in their place.";
    const pending: InPlaceEditSeed = {
      ...SEED,
      slots: { ...SEED.slots, bodies: [] },
      notice: 'Subtract 1: its saved body no longer resolves · pick it again.'
    };
    let live: InPlaceEditSeed = pending;
    const onStatus = vi.fn();
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      onStatus,
      baseVersion: 1,
      geometrySettled: false,
      reseed: () => ({ tool: 'subtract', seed: live })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() => hook.result.current.edit('subtract', pending));
    expect(onStatus).not.toHaveBeenCalledWith(named);
    // The model settles: both operands are found missing, and named.
    live = {
      ...pending,
      notice: named,
      missingOperands: [BODY, 'body_b' as BodyId]
    };
    hook.rerender({ ...options, geometrySettled: true });
    expect(onStatus).toHaveBeenCalledWith(named);
    expect(hook.result.current.editing).toBe(pending);
    // The same set again is not named a second time.
    onStatus.mockClear();
    hook.rerender({ ...options, geometrySettled: true, baseVersion: 2 });
    expect(onStatus).not.toHaveBeenCalledWith(named);
  });

  // Once named by a reseed, the notice stayed on the status line after a
  // later reseed found both operands built again, still saying they were
  // not, until something else replaced it or it expired.
  it('takes off the naming notice an edit opened with once its operands are built', () => {
    const named =
      "Subtract 1: Peg isn't built at this point in the history · restore its feature in History, or pick another body in its place.";
    const opened: InPlaceEditSeed = {
      ...SEED,
      notice: named,
      missingOperands: ['body_b' as BodyId]
    };
    let live: InPlaceEditSeed = opened;
    const retireStatus = vi.fn();
    const onStatus = vi.fn();
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      onStatus,
      retireStatus,
      baseVersion: 1,
      geometrySettled: true,
      reseed: () => ({ tool: 'subtract', seed: live })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    // The host puts the notice an edit opens with up itself.
    act(() => hook.result.current.edit('subtract', opened));
    expect(onStatus).not.toHaveBeenCalledWith(named);
    live = { ...opened, notice: null };
    delete live.missingOperands;
    hook.rerender({ ...options, baseVersion: 2 });
    expect(retireStatus).toHaveBeenCalledWith(named);
  });

  it('takes the naming notice off once its operands are built again, and names a smaller set', () => {
    const both =
      "Subtract 1: Block and Peg aren't built at this point in the history · restore their features in History, or pick other bodies in their place.";
    const peg =
      "Subtract 1: Peg isn't built at this point in the history · restore its feature in History, or pick another body in its place.";
    const pending: InPlaceEditSeed = {
      ...SEED,
      slots: { ...SEED.slots, bodies: [] },
      notice: 'Subtract 1: its saved body no longer resolves · pick it again.'
    };
    // The host's status line: a message stays until replaced, and is taken
    // off only while it is still the one shown.
    let status = '';
    let live: InPlaceEditSeed = pending;
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      onStatus: (message) => {
        status = message;
      },
      retireStatus: (message) => {
        if (status === message) status = '';
      },
      baseVersion: 1,
      geometrySettled: false,
      reseed: () => ({ tool: 'subtract', seed: live })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() => hook.result.current.edit('subtract', pending));
    live = {
      ...pending,
      notice: both,
      missingOperands: [BODY, 'body_b' as BodyId]
    };
    hook.rerender({ ...options, geometrySettled: true });
    expect(status).toBe(both);
    // Block is built again: only Peg is named now.
    live = { ...pending, notice: peg, missingOperands: ['body_b' as BodyId] };
    hook.rerender({ ...options, geometrySettled: true, baseVersion: 2 });
    expect(status).toBe(peg);
    // Both are built again: the line no longer says either is missing.
    live = { ...pending, notice: null };
    hook.rerender({ ...options, geometrySettled: true, baseVersion: 3 });
    expect(status).not.toMatch(/built at this point/);
    // A message set since is not taken off by a later change.
    status = 'Something else.';
    live = { ...pending, notice: peg, missingOperands: ['body_b' as BodyId] };
    hook.rerender({ ...options, geometrySettled: true, baseVersion: 4 });
    live = { ...pending, notice: null };
    status = 'Newer.';
    hook.rerender({ ...options, geometrySettled: true, baseVersion: 5 });
    expect(status).toBe('Newer.');
  });

  it('a face found again under a new hash is still the seeded pick', () => {
    const face = (hash: number, faceHash: number) => ({
      bodyId: 'body_a' as BodyId,
      hash,
      topologyId: `f${hash}`,
      reference: { kind: 'lineage', name: 'top' } as never,
      centroid: { x: 0, y: 0, z: faceHash }
    });
    let faces = [face(1, 1)];
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      reseed: (edit) => ({
        tool: 'shell',
        seed: { ...edit, slots: { ...edit.slots, faces } }
      })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() =>
      hook.result.current.edit('shell', {
        ...SEED,
        options: {},
        slots: { ...SEED.slots, bodies: [], faces: [face(1, 1)] }
      })
    );
    // An upstream rebuild renames the face's hash (the live re-check).
    act(() => hook.result.current.setPicks({ faces: [face(7, 1)] }));
    // A collaborator then changes the faces: the untouched slot follows.
    faces = [
      face(7, 1),
      { ...face(9, 2), reference: { kind: 'lineage', name: 'side' } as never }
    ];
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.slots.faces.map((f) => f.hash)).toEqual([7, 9]);
  });

  it('a re-armed edit drops a refusal typed in the edit before it', () => {
    let live: {
      tool: 'linear-pattern' | 'grid-pattern';
      seed: InPlaceEditSeed;
    } = {
      tool: 'linear-pattern',
      seed: SEED
    };
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      reseed: () => live
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() =>
      hook.result.current.edit('linear-pattern', { ...SEED, options: {} })
    );
    act(() => {
      hook.result.current.setValue('count', 0.5, '0.5');
    });
    expect(hook.result.current.refusal).toMatch(/takes/);
    live = { tool: 'grid-pattern', seed: { ...SEED, options: {} } };
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.tool).toBe('grid-pattern');
    expect(hook.result.current.refusal ?? '').not.toMatch(/takes/);
  });

  it('keeps a clicked draft hinge on its face as the faces follow the feature', () => {
    const face = (
      hash: number,
      point?: { x: number; y: number; z: number }
    ) => ({
      bodyId: 'body_a' as BodyId,
      hash,
      topologyId: `f${hash}`,
      surfaceType: 'plane',
      normal: { x: 1, y: 0, z: 0 },
      centroid: { x: 0, y: 0, z: hash },
      ...(point ? { point } : {})
    });
    let stored = [face(1), face(2)];
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      reseed: (edit) => ({
        tool: 'draft',
        seed: { ...edit, slots: { ...edit.slots, faces: stored } }
      })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() =>
      hook.result.current.edit('draft', {
        ...SEED,
        options: { neutral: 'point' },
        slots: { ...SEED.slots, bodies: [], faces: [face(1), face(2)] }
      })
    );
    act(() => {
      hook.result.current.pickFace(face(2, { x: 5, y: 6, z: 7 }));
    });
    // A collaborator drafts another face: it joins, the hinge stays put.
    stored = [face(1), face(2), face(4)];
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.slots.faces.map((f) => f.hash)).toEqual([
      1, 2, 4
    ]);
    expect(hook.result.current.slots.faces[1]?.point).toEqual({
      x: 5,
      y: 6,
      z: 7
    });
    // And takes the hinge's face out: the hinge asks for a click again.
    stored = [face(1), face(4)];
    hook.rerender({ ...options, baseVersion: 3 });
    expect(hook.result.current.slots.faces.map((f) => f.hash)).toEqual([1, 4]);
    expect(hook.result.current.slots.faces.some((f) => f.point)).toBe(false);
  });

  describe('saved face references through a reseed (#2131, #2117)', () => {
    const reference = (hash: number) =>
      ({
        kind: 'face',
        producingFeatureId: 'feat_box',
        lineageName: `primitive.box.face.${hash}`,
        currentHash: hash
      }) as never;
    const face = (
      hash: number,
      point?: { x: number; y: number; z: number }
    ) => ({
      bodyId: 'body_a' as BodyId,
      hash,
      topologyId: `f${hash}`,
      surfaceType: 'plane',
      normal: { x: 1, y: 0, z: 0 },
      centroid: { x: 0, y: 0, z: hash },
      reference: reference(hash),
      ...(point ? { point } : {})
    });
    const saved = (hash: number) => ({
      ...face(hash),
      savedReference: { reference: reference(hash), topologyId: `f${hash}` }
    });
    const editing = (
      tool: 'draft' | 'shell',
      faces: FacePick[],
      live: () => FacePick[]
    ) => {
      const options: UseInPlaceCommandOptions = {
        ...setupOptions([], vi.fn()),
        baseVersion: 1,
        reseed: (edit) => ({
          tool,
          seed: { ...edit, slots: { ...edit.slots, faces: live() } }
        })
      };
      const hook = renderHook(
        (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
        { initialProps: options }
      );
      act(() =>
        hook.result.current.edit(tool, {
          ...SEED,
          options: tool === 'draft' ? { neutral: 'point' } : {},
          slots: { ...SEED.slots, bodies: [], faces }
        })
      );
      return { hook, options };
    };

    it('lets saved draft faces follow the feature after a hinge click on one', () => {
      let stored = [saved(1), saved(2)];
      const { hook, options } = editing('draft', stored, () => stored);
      // The hinge lands on a saved face: the pick stays the pick it was,
      // marked a click (bound by its hash).
      act(() => {
        hook.result.current.pickFace(face(1, { x: 5, y: 6, z: 7 }));
      });
      expect(hook.result.current.slots.faces[0]).toMatchObject({
        savedReference: saved(1).savedReference,
        clicked: true
      });
      // A collaborator takes the other face out: the list follows it, and
      // the hinge keeps its point on its face, still a click.
      stored = [saved(1)];
      hook.rerender({ ...options, baseVersion: 2 });
      expect(hook.result.current.slots.faces.map((f) => f.hash)).toEqual([1]);
      expect(hook.result.current.slots.faces[0]).toMatchObject({
        point: { x: 5, y: 6, z: 7 },
        savedReference: saved(1).savedReference,
        clicked: true
      });
    });

    it('follows the feature after a hinge on a face that publishes no name', () => {
      // A saved face the body no longer names, found by its hash.
      const unnamed = (hash: number) => {
        const { reference: _reference, ...rest } = saved(hash);
        return rest;
      };
      let stored = [unnamed(1), saved(2)];
      const { hook, options } = editing('draft', stored, () => stored);
      act(() => {
        const { reference: _reference, ...click } = face(1, {
          x: 5,
          y: 6,
          z: 7
        });
        hook.result.current.pickFace(click);
      });
      stored = [unnamed(1)];
      hook.rerender({ ...options, baseVersion: 2 });
      expect(hook.result.current.slots.faces.map((f) => f.hash)).toEqual([1]);
      expect(hook.result.current.slots.faces[0]?.point).toEqual({
        x: 5,
        y: 6,
        z: 7
      });
    });

    it('keeps following the feature after a reseed saved the hinge face', () => {
      // A hash-only draft whose faces publish lineage, the hinge placed.
      let stored = [face(1), face(2), face(3)];
      const { hook, options } = editing('draft', stored, () => stored);
      act(() => {
        hook.result.current.pickFace(face(1, { x: 5, y: 6, z: 7 }));
      });
      // A collaborator saves the references: the hinge takes its saved pair
      // and stays a click.
      stored = [saved(1), saved(2), saved(3)];
      hook.rerender({ ...options, baseVersion: 2 });
      expect(hook.result.current.slots.faces[0]).toMatchObject({
        point: { x: 5, y: 6, z: 7 },
        savedReference: saved(1).savedReference,
        clicked: true
      });
      // And then takes another face out: the list follows again.
      stored = [saved(1), saved(3)];
      hook.rerender({ ...options, baseVersion: 3 });
      expect(hook.result.current.slots.faces.map((f) => f.hash)).toEqual([
        1, 3
      ]);
      expect(hook.result.current.slots.faces[0]).toMatchObject({
        point: { x: 5, y: 6, z: 7 },
        clicked: true
      });
    });

    it('never gives a face the user clicked again a saved reference', () => {
      let stored = [saved(2), saved(1)];
      const { hook, options } = editing('shell', stored, () => stored);
      // Taken out and clicked again: a click, bound by its hash.
      act(() => {
        hook.result.current.pickFace(face(1));
      });
      act(() => {
        hook.result.current.pickFace(face(1));
      });
      const clicked = hook.result.current.slots.faces.find((f) => f.hash === 1);
      expect(clicked).toBeDefined();
      expect(clicked).not.toHaveProperty('savedReference');
      // A collaborator's change to the list leaves the user's repick alone.
      stored = [saved(1)];
      hook.rerender({ ...options, baseVersion: 2 });
      expect(
        hook.result.current.slots.faces.find((f) => f.hash === 1)
      ).not.toHaveProperty('savedReference');
    });

    it('keeps a face clicked back in a click when a reseed saves its reference', () => {
      // A one-opening hash-only Shell; the face publishes its lineage.
      let stored = [face(1)];
      const { hook, options } = editing('shell', stored, () => stored);
      act(() => {
        hook.result.current.pickFace(face(1));
      });
      expect(hook.result.current.slots.faces).toEqual([]);
      act(() => {
        hook.result.current.pickFace(face(1));
      });
      // A repair saves the opening's reference: the list follows, and the
      // face the user clicked back in stays a click, bound by its hash.
      stored = [saved(1)];
      hook.rerender({ ...options, baseVersion: 2 });
      const [opening] = hook.result.current.slots.faces;
      expect(opening).toMatchObject({
        savedReference: saved(1).savedReference,
        clicked: true
      });
      expect(keptSavedReference(opening!)).toBeUndefined();
    });

    it('keeps a draft hinge clicked onto an emptied list a click through a reseed', () => {
      let stored = [face(1)];
      const { hook, options } = editing('draft', stored, () => stored);
      act(() => hook.result.current.setOption('neutral', 'base'));
      act(() => {
        hook.result.current.pickFace(face(1));
      });
      expect(hook.result.current.slots.faces).toEqual([]);
      act(() => hook.result.current.setOption('neutral', 'point'));
      act(() => {
        hook.result.current.pickFace(face(1, { x: 5, y: 6, z: 7 }));
      });
      stored = [saved(1)];
      hook.rerender({ ...options, baseVersion: 2 });
      const [hinge] = hook.result.current.slots.faces;
      expect(hinge).toMatchObject({
        point: { x: 5, y: 6, z: 7 },
        savedReference: saved(1).savedReference,
        clicked: true
      });
      expect(keptSavedReference(hinge!)).toBeUndefined();
    });

    it('keeps a click a click when the saved reference names its face otherwise', () => {
      // The click carries the live face's name; the repair saves the name
      // the feature's input body publishes for the same face and hash.
      const renamed = (hash: number) =>
        ({
          kind: 'face',
          producingFeatureId: 'feat_input',
          lineageName: `primitive.box.face.input.${hash}`,
          currentHash: hash
        }) as never;
      let stored: FacePick[] = [face(1)];
      const { hook, options } = editing('shell', stored, () => stored);
      act(() => {
        hook.result.current.pickFace(face(1));
      });
      act(() => {
        hook.result.current.pickFace(face(1));
      });
      stored = [
        {
          ...face(1),
          reference: renamed(1),
          savedReference: { reference: renamed(1), topologyId: 'f1' }
        }
      ];
      hook.rerender({ ...options, baseVersion: 2 });
      const [opening] = hook.result.current.slots.faces;
      expect(opening?.clicked).toBe(true);
      expect(keptSavedReference(opening!)).toBeUndefined();
    });

    it('marks a one-face repick and a swept face as clicks', () => {
      let stored: FacePick[] = [saved(1)];
      const shell = editing('shell', stored, () => stored);
      act(() => {
        shell.hook.result.current.addFaces([face(2)]);
      });
      expect(
        shell.hook.result.current.slots.faces.map((f) => f.clicked)
      ).toEqual([undefined, true]);
      const thicken = renderHook(
        (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
        {
          initialProps: {
            ...setupOptions([], vi.fn()),
            baseVersion: 1,
            reseed: (edit) => ({
              tool: 'thicken',
              seed: { ...edit, slots: { ...edit.slots, faces: stored } }
            })
          }
        }
      );
      act(() =>
        thicken.result.current.edit('thicken', {
          ...SEED,
          options: {},
          slots: { ...SEED.slots, bodies: [], faces: [saved(1)] }
        })
      );
      act(() => {
        thicken.result.current.pickFace(face(1));
      });
      expect(thicken.result.current.slots.faces).toHaveLength(1);
      expect(thicken.result.current.slots.faces[0]?.clicked).toBe(true);
      stored = [];
    });

    it('takes a saved reference a repair stored while the edit was open', () => {
      // A hash-only opening; the face publishes its lineage.
      let stored = [face(1)];
      const { hook, options } = editing('shell', stored, () => stored);
      expect(hook.result.current.slots.faces[0]).not.toHaveProperty(
        'savedReference'
      );
      stored = [saved(1)];
      hook.rerender({ ...options, baseVersion: 2 });
      expect(hook.result.current.slots.faces[0]?.savedReference).toEqual(
        saved(1).savedReference
      );
    });
  });

  it('builds a helix saved axis that only reads once the model changes', () => {
    let rise: number | null = null;
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      evaluate: (value) => (value === 'rise' ? rise : Number(value)),
      baseVersion: 1,
      reseed: (edit) => ({
        tool: 'helical-sweep',
        seed: { ...edit, slots: { ...edit.slots, axisId: 'saved' } }
      })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    const data = {
      featureKind: 'helical-sweep',
      profile: { sketchId: SKETCH },
      axisOrigin: { x: 0, y: 0, z: 'rise' },
      axisDirection: { x: 0, y: 0, z: 1 }
    } as never;
    // Armed while its parameter does not resolve: no saved axis yet.
    act(() =>
      hook.result.current.edit('helical-sweep', {
        ...SEED,
        data,
        axes: [],
        options: {},
        slots: { ...SEED.slots, bodies: [], profiles: [PICK], axisId: null }
      })
    );
    expect(hook.result.current.slots.axis).toBeNull();
    rise = 10;
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.slots.axis?.origin).toEqual({
      x: 0,
      y: 0,
      z: 10
    });
  });

  it('keeps a hole moved by a click when the feature is read again', () => {
    const face = {
      bodyId: 'body_a' as BodyId,
      hash: 11,
      topologyId: 'f11',
      surfaceType: 'plane',
      normal: { x: 0, y: 0, z: 1 },
      centroid: { x: 10, y: 5, z: 4 }
    };
    const stored = {
      ...face,
      point: { x: 10, y: 5, z: 4 },
      savedPosition: true as const
    };
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      reseed: (edit) => ({
        tool: 'hole',
        seed: { ...edit, slots: { ...edit.slots, faces: [{ ...stored }] } }
      })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() =>
      hook.result.current.edit('hole', {
        ...SEED,
        options: { place: 'clicked', depthMode: 'through', style: 'simple' },
        slots: { ...SEED.slots, bodies: [], faces: [stored] }
      })
    );
    // Clicked elsewhere on the same face: the hole moves there.
    act(() => {
      hook.result.current.pickFace({ ...face, point: { x: 14, y: 7, z: 4 } });
    });
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.slots.faces[0]?.point).toEqual({
      x: 14,
      y: 7,
      z: 4
    });
    expect(hook.result.current.slots.faces[0]?.savedPosition).toBeUndefined();
  });

  it('a re-check read before the live reseed does not undo it', () => {
    const curve = (entityId: string) => ({ sketchId: SKETCH, entityId });
    let path = [curve('a')];
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      reseed: (edit) => ({
        tool: 'sweep',
        seed: { ...edit, slots: { ...edit.slots, path } }
      })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() =>
      hook.result.current.edit('sweep', {
        ...SEED,
        options: {},
        slots: { ...SEED.slots, bodies: [], profiles: [PICK], path }
      })
    );
    const read = hook.result.current.slots;
    // One update re-points the path to b and deletes a: the reseed takes b,
    // then the re-check, which read a, reports a gone.
    path = [curve('b')];
    hook.rerender({ ...options, baseVersion: 2 });
    act(() => hook.result.current.setPicks({ path: [] }, read));
    expect(hook.result.current.slots.path.map((c) => c.entityId)).toEqual([
      'b'
    ]);
    // Read from the slots as they are now, it applies.
    act(() =>
      hook.result.current.setPicks({ path: [] }, hook.result.current.slots)
    );
    expect(hook.result.current.slots.path).toEqual([]);
  });

  it('a derived step size still takes the size the feature comes to store', () => {
    const face = {
      bodyId: 'body_a' as BodyId,
      hash: 11,
      topologyId: 'f11',
      surfaceType: 'plane',
      normal: { x: 0, y: 0, z: 1 },
      centroid: { x: 10, y: 5, z: 4 },
      point: { x: 10, y: 5, z: 4 },
      savedPosition: true as const
    };
    let live: { values: Record<string, number>; touched: string[] } = {
      values: { diameter: 10 },
      touched: ['diameter']
    };
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      reseed: (edit) => ({
        tool: 'hole',
        seed: { ...edit, values: live.values, raws: {}, touched: live.touched }
      })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() =>
      hook.result.current.edit('hole', {
        ...SEED,
        values: { diameter: 10 },
        touched: ['diameter'],
        options: {
          place: 'clicked',
          depthMode: 'through',
          style: 'counterbore'
        },
        slots: { ...SEED.slots, bodies: [], faces: [face] }
      })
    );
    // Unset, the counterbore follows the bore: 1.8 × 10.
    expect(hook.result.current.values.counterboreDiameter).toBe(18);
    // A collaborator stores one: it is the feature's own now.
    live = {
      values: { diameter: 10, counterboreDiameter: 11 },
      touched: ['diameter', 'counterboreDiameter']
    };
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.values.counterboreDiameter).toBe(11);
    expect(hook.result.current.touched).toContain('counterboreDiameter');
  });

  it('previews a re-armed edit that builds the same thing', async () => {
    const { hook } = setup();
    act(() => hook.result.current.edit('subtract', SEED));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.cancel();
      hook.result.current.edit('subtract', { ...SEED });
    });
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
  });

  it("reads a helix's saved axis again when the model changes", () => {
    let rise = 10;
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      evaluate: (value) => (value === 'rise' ? rise : null),
      baseVersion: 1
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() =>
      hook.result.current.edit('helical-sweep', {
        ...SEED,
        data: {
          featureKind: 'helical-sweep',
          profile: { sketchId: SKETCH },
          axisOrigin: { x: 0, y: 0, z: 'rise' },
          axisDirection: { x: 0, y: 0, z: 1 }
        } as never,
        axes: [
          {
            id: 'saved',
            label: 'Its saved axis',
            origin: { x: 0, y: 0, z: 10 },
            direction: { x: 0, y: 0, z: 1 },
            choice: { saved: true }
          }
        ],
        slots: {
          ...SEED.slots,
          bodies: [],
          profiles: [PICK],
          axisId: 'saved'
        }
      })
    );
    rise = 25;
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.slots.axis?.origin).toEqual({
      x: 0,
      y: 0,
      z: 25
    });
  });

  it('keeps a new feature open until its commit lands, and open to retry if refused', async () => {
    let settle: (committed: boolean) => void = () => undefined;
    const commit = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          settle = resolve;
        })
    );
    const { hook } = setup({ commit });
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.done();
    });
    // Validating: still open, its picks kept, no second Done, and no
    // Cancel that would claim nothing was added.
    expect(hook.result.current.active).toBe(true);
    expect(hook.result.current.canFinish).toBe(false);
    // #2424: a saved-version preview reads this before its quiet close.
    expect(hook.result.current.isCommitting()).toBe(true);
    let closed = true;
    act(() => {
      closed = hook.result.current.cancel();
    });
    expect(closed).toBe(false);
    expect(hook.result.current.active).toBe(true);
    // Refused (or held off by another exact operation): there to retry.
    await act(async () => {
      settle(false);
      await Promise.resolve();
    });
    expect(hook.result.current.active).toBe(true);
    expect(hook.result.current.slots.profiles).toHaveLength(1);
    expect(hook.result.current.canFinish).toBe(true);
    expect(hook.result.current.isCommitting()).toBe(false);
    act(() => {
      hook.result.current.done();
    });
    // Landed: the command ends.
    await act(async () => {
      settle(true);
      await Promise.resolve();
    });
    expect(hook.result.current.active).toBe(false);
  });

  it('withdraws a validating commit when another command takes over', async () => {
    let withdrawn: () => boolean = () => false;
    const commit = vi.fn(
      (
        _request: InPlaceRequest,
        _title: string,
        _edit: InPlaceEditSeed | null,
        isWithdrawn: () => boolean
      ) => {
        withdrawn = isWithdrawn;
        return new Promise<boolean>(() => undefined);
      }
    );
    const { hook } = setup({ commit });
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => hook.result.current.pickAxis('sketch-vertical'));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.done();
    });
    expect(withdrawn()).toBe(false);
    // A tool switch closes it quietly: the candidate is no longer wanted.
    act(() => {
      hook.result.current.cancel(true);
    });
    expect(hook.result.current.active).toBe(false);
    expect(withdrawn()).toBe(true);
  });

  it('keeps an edit open until its commit lands, and open to retry if refused', async () => {
    const { hook, commit } = setup();
    act(() => hook.result.current.edit('subtract', SEED));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.done();
    });
    expect(commit).toHaveBeenCalledTimes(1);
    // Validating: still the edit, and no second Done; its inputs hold
    // still, so what lands is what is shown.
    expect(hook.result.current.editing).toBe(SEED);
    expect(hook.result.current.canFinish).toBe(false);
    act(() => {
      hook.result.current.setOption('operation', 'union');
      hook.result.current.pickBody({
        bodyId: 'body_c' as BodyId,
        min: { x: 0, y: 0, z: 0 },
        max: { x: 1, y: 1, z: 1 }
      });
    });
    expect(hook.result.current.options.operation).toBe('subtract');
    expect(hook.result.current.slots.bodies).toHaveLength(2);
    // Refused: the edit is there to correct, and Done can go again.
    act(() => hook.result.current.settleEdit(SEED, false));
    expect(hook.result.current.editing).toBe(SEED);
    expect(hook.result.current.canFinish).toBe(true);
    act(() => {
      hook.result.current.done();
    });
    // Landed: the edit ends.
    act(() => hook.result.current.settleEdit(SEED, true));
    expect(hook.result.current.editing).toBeNull();
  });

  it('swaps a boolean’s Base and first Tool, and leaves the rest', () => {
    const { hook } = setup();
    const body = (id: string) => ({
      bodyId: id as BodyId,
      min: { x: 0, y: 0, z: 0 },
      max: { x: 1, y: 1, z: 1 }
    });
    const order = () =>
      hook.result.current.slots.bodies.map(({ bodyId }) => bodyId);
    act(() => hook.result.current.start('subtract'));
    act(() => void hook.result.current.pickBody(body('a')));
    // One body has no other place to take.
    act(() => hook.result.current.swapBodies());
    expect(order()).toEqual(['a']);
    act(() => void hook.result.current.pickBody(body('b')));
    act(() => void hook.result.current.pickBody(body('c')));
    act(() => hook.result.current.swapBodies());
    expect(order()).toEqual(['b', 'a', 'c']);
  });

  it('switches operation with its bodies, and hides a locked option', () => {
    const { hook } = setup();
    act(() => hook.result.current.edit('subtract', SEED));
    expect(hook.result.current.optionSpecs.map((option) => option.id)).toEqual([
      'operation'
    ]);
    act(() => hook.result.current.setOption('operation', 'union'));
    expect(hook.result.current.tool).toBe('union');
    expect(hook.result.current.slots.bodies).toHaveLength(2);
  });

  it('says the feature is unchanged when canceled', () => {
    const onStatus = vi.fn();
    const { hook } = setup({ onStatus });
    act(() => hook.result.current.edit('subtract', SEED));
    act(() => {
      hook.result.current.cancel();
    });
    expect(onStatus).toHaveBeenCalledWith(
      'Edit canceled; Cut 2 is unchanged.',
      { commandEnd: true }
    );
    expect(hook.result.current.editing).toBeNull();
  });

  /**
   * U11 (M11 decision D1): a Boolean's edit with an operand taken out shows
   * the model before the feature, so that operand can be picked back in as
   * the Tool; that frame is never a verdict and never enables Done.
   */
  it('rests on the model before a Boolean while its operands build nothing, and takes the removed Base back as the Tool', async () => {
    const before = {
      name: 'before',
      derived: {
        bodyRepresentations: { body_a: {}, body_b: {} },
        warnings: []
      }
    } as unknown as ProjectDocument;
    const editRestDocument = vi.fn<
      NonNullable<UseInPlaceCommandOptions['editRestDocument']>
    >(() => before);
    const held: (() => void)[] = [];
    let hold = false;
    const derive = vi.fn<UseInPlaceCommandOptions['derive']>((document) =>
      hold && (document as { name?: string }).name === 'before'
        ? new Promise((resolve) => held.push(() => resolve(document.derived)))
        : Promise.resolve(document.derived)
    );
    const { hook, built, publishPreview } = setup({ editRestDocument, derive });
    const restShown = () =>
      publishPreview.mock.calls.filter(
        ([preview]) => (preview as { name?: string } | null)?.name === 'before'
      ).length;
    const [base, tool] = SEED.slots.bodies;
    act(() => hook.result.current.edit('subtract', SEED));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(editRestDocument).not.toHaveBeenCalled();

    // The Base taken out: the model before the Subtract is drawn, and the
    // edit cannot be finished from it.
    act(() => {
      hook.result.current.pickBody(base!);
    });
    await waitFor(() => expect(restShown()).toBe(1));
    expect(editRestDocument).toHaveBeenLastCalledWith(expect.anything(), SEED);
    expect(hook.result.current.canFinish).toBe(false);
    expect(hook.result.current.refusal).toBeNull();

    // Picked again it is the Tool: the reversed request builds and is
    // what Done commits.
    act(() => {
      hook.result.current.pickBody(base!);
    });
    expect(hook.result.current.slots.bodies.map((body) => body.bodyId)).toEqual(
      ['body_b', 'body_a']
    );
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(built.at(-1)).toEqual({
      tool: 'boolean',
      operation: 'subtract',
      targetBodyIds: ['body_b', 'body_a']
    });
    expect(
      (publishPreview.mock.calls.at(-1)?.[0] as { name?: string } | null)?.name
    ).toBeUndefined();

    // A rest frame that lands after the operands were picked again is not
    // drawn: the request picked since builds after it and is what shows.
    hold = true;
    act(() => {
      hook.result.current.pickBody(tool!);
    });
    await waitFor(() => expect(held).toHaveLength(1));
    act(() => {
      hook.result.current.pickBody(tool!);
    });
    expect(hook.result.current.canFinish).toBe(false);
    await act(async () => {
      held.splice(0).forEach((resolve) => resolve());
      await Promise.resolve();
    });
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(restShown()).toBe(1);
    expect(
      (publishPreview.mock.calls.at(-1)?.[0] as { name?: string } | null)?.name
    ).toBeUndefined();
  });

  it('shows no rest frame for a new Boolean with one body picked', async () => {
    const editRestDocument = vi.fn<
      NonNullable<UseInPlaceCommandOptions['editRestDocument']>
    >(() => null);
    const { hook } = setup({ editRestDocument });
    act(() => hook.result.current.start('subtract'));
    act(() => {
      hook.result.current.pickBody(SEED.slots.bodies[0]!);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(editRestDocument).not.toHaveBeenCalled();
  });
});

describe('useInPlaceCommand: fillet edges', () => {
  const edge = (bodyId: string, hash: number) => ({
    bodyId: bodyId as BodyId,
    hash,
    topologyId: `e${hash}`
  });

  it("collects one body's edges in pick order and toggles a repeat off", () => {
    const { hook } = setup();
    act(() =>
      hook.result.current.start('fillet', [], [], [], { edges: [edge('a', 1)] })
    );
    act(() => {
      hook.result.current.pickEdge(edge('a', 2));
    });
    expect(hook.result.current.slots.edges.map((e) => e.hash)).toEqual([1, 2]);
    act(() => {
      hook.result.current.pickEdge(edge('a', 1));
    });
    expect(hook.result.current.slots.edges.map((e) => e.hash)).toEqual([2]);
    // Another body's edge starts the set over.
    act(() => {
      hook.result.current.pickEdge(edge('b', 7));
    });
    expect(hook.result.current.slots.edges).toEqual([edge('b', 7)]);
    // Select all replaces the set, keeping one body.
    act(() => {
      hook.result.current.setEdges([edge('a', 1), edge('a', 2), edge('b', 3)]);
    });
    expect(hook.result.current.slots.edges.map((e) => e.hash)).toEqual([1, 2]);
  });

  it('moves a corner radius with its corner when the edge set changes (M03 review)', () => {
    const lined = (hash: number, from: number[], to: number[]) => ({
      ...edge('a', hash),
      end: { x: to[0]!, y: to[1]!, z: to[2]! },
      reference: {
        kind: 'edge',
        currentHash: hash,
        witness: {
          curveType: 'LINE',
          length: 1,
          closed: false,
          endpoints: [from.map((v) => v * 1e6), to.map((v) => v * 1e6)],
          midpoint: [0, 0, 0]
        }
      } as never
    });
    const first = lined(1, [0, 0, 0], [10, 0, 0]);
    const second = lined(2, [10, 0, 0], [10, 5, 0]);
    const { hook } = setup();
    act(() =>
      hook.result.current.start('fillet', [], [], [], {
        edges: [first, second]
      })
    );
    act(() => hook.result.current.setOption('law', 'linear'));
    act(() => hook.result.current.setOption('radiusAt', 'vertices'));
    // vertex3 is the far end of the second edge, (10, 5, 0).
    act(() => {
      hook.result.current.setValue('vertex3', 4);
    });
    act(() => {
      hook.result.current.pickEdge(first);
    });
    // With the first edge gone that corner is vertex2, and keeps its 4;
    // no value is left behind on a slot that now names another corner.
    expect(hook.result.current.values.vertex2).toBe(4);
    expect(hook.result.current.values.vertex3).toBeUndefined();

    // A live refresh that reorders the edges rekeys the same way: with the
    // first edge back in front, (10, 5, 0) is vertex3 again.
    act(() => hook.result.current.setPicks({ edges: [first, second] }));
    expect(hook.result.current.values.vertex3).toBe(4);
    expect(hook.result.current.values.vertex2).not.toBe(4);

    // Another body's edge ending at the same point does not take the value.
    act(() => {
      hook.result.current.pickEdge({ ...second, bodyId: 'b' as BodyId });
    });
    expect(hook.result.current.slots.edges.map((e) => e.bodyId)).toEqual(['b']);
    expect(hook.result.current.values.vertex2).not.toBe(4);
    expect(hook.result.current.values.vertex3).toBeUndefined();
  });

  it('refuses an edge while a command takes none', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('shell'));
    let taken = true;
    act(() => {
      taken = hook.result.current.pickEdge(edge('a', 1));
    });
    expect(taken).toBe(false);
  });
});

// U11: a radius or distance the kernel refuses is said after the input that
// changed since the last request that built, and that frame stays on screen.
describe('useInPlaceCommand: a refused fillet or chamfer value', () => {
  // Placed, so the size arrow (and an entry refused on it) stands.
  const edge = (hash: number) => ({
    bodyId: 'body_a' as BodyId,
    hash,
    topologyId: `e${hash}`,
    middle: { x: 0, y: 0, z: 10 },
    outward: { x: 1, y: 0, z: 0 }
  });
  const refusing = () => {
    let builds = true;
    const frames: ProjectDocument[] = [];
    const harness = setup({
      buildCommand: () => ({
        validate: () => undefined,
        apply: () => {
          const frame = fakeDocument(builds);
          frames.push(frame);
          return frame;
        },
        resultBodyId: BODY
      })
    });
    return {
      ...harness,
      frames,
      refuse: (next: boolean) => {
        builds = !next;
      }
    };
  };

  it('names the radius and keeps the last fillet that built', async () => {
    const { hook, publishPreview, frames, refuse } = refusing();
    act(() =>
      hook.result.current.start('fillet', [], [], [], { edges: [edge(1)] })
    );
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    const good = frames.at(-1);
    expect(publishPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ derived: good?.derived })
    );
    refuse(true);
    act(() => {
      hook.result.current.setValue('radius', 30);
    });
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(hook.result.current.refusalInput).toBe('R');
    // The arrow stands on the radius the kept frame built from, at the
    // edge, while the value held (and the chip's text) is the refused one.
    expect(hook.result.current.keptValues?.radius).toBe(2);
    expect(hook.result.current.values.radius).toBe(30);
    expect(hook.result.current.canFinish).toBe(false);
    // Review of the refused-chip fix: a typed value the entry refuses (0)
    // leaves the refused radius held, and its arrow on the kept one.
    let taken = true;
    act(() => {
      taken = hook.result.current.setValue('radius', 0);
    });
    expect(taken).toBe(false);
    expect(hook.result.current.refusal).toMatch(/takes more than 0/);
    expect(hook.result.current.values.radius).toBe(30);
    expect(hook.result.current.keptValues?.radius).toBe(2);
    // The refused radius typed again takes the entry refusal away, and the
    // kernel's refusal of it stands.
    act(() => {
      hook.result.current.setValue('radius', 30);
    });
    expect(hook.result.current.refusalInput).toBe('R');
    // Not taken down: the radius 2 fillet is still what the model shows.
    expect(publishPreview).not.toHaveBeenLastCalledWith(null);
    expect(publishPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ derived: good?.derived })
    );

    // A second change while refused is named too: either one, changed back,
    // returns to the shape on screen.
    act(() => hook.result.current.setOption('law', 'linear'));
    await waitFor(() =>
      expect(hook.result.current.refusalInput).toBe('Radius and R')
    );

    refuse(false);
    act(() => hook.result.current.setOption('law', 'constant'));
    act(() => {
      hook.result.current.setValue('radius', 3);
    });
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(hook.result.current.refusal).toBeNull();
    expect(hook.result.current.refusalInput).toBeNull();
    expect(hook.result.current.keptValues).toBeNull();
  });

  it("names a chamfer's shape and picked edges", async () => {
    const { hook, refuse } = refusing();
    act(() =>
      hook.result.current.start('chamfer', [], [], [], { edges: [edge(1)] })
    );
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    refuse(true);
    act(() => hook.result.current.setOption('shape', 'angle'));
    await waitFor(() => expect(hook.result.current.refusalInput).toBe('Shape'));
    act(() => hook.result.current.setOption('shape', 'equal'));
    act(() => {
      hook.result.current.pickEdge(edge(2));
    });
    await waitFor(() => expect(hook.result.current.refusalInput).toBe('Edges'));
  });

  // U01 (supersedes the #2242 re-check pin of finding 2): a refusal of the
  // very request that built names nothing and takes the frame down. An
  // input is named only over the frame it is measured from, as for Split,
  // so a later refusal names nothing either: the radius 2 frame is gone, and
  // the kernel has just refused radius 2 itself, so neither drawing it
  // again nor "R" (put it back to 2) would be true. Once 2 builds again the
  // frame is kept and named over as before.
  it('names nothing over a fillet a refused retry of it took down', async () => {
    const { hook, publishPreview, frames, refuse } = refusing();
    act(() =>
      hook.result.current.start('fillet', [], [], [], { edges: [edge(1)] })
    );
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(hook.result.current.values.radius).toBe(2);
    refuse(true);
    act(() => {
      hook.result.current.setValue('radius', 3);
    });
    await waitFor(() => expect(hook.result.current.refusalInput).toBe('R'));
    act(() => {
      hook.result.current.setValue('radius', 2);
    });
    await waitFor(() => expect(hook.result.current.refusalInput).toBeNull());
    expect(hook.result.current.refusal).not.toBeNull();
    expect(publishPreview).toHaveBeenLastCalledWith(null);
    const refusals = publishPreview.mock.calls.length;
    act(() => {
      hook.result.current.setValue('radius', 30);
    });
    await waitFor(() =>
      expect(publishPreview.mock.calls.length).toBeGreaterThan(refusals)
    );
    expect(hook.result.current.refusal).not.toBeNull();
    expect(hook.result.current.refusalInput).toBeNull();
    expect(hook.result.current.keptValues).toBeNull();
    expect(hook.result.current.canFinish).toBe(false);
    // No fillet is drawn under it: nothing is named over a bare body.
    expect(publishPreview).toHaveBeenLastCalledWith(null);

    refuse(false);
    act(() => {
      hook.result.current.setValue('radius', 2);
    });
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    const good = frames.at(-1);
    refuse(true);
    act(() => {
      hook.result.current.setValue('radius', 30);
    });
    await waitFor(() => expect(hook.result.current.refusalInput).toBe('R'));
    expect(hook.result.current.keptValues?.radius).toBe(2);
    expect(publishPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ derived: good?.derived })
    );
  });

  // U01: edges of another body are no change of an input on the first, as
  // a Split's other body is not (#2242). Before, the bar named "Edges" and
  // kept body A's fillet on screen under body B's refusal.
  it("keeps no fillet of the old body under a refusal of another body's edges", async () => {
    const { hook, publishPreview, refuse } = refusing();
    act(() =>
      hook.result.current.start('fillet', [], [], [], { edges: [edge(1)] })
    );
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    refuse(true);
    act(() => {
      hook.result.current.pickEdge({ ...edge(7), bodyId: 'body_b' as BodyId });
    });
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(hook.result.current.refusalInput).toBeNull();
    expect(hook.result.current.keptValues).toBeNull();
    expect(hook.result.current.canFinish).toBe(false);
    expect(publishPreview).toHaveBeenLastCalledWith(null);
    // A radius changed on body B is not measured from body A's frame either.
    const published = publishPreview.mock.calls.length;
    act(() => {
      hook.result.current.setValue('radius', 30);
    });
    await waitFor(() =>
      expect(publishPreview.mock.calls.length).toBeGreaterThan(published)
    );
    expect(hook.result.current.refusalInput).toBeNull();
    expect(hook.result.current.keptValues).toBeNull();
    expect(publishPreview).toHaveBeenLastCalledWith(null);
  });

  // Review of #1771: a frame taken down with an emptied pick is not there to
  // keep, so a refusal after it is said plainly and shows the body bare.
  it('keeps nothing once the picks were emptied', async () => {
    const { hook, publishPreview, refuse } = refusing();
    act(() =>
      hook.result.current.start('fillet', [], [], [], { edges: [edge(1)] })
    );
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.pickEdge(edge(1));
    });
    expect(publishPreview).toHaveBeenLastCalledWith(null);
    refuse(true);
    act(() => {
      hook.result.current.pickEdge(edge(2));
    });
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(hook.result.current.refusalInput).toBeNull();
    expect(publishPreview).toHaveBeenLastCalledWith(null);
  });

  it('refuses a first request plainly, with nothing built to keep', async () => {
    const { hook, publishPreview, refuse } = refusing();
    refuse(true);
    act(() =>
      hook.result.current.start('fillet', [], [], [], { edges: [edge(1)] })
    );
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(hook.result.current.refusalInput).toBeNull();
    expect(hook.result.current.keptValues).toBeNull();
    expect(publishPreview).toHaveBeenLastCalledWith(null);
  });
});

// U01: Fillet, Chamfer and Hole take the target-change rule Split has had
// since #2242. A pick on another body comes with nothing of the old body's
// frame: a frame kept under a refusal comes down in the pick's own commit,
// and a late frame of the old body is never drawn for the new one.
describe('useInPlaceCommand: a Fillet or Hole picked on another body', () => {
  const A = 'body_a' as BodyId;
  const B = 'body_b' as BodyId;
  const edge = (bodyId: BodyId, hash: number) => ({
    bodyId,
    hash,
    topologyId: `e${hash}`,
    middle: { x: 0, y: 0, z: 10 },
    outward: { x: 1, y: 0, z: 0 }
  });
  const face = (bodyId: BodyId, hash: number): FacePick => ({
    bodyId,
    hash,
    topologyId: `f${hash}`,
    surfaceType: 'plane',
    normal: { x: 0, y: 0, z: 1 },
    centroid: { x: 10, y: 5, z: 4 },
    point: { x: 12, y: 6, z: 4 }
  });
  /** What each build was for: its body and its fillet radius or bore. */
  const target = (request: InPlaceRequest) =>
    request.tool === 'edge-modifier'
      ? { body: request.targetBodyId, size: Number(request.size) }
      : request.tool === 'modeling' && request.state.operation === 'hole'
        ? {
            body: request.state.value.targetBodyId,
            size: Number(request.state.value.diameter)
          }
        : { body: '', size: NaN };

  /**
   * Every build's reply held until released. Body A builds a fillet up to
   * R 20 and any bore; body B refuses everything.
   */
  function harness() {
    const replies: {
      body: string;
      size: number;
      document: ProjectDocument;
      release: () => void;
    }[] = [];
    const asked = new WeakMap<object, { body: string; size: number }>();
    const { hook, publishPreview } = setup({
      buildCommand: (request) => ({
        validate: () => undefined,
        apply: (document) => {
          const built = { ...document } as ProjectDocument;
          asked.set(built, target(request));
          return built;
        },
        resultBodyId: BODY
      }),
      derive: (document) =>
        new Promise((resolve) => {
          const { body, size } = asked.get(document)!;
          replies.push({
            body,
            size,
            document,
            release: () =>
              resolve(fakeDocument(body === A && size <= 20).derived)
          });
        })
    });
    return { hook, replies, publishPreview };
  }

  /** The next build asked for, released. */
  async function settle(
    replies: ReturnType<typeof harness>['replies'],
    n: number
  ) {
    await waitFor(() => expect(replies).toHaveLength(n));
    act(() => replies[n - 1]!.release());
    return replies[n - 1]!;
  }

  /** Body A's radius 2 fillet kept under a refused radius 30. */
  async function keptUnderRadius() {
    const harnessed = harness();
    const { hook, replies } = harnessed;
    act(() =>
      hook.result.current.start('fillet', [], [], [], { edges: [edge(A, 1)] })
    );
    await settle(replies, 1);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.setValue('radius', 30);
    });
    await settle(replies, 2);
    await waitFor(() => expect(hook.result.current.refusalInput).toBe('R'));
    return harnessed;
  }

  it("takes body A's kept fillet and its refusal down in the commit of the pick on body B", async () => {
    const { hook, replies, publishPreview } = await keptUnderRadius();
    const before = publishPreview.mock.calls.length;
    // A click, not an act(): the take-down must be committed when the
    // pick's own commit returns, before any paint.
    flushSync(() => {
      hook.result.current.pickEdge(edge(B, 7));
    });
    expect(hook.result.current.refusal).toBeNull();
    expect(hook.result.current.refusalInput).toBeNull();
    expect(hook.result.current.keptValues).toBeNull();
    expect(publishPreview.mock.calls.length).toBeGreaterThan(before);
    expect(publishPreview).toHaveBeenLastCalledWith(null);
    // Body B's own refusal then names nothing over the bare model.
    const reply = await settle(replies, 3);
    expect(reply.body).toBe(B);
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(hook.result.current.refusalInput).toBeNull();
    expect(hook.result.current.keptValues).toBeNull();
    expect(hook.result.current.canFinish).toBe(false);
    expect(publishPreview).toHaveBeenLastCalledWith(null);
  });

  // Found by the U01 browser case: left up while body B was checked, the
  // built fillet was still drawn for a paint under body B's refusal.
  it("takes body A's built fillet down in the commit of the pick on body B", async () => {
    const { hook, replies, publishPreview } = harness();
    act(() =>
      hook.result.current.start('fillet', [], [], [], { edges: [edge(A, 1)] })
    );
    await settle(replies, 1);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(publishPreview).not.toHaveBeenLastCalledWith(null);
    flushSync(() => {
      hook.result.current.pickEdge(edge(B, 7));
    });
    expect(publishPreview).toHaveBeenLastCalledWith(null);
    expect(hook.result.current.canFinish).toBe(false);
    expect(hook.result.current.refusal).toBeNull();
    await settle(replies, 2);
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(hook.result.current.refusalInput).toBeNull();
    expect(publishPreview).toHaveBeenLastCalledWith(null);
  });

  it('keeps a built fillet up while another edge of body A is checked', async () => {
    const { hook, replies, publishPreview } = harness();
    act(() =>
      hook.result.current.start('fillet', [], [], [], { edges: [edge(A, 1)] })
    );
    await settle(replies, 1);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    const shown = publishPreview.mock.calls.length;
    act(() => {
      hook.result.current.pickEdge(edge(A, 2));
    });
    await waitFor(() => expect(replies).toHaveLength(2));
    // Same body: nothing comes down while its frame builds.
    expect(publishPreview.mock.calls.length).toBe(shown);
  });

  // Review of #2280, finding 1: a frame drawn as a superseded one (its
  // request already replaced) is no `lastBuilt`, yet it is on screen: the
  // pick on body B takes it down in its own commit too.
  it("takes body A's superseded fillet down in the commit of the pick on body B", async () => {
    const { hook, replies, publishPreview } = harness();
    act(() =>
      hook.result.current.start('fillet', [], [], [], { edges: [edge(A, 1)] })
    );
    await waitFor(() => expect(replies).toHaveLength(1));
    // R 3 typed before R 2's verdict: R 2's frame lands superseded.
    act(() => {
      hook.result.current.setValue('radius', 3);
    });
    const before = publishPreview.mock.calls.length;
    act(() => replies[0]!.release());
    await waitFor(() =>
      expect(publishPreview.mock.calls.length).toBeGreaterThan(before)
    );
    expect(publishPreview).not.toHaveBeenLastCalledWith(null);
    expect(hook.result.current.canFinish).toBe(false);
    await waitFor(() => expect(replies).toHaveLength(2));
    expect(replies[1]).toMatchObject({ body: A, size: 3 });
    flushSync(() => {
      hook.result.current.pickEdge(edge(B, 7));
    });
    expect(publishPreview).toHaveBeenLastCalledWith(null);
    // R 3 on body A lands late and is not drawn; body B refuses.
    act(() => replies[1]!.release());
    expect((await settle(replies, 3)).body).toBe(B);
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(hook.result.current.refusalInput).toBeNull();
    expect(publishPreview).toHaveBeenLastCalledWith(null);
    const drawn = publishPreview.mock.calls.filter(([shown]) => shown !== null);
    expect(drawn).toHaveLength(1);
  });

  it('never draws a late fillet of body A once edges of body B are picked', async () => {
    const { hook, replies, publishPreview } = harness();
    act(() =>
      hook.result.current.start('fillet', [], [], [], { edges: [edge(A, 1)] })
    );
    await settle(replies, 1);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    // R 3 on body A would build, but its reply is late: body B is picked
    // while it is still out.
    act(() => {
      hook.result.current.setValue('radius', 3);
    });
    await waitFor(() => expect(replies).toHaveLength(2));
    act(() => {
      hook.result.current.pickEdge(edge(B, 7));
    });
    // One build is out at a time: body B's is asked once body A's is in.
    const late = replies[1]!;
    expect(late).toMatchObject({ body: A, size: 3 });
    act(() => late.release());
    // Body B refuses: nothing of body A stays, named or drawn.
    expect((await settle(replies, 3)).body).toBe(B);
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(hook.result.current.refusalInput).toBeNull();
    expect(publishPreview).toHaveBeenLastCalledWith(null);
    const drawn = publishPreview.mock.calls
      .map(([shown]) => shown as ProjectDocument | null)
      .filter((shown) => shown !== null);
    // Only the radius 2 frame was ever drawn: never the late R 3 one.
    expect(drawn).toHaveLength(1);
  });

  it("keeps the same body's behaviour: another edge on body A is named", async () => {
    const { hook, replies, publishPreview } = await keptUnderRadius();
    const kept = (publishPreview.mock.calls as [ProjectDocument | null][])
      .map(([shown]) => shown)
      .filter((shown) => shown !== null)
      .at(-1);
    expect(kept).toBeDefined();
    act(() => {
      hook.result.current.pickEdge(edge(A, 2));
    });
    await settle(replies, 3);
    await waitFor(() =>
      expect(hook.result.current.refusalInput).toBe('Edges and R')
    );
    expect(hook.result.current.keptValues?.radius).toBe(2);
    expect(publishPreview).toHaveBeenLastCalledWith(kept);
  });

  it("keeps no hole of body A under a refusal of body B's face", async () => {
    const { hook, replies, publishPreview } = harness();
    act(() => hook.result.current.start('hole', [], [face(A, 11)]));
    await settle(replies, 1);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.pickFace(face(B, 12));
    });
    await settle(replies, 2);
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(hook.result.current.refusalInput).toBeNull();
    expect(hook.result.current.keptValues).toBeNull();
    expect(hook.result.current.canFinish).toBe(false);
    expect(publishPreview).toHaveBeenLastCalledWith(null);
  });
});

describe("useInPlaceCommand: editing a fillet's edge set", () => {
  const named = (hash: number) => ({
    bodyId: 'body_a' as BodyId,
    hash,
    topologyId: `e${hash}`,
    reference: { kind: 'edge', currentHash: hash } as never
  });

  it('goes hash-only with an added edge, and names the set again once it is dropped', async () => {
    const seed: InPlaceEditSeed = {
      featureId: 'feat_f' as FeatureId,
      nodeId: 'node_f',
      name: 'Rim',
      data: {
        featureKind: 'fillet',
        targetBodyId: 'body_a' as BodyId,
        edgeHashes: [1, 2],
        radius: 2
      },
      resultBodyId: BODY,
      ownBodyIds: [BODY],
      slots: {
        profiles: [],
        axisId: null,
        path: [],
        guide: [],
        faces: [],
        bodies: [],
        plane: null,
        edges: [named(1), named(2)]
      },
      values: { radius: 2 },
      raws: {},
      touched: ['radius'],
      options: { law: 'constant' },
      axes: [],
      choices: {},
      lockedOptions: [],
      notice: null
    };
    const { hook, built } = setup();
    act(() => hook.result.current.edit('fillet', seed));
    const added = { bodyId: 'body_a' as BodyId, hash: 3, topologyId: 'e3' };
    act(() => {
      hook.result.current.pickEdge(added);
    });
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({ edgeHashes: [1, 2, 3] })
    );
    expect(built.at(-1)).not.toHaveProperty('edgeReferences');
    act(() => {
      hook.result.current.pickEdge(added);
    });
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({
        edgeHashes: [1, 2],
        edgeReferences: [named(1).reference, named(2).reference]
      })
    );
  });
});

describe('useInPlaceCommand: axes and directions picked in the model', () => {
  const EDGE_AXIS = {
    kind: 'edge' as const,
    source: {
      type: 'edge' as const,
      bodyId: 'body_a' as BodyId,
      edgeReference: {} as never
    }
  };
  /** A model edge along Z at x = 40, in the FRONT sketch's plane (y = 0). */
  const line = (y = 0) => ({
    id: `edge:body_a:${y}`,
    label: 'The picked edge',
    origin: { x: 40, y, z: 0 },
    direction: { x: 0, y: 0, z: 1 },
    choice: { define: EDGE_AXIS }
  });
  const BOX = {
    bodyId: 'body_a' as BodyId,
    min: { x: 0, y: 0, z: 0 },
    max: { x: 10, y: 10, z: 10 }
  };

  it('a revolve takes a picked edge in its plane, and lets it go again', () => {
    const onStatus = vi.fn();
    const { hook } = setup({ onStatus });
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => {
      hook.result.current.pickAxisLine(line());
    });
    expect(hook.result.current.axisCandidates[0]?.id).toBe('edge:body_a:0');
    expect(hook.result.current.slots.axis?.id).toBe('edge:body_a:0');
    expect(hook.result.current.request).toMatchObject({
      tool: 'revolve',
      axis: { newAxis: EDGE_AXIS }
    });
    // Clicked again, it comes back out.
    act(() => {
      hook.result.current.pickAxisLine(line());
    });
    expect(hook.result.current.slots.axis).toBeNull();
    expect(hook.result.current.axisCandidates.map((c) => c.id)).not.toContain(
      'edge:body_a:0'
    );
    // Off the profile's plane, it is refused in words.
    act(() => {
      hook.result.current.pickAxisLine(line(5));
    });
    expect(hook.result.current.slots.axis).toBeNull();
    expect(onStatus).toHaveBeenCalledWith(
      expect.stringMatching(/leaves the profile's sketch plane/)
    );
  });

  it('a new profile on another sketch lets the picked line go', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('revolve', [PICK]));
    act(() => {
      hook.result.current.pickAxisLine(line());
    });
    act(() => hook.result.current.pickProfile(SECOND));
    expect(hook.result.current.slots.axis).toBeNull();
    expect(hook.result.current.axisCandidates.map((c) => c.id)).not.toContain(
      'edge:body_a:0'
    );
  });

  it('a linear pattern reads a picked line or face normal as its direction', () => {
    const { hook } = setup({
      datumAxes: {
        ['axis_1' as FeatureId]: {
          origin: { x: 0, y: 0, z: 0 },
          direction: { x: 0, y: 1, z: 1 }
        }
      }
    });
    act(() => hook.result.current.start('linear-pattern', [], [], [BOX]));
    act(() => {
      hook.result.current.pickDirection({ x: 0, y: 0, z: -2 });
    });
    expect(hook.result.current.options.axis).toBe('custom');
    expect(hook.result.current.values).toMatchObject({
      dirX: 0,
      dirY: 0,
      dirZ: -1
    });
    expect(hook.result.current.touched).toEqual(
      expect.arrayContaining(['dirX', 'dirY', 'dirZ'])
    );
    // A drawn datum axis is a direction too, not an axis slot.
    expect(hook.result.current.axisCandidates.map((c) => c.id)).toEqual([
      'datum:axis_1'
    ]);
    act(() => hook.result.current.pickAxis('datum:axis_1'));
    expect(hook.result.current.slots.axis).toBeNull();
    expect(hook.result.current.values.dirY).toBeCloseTo(Math.SQRT1_2);
    // Along a world axis, it is that axis.
    act(() => {
      hook.result.current.pickAxisLine({
        ...line(),
        direction: { x: 1, y: 0, z: 0 }
      });
    });
    expect(hook.result.current.options.axis).toBe('x');
    expect(hook.result.current.request).toMatchObject({ axis: 'x' });
  });
});

describe('useInPlaceCommand: a bend table entry refused (M16, PR #1562)', () => {
  const LINE = { sketchId: SKETCH, entityId: 'ent_line_a' };
  const SEED: InPlaceEditSeed = {
    featureId: 'feature_sheet' as FeatureId,
    nodeId: 'node_sheet',
    name: 'Sheet metal',
    data: {
      featureKind: 'sheet-metal',
      sketchId: SKETCH,
      profiles: [{ all: true, sourceEntityIds: ['a'] }],
      thickness: 2,
      bendRadius: 2,
      kFactor: 0.44,
      bends: [
        {
          id: 'b1',
          line: { sketchId: SKETCH, objectId: 'ent_line_a' as never },
          angleDeg: 90,
          direction: 'up'
        }
      ]
    },
    resultBodyId: BODY,
    ownBodyIds: [BODY],
    slots: {
      profiles: [],
      axisId: null,
      path: [LINE],
      guide: [],
      faces: [],
      bodies: [],
      plane: null,
      edges: []
    },
    values: { thickness: 2, bendRadius: 2, kFactor: 0.44 },
    raws: {},
    touched: ['thickness', 'bendRadius', 'kFactor'],
    options: { side: 'positive', material: 'none', kMethod: 'value' },
    axes: [],
    choices: {},
    lockedOptions: [],
    notice: null
  };

  it('holds Done while the row stands, and lets go once it is gone', async () => {
    const { hook } = setup();
    act(() => hook.result.current.edit('bend', SEED));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    // An unknown expression typed over the angle of 90: Done must not save
    // the 90 the field no longer shows.
    act(() =>
      hook.result.current.refuseValue(
        'bend.ent_line_a.angle',
        'Bend 1 angle: nope is not a number or a known expression.'
      )
    );
    expect(hook.result.current.canFinish).toBe(false);
    expect(hook.result.current.refusal).toContain('Bend 1 angle');
    // It is not a handle or an Options value, yet it still holds.
    hook.rerender();
    expect(hook.result.current.canFinish).toBe(false);
    expect(hook.result.current.done()).toBe(false);
    // Given up (Escape) it lets go.
    act(() => hook.result.current.dropRefusal('bend.ent_line_a.angle'));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    // Refused again, then the row removed: nothing is left to hold Done.
    act(() =>
      hook.result.current.refuseValue('bend.ent_line_a.angle', 'refused')
    );
    expect(hook.result.current.canFinish).toBe(false);
    act(() => hook.result.current.pickCurve(LINE));
    await waitFor(() => expect(hook.result.current.refusal).toBeNull());
  });
});

/**
 * M11 slice 1a: a Split preview's reply that lands after the offset has moved
 * on. Each preview builds on the worker in turn, and the hook publishes a
 * reply for a superseded offset as an intermediate frame; neither its body
 * nor its refusal may stand for the offset now in the field, and only the
 * current offset's own frame may enable Done.
 */
describe('useInPlaceCommand: a late Split reply', () => {
  const COUPON = {
    bodyId: 'body_coupon' as BodyId,
    min: { x: 0, y: 0, z: 0 },
    max: { x: 90, y: 36, z: 14 }
  };
  /** The witness block beside the coupon, which no plane here crosses. */
  const WITNESS = {
    bodyId: 'body_witness' as BodyId,
    min: { x: 100, y: 0, z: 0 },
    max: { x: 120, y: 36, z: 14 }
  };
  const END_FACE = {
    kind: 'face' as const,
    origin: { x: 90, y: 18, z: 7 },
    normal: { x: 1, y: 0, z: 0 }
  };
  const record = (
    category: string,
    reason: string
  ): NonNullable<FeatureWarning['kernelRefusal']> => ({
    family: 'modeling',
    category,
    code: 'split_refused',
    reason
  });
  const refused = (
    message: string,
    kernelRefusal: NonNullable<FeatureWarning['kernelRefusal']>
  ): ProjectDocument['derived'] =>
    ({
      bodyRepresentations: {},
      warnings: [message],
      featureWarnings: [
        {
          featureId: 'feature_split' as FeatureId,
          featureName: 'Split',
          kind: 'build-failed',
          message,
          kernelRefusal
        }
      ]
    }) as unknown as ProjectDocument['derived'];
  const ON_FACE = refused(
    'Feature "Split": split: unsupported configuration: the cutting plane does not cross the solid\'s interior; it only touches the body and contains edge 3 of the solid, so there is nothing to split',
    record('unsupported', 'plane_on_face')
  );
  const MISSES = refused(
    'Feature "Split": invalid input: cutting plane does not split the solid (entirely on one side)',
    record('invalid_input', 'plane_misses_body')
  );

  /** The plane x each build was asked for, and its reply, held. */
  function harness() {
    const replies: { x: number; release: () => void }[] = [];
    // The coupon spans x 0–90; any other body (the witness, x 100–120) is
    // missed by every plane these tests slide to.
    const outcome = (x: number, body: string) =>
      body === COUPON.bodyId && x > 0 && x < 90
        ? ({
            bodyRepresentations: { [BODY]: {} },
            warnings: [],
            featureWarnings: []
          } as unknown as ProjectDocument['derived'])
        : x === 90
          ? ON_FACE
          : MISSES;
    const planeX = new WeakMap<object, { x: number; body: string }>();
    /** The body each build was asked for, in order. */
    const asked: string[] = [];
    const { hook, publishPreview, commit } = setup({
      buildCommand: (request) => {
        // The Split request stores the plane's fields as written.
        const { value } = (
          request as unknown as {
            state: { value: { origin: { x: string }; targetBodyId: string } };
          }
        ).state;
        const x = Number(value.origin.x);
        asked.push(value.targetBodyId);
        return {
          validate: () => undefined,
          apply: (document) => {
            const built = { ...document } as ProjectDocument;
            planeX.set(built, { x, body: value.targetBodyId });
            return built;
          },
          resultBodyId: BODY
        };
      },
      derive: (document) =>
        new Promise((resolve) => {
          const { x, body } = planeX.get(document)!;
          replies.push({ x, release: () => resolve(outcome(x, body)) });
        })
    });
    act(() => hook.result.current.start('split', [], [], [COUPON]));
    act(() => {
      hook.result.current.pickPlane(END_FACE);
    });
    return { hook, replies, publishPreview, commit, asked };
  }

  /** The coupon's x = 52 halves kept under a refused +8. */
  async function keptUnderOffset() {
    const harnessed = harness();
    const { hook, replies } = harnessed;
    await settle(replies, 1);
    act(() => {
      hook.result.current.setValue('offset', -38);
    });
    await settle(replies, 2);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.setValue('offset', 8);
    });
    await settle(replies, 3);
    await waitFor(() =>
      expect(hook.result.current.refusalInput).toBe('Offset')
    );
    return harnessed;
  }

  /** The next build asked for, released, with the plane x it was for. */
  async function settle(
    replies: { x: number; release: () => void }[],
    n: number
  ) {
    await waitFor(() => expect(replies).toHaveLength(n));
    act(() => replies[n - 1]!.release());
    return replies[n - 1]!.x;
  }

  it('opens on the face touch, with its typed record for the bar', async () => {
    const { hook, replies } = harness();
    await waitFor(() => expect(replies).toHaveLength(1));
    expect(replies[0]!.x).toBe(90);
    act(() => replies[0]!.release());
    await waitFor(() =>
      expect(hook.result.current.refusal).toMatch(/only touches the body/)
    );
    expect(hook.result.current.refusalClassification).toEqual(
      record('unsupported', 'plane_on_face')
    );
    expect(hook.result.current.canFinish).toBe(false);
  });

  it('does not enable Done on a late frame for an earlier offset', async () => {
    const { hook, replies } = harness();
    await waitFor(() => expect(replies).toHaveLength(1));
    act(() => replies[0]!.release());
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    act(() => {
      hook.result.current.setValue('offset', -38);
    });
    await waitFor(() => expect(replies).toHaveLength(2));
    expect(replies[1]!.x).toBe(52);
    // +8 is typed while the x = 52 frame is still building.
    act(() => {
      hook.result.current.setValue('offset', 8);
    });
    act(() => replies[1]!.release());
    await waitFor(() => expect(replies).toHaveLength(3));
    // The x = 52 frame built, but it is not the offset in the field.
    expect(hook.result.current.values.offset).toBe(8);
    expect(hook.result.current.canFinish).toBe(false);
    act(() => {
      expect(hook.result.current.done()).toBe(false);
    });
    expect(replies[2]!.x).toBe(98);
    act(() => replies[2]!.release());
    await waitFor(() =>
      expect(hook.result.current.refusal).toMatch(/does not split the solid/)
    );
    expect(hook.result.current.refusalClassification).toEqual(
      record('invalid_input', 'plane_misses_body')
    );
    expect(hook.result.current.canFinish).toBe(false);
  });

  it('does not let a late refusal for an earlier offset stand over the current one', async () => {
    const { hook, replies } = harness();
    await waitFor(() => expect(replies).toHaveLength(1));
    act(() => replies[0]!.release());
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    act(() => {
      hook.result.current.setValue('offset', 8);
    });
    await waitFor(() => expect(replies).toHaveLength(2));
    // −38 is typed while the refused x = 98 frame is still building.
    act(() => {
      hook.result.current.setValue('offset', -38);
    });
    act(() => replies[1]!.release());
    await waitFor(() => expect(replies).toHaveLength(3));
    expect(hook.result.current.values.offset).toBe(-38);
    // The bar may still say the last refusal that landed (any refusal stays
    // until a newer frame lands; see the PR's U01 note), but it is never
    // the verdict on −38: Done waits for −38's own frame.
    expect(hook.result.current.canFinish).toBe(false);
    expect(replies[2]!.x).toBe(52);
    act(() => replies[2]!.release());
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(hook.result.current.refusal).toBeNull();
    expect(hook.result.current.refusalClassification).toBeNull();
  });

  // M11 (owner decision D5): Split keeps the last frame that built under a
  // refused offset, as Hole, Fillet and Chamfer do, and names the offset.
  it('keeps the x = 52 halves under a refused offset and names it', async () => {
    const { hook, replies, publishPreview } = harness();
    // The face pick at offset 0 is the first preview: refused, with nothing
    // built before it to keep or to show as stale.
    expect(await settle(replies, 1)).toBe(90);
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(hook.result.current.refusalInput).toBeNull();
    expect(hook.result.current.keptValues).toBeNull();
    expect(publishPreview).toHaveBeenLastCalledWith(null);

    act(() => {
      hook.result.current.setValue('offset', -38);
    });
    expect(await settle(replies, 2)).toBe(52);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    const halves = publishPreview.mock.lastCall?.[0] as ProjectDocument;
    expect(halves).not.toBeNull();

    act(() => {
      hook.result.current.setValue('offset', 8);
    });
    expect(await settle(replies, 3)).toBe(98);
    await waitFor(() =>
      expect(hook.result.current.refusal).toMatch(/does not split the solid/)
    );
    expect(hook.result.current.refusalClassification).toEqual(
      record('invalid_input', 'plane_misses_body')
    );
    expect(hook.result.current.refusalInput).toBe('Offset');
    // The offset arrow stands on the kept x = 52 plane; the field reads +8.
    expect(hook.result.current.keptValues?.offset).toBe(-38);
    expect(hook.result.current.values.offset).toBe(8);
    expect(hook.result.current.canFinish).toBe(false);
    act(() => {
      expect(hook.result.current.done()).toBe(false);
    });
    // Both picks stay, and the x = 52 halves are what the model shows.
    expect(hook.result.current.slots.bodies).toEqual([COUPON]);
    expect(hook.result.current.slots.plane).toEqual(END_FACE);
    expect(publishPreview).toHaveBeenLastCalledWith(halves);

    // Put back, −38 is its own request again and enables Done.
    act(() => {
      hook.result.current.setValue('offset', -38);
    });
    expect(await settle(replies, 4)).toBe(52);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(hook.result.current.refusal).toBeNull();
    expect(hook.result.current.refusalInput).toBeNull();
    expect(hook.result.current.keptValues).toBeNull();
  });

  it('names a plane picked again, not the offset its pick reset', async () => {
    const { hook, replies, publishPreview } = harness();
    await settle(replies, 1);
    act(() => {
      hook.result.current.setValue('offset', -38);
    });
    await settle(replies, 2);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    const halves = publishPreview.mock.lastCall?.[0] as ProjectDocument;
    // The far end face, picked: the offset goes back to 0, so the plane at
    // x = 0 only touches the body (refused here as a miss).
    act(() => {
      hook.result.current.pickPlane({
        kind: 'face',
        origin: { x: 0, y: 18, z: 7 },
        normal: { x: -1, y: 0, z: 0 }
      });
    });
    expect(await settle(replies, 3)).toBe(0);
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(hook.result.current.values.offset).toBe(0);
    expect(hook.result.current.refusalInput).toBe('Plane');
    expect(hook.result.current.canFinish).toBe(false);
    expect(publishPreview).toHaveBeenLastCalledWith(halves);
  });

  it('keeps no frame of the old body under a refusal on another', async () => {
    const { hook, replies, publishPreview } = harness();
    await settle(replies, 1);
    act(() => {
      hook.result.current.setValue('offset', -38);
    });
    await settle(replies, 2);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    // The witness block beside the coupon, picked with the plane kept.
    act(() => {
      hook.result.current.pickBody(WITNESS);
    });
    await settle(replies, 3);
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(hook.result.current.refusalInput).toBeNull();
    expect(hook.result.current.keptValues).toBeNull();
    expect(hook.result.current.canFinish).toBe(false);
    expect(publishPreview).toHaveBeenLastCalledWith(null);
    // An offset slid on the witness differs from the coupon's last frame by
    // its offset too, but that frame is of another body: still not kept.
    act(() => {
      hook.result.current.setValue('offset', 50);
    });
    await waitFor(() => expect(replies).toHaveLength(4));
    const published = publishPreview.mock.calls.length;
    await settle(replies, 4);
    // Its verdict landed: a refusal publishes what it leaves on screen.
    await waitFor(() =>
      expect(publishPreview.mock.calls.length).toBeGreaterThan(published)
    );
    expect(hook.result.current.refusal).not.toBeNull();
    expect(hook.result.current.refusalInput).toBeNull();
    expect(hook.result.current.keptValues).toBeNull();
    expect(publishPreview).toHaveBeenLastCalledWith(null);
  });

  // Review of #2242, finding 1: the coupon's kept halves and its "Offset"
  // refusal say nothing about the witness, so they come down at the pick,
  // not when the witness's own verdict lands.
  it('takes the kept halves and refusal down as soon as another body is picked', async () => {
    const { hook, replies, publishPreview } = harness();
    await settle(replies, 1);
    act(() => {
      hook.result.current.setValue('offset', -38);
    });
    await settle(replies, 2);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.setValue('offset', 8);
    });
    await settle(replies, 3);
    await waitFor(() =>
      expect(hook.result.current.refusalInput).toBe('Offset')
    );
    act(() => {
      hook.result.current.pickBody(WITNESS);
    });
    // The witness's frame is still building.
    await waitFor(() => expect(replies).toHaveLength(4));
    expect(hook.result.current.refusal).toBeNull();
    expect(hook.result.current.refusalInput).toBeNull();
    expect(hook.result.current.keptValues).toBeNull();
    expect(hook.result.current.canFinish).toBe(false);
    expect(publishPreview).toHaveBeenLastCalledWith(null);
    await settle(replies, 4);
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(hook.result.current.refusalInput).toBeNull();
    expect(publishPreview).toHaveBeenLastCalledWith(null);
  });

  // Review of #2242, finding 2: once the coupon's frame came down for the
  // witness, it is not there to keep. Picked back and refused, the coupon
  // names no input over a viewport that shows no halves.
  it('names nothing over a body picked back after its frame came down', async () => {
    const { hook, replies, publishPreview } = harness();
    await settle(replies, 1);
    act(() => {
      hook.result.current.setValue('offset', -38);
    });
    await settle(replies, 2);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.pickBody(WITNESS);
    });
    await settle(replies, 3);
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(publishPreview).toHaveBeenLastCalledWith(null);
    act(() => {
      hook.result.current.setValue('offset', 8);
    });
    await settle(replies, 4);
    await waitFor(() => expect(hook.result.current.values.offset).toBe(8));
    act(() => {
      hook.result.current.pickBody(COUPON);
    });
    await waitFor(() => expect(replies).toHaveLength(5));
    const published = publishPreview.mock.calls.length;
    expect(await settle(replies, 5)).toBe(98);
    await waitFor(() =>
      expect(publishPreview.mock.calls.length).toBeGreaterThan(published)
    );
    expect(hook.result.current.refusal).toMatch(/does not split the solid/);
    expect(hook.result.current.refusalInput).toBeNull();
    expect(hook.result.current.keptValues).toBeNull();
    expect(hook.result.current.canFinish).toBe(false);
    expect(publishPreview).toHaveBeenLastCalledWith(null);
  });

  // Re-check of #2242, finding 1: a coupon reply that lands after the
  // witness was picked is of the old target. Taking the kept halves down
  // re-renders with no refusal shown, and the late frame must still not be
  // drawn while the witness builds.
  it('never draws a late frame of the old body once another is picked', async () => {
    const { hook, replies, publishPreview } = harness();
    await settle(replies, 1);
    act(() => {
      hook.result.current.setValue('offset', -38);
    });
    await settle(replies, 2);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.setValue('offset', 8);
    });
    await settle(replies, 3);
    await waitFor(() =>
      expect(hook.result.current.refusalInput).toBe('Offset')
    );
    // −30 (x = 60) builds on the coupon, but its reply is still held when
    // the witness is picked.
    act(() => {
      hook.result.current.setValue('offset', -30);
    });
    await waitFor(() => expect(replies).toHaveLength(4));
    expect(replies[3]!.x).toBe(60);
    act(() => {
      hook.result.current.pickBody(WITNESS);
    });
    expect(hook.result.current.refusal).toBeNull();
    expect(publishPreview).toHaveBeenLastCalledWith(null);
    const picked = publishPreview.mock.calls.length;
    await settle(replies, 4);
    // The witness builds only once the coupon's reply has been published.
    await waitFor(() => expect(replies).toHaveLength(5));
    expect(publishPreview.mock.calls.slice(picked)).toEqual([]);
    await settle(replies, 5);
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(hook.result.current.refusalInput).toBeNull();
    expect(
      publishPreview.mock.calls.slice(picked).every(([shown]) => shown === null)
    ).toBe(true);
  });

  // Preview checks of #2242: in the app the take-down ran in a passive
  // effect, a paint after the Objects pick, and the viewer installed it a
  // paint later still, so the new pick showed over the coupon's halves, its
  // "Offset" refusal and the kept −35 on the chip, then the halves under
  // "Checking…". A click is a discrete event, which React renders and
  // commits synchronously; the take-down must be part of that same commit,
  // done before anything can paint. Its state and the host's preview are set
  // together, so the hook's own result stands for both here.
  it('takes the kept halves down in the commit of the pick itself', async () => {
    const { hook, replies, publishPreview, asked } = await keptUnderOffset();
    const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const actEnvironment = scope.IS_REACT_ACT_ENVIRONMENT;
    // Rendered as React renders a click, not drained by act.
    scope.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      flushSync(() => {
        hook.result.current.pickBody(WITNESS);
      });
      expect(hook.result.current.slots.bodies[0]?.bodyId).toBe(WITNESS.bodyId);
      expect(hook.result.current.refusal).toBeNull();
      expect(hook.result.current.refusalInput).toBeNull();
      expect(hook.result.current.keptValues).toBeNull();
      expect(hook.result.current.canFinish).toBe(false);
      expect(publishPreview).toHaveBeenLastCalledWith(null);
    } finally {
      scope.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    }
    // The witness's own build follows, and its refusal keeps nothing.
    await waitFor(() => expect(asked.at(-1)).toBe(WITNESS.bodyId));
    await settle(replies, 4);
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(hook.result.current.refusalInput).toBeNull();
    expect(publishPreview).toHaveBeenLastCalledWith(null);
  });

  // The same, with +8 typed on the witness before its first frame lands:
  // no refusal stood when the body changed, so it is the witness's refusal
  // taking the coupon's frame down that leaves nothing to keep.
  it('keeps nothing once a refusal on another body took the frame down', async () => {
    const { hook, replies, publishPreview } = harness();
    await settle(replies, 1);
    act(() => {
      hook.result.current.setValue('offset', -38);
    });
    await settle(replies, 2);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.pickBody(WITNESS);
    });
    await waitFor(() => expect(replies).toHaveLength(3));
    act(() => {
      hook.result.current.setValue('offset', 8);
    });
    await settle(replies, 3);
    await settle(replies, 4);
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    expect(hook.result.current.refusalInput).toBeNull();
    expect(publishPreview).toHaveBeenLastCalledWith(null);
    act(() => {
      hook.result.current.pickBody(COUPON);
    });
    await waitFor(() => expect(replies).toHaveLength(5));
    const published = publishPreview.mock.calls.length;
    expect(await settle(replies, 5)).toBe(98);
    await waitFor(() =>
      expect(publishPreview.mock.calls.length).toBeGreaterThan(published)
    );
    expect(hook.result.current.refusalInput).toBeNull();
    expect(hook.result.current.keptValues).toBeNull();
    expect(publishPreview).toHaveBeenLastCalledWith(null);
  });

  it('commits nothing when a refused offset is escaped', async () => {
    const { hook, replies, publishPreview, commit } = harness();
    await settle(replies, 1);
    act(() => {
      hook.result.current.setValue('offset', -38);
    });
    await settle(replies, 2);
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.setValue('offset', 8);
    });
    await settle(replies, 3);
    await waitFor(() =>
      expect(hook.result.current.refusalInput).toBe('Offset')
    );
    act(() => {
      expect(hook.result.current.cancel()).toBe(true);
    });
    expect(commit).not.toHaveBeenCalled();
    // The kept frame comes down with the command.
    expect(publishPreview).toHaveBeenLastCalledWith(null);
    expect(hook.result.current.refusal).toBeNull();
  });

  // Review of #2074, finding 3: a stored Split that already fails (an
  // upstream change put its plane on a face) reopens on that same failure.
  // The preview repeats the stored warning, so it is not new; the edit's own
  // refusal is reported without its `Feature "…":` lead, and its typed
  // record must still come with it.
  it("keeps the typed record of an edited Split's repeated failure", async () => {
    const stored = ON_FACE.featureWarnings![0]!;
    const base = {
      derived: {
        bodyRepresentations: { [COUPON.bodyId]: {} },
        warnings: [stored.message],
        featureWarnings: [stored]
      }
    } as unknown as ProjectDocument;
    const { hook } = setup({
      baseDocument: () => base,
      derive: async () => ON_FACE
    });
    act(() =>
      hook.result.current.edit('split', {
        featureId: stored.featureId,
        nodeId: 'node_split',
        name: 'Split',
        data: {
          featureKind: 'split',
          targetBodyId: COUPON.bodyId,
          secondBodyId: 'body_second' as BodyId,
          plane: {
            origin: { x: 90, y: 18, z: 7 },
            normal: { x: 1, y: 0, z: 0 }
          }
        } as unknown as InPlaceEditSeed['data'],
        resultBodyId: BODY,
        ownBodyIds: [BODY, 'body_second' as BodyId],
        slots: {
          profiles: [],
          axisId: null,
          path: [],
          guide: [],
          faces: [],
          bodies: [COUPON],
          plane: END_FACE,
          edges: []
        },
        values: {},
        raws: {},
        touched: [],
        options: { planeMode: 'picked', keepOriginal: 'no' },
        axes: [],
        choices: {},
        lockedOptions: [],
        notice: null
      })
    );
    await waitFor(() =>
      expect(hook.result.current.refusal).toMatch(/^split: unsupported/)
    );
    expect(hook.result.current.refusalClassification).toEqual(
      record('unsupported', 'plane_on_face')
    );
    expect(hook.result.current.canFinish).toBe(false);
  });

  it('shows the typed sentence in the bar', () => {
    render(
      <InPlaceCommandBar
        title="Split"
        hint="Slide the plane, or pick another"
        canFinish={false}
        refusal={ON_FACE.featureWarnings![0]!.message}
        refusalClassification={record('unsupported', 'plane_on_face')}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'The cutting plane lies on a face of the body and only touches it. Slide the plane into the body.'
    );
  });
});

describe('useInPlaceCommand: M11 Mirror of several bodies', () => {
  const box = (id: string, x: number) => ({
    bodyId: id as BodyId,
    min: { x, y: 0, z: 0 },
    max: { x: x + 10, y: 10, z: 10 }
  });
  const LEFT = box('body_left', 0);
  const RIGHT = box('body_right', 20);
  const PLANE = {
    kind: 'principal' as const,
    plane: 'YZ' as const,
    origin: { x: 0, y: 0, z: 0 },
    normal: { x: 1, y: 0, z: 0 }
  };
  const KERNEL = 'Feature "Mirror 2": The plane is not finite.';
  const RECORD = { category: 'invalid-input', code: 'plane-not-finite' };
  const PICK = {
    name: 'Right block',
    advice: 'Remove it from the picks, or pick another plane.'
  };

  /** A host whose mirror of `body_right` refuses, as the kernel would. */
  function harness() {
    const built: InPlaceRequest[] = [];
    const targets = (request: InPlaceRequest): string[] =>
      request.tool === 'modeling-each'
        ? request.states.map((state) =>
            'targetBodyId' in state.value ? state.value.targetBodyId : ''
          )
        : request.tool === 'modeling' && 'targetBodyId' in request.state.value
          ? [request.state.value.targetBodyId]
          : [];
    const refuses = new WeakSet<object>();
    const { hook, commit } = setup({
      buildCommand: (request) => {
        built.push(request);
        const refused = targets(request).includes(RIGHT.bodyId);
        return {
          validate: () => undefined,
          apply: (document) => {
            const frame = { ...document } as ProjectDocument;
            if (refused) refuses.add(frame);
            return frame;
          },
          resultBodyId: BODY,
          ...(request.tool === 'modeling-each'
            ? {
                check: () => {
                  if (refused) throw new Error('No mirrored body was made.');
                },
                refusedPick: () => (refused ? PICK : null)
              }
            : {})
        };
      },
      derive: async (document) =>
        refuses.has(document)
          ? {
              ...fakeDocument(true).derived,
              warnings: [KERNEL],
              featureWarnings: [
                {
                  featureId: 'feat_right' as FeatureId,
                  featureName: 'Mirror 2',
                  kind: 'build-failed',
                  message: KERNEL,
                  kernelRefusal: RECORD
                } as FeatureWarning
              ]
            }
          : fakeDocument(true).derived
    });
    return { hook, commit, built };
  }

  it('previews every picked body as one request, and one body as Mirror always was', async () => {
    const { hook, built } = harness();
    act(() => hook.result.current.start('mirror', [], [], [LEFT]));
    act(() => {
      hook.result.current.pickPlane(PLANE);
    });
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(built.at(-1)).toMatchObject({
      tool: 'modeling',
      state: { operation: 'mirror', value: { targetBodyId: LEFT.bodyId } }
    });
    // A second body joins the picks; the first stays.
    act(() => {
      hook.result.current.pickBody(box('body_middle', 40));
    });
    await waitFor(() =>
      expect(built.at(-1)).toMatchObject({ tool: 'modeling-each' })
    );
    expect(hook.result.current.slots.bodies.map((body) => body.bodyId)).toEqual(
      [LEFT.bodyId, 'body_middle']
    );
    expect(hook.result.current.hint).toBe(
      '2 bodies · Slide the plane, or pick another'
    );
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      expect(hook.result.current.done()).toBe(true);
    });
  });

  it('#2393: a typed normal of 0, 0, 0 says why and holds Done until it has a direction', async () => {
    const { hook, built } = harness();
    act(() => hook.result.current.start('mirror', [], [], [LEFT]));
    act(() => hook.result.current.setOption('planeMode', 'typed'));
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(hook.result.current.standingRefusal).toBeNull();
    const before = built.length;
    act(() => {
      expect(hook.result.current.setValue('planeNZ', 0)).toBe(true);
    });
    const why =
      'The plane normal needs at least one nonzero component: type a nonzero Normal X, Y or Z.';
    expect(hook.result.current.values.planeNZ).toBe(0);
    expect(hook.result.current.request).toBeNull();
    expect(hook.result.current.canFinish).toBe(false);
    expect(hook.result.current.refusal).toBe(why);
    expect(hook.result.current.refusalInput).toBeNull();
    expect(hook.result.current.standingRefusal).toEqual({
      valueIds: ['planeNX', 'planeNY', 'planeNZ'],
      message: why
    });
    expect(built.length).toBe(before);
    act(() => {
      expect(hook.result.current.done()).toBe(false);
    });
    // A direction again: the refusal goes and the preview comes back.
    act(() => {
      expect(hook.result.current.setValue('planeNZ', 1)).toBe(true);
    });
    expect(hook.result.current.standingRefusal).toBeNull();
    expect(hook.result.current.refusal).toBeNull();
    expect(hook.result.current.hint).toBe(
      'Slide the plane, or click its chips to type'
    );
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(built.length).toBeGreaterThan(before);
  });

  it('#2393: with no body picked, a zero normal leaves the hint asking for one', async () => {
    const { hook } = harness();
    act(() => hook.result.current.start('mirror', [], [], [LEFT]));
    act(() => hook.result.current.setOption('planeMode', 'typed'));
    act(() => {
      hook.result.current.setValue('planeNZ', 0);
    });
    expect(hook.result.current.standingRefusal).not.toBeNull();
    // The only body taken off the picks: its chips, the Normal among them,
    // go with it, so the bar asks for a body instead.
    act(() => {
      hook.result.current.pickBody(LEFT);
    });
    expect(hook.result.current.slots.bodies).toEqual([]);
    expect(hook.result.current.standingRefusal).toBeNull();
    expect(hook.result.current.refusal).toBeNull();
    expect(hook.result.current.hint).toBe('Click the body to mirror');
    // A body again: the normal is still 0, 0, 0, and says so.
    act(() => {
      hook.result.current.pickBody(LEFT);
    });
    expect(hook.result.current.refusal).toMatch(/plane normal needs/);
  });

  it('#2348: a picked datum plane is not offered a slide', async () => {
    const { hook } = harness();
    act(() => hook.result.current.start('mirror', [], [], [LEFT]));
    act(() => {
      hook.result.current.pickPlane({
        kind: 'datum',
        featureId: 'datum_1' as FeatureId
      });
    });
    expect(hook.result.current.hint).toBe(
      'Pick another plane, or edit the datum plane to move it'
    );
    expect(
      hook.result.current.handles.some((handle) => handle.valueId === 'offset')
    ).toBe(false);
  });

  it('names the refused body, holds Done, keeps every pick, and clears once it is removed', async () => {
    const { hook, commit } = harness();
    act(() => hook.result.current.start('mirror', [], [], [LEFT, RIGHT]));
    act(() => {
      hook.result.current.pickPlane(PLANE);
    });
    // The kernel's own sentence stands with its typed record; the refused
    // body and what to do about it go to the bar as data, not prose.
    await waitFor(() => expect(hook.result.current.refusal).toBe(KERNEL));
    expect(hook.result.current.refusalClassification).toEqual(RECORD);
    expect(hook.result.current.refusalPick).toEqual(PICK);
    expect(hook.result.current.canFinish).toBe(false);
    act(() => {
      expect(hook.result.current.done()).toBe(false);
    });
    expect(commit).not.toHaveBeenCalled();
    expect(hook.result.current.slots.bodies.map((body) => body.bodyId)).toEqual(
      [LEFT.bodyId, RIGHT.bodyId]
    );
    expect(hook.result.current.slots.plane).toEqual(PLANE);
    // Clicked out, the rest mirror.
    act(() => {
      hook.result.current.pickBody(RIGHT);
    });
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(hook.result.current.refusal).toBeNull();
    expect(hook.result.current.refusalPick).toBeNull();
  });

  // Regression (re-check of #2247 at 50af764): the body named ahead of a
  // refusal is the one whose feature's warning the bar shows. An earlier
  // feature's new failure, shown first, names no picked body.
  it('names a body only when its own Mirror is the refusal shown', async () => {
    const members: MirrorSetMember[] = [LEFT, RIGHT].map((body, index) => ({
      sourceBodyId: body.bodyId,
      featureId: `feat_${index}` as FeatureId,
      featureName: index === 0 ? 'Mirror' : 'Mirror 2',
      resultBodyId: `body_out_${index}` as BodyId
    }));
    const names: Record<string, string> = {
      [LEFT.bodyId]: 'Left block',
      [RIGHT.bodyId]: 'Right block'
    };
    const EARLIER = {
      featureId: 'feat_place' as FeatureId,
      featureName: 'Place block',
      kind: 'build-failed',
      message: 'Feature "Place block": The move is not finite.',
      kernelRefusal: { category: 'invalid-input', code: 'move-not-finite' }
    } as FeatureWarning;
    const MIRROR_2 = {
      featureId: 'feat_1' as FeatureId,
      featureName: 'Mirror 2',
      kind: 'build-failed',
      message: KERNEL,
      kernelRefusal: RECORD
    } as FeatureWarning;
    let warnings: FeatureWarning[] = [EARLIER, MIRROR_2];
    const { hook } = setup({
      buildCommand: () => ({
        validate: () => undefined,
        apply: (document) => ({ ...document }),
        resultBodyId: BODY,
        check: (derived) => {
          if (refusedMirrorMember(members, derived)) {
            throw new Error('This did not produce a valid body.');
          }
        },
        refusedPick: (derived, shown) => {
          const member = mirrorRefusalMember(members, derived, shown);
          return member
            ? {
                name: names[member.sourceBodyId]!,
                advice: 'Remove it from the picks, or pick another plane.'
              }
            : null;
        }
      }),
      derive: async () =>
        ({
          ...fakeDocument(true).derived,
          bodyRepresentations: { [BODY]: {}, body_out_0: {} },
          warnings: warnings.map((warning) => warning.message),
          featureWarnings: warnings
        }) as unknown as ProjectDocument['derived']
    });
    act(() => hook.result.current.start('mirror', [], [], [LEFT, RIGHT]));
    act(() => {
      hook.result.current.pickPlane(PLANE);
    });
    // The earlier feature's words and record lead, and no body is blamed.
    await waitFor(() =>
      expect(hook.result.current.refusal).toBe(EARLIER.message)
    );
    expect(hook.result.current.refusalClassification).toEqual(
      EARLIER.kernelRefusal
    );
    expect(hook.result.current.refusalPick).toBeNull();
    expect(hook.result.current.canFinish).toBe(false);
    // With Mirror 2's refusal the one shown, its body is named.
    warnings = [MIRROR_2];
    act(() => {
      hook.result.current.pickPlane({ ...PLANE, origin: { x: 1, y: 0, z: 0 } });
    });
    await waitFor(() => expect(hook.result.current.refusal).toBe(KERNEL));
    expect(hook.result.current.refusalClassification).toEqual(RECORD);
    expect(hook.result.current.refusalPick).toEqual(PICK);
  });

  it('an edit of one Mirror takes one body: a click replaces it', () => {
    const { hook } = harness();
    act(() =>
      hook.result.current.edit('mirror', {
        featureId: 'feat_1' as FeatureId,
        nodeId: 'node_1',
        name: 'Mirror 3',
        data: {
          featureKind: 'mirror',
          targetBodyId: LEFT.bodyId,
          plane: {
            origin: { x: 0, y: 0, z: 0 },
            normal: { x: 1, y: 0, z: 0 }
          }
        },
        resultBodyId: BODY,
        ownBodyIds: [BODY],
        slots: {
          profiles: [],
          axisId: null,
          path: [],
          guide: [],
          faces: [],
          bodies: [LEFT],
          plane: PLANE,
          edges: []
        },
        values: {},
        raws: {},
        touched: [],
        options: {},
        axes: [],
        choices: {},
        lockedOptions: [],
        notice: null
      })
    );
    act(() => {
      hook.result.current.pickBody(RIGHT);
    });
    expect(hook.result.current.slots.bodies.map((body) => body.bodyId)).toEqual(
      [RIGHT.bodyId]
    );
  });
});

/**
 * M11 (schema v170): the Split command holds its plane, slid as it stands,
 * as a tool and takes another; each held tool can be let go of again.
 */
describe('useInPlaceCommand: a Split by several tools', () => {
  const CUBE = {
    bodyId: 'body_cube' as BodyId,
    min: { x: 0, y: 0, z: 0 },
    max: { x: 10, y: 10, z: 10 }
  };
  const YZ = {
    kind: 'principal' as const,
    plane: 'YZ',
    origin: { x: 0, y: 0, z: 0 },
    normal: { x: 1, y: 0, z: 0 }
  };
  const XZ = {
    kind: 'principal' as const,
    plane: 'XZ',
    origin: { x: 0, y: 0, z: 0 },
    normal: { x: 0, y: 1, z: 0 }
  };
  const valueOf = (request: InPlaceRequest | undefined) =>
    (request as unknown as { state: { value: Record<string, unknown> } })?.state
      .value;

  it('holds the slid plane, asks for the next, and lets a tool go again', async () => {
    const { hook, built } = setup();
    act(() => hook.result.current.start('split', [], [], [CUBE]));
    act(() => {
      hook.result.current.pickPlane(YZ);
    });
    act(() => {
      hook.result.current.setValue('offset', 5);
    });
    await waitFor(() =>
      expect(valueOf(built.at(-1))?.origin).toEqual({ x: '5', y: '0', z: '0' })
    );
    let held = false;
    act(() => {
      held = hook.result.current.holdSplitTool();
    });
    expect(held).toBe(true);
    expect(hook.result.current.slots.plane).toBeNull();
    expect(
      hook.result.current.slots.splitTools?.map((tool) => tool.label)
    ).toEqual(['X = 5']);
    // The held tool alone is the one-plane Split; the slide starts over.
    expect(hook.result.current.values.offset ?? 0).toBe(0);
    act(() => {
      hook.result.current.pickPlane(XZ);
    });
    act(() => {
      hook.result.current.setValue('offset', 5);
    });
    await waitFor(() =>
      expect(valueOf(built.at(-1))?.tools).toEqual([
        {
          origin: { x: '0', y: '5', z: '0' },
          normal: { x: '0', y: '1', z: '0' }
        }
      ])
    );
    expect(valueOf(built.at(-1))?.origin).toEqual({ x: '5', y: '0', z: '0' });
    act(() => {
      hook.result.current.removeSplitTool(0);
    });
    expect(hook.result.current.slots.splitTools).toBeUndefined();
    await waitFor(() =>
      expect(valueOf(built.at(-1))?.origin).toEqual({ x: '0', y: '5', z: '0' })
    );
    expect(valueOf(built.at(-1))).not.toHaveProperty('tools');
  });

  it('holds nothing before a plane is picked', () => {
    const { hook } = setup();
    act(() => hook.result.current.start('split', [], [], [CUBE]));
    let held = true;
    act(() => {
      held = hook.result.current.holdSplitTool();
    });
    expect(held).toBe(false);
    expect(hook.result.current.slots.splitTools).toBeUndefined();
  });
});

describe('useInPlaceCommand: #2346 a point offset from an earlier point', () => {
  const from = {
    type: 'datum-point' as const,
    datumFeatureId: 'point_1' as FeatureId
  };
  const sourceAt = (at: { x: number; y: number; z: number }) => ({
    kind: 'point' as const,
    key: 'datum-point:point_1',
    source: from,
    at
  });
  const seed = (at: { x: number; y: number; z: number }): InPlaceEditSeed => ({
    featureId: 'point_2' as FeatureId,
    nodeId: 'node_2',
    name: 'Point 2',
    data: {
      featureKind: 'datum-point',
      definition: { kind: 'offset', from, offset: { x: 0, y: 0, z: 3.25 } }
    },
    resultBodyId: undefined,
    ownBodyIds: [],
    slots: {
      profiles: [],
      axisId: null,
      path: [],
      guide: [],
      faces: [],
      bodies: [],
      plane: null,
      edges: [],
      refs: [sourceAt(at)]
    },
    values: { x: 0, y: 0, z: 3.25 },
    raws: {},
    touched: ['x', 'y', 'z'],
    options: {},
    axes: [],
    choices: {},
    lockedOptions: [],
    notice: null
  });

  it('edits the height and commits it from the same point', async () => {
    const { hook, commit } = setup();
    act(() =>
      hook.result.current.edit('datum-point', seed({ x: 4, y: 5, z: 6 }))
    );
    expect(hook.result.current.slots.refs).toEqual([
      sourceAt({ x: 4, y: 5, z: 6 })
    ]);
    expect(hook.result.current.values).toMatchObject({ x: 0, y: 0, z: 3.25 });
    expect(hook.result.current.hint).toBe('Drag X, Y, Z from the picked point');
    act(() => {
      hook.result.current.setValue('z', 7.5);
    });
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    act(() => {
      hook.result.current.done();
    });
    expect(commit.mock.calls.at(-1)?.[0]).toEqual({
      tool: 'datum-point',
      definition: { kind: 'offset', from, offset: { x: 0, y: 0, z: 7.5 } }
    });
    expect(commit.mock.calls.at(-1)?.[1]).toBe('Point 2');
  });

  it('follows the source point while it is not picked again', () => {
    let at = { x: 4, y: 5, z: 6 };
    const options: UseInPlaceCommandOptions = {
      ...setupOptions([], vi.fn()),
      baseVersion: 1,
      reseed: () => ({ tool: 'datum-point', seed: seed(at) })
    };
    const hook = renderHook(
      (props: UseInPlaceCommandOptions) => useInPlaceCommand(props),
      { initialProps: options }
    );
    act(() => hook.result.current.edit('datum-point', seed(at)));
    // An undo moves the earlier point: the handles stand on it again.
    at = { x: 4, y: 5, z: 9 };
    hook.rerender({ ...options, baseVersion: 2 });
    expect(hook.result.current.slots.refs).toEqual([sourceAt(at)]);
    // Another point picked is the user's own, and stays.
    const other = {
      kind: 'point' as const,
      key: 'datum-point:point_0',
      source: {
        type: 'datum-point' as const,
        datumFeatureId: 'point_0' as FeatureId
      },
      at: { x: 1, y: 1, z: 1 }
    };
    act(() => {
      void hook.result.current.pickRef(other);
    });
    at = { x: 4, y: 5, z: 12 };
    hook.rerender({ ...options, baseVersion: 3 });
    expect(hook.result.current.slots.refs).toEqual([other]);
  });
});

describe('useInPlaceCommand: Path pattern fit (#2140)', () => {
  // The issue's stadium, 80 + 40π round: 40 straights at y 55 and 95, R20
  // ends about (120, 75) and (80, 75), picked from the bottom straight.
  const STADIUM: PathCurve2[] = [
    {
      kind: 'line',
      id: 'l_b',
      start: { x: 80, y: 55 },
      end: { x: 120, y: 55 }
    },
    {
      kind: 'arc',
      id: 'a_r',
      center: { x: 120, y: 75 },
      radius: 20,
      startAngle: -Math.PI / 2,
      sweep: Math.PI
    },
    {
      kind: 'line',
      id: 'l_t',
      start: { x: 120, y: 95 },
      end: { x: 80, y: 95 }
    },
    {
      kind: 'arc',
      id: 'a_l',
      center: { x: 80, y: 75 },
      radius: 20,
      startAngle: Math.PI / 2,
      sweep: Math.PI
    }
  ];

  it('says the last copy lands on the original over the preview refusal, and holds Done', async () => {
    const { hook } = setup({
      sketchPath: (sketchId, entityIds) =>
        sketchId === SKETCH
          ? {
              basis: TOP,
              curves: entityIds.map((id) =>
                STADIUM.find((curve) => curve.id === id)!
              )
            }
          : null
    });
    act(() =>
      hook.result.current.start(
        'path-pattern',
        [],
        [],
        [
          {
            bodyId: BODY,
            min: { x: 0, y: 0, z: 0 },
            max: { x: 180, y: 110, z: 12 }
          }
        ]
      )
    );
    act(() =>
      hook.result.current.setPicks({
        path: STADIUM.map((curve) => ({ sketchId: SKETCH, entityId: curve.id }))
      })
    );
    act(() => {
      expect(hook.result.current.setValue('count', 8)).toBe(true);
      // (80 + 40π) / 8, as typed in the issue.
      expect(hook.result.current.setValue('spacing', 25.707963267948966)).toBe(
        true
      );
    });
    await waitFor(() => expect(hook.result.current.canFinish).toBe(true));
    expect(hook.result.current.standingRefusal).toBeNull();
    act(() => {
      expect(hook.result.current.setValue('count', 9)).toBe(true);
    });
    const why =
      'Copy 9 would land on the original where the path starts: 9 copies 25.708 apart go exactly once round the 205.664 path, and Count includes the original. Use 8 copies, or a spacing of 1/9 of the path for 9.';
    expect(hook.result.current.standingRefusal).toEqual({
      valueIds: ['count', 'spacing'],
      message: why
    });
    // Shown over whatever the exact preview says of the same values.
    expect(hook.result.current.refusal).toBe(why);
    expect(hook.result.current.canFinish).toBe(false);
    act(() => {
      expect(hook.result.current.done()).toBe(false);
    });
  });
});
