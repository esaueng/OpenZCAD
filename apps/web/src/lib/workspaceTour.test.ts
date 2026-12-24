import { describe, expect, it } from 'vitest';
import {
  advanceOnSignals,
  advanceThroughCompleted,
  showsWorkspaceTour,
  tourStepBody,
  tourStepTarget,
  WORKSPACE_TOUR_STEPS,
  type WorkspaceTourGate,
  type WorkspaceTourSignals
} from './workspaceTour';

const signals = (
  over: Partial<WorkspaceTourSignals> = {}
): WorkspaceTourSignals => ({
  featureCount: 0,
  hasSelection: false,
  historyOpen: false,
  exportSeen: false,
  ...over
});

describe('workspace tour', () => {
  it('keeps every step teachable and uniquely identified', () => {
    const ids = WORKSPACE_TOUR_STEPS.map((step) => step.id);
    expect(new Set(ids).size).toBe(WORKSPACE_TOUR_STEPS.length);
    for (const step of WORKSPACE_TOUR_STEPS) {
      expect(step.title.length).toBeGreaterThan(0);
      expect(tourStepBody(step, () => 'B').length).toBeGreaterThan(0);
    }
  });

  it('teaches the live Box and Sketch keys, and none when unbound', () => {
    const create = WORKSPACE_TOUR_STEPS[0]!;
    const keys: Record<string, string> = {
      'tool-box': 'B',
      'tool-sketch': 'S'
    };
    expect(tourStepBody(create, (id) => keys[id])).toBe(
      'Start in the middle of the stage: Box (B), Sketch (S), or import a file.'
    );
    expect(tourStepBody(create, () => undefined)).toBe(
      'Start in the middle of the stage: Box, Sketch, or import a file.'
    );
  });

  it('keeps every step to a short read (owner review)', () => {
    // The card stands over the stage: two short sentences a step, not four.
    for (const step of WORKSPACE_TOUR_STEPS) {
      for (const touch of [false, true]) {
        const words = tourStepBody(step, () => 'B', touch).split(/\s+/);
        expect(words.length).toBeLessThanOrEqual(26);
      }
      expect(step.title.split(/\s+/).length).toBeLessThanOrEqual(5);
    }
  });

  it('speaks to a finger on a touch-only device (I12)', () => {
    for (const step of WORKSPACE_TOUR_STEPS) {
      const touch = tourStepBody(step, () => 'B', true);
      expect(touch.length).toBeGreaterThan(0);
      // No key to press, nothing to click or right-click.
      expect(touch).not.toMatch(/\bpress\b|\bclick|right-click|\bEnter\b/i);
    }
    const [, inspect, history] = WORKSPACE_TOUR_STEPS;
    expect(tourStepBody(inspect!, () => 'B', true)).toContain(
      'Tap a face or an edge'
    );
    expect(tourStepBody(history!, () => 'B', true)).toContain(
      'touch and hold a row'
    );
    // The desktop wording is unchanged.
    expect(tourStepBody(history!, () => 'B')).toContain(
      'right-click a row for actions'
    );
  });

  it('advances exactly through the steps the user already did', () => {
    expect(advanceThroughCompleted(0, signals())).toBe(0);
    expect(advanceThroughCompleted(0, signals({ featureCount: 1 }))).toBe(1);
    expect(
      advanceThroughCompleted(
        0,
        signals({ featureCount: 1, hasSelection: true })
      )
    ).toBe(2);
  });

  it('never leapfrogs the history step', () => {
    // Neither export progress nor a History panel left open earlier carries
    // the tour past it: the user still gets told about the history.
    expect(
      advanceThroughCompleted(
        0,
        signals({
          featureCount: 1,
          hasSelection: true,
          historyOpen: true,
          exportSeen: true
        })
      )
    ).toBe(2);
  });

  it('holds the history step over the panel it opened (I16)', () => {
    // Moving on as History opened took the grip, row and rollback tips away
    // while the panel was still arriving: the step stays, until Next.
    const shown = signals({ featureCount: 1, hasSelection: true });
    const open = { ...shown, historyOpen: true };
    expect(advanceOnSignals(2, shown, open)).toBe(2);
    expect(
      advanceOnSignals(
        2,
        { ...shown, exportSeen: true },
        { ...open, exportSeen: true }
      )
    ).toBe(2);
    // It marks the History button; the panel that opened needs no ring.
    expect(tourStepTarget(2, shown)).toBe(
      '.rail-panels [aria-label="History panel"]'
    );
    expect(tourStepTarget(2, open)).toBeNull();
  });

  it('marks one control at most, never the rail or a panel (owner review)', () => {
    const [, , , exportStep] = WORKSPACE_TOUR_STEPS;
    for (const touch of [false, true]) {
      expect(tourStepBody(exportStep!, () => 'B', touch)).toMatch(
        /^File › Export /
      );
    }
    // The empty stage's invitation is the first step's target, not the rail.
    expect(tourStepTarget(0, signals())).toBeNull();
    expect(tourStepTarget(1, signals({ featureCount: 1 }))).toBeNull();
    expect(tourStepTarget(3, signals())).toBe('.file-menu > summary');
    for (const [index] of WORKSPACE_TOUR_STEPS.entries()) {
      for (const state of [signals(), signals({ historyOpen: true })]) {
        const target = tourStepTarget(index, state);
        expect(target ?? '').not.toMatch(
          /,|tool-palette|command-more|model-panel/
        );
      }
    }
  });

  it('marks the compact workspace’s own controls there (preview check on #2605)', () => {
    // The desktop History button and File menu are not drawn in the
    // compact workspace: ringing them left the visible controls uncued.
    expect(tourStepTarget(2, signals({ featureCount: 1 }), true)).toBe(
      '.compact-tabs [aria-label="History"]'
    );
    expect(tourStepTarget(3, signals(), true)).toBe(
      '.compact-actions > [aria-label="More"]'
    );
    // Once History is up the panel is the lesson there too.
    expect(
      tourStepTarget(2, signals({ featureCount: 1, historyOpen: true }), true)
    ).toBeNull();
    // Steps that mark nothing on a desktop mark nothing there either.
    expect(tourStepTarget(0, signals(), true)).toBeNull();
    expect(tourStepTarget(1, signals({ featureCount: 1 }), true)).toBeNull();
    // And it names the route the compact workspace has.
    expect(
      tourStepBody(WORKSPACE_TOUR_STEPS[3]!, () => 'B', true, 'phone')
    ).toMatch(/^More › Project & file › Export /);
    // History is on the bottom bar of a phone and in a tablet's rail.
    const history = WORKSPACE_TOUR_STEPS[2]!;
    expect(tourStepBody(history, () => 'B', true, 'phone')).toMatch(
      /^History, on the bottom bar,/
    );
    expect(tourStepBody(history, () => 'B', true, 'tablet')).toMatch(
      /^History, on the left rail,/
    );
    expect(
      tourStepBody(WORKSPACE_TOUR_STEPS[3]!, () => 'B', true, 'tablet')
    ).toMatch(/^More › Project & file › Export /);
  });

  it("reads opening History as the history step's action only", () => {
    const open = signals({ featureCount: 1, historyOpen: true });
    // Opened during an earlier step: that step is still the one to do.
    expect(advanceOnSignals(1, signals({ featureCount: 1 }), open)).toBe(1);
    // Already open when the step comes up, or closed from it: it stays.
    expect(advanceOnSignals(2, open, { ...open, hasSelection: true })).toBe(2);
    expect(advanceOnSignals(2, open, signals({ featureCount: 1 }))).toBe(2);
  });

  it('finishes from the export step once the dialog was seen', () => {
    expect(advanceThroughCompleted(3, signals({ exportSeen: true }))).toBe(
      WORKSPACE_TOUR_STEPS.length
    );
  });

  it('never moves backwards when a signal is undone', () => {
    // A cleared selection must not send the tour back to re-teach selecting.
    expect(advanceThroughCompleted(2, signals())).toBe(2);
  });
});

