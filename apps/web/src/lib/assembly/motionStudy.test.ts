import { describe, expect, it } from 'vitest';
import {
  coupledJointValues,
  emptyAssemblySet,
  evaluateTrack,
  jointSweepRange,
  jointSweepValue,
  motionStudyDrivers,
  motionStudyValues,
  type AssemblyFrame,
  type AssemblyJoint,
  type AssemblyJointKind,
  type AssemblyMotionStudy,
  type AssemblySet
} from '@openzcad/shared';
import {
  KEY_TIME_TOLERANCE_S,
  addTrack,
  createDefaultStudy,
  deleteKey,
  dofName,
  formatDofValue,
  formatKeyTime,
  formatStudyTime,
  jointSweepStudy,
  keyPoseAt,
  keyTimeBounds,
  moveKey,
  nextKeyTime,
  nextStudyName,
  overriddenTracks,
  previousKeyTime,
  removeTrack,
  rulerTicks,
  setKeyAt,
  setStudyDuration,
  studyError,
  studyKeyTimes,
  trackCurvePoints,
  untrackedMotions,
  updateKey
} from './motionStudy';

const FRAME: AssemblyFrame = {
  origin: { x: 0, y: 0, z: 0 },
  zAxis: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 }
};

const PLACEMENT = {
  translation: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 }
};

function joint(
  id: string,
  kind: AssemblyJointKind,
  parent: string,
  child: string,
  values: number[]
): AssemblyJoint {
  return {
    id,
    name: id === 'j_pivot' ? 'Pivot' : id === 'j_slide' ? 'Slide' : id,
    kind,
    parent: { componentId: parent, frame: FRAME },
    child: { componentId: child, frame: FRAME },
    values,
    limits: values.map(() => null)
  };
}

function assembly(): AssemblySet {
  return {
    ...emptyAssemblySet(),
    components: ['a', 'b', 'c', 'd'].map((id, index) => ({
      id,
      name: id.toUpperCase(),
      bodyId: `body_${id}` as AssemblySet['components'][number]['bodyId'],
      grounded: index === 0,
      placement: PLACEMENT
    })),
    joints: [
      joint('j_pivot', 'revolute', 'a', 'b', [15]),
      joint('j_fixed', 'rigid', 'a', 'c', []),
      joint('j_slide', 'cylindrical', 'a', 'd', [0, 4])
    ]
  };
}

function study(keys: [number, number][] = [[0, 0]]): AssemblyMotionStudy {
  return {
    id: 'study_1',
    name: 'Motion 1',
    durationS: 2,
    playback: 'loop',
    tracks: [
      {
        jointId: 'j_pivot',
        dof: 0,
        keys: keys.map(([t, value]) => ({ t, value, easing: 'linear' }))
      }
    ]
  };
}

