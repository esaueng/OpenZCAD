import { describe, expect, it } from 'vitest';
import { commandContextFor } from './commandContext';
import {
  allToolsLead,
  allToolsSections,
  compactSplineStatus,
  compactToolLabel,
  TRAY_TOOL_LIMIT,
  trayState,
  trayStep,
  trayTools
} from './compactTray';
import { TOOL_GROUPS, TOOL_META, type ToolAvailability } from './tools';

const ALL_TOOLS = TOOL_GROUPS.flatMap((group) => group.tools);

const EMPTY: ToolAvailability = {
  sketchCount: 0,
  liveBodyCount: 0,
  exactGeometryReady: true,
  hasEdgeSelected: false
};
const ONE_BODY: ToolAvailability = { ...EMPTY, liveBodyCount: 1 };
const IDLE = commandContextFor({
  edgeCount: 0,
  faceSelected: false,
  bodyCount: 0,
  regionCount: 0
});

describe('the step chip', () => {
  it.each([
    ['Pick a profile', 'Pick a profile'],
    ['Pick an axis: datum axis, sketch line, edge or cylinder', 'Pick an axis'],
    ['Drag the angle, or tap it to type', 'Drag angle'],
    ['Click the faces to open', 'Tap faces'],
    ['Click the body to rotate', 'Tap body'],
    ['Pick a plane or flat face', 'Pick a plane'],
    ['Click a flat face', 'Tap flat face'],
    ['Pick the profile first, then the axis', 'Pick profile'],
    ['Click the sketch lines and arcs to repeat along', 'Tap lines'],
    ['Pick the rib profile curves', 'Pick curves'],
    ['Drag a footprint on the ground or a face', 'Drag footprint'],
    // What the verb is for, where it has no object of its own.
    ['Click to move it · drag the corner to scale', 'Tap to move'],
    ['Click where the hinge goes', 'Place hinge'],
    ['Drag X, Y, Z · or pick an edge end, edge or arc', 'Drag XYZ'],
    // The pick's own chip counts it.
    ['2 edges · drag the radius', 'Drag radius'],
    ['Pick the next section', 'Pick section'],
    ['Pick in the same view as the first pick.', 'Pick'],
    ['', 'Pick']
  ])('says %j as %j', (hint, step) => {
    expect(trayStep(hint)).toBe(step);
  });

  it('keeps every chip within three words and one short line', () => {
    for (const hint of [
      'Pick the axis to coil around: a dashed line, an edge or a cylinder',
      'Drag the spacing · tap a copy to skip it',
      'Pick a ghost plane or flat face instead',
      'Pick a cylindrical face or hole, near the end the thread starts at',
      'Extraordinarilylongwordthatneverends and more'
    ]) {
      const step = trayStep(hint);
      expect(step.split(' ').length, hint).toBeLessThanOrEqual(3);
      expect(step.length, hint).toBeLessThanOrEqual(15);
    }
  });

  it('gives the step after a lead the row already says', () => {
    // Extrude's Options button says "Auto": its chip said it again.
    expect(trayStep('Auto · Drag the arrows, or tap a value', 'Auto')).toBe(
      'Drag arrows'
    );
    expect(trayStep('New body · Through all', 'New body')).toBe('Through all');
    // What Auto came to is the step's news.
    expect(trayStep('Auto: Add · Body 1 · Drag the arrows', 'Auto')).toBe(
      'Add'
    );
    // A hint that is only the lead keeps it: the chip is never empty.
    expect(trayStep('Auto', 'Auto')).toBe('Auto');
    expect(trayStep('Auto · Drag the arrows')).toBe('Auto');
    // Beside another worded button, no article: four words with Done.
    expect(trayStep('Pick a profile', 'Auto')).toBe('Pick profile');
  });

  it('says the state over the step while one stands', () => {
    expect(trayState({ locked: true })).toBe('Applying');
    expect(trayState({ queued: true, refused: true })).toBe('Applying');
    expect(trayState({ refused: true, building: true })).toBe('Not built');
    expect(trayState({ building: true })).toBe('Checking');
    expect(trayState({})).toBeNull();
  });
});