describe('when the modeling guide shows', () => {
  const gate = (over: Partial<WorkspaceTourGate> = {}): WorkspaceTourGate => ({
    eligible: true,
    dismissed: false,
    bodyCount: 0,
    incoming: false,
    locked: false,
    sketching: false,
    ...over
  });

  it('waits on the empty stage, whose invitation is the first step', () => {
    expect(showsWorkspaceTour(gate())).toBe(false);
    expect(showsWorkspaceTour(gate({ bodyCount: 1 }))).toBe(true);
  });

  it('waits for a body, not a feature (review on #2605)', () => {
    // A finished sketch is a History step with no face or edge to select:
    // the gate counts bodies, so it stays closed until one is built.
    expect(showsWorkspaceTour(gate({ bodyCount: 0 }))).toBe(false);
    expect(
      showsWorkspaceTour(
        // A body arriving is what opens it, whatever made it.
        gate({ bodyCount: 1 })
      )
    ).toBe(true);
    expect(Object.keys(gate())).not.toContain('featureCount');
  });

  it('stands aside while a file comes in (owner review)', () => {
    // The first card said "click Box" while a STEP file was importing.
    expect(showsWorkspaceTour(gate({ incoming: true }))).toBe(false);
    expect(showsWorkspaceTour(gate({ incoming: true, bodyCount: 3 }))).toBe(
      false
    );
  });

  it('never shows dismissed, locked, sketching or in another project', () => {
    for (const over of [
      { dismissed: true },
      { locked: true },
      { sketching: true },
      { eligible: false }
    ]) {
      expect(showsWorkspaceTour(gate({ ...over, bodyCount: 1 }))).toBe(false);
    }
  });

  it('starts past the first step once the first shape is in', () => {
    // Imported or made, the shape is the first step done: the guide opens
    // on "Select to edit".
    expect(advanceThroughCompleted(0, signals({ featureCount: 1 }))).toBe(1);
    expect(WORKSPACE_TOUR_STEPS[1]!.title).toBe('Select to edit');
  });
});
