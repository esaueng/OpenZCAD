import { describe, expect, it, vi } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import { createProjectDocument, findSketch } from '@openzcad/document-core';
import {
  toUserId,
  type ParamValue,
  type SketchObjectData
} from '@openzcad/shared';
import { sketchEditHover, sketchEditValuePreview } from './editPreview';

const resolve = (value: ParamValue) =>
  typeof value === 'number' ? value : Number(value);

const line = (
  x1: number,
  y1: number,
  x2: number,
  y2: number
): SketchObjectData => ({ objectKind: 'line', x1, y1, x2, y2 });
const circle: SketchObjectData = {
  objectKind: 'circle',
  centerX: 0,
  centerY: 0,
  radius: 10
};

function sketchWith(objects: SketchObjectData[]) {
  const manager = new CommandManager(
    createProjectDocument('Preview', toUserId('user_preview'))
  );
  manager.execute(
    commandFactories.addSketch({
      name: 'Preview',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects
    })
  );
  const document = manager.document;
  const sketch = findSketch(document, document.sketchOrder[0]!)!;
  return { document, sketch, ids: sketch.objectIds.map(String) };
}

describe('a value being typed', () => {
  it('draws the offset at that value and keeps its source lit', () => {
    const { document, sketch, ids } = sketchWith([circle]);
    const at = (value: number) =>
      sketchEditValuePreview(
        document,
        sketch,
        { kind: 'offset', picks: [ids[0]!] },
        { value, raw: String(value) },
        resolve
      );
    expect(at(1)).toMatchObject({
      sources: [ids[0]],
      added: [{ objectKind: 'circle', radius: 11 }]
    });
    expect(at(3).added).toMatchObject([{ radius: 13 }]);
    // Refused: past the centre there is no circle, and nothing is drawn.
    expect(at(-12)).toMatchObject({ sources: [ids[0]], added: [] });
  });

  it('shows a pattern at its first step, the count read at its prefill', () => {
    const { document, sketch, ids } = sketchWith([circle, line(0, 0, 30, 0)]);
    const preview = sketchEditValuePreview(
      document,
      sketch,
      { kind: 'linear-pattern', picks: ids },
      { value: 25, raw: '25' },
      resolve
    );
    expect(
      preview.added.map((data) =>
        data.objectKind === 'circle' ? data.centerX : null
      )
    ).toEqual([25, 50]);
  });

  it('leaves only the picks lit when nothing usable is typed', () => {
    const { document, sketch, ids } = sketchWith([circle]);
    expect(
      sketchEditValuePreview(
        document,
        sketch,
        { kind: 'offset', picks: [ids[0]!] },
        null,
        resolve
      )
    ).toEqual({ sources: [ids[0]], added: [], removed: null });
  });
});

describe('the pointer over an armed tool', () => {
  it('shows the span a trim would cut, between its crossings', () => {
    const { document, sketch, ids } = sketchWith([
      line(-20, 0, 20, 0),
      line(-5, -10, -5, 10),
      line(8, -10, 8, 10)
    ]);
    const hover = sketchEditHover(
      document,
      sketch,
      { kind: 'trim', picks: [] },
      resolve
    );
    const middle = hover(ids[0]!, { x: 1, y: 0 });
    expect(middle?.removed).toMatchObject({
      objectKind: 'line',
      x1: -5,
      x2: 8
    });
    // The same span answers without planning again; the next one does not.
    expect(hover(ids[0]!, { x: 5, y: 0.1 })).toBe(middle);
    expect(hover(ids[0]!, { x: 15, y: 0 })?.removed).toMatchObject({
      x1: 8,
      x2: 20
    });
    expect(hover(null, { x: 15, y: 30 })).toBeNull();
  });

  it('shows the whole of a curve nothing crosses, and the arc of a circle', () => {
    const crossed = sketchWith([circle, line(-20, 0, 20, 0)]);
    const trim = { kind: 'trim', picks: [] } as const;
    const arc = sketchEditHover(
      crossed.document,
      crossed.sketch,
      { ...trim, picks: [] },
      resolve
    )(crossed.ids[0]!, { x: 0, y: 10 })?.removed;
    expect(arc).toMatchObject({ objectKind: 'arc', radius: 10 });
    expect(arc?.objectKind === 'arc' && Number(arc.startAngleDeg)).toBeCloseTo(
      0
    );
    expect(arc?.objectKind === 'arc' && Number(arc.endAngleDeg)).toBeCloseTo(
      180
    );
    const alone = sketchWith([line(0, 0, 12, 0)]);
    expect(
      sketchEditHover(
        alone.document,
        alone.sketch,
        { ...trim, picks: [] },
        resolve
      )(alone.ids[0]!, { x: 6, y: 0 })?.removed
    ).toMatchObject({ x1: 0, x2: 12 });
  });

  it('plans an extend once for each end the pointer is nearer', () => {
    const { document, sketch, ids } = sketchWith([
      line(0, 0, 10, 0),
      line(20, -10, 20, 10),
      line(-5, -10, -5, 10)
    ]);
    const evaluated = vi.fn(resolve);
    const hover = sketchEditHover(
      document,
      sketch,
      { kind: 'extend', picks: [] },
      evaluated
    );
    const right = hover(ids[0]!, { x: 6, y: 0 });
    expect(right?.added).toMatchObject([{ x1: 0, x2: 20 }]);
    const planned = evaluated.mock.calls.length;
    expect(hover(ids[0]!, { x: 9, y: 0.2 })).toBe(right);
    expect(evaluated).toHaveBeenCalledTimes(planned);
    const left = hover(ids[0]!, { x: 2, y: 0 });
    expect(left?.added).toMatchObject([
      { x1: expect.closeTo(-5) as number, x2: 10 }
    ]);
    expect(hover(ids[0]!, { x: 1, y: 0 })).toBe(left);
  });

  it('remembers a refusal, and forgets it past the crossing', () => {
    const { document, sketch, ids } = sketchWith([
      { objectKind: 'rectangle', width: 8, height: 8, centerX: 40, centerY: 0 },
      line(-20, 0, 20, 0),
      line(0, -10, 0, 10)
    ] as SketchObjectData[]);
    const evaluated = vi.fn(resolve);
    const hover = sketchEditHover(
      document,
      sketch,
      { kind: 'trim', picks: [] },
      evaluated
    );
    // A whole rectangle is refused wherever the pointer is on it.
    expect(hover(ids[0]!, { x: 36, y: 0 })).toBeNull();
    const planned = evaluated.mock.calls.length;
    expect(hover(ids[0]!, { x: 44, y: 0 })).toBeNull();
    expect(evaluated).toHaveBeenCalledTimes(planned);
    // On the crossing neither side is named; either side is.
    expect(hover(ids[1]!, { x: 0, y: 0 })).toBeNull();
    expect(hover(ids[1]!, { x: 5, y: 0 })?.removed).toMatchObject({ x2: 20 });
  });

  it('lights what a collecting tool holds and what its click would add', () => {
    const { document, sketch, ids } = sketchWith([circle, line(0, 0, 30, 0)]);
    const hover = sketchEditHover(
      document,
      sketch,
      { kind: 'mirror', picks: [ids[0]!] },
      resolve
    );
    expect(hover(null, null)?.sources).toEqual([ids[0]]);
    const lit = hover(ids[1]!, { x: 5, y: 0 });
    expect(lit?.sources).toEqual(ids);
    expect(hover(ids[1]!, { x: 9, y: 0 })).toBe(lit);
  });
});
