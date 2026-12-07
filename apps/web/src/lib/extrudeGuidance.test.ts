import { describe, expect, it } from 'vitest';
import {
  extrudeProfileProblem,
  extrudeSketchGuidance,
  extrudeSketchStates
} from './extrudeGuidance';

describe('extrudeSketchGuidance', () => {
  it('names an open sketch instead of asking for a profile that is not there', () => {
    expect(extrudeSketchGuidance([{ name: 'Sketch 02', closed: false }])).toBe(
      'Extrude: Sketch 02 is not closed — close its outline to extrude it.'
    );
  });

  it('points from the open sketch to the closed one', () => {
    expect(
      extrudeSketchGuidance([
        { name: 'Sketch 01', closed: true },
        { name: 'Sketch 02', closed: false }
      ])
    ).toBe(
      'Extrude: Sketch 02 is not closed — click a shaded profile in Sketch 01, or close the outline.'
    );
  });

  it('keeps the plain instruction when every sketch is closed', () => {
    expect(
      extrudeSketchGuidance([
        { name: 'Sketch 01', closed: true },
        { name: 'Sketch 02', closed: true }
      ])
    ).toBe('Extrude: click a shaded profile in the sketch to extrude it.');
  });

  it('lists several open sketches', () => {
    expect(
      extrudeSketchGuidance([
        { name: 'A', closed: false },
        { name: 'B', closed: false },
        { name: 'C', closed: false }
      ])
    ).toBe(
      'Extrude: A, B and C are not closed — close an outline to extrude it.'
    );
  });

  it('asks for a sketch when there is none', () => {
    expect(extrudeSketchGuidance([])).toBe(
      'Extrude: draw a sketch with a closed outline first.'
    );
  });

  it('counts past three open sketches so the line is not cut off', () => {
    const open = ['A', 'B', 'C', 'D', 'E'].map((name) => ({
      name,
      closed: false
    }));
    expect(
      extrudeSketchGuidance([...open, { name: 'Sketch 22', closed: true }])
    ).toBe(
      'Extrude: A, B, C and 2 more are not closed — click a shaded profile in Sketch 22, or close the outline.'
    );
  });

  it('says every sketch is hidden instead of calling them open', () => {
    expect(extrudeSketchGuidance([], 21)).toBe(
      'Extrude: every sketch is hidden — show one from History to extrude its profiles.'
    );
  });

  it('names why a shown sketch has no profile', () => {
    expect(
      extrudeSketchGuidance([
        {
          name: 'Sketch 22',
          closed: false,
          problem: 'an outline crosses itself'
        }
      ])
    ).toBe(
      'Extrude: Sketch 22 has no closed profile — an outline crosses itself.'
    );
    expect(
      extrudeSketchGuidance([
        { name: 'Sketch 01', closed: true },
        {
          name: 'Sketch 22',
          closed: false,
          problem: 'two endpoints almost meet — join them'
        }
      ])
    ).toBe(
      'Extrude: Sketch 22 has no closed profile — two endpoints almost meet — join them. Click a shaded profile in Sketch 01 instead.'
    );
  });
});

describe('extrudeProfileProblem', () => {
  it('reads a blocking diagnostic as a reason', () => {
    expect(
      extrudeProfileProblem([
        { code: 'open-endpoint', severity: 'info' },
        { code: 'self-intersection', severity: 'error' }
      ])
    ).toBe('an outline crosses itself');
    expect(
      extrudeProfileProblem([
        { code: 'gap-within-tolerance', severity: 'warning' }
      ])
    ).toBe('two endpoints almost meet — join them');
  });

  it('leaves merged overlaps and plain open ends to "not closed"', () => {
    expect(
      extrudeProfileProblem([
        { code: 'overlapping-segments', severity: 'warning' },
        { code: 'duplicate-entity', severity: 'warning' },
        { code: 'open-endpoint', severity: 'info' }
      ])
    ).toBeNull();
  });
});

describe('extrudeSketchStates', () => {
  const options = [
    { sketchId: 'head', name: 'Head outline' },
    { sketchId: 'grip', name: 'Grip section' },
    { sketchId: 'new', name: 'Sketch 22' }
  ];

  it('keeps consumed (hidden) sketches out and counts them', () => {
    const { sketches, hidden } = extrudeSketchStates(
      options,
      (id) => id === 'new',
      (id) =>
        id === 'new'
          ? { regions: [], profileProblem: 'an outline crosses itself' }
          : { regions: [{}] }
    );
    expect(hidden).toBe(2);
    expect(sketches).toEqual([
      {
        sketchId: 'new',
        name: 'Sketch 22',
        closed: false,
        problem: 'an outline crosses itself'
      }
    ]);
    expect(extrudeSketchGuidance(sketches, hidden)).toBe(
      'Extrude: Sketch 22 has no closed profile — an outline crosses itself.'
    );
  });

  it('offers no sole sketch when the only one has hidden itself', () => {
    const { sketches, hidden } = extrudeSketchStates(
      [options[0]!],
      () => false,
      () => undefined
    );
    // The caller picks `sketches[0]` only when there is exactly one.
    expect(sketches).toEqual([]);
    expect(extrudeSketchGuidance(sketches, hidden)).toBe(
      'Extrude: every sketch is hidden — show one from History to extrude its profiles.'
    );
  });

  it('reads a shown sketch with no view yet as open, not closed', () => {
    const { sketches } = extrudeSketchStates(
      [options[2]!],
      () => true,
      () => undefined
    );
    expect(sketches[0]).toMatchObject({ closed: false, problem: null });
  });
});
