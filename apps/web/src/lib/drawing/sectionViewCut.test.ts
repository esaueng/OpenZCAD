import type { DrawingSectionBody } from '@openzcad/kernel-adapter/exact';
import type { BodyId } from '@openzcad/shared';
import { describe, expect, it } from 'vitest';
import {
  sectionViewCut,
  type SectionPartCut,
  type SectionPlaneCut
} from './sectionViewCut';

const plate = 'body_plate' as BodyId;
const lug = 'body_lug' as BodyId;
const ROW = 'row_narrow';
const MISSED = 'The section line does not cut any body in this view.';

/** A body cut by the plane, or one lying wholly behind it (`crossed`). */
function body(crossed: boolean): DrawingSectionBody {
  return {
    vertices: new Float32Array(9),
    indices: new Uint32Array([0, 1, 2]),
    faces: [],
    edges: [],
    cutFaces: crossed ? [0] : [],
    edgeTopology: [],
    ...(crossed ? { crossed: true as const } : {})
  };
}

const missed: SectionPlaneCut = { refusal: MISSED, missed: true };

function parts(
  ...entries: [BodyId, DrawingSectionBody][]
): Map<BodyId, SectionPartCut> {
  return new Map(entries.map(([id, cut]) => [id, { rowKey: ROW, body: cut }]));
}

describe('sectionViewCut (#2900)', () => {
  it('draws a pinned part’s complete cut when the active row’s bodies are only missed', () => {
    const pinned = body(true);
    const drawn = sectionViewCut([plate], missed, parts([plate, pinned]));
    expect(drawn).toEqual({
      bodies: new Map([[plate, { body: pinned, rowKey: ROW }]])
    });
  });

  it('keeps refusing when the active row’s cut failed rather than missed', () => {
    const failed: SectionPlaneCut = {
      refusal: 'Body body_plate has no exact geometry to draw.'
    };
    expect(sectionViewCut([plate], failed, parts([plate, body(true)]))).toEqual(
      { refusal: 'Body body_plate has no exact geometry to draw.' }
    );
  });

  it('keeps refusing when nothing at all is cut', () => {
    // Missed by the active row, and no part cut in its own row either.
    expect(sectionViewCut([plate], missed, undefined)).toEqual({
      refusal: MISSED
    });
    expect(sectionViewCut([plate], missed, new Map())).toEqual({
      refusal: MISSED
    });
    // Its own row's cut holds the part, but the plane crosses it nowhere.
    expect(
      sectionViewCut([plate], missed, parts([plate, body(false)]))
    ).toEqual({ refusal: MISSED });
    expect(sectionViewCut([], missed, undefined)).toEqual({ refusal: MISSED });
  });

  it('keeps refusing when a body is left to the active row’s missed cut', () => {
    // The lug is no pinned part: whether it lies behind the plane (drawn)
    // or in front of it (not) is not known of a miss.
    expect(
      sectionViewCut([plate, lug], missed, parts([plate, body(true)]))
    ).toEqual({ refusal: MISSED });
  });

  it('never counts a cut made only from a mesh as one the plane crosses (review)', () => {
    // The kernel reached its bounding box, which need not be its material.
    const approximate = { ...body(false), approximate: 'Cut from its mesh.' };
    expect(
      sectionViewCut([plate], missed, parts([plate, approximate]))
    ).toEqual({ refusal: MISSED });
  });

  it('never counts a face in the plane the kernel did not measure as cut (re-check)', () => {
    // A face the body already had, lying in a step's plane.
    const flush: DrawingSectionBody = { ...body(false), cutFaces: [0] };
    expect(sectionViewCut([plate], missed, parts([plate, flush]))).toEqual({
      refusal: MISSED
    });
  });

  it('never draws a body shown cut that the kernel did not measure crossed beside one it did (re-check)', () => {
    // A face the first body had, flush with a step's plane, would be
    // hatched though nothing was cut from it.
    const flush: DrawingSectionBody = { ...body(false), cutFaces: [0] };
    expect(
      sectionViewCut(
        [plate, lug],
        missed,
        parts([plate, flush], [lug, body(true)])
      )
    ).toEqual({ refusal: MISSED });
    // Nor one cut only from its mesh, clipped as though it were crossed.
    const approximate = { ...body(false), approximate: 'Cut from its mesh.' };
    expect(
      sectionViewCut(
        [plate, lug],
        missed,
        parts([plate, approximate], [lug, body(true)])
      )
    ).toEqual({ refusal: MISSED });
    // A body wholly behind the plane, shown uncut, is drawn beside it.
    const behind = body(false);
    const crossedLug = body(true);
    expect(
      sectionViewCut(
        [plate, lug],
        missed,
        parts([plate, behind], [lug, crossedLug])
      )
    ).toEqual({
      bodies: new Map([
        [plate, { body: behind, rowKey: ROW }],
        [lug, { body: crossedLug, rowKey: ROW }]
      ])
    });
  });

  it('counts a body the kernel says is crossed with no face in the plane, as a stepped cut’s jog leaves it (review)', () => {
    const jogged: DrawingSectionBody = { ...body(false), crossed: true };
    const drawn = sectionViewCut([plate], missed, parts([plate, jogged]));
    expect('bodies' in drawn && drawn.bodies.get(plate)?.body).toBe(jogged);
  });

  it('draws from the active cut, a pinned part from its own, when the plane crosses the active row', () => {
    const active = body(true);
    const pinned = body(true);
    const drawn = sectionViewCut(
      [plate, lug],
      { bodies: { [plate]: body(false), [lug]: active } },
      parts([plate, pinned])
    );
    expect(drawn).toEqual({
      bodies: new Map([
        [plate, { body: pinned, rowKey: ROW }],
        [lug, { body: active }]
      ])
    });
  });

  it('leaves out a body the active cut does not hold, for the caller to refuse', () => {
    const drawn = sectionViewCut([plate, lug], { bodies: {} }, undefined);
    expect(drawn).toEqual({ bodies: new Map() });
  });

  it('says a refusal with no cut and no reason as not cut', () => {
    expect(sectionViewCut([plate], undefined, undefined)).toEqual({
      refusal: 'The section could not be cut.'
    });
  });
});