describe('the All tools grid', () => {
  it('names every tool in one word', () => {
    for (const tool of ALL_TOOLS) {
      const label = compactToolLabel(tool);
      expect(label.split(' '), tool).toHaveLength(1);
    }
  });

  it('lists all 46 tools once, the leading row first and the rest in five groups', () => {
    const sections = allToolsSections('', allToolsLead(['fillet'], []));
    expect(sections.map((section) => section.label)).toEqual([
      'Recent',
      ...TOOL_GROUPS.map((group) => group.label)
    ]);
    expect(sections[0]!.tools).toEqual(['fillet']);
    // Fillet leads, so its group does not say it again below.
    const listed = sections.flatMap((section) => section.tools);
    expect(listed).toHaveLength(46);
    expect(new Set(listed)).toEqual(new Set(Object.keys(TOOL_META)));
  });

  it('takes a pinned tool out of its group, and gives it back to a search', () => {
    // Sketch, Box and Cylinder stood in Pinned and again in Create.
    const lead = allToolsLead([], ['sketch', 'box', 'cylinder']);
    const create = (query: string) =>
      allToolsSections(query, lead).find((section) => section.id === 'create')
        ?.tools;
    expect(create('')).toContain('sphere');
    for (const tool of lead!.tools) expect(create('')).not.toContain(tool);
    expect(create('cylinder')).toContain('cylinder');
    // With nothing leading, every group is whole.
    expect(
      allToolsSections('', null).flatMap((section) => section.tools)
    ).toHaveLength(46);
  });

  it('leads with the pins until a tool has been used, and with nothing after neither', () => {
    expect(allToolsLead([], ['box', 'hole'])).toEqual({
      label: 'Pinned',
      tools: ['box', 'hole']
    });
    expect(allToolsLead(['hole'], ['box'])?.label).toBe('Recent');
    expect(allToolsLead([], [])).toBeNull();
  });

  it('searches names, groups and hints, without the leading row', () => {
    const lead = allToolsLead(['box'], []);
    const pattern = allToolsSections('linear', lead);
    expect(pattern.map((section) => section.label)).toEqual(['Pattern']);
    expect(pattern[0]!.tools).toEqual(['linear-pattern']);
    const frame = allToolsSections('frame', lead);
    expect(frame.flatMap((section) => section.tools)).toContain('datum-csys');
    expect(allToolsSections('  ', lead)[0]!.label).toBe('Recent');
    expect(allToolsSections('zzz', lead)).toEqual([]);
  });
});

describe("the tray's suggested tools", () => {
  it('offers something to start an empty document with', () => {
    const tools = trayTools(IDLE, EMPTY);
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.length).toBeLessThanOrEqual(TRAY_TOOL_LIMIT);
    expect(tools).toContain('sketch');
    expect(tools).toContain('box');
  });

  it("follows the pick: an edge's finishing tools", () => {
    const edges = commandContextFor({
      edgeCount: 2,
      faceSelected: false,
      bodyCount: 1,
      regionCount: 0
    });
    expect(trayTools(edges, ONE_BODY)).toEqual(['fillet', 'chamfer']);
  });

  it('keeps each tool in its place, and gives the last to what was used last', () => {
    const atRest = trayTools(IDLE, ONE_BODY);
    expect(atRest).toHaveLength(TRAY_TOOL_LIMIT);
    // One already in the row stays where the thumb knows it.
    expect(trayTools(IDLE, ONE_BODY, [atRest[1]!])).toEqual(atRest);
    const used = trayTools(IDLE, ONE_BODY, ['box', atRest[0]!]);
    expect(used).toEqual([...atRest.slice(0, -1), 'box']);
  });

  it('offers no tool that cannot run', () => {
    expect(trayTools(IDLE, EMPTY)).not.toContain('fillet');
    expect(trayTools(IDLE, EMPTY, ['fillet'])).not.toContain('fillet');
  });
});

describe('the spline on the compact status line', () => {
  it('counts the points, worded for a finger, with no Enter', () => {
    expect(compactSplineStatus({ points: 1, canFinish: false })).toBe(
      'Spline · 1 point · tap the next point'
    );
    expect(compactSplineStatus({ points: 2, canFinish: false })).toBe(
      'Spline · 2 points · tap the next point'
    );
    const ready = compactSplineStatus({ points: 3, canFinish: true });
    expect(ready).toBe(
      'Spline · 3 points · Finish, or tap the first point to close'
    );
    expect(ready).not.toMatch(/Enter|click/i);
  });

  it('says why a finish was refused', () => {
    expect(
      compactSplineStatus({
        points: 2,
        canFinish: false,
        refusal: 'A spline needs at least three distinct points'
      })
    ).toBe('A spline needs at least three distinct points.');
  });

  it('keeps to glyphs a bundled face draws', () => {
    // No bundled font draws ✓, so the line names the tray's Finish instead.
    const ready = compactSplineStatus({ points: 3, canFinish: true });
    expect(ready).not.toContain('✓');
  });
});