describe('motion study helpers', () => {
  it('creates a two second looping study keyed where the joints stand', () => {
    const set = assembly();
    const created = createDefaultStudy(
      set,
      'study_new',
      new Map([['j_pivot', [42]]])
    );
    expect(created).toMatchObject({
      id: 'study_new',
      name: 'Animation 1',
      durationS: 2,
      playback: 'loop'
    });
    // One track per joint that moves (its first motion); the rigid joint
    // has none. The shown value wins over the saved one.
    expect(created.tracks).toEqual([
      {
        jointId: 'j_pivot',
        dof: 0,
        keys: [{ t: 0, value: 42, easing: 'linear' }]
      },
      {
        jointId: 'j_slide',
        dof: 0,
        keys: [{ t: 0, value: 0, easing: 'linear' }]
      }
    ]);
    expect(studyError(set, created)).toBeNull();
  });

  it('names new studies after the first unused number', () => {
    const set = assembly();
    expect(nextStudyName(undefined)).toBe('Animation 1');
    set.studies = [
      { ...study(), name: 'Animation 1' },
      { ...study(), id: 'study_3', name: 'Animation 3' }
    ];
    expect(nextStudyName(set)).toBe('Animation 2');
    // A study an older version named "Motion 1" keeps its name and does not
    // hold up the new numbering (review I57).
    set.studies = [study()];
    expect(set.studies[0]!.name).toBe('Motion 1');
    expect(nextStudyName(set)).toBe('Animation 1');
  });

  it('inserts keys in order and replaces one within 1 ms', () => {
    const base = study([
      [0, 0],
      [1, 90]
    ]);
    const inserted = setKeyAt(base, 0, 0.5, 30);
    expect(inserted?.tracks[0]?.keys.map((k) => [k.t, k.value])).toEqual([
      [0, 0],
      [0.5, 30],
      [1, 90]
    ]);
    // Within the tolerance: the existing key keeps its time and easing.
    const replaced = setKeyAt(
      {
        ...base,
        tracks: [
          {
            ...base.tracks[0]!,
            keys: [
              { t: 0, value: 0, easing: 'linear' },
              { t: 1, value: 90, easing: 'ease' }
            ]
          }
        ]
      },
      0,
      1 + KEY_TIME_TOLERANCE_S * 0.9,
      45
    );
    expect(replaced?.tracks[0]?.keys).toEqual([
      { t: 0, value: 0, easing: 'linear' },
      { t: 1, value: 45, easing: 'ease' }
    ]);
    // Just beyond it is a new key.
    expect(
      setKeyAt(base, 0, 0.9985, 45)?.tracks[0]?.keys.map((k) => k.t)
    ).toEqual([0, 0.9985, 1]);
    // Clamped into the study, never edits its input.
    expect(setKeyAt(base, 0, 5, 10)?.tracks[0]?.keys.at(-1)).toEqual({
      t: 2,
      value: 10,
      easing: 'linear'
    });
    expect(base.tracks[0]?.keys).toHaveLength(2);
    expect(setKeyAt(base, 0, 0.5, Number.NaN)).toBeNull();
    expect(setKeyAt(base, 3, 0.5, 1)).toBeNull();
  });

  it('moves a key only between its neighbours, 1 ms clear of them', () => {
    const base = study([
      [0, 0],
      [0.5, 30],
      [1, 90]
    ]);
    expect(keyTimeBounds(base, 0, 1)).toEqual({ min: 0.001, max: 0.999 });
    expect(moveKey(base, 0, 1, 0.75)?.t).toBe(0.75);
    expect(moveKey(base, 0, 1, 5)?.t).toBe(0.999);
    expect(moveKey(base, 0, 1, -1)?.t).toBe(0.001);
    // The last key runs to the study's end, the first to its start.
    expect(moveKey(base, 0, 2, 9)?.t).toBe(2);
    expect(moveKey(base, 0, 0, 0.3)?.t).toBe(0.3);
    const moved = moveKey(base, 0, 1, 5)!.study;
    expect(studyError(assembly(), moved)).toBeNull();
    expect(moveKey(base, 0, 7, 0.2)).toBeNull();
  });

  it('edits a key value and easing, and refuses a non-finite value', () => {
    const base = study([
      [0, 0],
      [1, 90]
    ]);
    expect(
      updateKey(base, 0, 1, { value: 45, easing: 'ease' })?.tracks[0]?.keys[1]
    ).toEqual({ t: 1, value: 45, easing: 'ease' });
    expect(updateKey(base, 0, 1, { value: Infinity })).toBeNull();
  });

  it('deletes keys but keeps one on every track', () => {
    const base = study([
      [0, 0],
      [1, 90]
    ]);
    const one = deleteKey(base, 0, 0);
    expect(one?.tracks[0]?.keys).toEqual([
      { t: 1, value: 90, easing: 'linear' }
    ]);
    expect(deleteKey(one!, 0, 0)).toBeNull();
  });

  it('adds a track per untracked joint motion, once', () => {
    const set = assembly();
    const base = study();
    expect(
      untrackedMotions(set, base).map(({ joint, dof }) => `${joint.id}/${dof}`)
    ).toEqual(['j_slide/0', 'j_slide/1']);
    const added = addTrack(set, base, 'j_slide', 1, 4);
    expect(added?.tracks[1]).toEqual({
      jointId: 'j_slide',
      dof: 1,
      keys: [{ t: 0, value: 4, easing: 'linear' }]
    });
    expect(addTrack(set, added!, 'j_slide', 1, 4)).toBeNull();
    expect(addTrack(set, base, 'j_fixed', 0, 0)).toBeNull();
    expect(addTrack(set, base, 'j_slide', 2, 0)).toBeNull();
    expect(addTrack(set, base, 'missing', 0, 0)).toBeNull();
    expect(removeTrack(added!, 0)?.tracks.map((t) => t.jointId)).toEqual([
      'j_slide'
    ]);
  });

  it('clamps keys into a shorter duration, keeping them in order', () => {
    const base = study([
      [0, 0],
      [0.5, 10],
      [1.5, 20],
      [2, 30]
    ]);
    const shorter = setStudyDuration(base, 1);
    expect(shorter?.durationS).toBe(1);
    expect(shorter?.tracks[0]?.keys.map((k) => k.t)).toEqual([
      0, 0.5, 0.999, 1
    ]);
    expect(studyError(assembly(), shorter!)).toBeNull();
    // Longer leaves every key where it was.
    expect(setStudyDuration(base, 4)?.tracks[0]?.keys.map((k) => k.t)).toEqual([
      0, 0.5, 1.5, 2
    ]);
    // Four keys need 3 ms between the first and last.
    expect(setStudyDuration(base, 0.002)).toBeNull();
    expect(setStudyDuration(base, 0)).toBeNull();
    expect(setStudyDuration(base, Number.NaN)).toBeNull();
    expect(setStudyDuration(base, 3601)).toBeNull();
  });

  it('steps between key times across tracks or within one', () => {
    const base: AssemblyMotionStudy = {
      ...study([
        [0, 0],
        [1, 90]
      ]),
      tracks: [
        ...study([
          [0, 0],
          [1, 90]
        ]).tracks,
        {
          jointId: 'j_slide',
          dof: 0,
          keys: [
            { t: 0.5, value: 0, easing: 'linear' },
            { t: 1.0004, value: 5, easing: 'linear' }
          ]
        }
      ]
    };
    expect(studyKeyTimes(base)).toEqual([0, 0.5, 1]);
    expect(nextKeyTime(base, 0)).toBe(0.5);
    expect(nextKeyTime(base, 0.5)).toBe(1);
    expect(nextKeyTime(base, 1)).toBeNull();
    expect(previousKeyTime(base, 1)).toBe(0.5);
    expect(previousKeyTime(base, 0.0005)).toBeNull();
    expect(nextKeyTime(base, 0, 0)).toBe(1);
  });

  it('ticks every quarter second, labelled on whole and half seconds', () => {
    const ticks = rulerTicks(2);
    expect(ticks.map((tick) => tick.t)).toEqual([
      0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2
    ]);
    expect(
      ticks.filter((tick) => tick.label).map((tick) => tick.label)
    ).toEqual(['0s', '0.5s', '1s', '1.5s', '2s']);
    // Long studies coarsen instead of drawing thousands of ticks.
    const long = rulerTicks(600);
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long.at(-1)?.t).toBe(600);
    expect(rulerTicks(0)).toEqual([]);
  });

  it('labels no more of the ruler than its width has room for', () => {
    const labels = (durationS: number, widthPx: number) =>
      rulerTicks(durationS, widthPx).filter((tick) => tick.label);
    // Every half second ran together from 5 s on a phone, 10 s on a desktop.
    expect(labels(10, 198).map((tick) => tick.label)).toEqual([
      '0s',
      '5s',
      '10s'
    ]);
    expect(labels(10, 616).map((tick) => tick.label)).toEqual(
      Array.from({ length: 11 }, (_, t) => `${t}s`)
    );
    for (const widthPx of [128, 168, 198, 276, 616, 1400])
      for (const durationS of [
        0.4, 2, 5, 7.5, 10, 10.05, 45, 100, 100.5, 600, 1200.01, 3600
      ]) {
        const ticks = rulerTicks(durationS, widthPx);
        const pxPerS = widthPx / durationS;
        ticks.slice(1).forEach((tick, index) => {
          expect((tick.t - ticks[index]!.t) * pxPerS).toBeGreaterThanOrEqual(5);
        });
        // Each is centred on its tick at 7.2px a character; a mouse's ruler
        // ends one that would pass its own end 4px before its tick.
        const edges = labels(durationS, widthPx).map(({ t, label, end }) => {
          const width = label!.length * 7.2;
          const right = t * pxPerS + (end ? -4 : width / 2);
          expect(right, `${label} of ${durationS} s`).toBeLessThanOrEqual(
            widthPx
          );
          return [right - width, right] as const;
        });
        expect(edges.length).toBeGreaterThan(durationS < 0.5 ? 0 : 1);
        edges.slice(1).forEach(([start], index) => {
          expect(start - edges[index]![1]).toBeGreaterThanOrEqual(6);
        });
      }
    // At the end or 0.01 s short of it, 1200 s has no room to be centred.
    for (const durationS of [1200, 1200.01])
      expect(labels(durationS, 616).at(-1)).toEqual({
        t: 1200,
        label: '1200s',
        end: true
      });
    // Not laid out yet, it has a desktop's times.
    expect(rulerTicks(2, 0)).toEqual(rulerTicks(2));
  });

  it('formats times, values and motion names', () => {
    expect(formatStudyTime(0.8449)).toBe('0.84');
    expect(formatStudyTime(2)).toBe('2.00');
    // A key's time keeps the decimals that tell it from a neighbour 1 ms
    // away (#2295).
    expect(formatKeyTime(2)).toBe('2.00');
    expect(formatKeyTime(1.25)).toBe('1.25');
    expect(formatKeyTime(0.998)).toBe('0.998');
    expect(formatKeyTime(1.005)).toBe('1.005');
    expect(formatKeyTime(0.0015)).toBe('0.0015');
    expect(formatKeyTime(0.1234567)).toBe('0.123457');
    expect(formatDofValue(12.345, 'deg')).toBe('12.35°');
    expect(formatDofValue(-0.001, 'mm')).toBe('0 mm');
    expect(dofName('cylindrical', 1)).toBe('Distance');
    expect(dofName('revolute', 4)).toBe('Motion 5');
  });

  it('draws the value curve through the keys in a 1000 × 100 box', () => {
    const track = study([
      [0, 0],
      [1, 90]
    ]).tracks[0]!;
    const points = trackCurvePoints(track, 2, 4)
      .split(' ')
      .map((p) => p.split(',').map(Number));
    expect(points).toHaveLength(5);
    expect(points[0]).toEqual([0, 90]);
    expect(points[2]).toEqual([500, 10]);
    expect(points[4]).toEqual([1000, 10]);
    expect(evaluateTrack(track, 0.5)).toBe(45);
  });

  it('reports a study the set would refuse', () => {
    const bad = study([
      [0, 0],
      [0, 10]
    ]);
    expect(studyError(assembly(), bad)).toMatch(/out of order/);
  });

  it('keys a pose: changed motions only, new tracks start from rest', () => {
    const set = assembly();
    const base = study([
      [0, 0],
      [2, 90]
    ]);
    // Pivot moved to 10 at 1 s; the slide's second motion moved from 4 to 9;
    // its first (0, as saved) and the rigid joint stay out.
    const { study: keyed, changed } = keyPoseAt(
      set,
      base,
      1,
      {
        j_pivot: [10],
        j_fixed: [],
        j_slide: [0, 9]
      },
      []
    );
    expect(changed).toBe(true);
    expect(keyed?.tracks).toEqual([
      {
        jointId: 'j_pivot',
        dof: 0,
        keys: [
          { t: 0, value: 0, easing: 'linear' },
          { t: 1, value: 10, easing: 'linear' },
          { t: 2, value: 90, easing: 'linear' }
        ]
      },
      {
        jointId: 'j_slide',
        dof: 1,
        keys: [
          { t: 0, value: 4, easing: 'linear' },
          { t: 1, value: 9, easing: 'linear' }
        ]
      }
    ]);
    expect(studyError(set, keyed!)).toBeNull();
    // What the study already shows (45° at 1 s, within tolerance) is no edit.
    expect(
      keyPoseAt(set, base, 1, { j_pivot: [45 + 1e-9], j_slide: [0, 4] }, [])
    ).toEqual({ study: base, changed: false });
    // Times outside the study clamp to its end.
    expect(
      keyPoseAt(set, base, 5, { j_pivot: [30] }, []).study?.tracks[0]?.keys.at(
        -1
      )
    ).toEqual({ t: 2, value: 30, easing: 'linear' });
  });

  it('keys only the moved motion when the others come back as shown, a limit holding them short of their keys (#2958)', () => {
    const base = assembly();
    // The slide's turn is keyed to 80° at 1 s but limited to 40°, and the
    // pivot, saved at 15°, is limited to 10°: both show their limit.
    const set: AssemblySet = {
      ...base,
      joints: base.joints.map((j) =>
        j.id === 'j_slide'
          ? { ...j, limits: [{ min: -90, max: 40 }, null] }
          : j.id === 'j_pivot'
            ? { ...j, limits: [{ min: -90, max: 10 }] }
            : j
      )
    };
    const turn = (value: number) => [
      { t: 0, value: 0, easing: 'linear' as const },
      { t: 1, value, easing: 'linear' as const }
    ];
    const held: AssemblyMotionStudy = {
      ...study(),
      tracks: [{ jointId: 'j_slide', dof: 0, keys: turn(80) }]
    };
    // The joint's controls write its shown values back beside the slide
    // that was typed, and so does the pivot's untouched value.
    const { study: keyed, changed } = keyPoseAt(
      set,
      held,
      1,
      { j_pivot: [10], j_slide: [40, 9] },
      [{ jointId: 'j_slide', dof: 1 }]
    );
    expect(changed).toBe(true);
    expect(keyed?.tracks).toEqual([
      { jointId: 'j_slide', dof: 0, keys: turn(80) },
      {
        jointId: 'j_slide',
        dof: 1,
        keys: [
          { t: 0, value: 4, easing: 'linear' },
          { t: 1, value: 9, easing: 'linear' }
        ]
      }
    ]);
    // Moving the turn itself to the value it shows still keys it.
    expect(
      keyPoseAt(set, held, 1, { j_slide: [40, 4] }, [
        { jointId: 'j_slide', dof: 0 }
      ]).study?.tracks
    ).toEqual([{ jointId: 'j_slide', dof: 0, keys: turn(40) }]);
  });

  it('turns a joint sweep into a study that moves exactly like Animate', () => {
    const pivot = { ...joint('j_pivot', 'revolute', 'a', 'b', [0]) };
    const limited = { ...pivot, limits: [{ min: -55, max: 0 }] };
    const sweep = jointSweepStudy(limited, 1.5);
    expect(sweep).toMatchObject({
      id: 'sweep:j_pivot',
      name: 'Pivot',
      durationS: 1.5,
      playback: 'ping-pong'
    });
    const range = jointSweepRange(limited, 0)!;
    for (const t of [0, 0.2, 0.75, 1.1, 1.5])
      expect(evaluateTrack(sweep!.tracks[0]!, t)).toBeCloseTo(
        jointSweepValue(range, 'once', 1.5, t).value,
        9
      );
    // An unlimited turn sweeps a full revolution; a free slide has no range.
    expect(jointSweepStudy(pivot, 1)?.tracks[0]?.keys.at(-1)?.value).toBe(360);
    expect(
      jointSweepStudy(joint('j_s', 'slider', 'a', 'b', [0]), 1)
    ).toBeNull();
    expect(jointSweepStudy(joint('j_r', 'rigid', 'a', 'b', []), 1)).toBeNull();
  });

  it('marks the tracks a coupled track overrides, as the solve leads them (#2297)', () => {
    // A rack and pinion: the slide's travel (mm) turns the pivot at
    // 2.864788975654116 °/mm. The slide's turn stays free.
    const set: AssemblySet = {
      ...assembly(),
      couplings: [
        {
          id: 'mesh',
          name: 'Rack and pinion',
          driver: { jointId: 'j_slide', dof: 1 },
          driven: { jointId: 'j_pivot', dof: 0 },
          ratio: 2.864788975654116,
          offset: 0
        }
      ]
    };
    const track = (jointId: string, dof: number, end: number) => ({
      jointId,
      dof,
      keys: [
        { t: 0, value: 0, easing: 'linear' as const },
        { t: 4, value: end, easing: 'linear' as const }
      ]
    });
    const rack = track('j_slide', 1, 25.132741228718345);
    const pinion = track('j_pivot', 0, -36);
    const spin = track('j_slide', 0, 90);
    const rackFirst: AssemblyMotionStudy = {
      ...study(),
      durationS: 4,
      tracks: [rack, spin, pinion]
    };
    const pinionFirst: AssemblyMotionStudy = {
      ...rackFirst,
      tracks: [pinion, spin, rack]
    };
    // The first track on the coupled pair leads; the uncoupled turn and
    // the leading track are never marked.
    expect([...overriddenTracks(set, rackFirst)]).toEqual([[2, 0]]);
    expect([...overriddenTracks(set, pinionFirst)]).toEqual([[2, 0]]);
    // The same precedence the solve applies at any time: the marked
    // track's motion shows its lead's value carried through the
    // coupling, never its own keys.
    for (const [shown, followerJoint, followerDof, expected] of [
      [rackFirst, 'j_pivot', 0, 2.864788975654116 * 12.566370614359172],
      [pinionFirst, 'j_slide', 1, -18 / 2.864788975654116]
    ] as const) {
      const solved = coupledJointValues(
        set,
        motionStudyValues(set, shown, 2),
        motionStudyDrivers(shown)
      );
      expect(solved.get(followerJoint)?.[followerDof]).toBeCloseTo(expected, 9);
    }
    // Without the coupling nothing overrides anything.
    expect(overriddenTracks(assembly(), rackFirst).size).toBe(0);
    // A study keying only one member of the group overrides nothing.
    expect(overriddenTracks(set, { tracks: [spin, pinion] }).size).toBe(0);
    // A coupling through a part that is not built ties nothing in the
    // solve, so its tracks each drive their own joint: either end stale.
    expect(overriddenTracks(set, rackFirst, new Set(['d'])).size).toBe(0);
    expect(overriddenTracks(set, rackFirst, new Set(['b'])).size).toBe(0);
    expect([...overriddenTracks(set, rackFirst, new Set(['c']))]).toEqual([
      [2, 0]
    ]);
  });
});
