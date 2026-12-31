import { afterEach, describe, expect, it } from 'vitest';
import {
  compactSheetCovers,
  compactSheetStands,
  compactFootSheetRect,
  compactSideSheetRect,
  cornersClearOfStage,
  cornersOffCanvas,
  cornersWithinFrame,
  fitFill,
  guideShapesClearStage,
  measureClearStage,
  measureClearStageRequestFrame,
  measureCreationFrame,
  measureFitFrame,
  measureOpeningFrame,
  measurePickFrame,
  openingCoverHides,
  sameOpeningFrame,
  liftAboveFoot,
  shiftIntoFrame,
  TABLET_FIT_MARGIN,
  TOUCH_FIT_MARGIN
} from './fitFrame';

function placed(
  element: HTMLElement,
  left: number,
  top: number,
  right: number,
  bottom: number
) {
  element.getBoundingClientRect = () => ({
    left,
    top,
    right,
    bottom,
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
    toJSON: () => ({})
  });
  return element;
}

function stage(panels: 'none' | 'docked' | 'unpinned' | 'phone' = 'none') {
  const area = document.createElement('div');
  area.className = 'viewer-area';
  const canvas = placed(document.createElement('canvas'), 0, 0, 1024, 768);
  area.append(canvas);
  const lane = document.createElement('div');
  lane.className = 'stage-right';
  // The lane itself spans the stage's right side even when empty; only what
  // is in it covers the canvas.
  placed(lane, 664, 60, 960, 660);
  if (panels === 'phone') {
    const phone = document.createElement('div');
    phone.className = 'panel-lane-float';
    lane.append(placed(phone, 664, 60, 960, 660));
  }
  area.append(lane);
  // The dock's layer spans the stage; only its columns cover anything.
  const layer = document.createElement('div');
  layer.className = 'panel-dock-layer';
  placed(layer, 0, 60, 1024, 660);
  if (panels === 'docked') {
    const column = document.createElement('div');
    column.className = 'panel-column';
    layer.append(placed(column, 718, 60, 1014, 660));
  }
  if (panels === 'unpinned') {
    const unpinned = document.createElement('div');
    unpinned.className = 'panel-unpinned';
    layer.append(placed(unpinned, 666, 60, 962, 660));
  }
  area.append(layer);
  const rail = document.createElement('div');
  rail.className = 'instrument-rail';
  area.append(
    panels === 'docked'
      ? placed(rail, 668, 200, 708, 560)
      : placed(rail, 972, 200, 1012, 560)
  );
  document.body.append(area);
  return canvas;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('measureFitFrame', () => {
  it('stops the fit short of the docked column and the rail inside it', () => {
    const frame = measureFitFrame(stage('docked'));
    expect(frame?.minX).toBe(-1);
    expect(frame?.maxX).toBeCloseTo(((668 - 12) / 1024) * 2 - 1, 12);
  });

  it('stops the fit short of an open unpinned panel', () => {
    const frame = measureFitFrame(stage('unpinned'));
    expect(frame?.maxX).toBeCloseTo(((666 - 12) / 1024) * 2 - 1, 12);
  });

  it('stops the fit short of the phone lane panel', () => {
    const frame = measureFitFrame(stage('phone'));
    expect(frame?.maxX).toBeCloseTo(((664 - 12) / 1024) * 2 - 1, 12);
  });

  it('frames to the rail alone when no panel is drawn', () => {
    // A closed, hidden or suspended panel is not rendered, so the empty
    // dock layer and the empty lane leave no stale obstacle.
    const frame = measureFitFrame(stage('none'));
    expect(frame?.maxX).toBeCloseTo(((972 - 12) / 1024) * 2 - 1, 12);
  });

  it('frames the whole canvas outside the workspace', () => {
    const canvas = placed(document.createElement('canvas'), 0, 0, 800, 600);
    document.body.append(canvas);
    expect(measureFitFrame(canvas)).toBeUndefined();
  });

  it('frames between the header and a phone editing sheet', () => {
    const canvas = stage();
    const app = document.createElement('div');
    app.className = 'app-shell';
    const header = placed(document.createElement('header'), 0, 0, 1024, 60);
    header.className = 'topbar';
    app.append(header, canvas.closest('.viewer-area')!);
    document.body.append(app);
    const sheet = placed(document.createElement('aside'), 10, 360, 1014, 720);
    sheet.className = 'tweak-flyouts';
    canvas.parentElement!.append(sheet);
    const frame = measureFitFrame(canvas)!;
    expect(frame.maxY).toBeCloseTo(1 - (72 / 768) * 2);
    expect(frame.minY).toBeCloseTo(1 - (348 / 768) * 2);
    expect(frame.maxX).toBeCloseTo(((972 - 12) / 1024) * 2 - 1);
  });

  it('frames over the whole place of a phone’s Assembly sheet', () => {
    // From its top to the window's foot it is more than half the canvas, and
    // a short first run in it stands lower: neither may put the model where
    // the next list stands.
    const canvas = stage();
    const place = placed(document.createElement('div'), 10, 300, 1014, 768);
    place.className = 'assembly-panel-float is-sheet';
    const panel = placed(document.createElement('aside'), 10, 520, 1014, 660);
    place.append(panel);
    canvas.closest('.viewer-area')!.append(place);
    const frame = measureFitFrame(canvas)!;
    expect(frame.minY).toBeCloseTo(1 - (288 / 768) * 2);
    expect(frame.maxX).toBeCloseTo(((972 - 12) / 1024) * 2 - 1);
    // Put away, it takes nothing.
    place.style.display = 'none';
    panel.remove();
    expect(measureFitFrame(canvas)!.minY).toBe(-1);
  });

  it('does not reserve space for the covered, inert dock column', () => {
    const canvas = stage('docked');
    const column = canvas
      .closest('.viewer-area')!
      .querySelector<HTMLElement>('.panel-column')!;
    column.style.visibility = 'hidden';
    column.setAttribute('inert', '');
    const frame = measureFitFrame(canvas)!;
    expect(frame.maxX).toBeCloseTo(((668 - 12) / 1024) * 2 - 1);
  });
});

describe('measureOpeningFrame', () => {
  /** A phone's stage: a 52px rail each side, 10px in from the edge. */
  function phoneStage({ covered = false, width = 390 } = {}) {
    const reveal = document.createElement('div');
    reveal.className = 'workspace-reveal';
    // The cover hides by visibility and is inert, and the panels under it
    // inherit both.
    if (covered) {
      reveal.style.visibility = 'hidden';
      reveal.setAttribute('inert', '');
    }
    const area = document.createElement('div');
    area.className = 'viewer-area';
    const canvas = placed(document.createElement('canvas'), 0, 0, width, 844);
    const column = document.createElement('div');
    column.className = 'workspace-column-float';
    const rail = document.createElement('div');
    rail.className = 'instrument-rail';
    // Covered, the instrument rail is 16px into its slide in from the
    // edge, which its rectangle includes.
    const slide = covered ? 16 : 0;
    if (covered) rail.style.translate = '16px 0px';
    area.append(
      canvas,
      placed(column, 10, 196, 62, 750),
      placed(rail, width - 62 + slide, 164, width - 10 + slide, 637)
    );
    reveal.append(area);
    document.body.append(reveal);
    return canvas;
  }

  it('opens a phone’s model between its rails', () => {
    const frame = measureOpeningFrame(phoneStage());
    expect(frame?.minX).toBeCloseTo(((62 + 12) / 390) * 2 - 1, 12);
    expect(frame?.maxX).toBeCloseTo(((328 - 12) / 390) * 2 - 1, 12);
  });

  it('reads the rails through the cover a project opens under', () => {
    // The first fit is made before the workspace is revealed. Read as
    // hidden, the rails left the whole canvas, and both ends of the part
    // opened under them.
    const canvas = phoneStage({ covered: true });
    expect(measureFitFrame(canvas)).toBeUndefined();
    const frame = measureOpeningFrame(canvas);
    expect(frame?.minX).toBeCloseTo(((62 + 12) / 390) * 2 - 1, 12);
    // Where the rail stands once its entry motion ends.
    expect(frame?.maxX).toBeCloseTo(((328 - 12) / 390) * 2 - 1, 12);
  });

  it('still leaves out a panel that is inert or hidden under the cover', () => {
    const canvas = phoneStage({ covered: true });
    const rail = canvas
      .closest('.viewer-area')!
      .querySelector<HTMLElement>('.instrument-rail')!;
    rail.setAttribute('inert', '');
    expect(measureOpeningFrame(canvas)?.maxX).toBe(1);
    rail.removeAttribute('inert');
    rail.style.display = 'none';
    expect(measureOpeningFrame(canvas)?.maxX).toBe(1);
  });

  it('opens a docked tablet’s model clear of its column and rail too', () => {
    // I6: at 768×1024 the docked column (462–758) and the rail beside it
    // (418–458) hid the bracket's boss and second hole, because only a
    // phone opened into the clear stage.
    const reveal = document.createElement('div');
    reveal.className = 'workspace-reveal';
    reveal.style.visibility = 'hidden';
    reveal.setAttribute('inert', '');
    const area = document.createElement('div');
    area.className = 'viewer-area';
    const canvas = placed(document.createElement('canvas'), 0, 0, 768, 1024);
    const column = document.createElement('div');
    column.className = 'panel-column';
    const layer = document.createElement('div');
    layer.className = 'panel-dock-layer';
    layer.append(placed(column, 462, 60, 758, 1014));
    const rail = document.createElement('div');
    rail.className = 'instrument-rail';
    const tools = document.createElement('div');
    tools.className = 'workspace-column-float';
    area.append(
      canvas,
      layer,
      placed(rail, 418, 262, 458, 812),
      placed(tools, 10, 334, 50, 738)
    );
    reveal.append(area);
    document.body.append(reveal);
    const frame = measureOpeningFrame(canvas)!;
    expect(frame.minX).toBeCloseTo(((50 + 12) / 768) * 2 - 1, 12);
    expect(frame.maxX).toBeCloseTo(((418 - 12) / 768) * 2 - 1, 12);
    // With the Tools drawer open too, 109px are left: the drawer is let
    // cover the model, never the whole canvas given up.
    const drawer = document.createElement('div');
    drawer.className = 'workspace-column-float';
    canvas.closest('.viewer-area')!.append(placed(drawer, 50, 62, 285, 898));
    const withDrawer = measureOpeningFrame(canvas)!;
    expect(withDrawer.minX).toBeCloseTo(((50 + 12) / 768) * 2 - 1, 12);
    expect(withDrawer.maxX).toBeCloseTo(((418 - 12) / 768) * 2 - 1, 12);
  });
});

describe('measureClearStage', () => {
  function workspaceStage() {
    const workspace = document.createElement('main');
    workspace.className = 'workspace';
    const area = document.createElement('div');
    area.className = 'viewer-area';
    const canvas = placed(document.createElement('canvas'), 0, 0, 1440, 900);
    const rail = document.createElement('div');
    rail.className = 'instrument-rail';
    area.append(canvas, placed(rail, 1380, 200, 1420, 700));
    workspace.append(area);
    document.body.append(workspace);
    return { workspace, area, canvas };
  }

  it('frames above the assistant’s stream, which stands outside the viewer', () => {
    // I6: the proposal card said "in the viewport" while the stream
    // (446–993 × 442–890 at 1440) covered most of the preview.
    const { workspace, canvas } = workspaceStage();
    const stream = document.createElement('section');
    stream.className = 'assistant-panel';
    workspace.append(placed(stream, 446, 442, 993, 890));
    const stage = measureClearStage(canvas)!;
    expect(stage.rect.bottom).toBe(442 - 12);
    expect(stage.rect.right).toBe(1380 - 12);
    expect(stage.frame!.minY).toBeCloseTo(1 - ((442 - 12) / 900) * 2, 12);
    // Off screen (a direct-manipulation mode), it covers nothing.
    stream.classList.add('assistant-off-screen');
    expect(measureClearStage(canvas)!.rect.bottom).toBe(900);
  });

  it('frames above View’s measurement sheet across a phone’s foot', () => {
    const { area, canvas } = workspaceStage();
    const shell = document.createElement('section');
    shell.className = 'viewer-shell';
    const sheet = document.createElement('section');
    sheet.className = 'measurement-dock';
    shell.append(placed(sheet, 10, 600, 1430, 860));
    area.append(shell);
    expect(measureClearStage(canvas)!.rect.bottom).toBe(600 - 12);
  });

  it('frames above the compact sheet, which stands in the shell’s chrome', () => {
    // U12 slice 7 (I47): Measure's page rises in the sheet across a
    // phone's foot, outside the viewer area; the model is framed above it.
    const shell = document.createElement('div');
    shell.className = 'app-shell';
    const { workspace, canvas } = workspaceStage();
    shell.append(workspace);
    document.body.append(shell);
    const sheet = document.createElement('section');
    sheet.className = 'compact-sheet';
    sheet.dataset.detent = 'half';
    shell.append(placed(sheet, 0, 450, 1440, 900));
    expect(measureClearStage(canvas)!.rect.bottom).toBe(450 - 12);
    // A request reframes a model the sheet covers, and leaves one above it.
    const corner = (x: number, y: number) => ({
      x: (x / 1440) * 2 - 1,
      y: 1 - (y / 900) * 2,
      z: 0
    });
    const covered = [corner(500, 300), corner(900, 700)];
    const above = [corner(500, 100), corner(900, 400)];
    expect(cornersClearOfStage(canvas, covered)).toBe(false);
    expect(cornersClearOfStage(canvas, above)).toBe(true);
    // At full height the stage under it is inert: nothing is framed for it.
    sheet.dataset.detent = 'full';
    expect(measureClearStage(canvas)!.rect.bottom).toBe(900);
    sheet.dataset.detent = 'half';
    sheet.hidden = true;
    expect(measureClearStage(canvas)!.rect.bottom).toBe(900);
  });

  it('frames a tablet inside the floating header, rail and tools', () => {
    const shell = document.createElement('div');
    shell.className = 'app-shell';
    shell.dataset.shell = 'compact';
    shell.dataset.tablet = 'true';
    const { workspace, canvas } = workspaceStage();
    shell.append(workspace);
    document.body.append(shell);
    placed(canvas, 0, 0, 1000, 800);
    const chrome = (
      name: string,
      ...bounds: [number, number, number, number]
    ) => {
      const element = document.createElement('div');
      element.className = name;
      shell.append(placed(element, ...bounds));
      return element;
    };
    chrome('compact-header', 0, 0, 1000, 64);
    const tabs = chrome('compact-tabs', 8, 200, 80, 540);
    chrome('compact-stage-controls', 12, 720, 988, 788);
    const rect = measureClearStage(canvas)!.rect;
    expect(rect.left).toBeCloseTo(92);
    expect(measurePickFrame(canvas)?.minX).toBeCloseTo(-0.816);
    expect(rect.top).toBe(76);
    expect(rect.bottom).toBe(708);
    expect(cornersClearOfStage(canvas, [{ x: -0.94, y: 0, z: 0 }])).toBe(false);
    tabs.classList.add('is-empty');
    expect(measureClearStage(canvas)?.rect.left).toBe(0);
    expect(cornersClearOfStage(canvas, [{ x: -0.94, y: 0, z: 0 }])).toBe(true);
    expect(measurePickFrame(canvas)).toBeUndefined();
  });

  it('checks for clipping after a tablet inspector narrows the canvas without covering it', () => {
    const shell = document.createElement('div');
    shell.className = 'app-shell';
    shell.dataset.shell = 'compact';
    shell.dataset.tablet = 'true';
    const { workspace, canvas } = workspaceStage();
    shell.append(workspace);
    document.body.append(shell);
    const sheet = document.createElement('section');
    sheet.className = 'compact-sheet';
    sheet.dataset.detent = 'half';
    shell.append(placed(sheet, 448, 64, 768, 1024));
    placed(canvas, 88, 64, 448, 1024);
    expect(cornersClearOfStage(canvas, [{ x: 1.2, y: 0, z: 0 }])).toBe(false);
    expect(cornersClearOfStage(canvas, [{ x: 0, y: 0, z: 0 }])).toBe(true);
  });

  it('frames beside the compact sheet a landscape phone stands at the side', () => {
    // U12 slice 4: held landscape, the sheet stands the stage's full height
    // at its right; Measure's page there (I47) asks for the model beside it.
    const shell = document.createElement('div');
    shell.className = 'app-shell';
    const { workspace, canvas } = workspaceStage();
    shell.append(workspace);
    document.body.append(shell);
    const sheet = document.createElement('section');
    sheet.className = 'compact-sheet';
    sheet.dataset.detent = 'half';
    shell.append(placed(sheet, 1040, 0, 1440, 900));
    const { rect } = measureClearStage(canvas)!;
    expect(rect.top).toBe(0);
    expect(rect.bottom).toBe(900);
    expect(rect.right).toBeLessThanOrEqual(1040);
    const corner = (x: number, y: number) => ({
      x: (x / 1440) * 2 - 1,
      y: 1 - (y / 900) * 2,
      z: 0
    });
    expect(
      cornersClearOfStage(canvas, [corner(900, 300), corner(1200, 600)])
    ).toBe(false);
    expect(
      cornersClearOfStage(canvas, [corner(300, 300), corner(700, 600)])
    ).toBe(true);
  });

  // The iPhone simulator review: held landscape at rest, the tray row in
  // the side's foot framed the bracket in the left half of the stage.
  it('frames above the tray row a landscape phone keeps in the side’s foot', () => {
    const shell = document.createElement('div');
    shell.className = 'app-shell';
    const { workspace, canvas } = workspaceStage();
    shell.append(workspace);
    document.body.append(shell);
    placed(canvas, 0, 52, 956, 382);
    const sheet = document.createElement('section');
    sheet.className = 'compact-sheet';
    sheet.dataset.detent = 'peek';
    shell.append(placed(sheet, 556, 312, 956, 376));
    const { rect } = measureClearStage(canvas)!;
    expect(rect.left).toBe(0);
    expect(rect.right).toBe(956);
    expect(rect.bottom).toBe(312 - 12);
    // A row too high to leave a band above it is still framed beside.
    placed(sheet, 556, 120, 956, 184);
    expect(measureClearStage(canvas)!.rect.right).toBeLessThanOrEqual(556);
    // Risen to the stage's height, the sheet is beside the model again.
    sheet.dataset.detent = 'half';
    placed(sheet, 556, 52, 956, 382);
    const risen = measureClearStage(canvas)!.rect;
    expect(risen.right).toBeLessThanOrEqual(556);
    expect(risen.bottom).toBe(382);
  });

  it('takes a band off the top for a flyout standing over the middle', () => {
    const { area, canvas } = workspaceStage();
    const flyout = document.createElement('div');
    flyout.setAttribute('data-rail-flyout', '');
    area.append(placed(flyout, 600, 60, 900, 280));
    const stage = measureClearStage(canvas)!;
    expect(stage.rect.top).toBe(280 + 12);
    expect(stage.rect.left).toBe(0);
  });

  it('reads a band that would leave a sliver as a side panel', () => {
    const { area, canvas } = workspaceStage();
    const flyout = document.createElement('div');
    flyout.setAttribute('data-rail-flyout', '');
    // Centred low enough that framing above it would leave under a third.
    area.append(placed(flyout, 600, 200, 900, 640));
    const stage = measureClearStage(canvas)!;
    expect(stage.rect.top).toBe(0);
    expect(stage.rect.bottom).toBe(900);
    expect(stage.rect.right).toBe(600 - 12);
  });
});

describe('the modeling guide', () => {
  function phoneStage() {
    const workspace = document.createElement('main');
    workspace.className = 'workspace';
    const area = document.createElement('div');
    area.className = 'viewer-area';
    const canvas = placed(document.createElement('canvas'), 0, 0, 390, 844);
    workspace.append(area);
    area.append(canvas);
    document.body.append(workspace);
    return { area, canvas };
  }
  function guide(
    area: HTMLElement,
    left: number,
    top: number,
    right: number,
    bottom: number
  ) {
    const card = document.createElement('section');
    card.className = 'workspace-tour';
    area.append(placed(card, left, top, right, bottom));
    return card;
  }

  it('frames a phone’s model above the guide standing across its middle', () => {
    // A 390 × 844 phone: the expanded guide stood over the new box it asked
    // to be tapped (preview check on #1951).
    const { area, canvas } = phoneStage();
    guide(area, 72, 405, 318, 655);
    const stage = measureClearStage(canvas)!;
    expect(stage.rect.bottom).toBe(405 - 12);
    expect(stage.frame!.minY).toBeCloseTo(1 - ((405 - 12) / 844) * 2, 12);
    // A creation preview is kept above it too.
    expect(measureCreationFrame(canvas).minY).toBeCloseTo(
      1 - ((405 - 12) / 844) * 2,
      12
    );
  });

  it('follows the guide folded to its header', () => {
    const { area, canvas } = phoneStage();
    guide(area, 72, 610, 318, 655);
    expect(measureClearStage(canvas)!.rect.bottom).toBe(610 - 12);
  });

  it('asks a phone’s card and a desktop’s alike for a reframe', () => {
    const { area, canvas } = phoneStage();
    guide(area, 72, 405, 318, 655);
    expect(guideShapesClearStage(canvas)).toBe(true);
    document.body.replaceChildren();
    const desk = document.createElement('div');
    desk.className = 'viewer-area';
    const deskCanvas = placed(
      document.createElement('canvas'),
      0,
      0,
      768,
      1024
    );
    desk.append(deskCanvas);
    document.body.append(desk);
    guide(desk, 116, 700, 412, 960);
    expect(guideShapesClearStage(deskCanvas)).toBe(true);
  });

  it('frames a desktop’s model beside its corner card where that leaves more', () => {
    // 1440 × 900: above the card leaves 588 px of height, beside it the
    // whole height.
    const area = document.createElement('div');
    area.className = 'viewer-area';
    const canvas = placed(document.createElement('canvas'), 0, 0, 1440, 900);
    area.append(canvas);
    document.body.append(area);
    guide(area, 72, 600, 368, 840);
    const stage = measureClearStage(canvas)!;
    expect(stage.rect.left).toBe(368 + 12);
    expect(stage.rect.bottom).toBe(900);
  });

  it('frames a desktop’s model above a minimized guide’s header', () => {
    // 1600 × 900: the header from y 838 to 888 costs a 62 px band; beside
    // it would have given up a full-height strip (review on #1969).
    const area = document.createElement('div');
    area.className = 'viewer-area';
    const canvas = placed(document.createElement('canvas'), 0, 0, 1600, 900);
    area.append(canvas);
    document.body.append(area);
    guide(area, 116, 838, 412, 888);
    const stage = measureClearStage(canvas)!;
    expect(stage.rect.bottom).toBe(838 - 12);
    expect(stage.rect.left).toBe(0);
  });

  it('frames a mouse’s 768 px model above the card where that leaves more', () => {
    // The undocked Build layout at 768: the 296 px card from x 116 to 412
    // leaves 344 px beside it and the full width above it.
    const area = document.createElement('div');
    area.className = 'viewer-area';
    const canvas = placed(document.createElement('canvas'), 0, 0, 768, 1024);
    area.append(canvas);
    document.body.append(area);
    guide(area, 116, 700, 412, 960);
    const stage = measureClearStage(canvas)!;
    expect(stage.rect.bottom).toBe(700 - 12);
    expect(stage.rect.left).toBe(0);
  });

  describe('in a corner, beside docked panels', () => {
    function tabletStage(width: number, height: number, column: number) {
      const area = document.createElement('div');
      area.className = 'viewer-area';
      const canvas = placed(
        document.createElement('canvas'),
        0,
        0,
        width,
        height
      );
      area.append(canvas);
      // The docked column the tablet keeps on its right.
      const layer = document.createElement('div');
      layer.className = 'panel-dock-layer';
      const docked = document.createElement('div');
      docked.className = 'panel-column';
      layer.append(placed(docked, column, 60, width, height));
      area.append(layer);
      document.body.append(area);
      return { area, canvas };
    }

    it('frames a portrait tablet’s model above its corner card', () => {
      // 768 × 1024: the 296 px card from x 116 to 412 stood over the new
      // box it asks to be tapped, beside the docked column.
      const { area, canvas } = tabletStage(768, 1024, 462);
      guide(area, 116, 606, 412, 845);
      const stage = measureClearStage(canvas)!;
      expect(stage.rect.bottom).toBe(606 - 12);
      expect(stage.rect.right).toBe(462 - 12);
    });

    it('frames a landscape tablet’s model beside its card where that leaves more', () => {
      // 1024 × 768: the card from y 350 left a 278 px band above it, and
      // 412 px beside it.
      const { area, canvas } = tabletStage(1024, 768, 864);
      guide(area, 124, 350, 420, 589);
      const stage = measureClearStage(canvas)!;
      expect(stage.rect.bottom).toBe(768);
      expect(stage.rect.left).toBe(420 + 12);
      expect(stage.rect.right).toBe(864 - 12);
    });

    it('never frames beside the card by letting a docked column go', () => {
      // 768 × 1024 with a left rail to x 104 and the column from x 462:
      // beside the card left 26 px, and letting the column go to widen it
      // framed the box behind the column (review on this change).
      const { area, canvas } = tabletStage(768, 1024, 462);
      const rail = document.createElement('div');
      rail.className = 'workspace-column-float';
      area.append(placed(rail, 0, 60, 104, 1024));
      guide(area, 116, 606, 412, 845);
      const stage = measureClearStage(canvas)!;
      expect(stage.rect.bottom).toBe(606 - 12);
      expect(stage.rect.right).toBe(462 - 12);
    });

    it('frames above the card past a floating panel standing below that band', () => {
      // The right panel floats from y 650 to 900, under the band above the
      // card: that band is clear of it, and wider than the stage beside it
      // (re-check on this change).
      const { area, canvas } = tabletStage(768, 1024, 462);
      area.querySelector('.panel-dock-layer')!.replaceChildren();
      const floating = document.createElement('div');
      floating.className = 'panel-unpinned';
      area
        .querySelector('.panel-dock-layer')!
        .append(placed(floating, 462, 650, 768, 900));
      guide(area, 116, 606, 412, 845);
      expect(measureClearStage(canvas)!.rect.bottom).toBe(606 - 12);
      expect(guideShapesClearStage(canvas)).toBe(true);
    });

    it('asks for a reframe only where the card changes the stage', () => {
      const { area, canvas } = tabletStage(768, 1024, 462);
      const card = guide(area, 116, 606, 412, 845);
      expect(guideShapesClearStage(canvas)).toBe(true);
      // Over the docked column, the card changes nothing: a request could
      // only undo the user's pan.
      placed(card, 470, 606, 766, 845);
      expect(guideShapesClearStage(canvas)).toBe(false);
    });

    it('leaves a card out that stands clear of the stage', () => {
      // The card under the docked column: nothing of the model's to cover.
      const { area, canvas } = tabletStage(1024, 768, 500);
      guide(area, 600, 350, 896, 589);
      expect(measureClearStage(canvas)!.rect.bottom).toBe(768);
    });
  });

  describe('cornersClearOfStage', () => {
    // 1440 × 900 with the card at x 72–368, y 600–840: the clear stage is
    // framed beside it, from x 380.
    function desk() {
      const workspace = document.createElement('main');
      workspace.className = 'workspace';
      const area = document.createElement('div');
      area.className = 'viewer-area';
      workspace.append(area);
      const canvas = placed(document.createElement('canvas'), 0, 0, 1440, 900);
      area.append(canvas);
      document.body.append(workspace);
      guide(area, 72, 600, 368, 840);
      return canvas;
    }
    /** The corners of a screen rectangle, in the canvas's NDC. */
    function box(left: number, top: number, right: number, bottom: number) {
      const points: ReadonlyArray<readonly [number, number]> = [
        [left, top],
        [right, top],
        [left, bottom],
        [right, bottom]
      ];
      return points.map(([x, y]) => ({
        x: (x / 1440) * 2 - 1,
        y: 1 - (y / 900) * 2,
        z: 0
      }));
    }

    it('holds a model above the card though the stage was framed beside it', () => {
      // Pressing Next reframed this (preview check on #1969).
      expect(cornersClearOfStage(desk(), box(100, 100, 500, 560))).toBe(true);
    });

    it('lets a model under the card be reframed', () => {
      expect(cornersClearOfStage(desk(), box(100, 400, 500, 700))).toBe(false);
    });

    it('lets a model past the canvas be reframed', () => {
      expect(cornersClearOfStage(desk(), box(900, 100, 1500, 500))).toBe(false);
    });

    it('lets a model beside the card but under the command bar be reframed', () => {
      // The stage without the card reaches the canvas's foot, over the
      // command bar's lane (review on #1974).
      const canvas = desk();
      const lane = document.createElement('div');
      lane.className = 'command-bar-lane';
      placed(lane, 0, 860, 1440, 900);
      // The bar it holds is centred, 520 px wide.
      const bar = document.createElement('div');
      bar.className = 'command-search';
      lane.append(placed(bar, 460, 860, 980, 900));
      canvas.closest('.workspace')!.append(lane);
      expect(cornersClearOfStage(canvas, box(375, 700, 600, 880))).toBe(false);
      // Past the bar's end, the lane is only a transparent wrapper (re-check
      // on #1974).
      expect(cornersClearOfStage(canvas, box(1000, 700, 1200, 880))).toBe(true);
    });

    it('leaves a model under a panel no frame can keep clear of', () => {
      // 768 × 1024: the drawer and the docked column leave an 18 px band,
      // so every frame lets the drawer go. A reframe would land the model
      // behind it all the same, so the request leaves it (review on #1983;
      // #1974 reframed it there).
      const area = document.createElement('div');
      area.className = 'viewer-area';
      const canvas = placed(document.createElement('canvas'), 0, 0, 768, 1024);
      area.append(canvas);
      const drawer = document.createElement('div');
      drawer.className = 'workspace-column-float';
      area.append(placed(drawer, 0, 60, 420, 1000));
      const layer = document.createElement('div');
      layer.className = 'panel-dock-layer';
      const docked = document.createElement('div');
      docked.className = 'panel-column';
      layer.append(placed(docked, 462, 60, 768, 1024));
      area.append(layer);
      document.body.append(area);
      guide(area, 116, 606, 412, 845);
      const corners = [
        [75, 650],
        [105, 650],
        [75, 720],
        [105, 720]
      ].map(([x = 0, y = 0]) => ({
        x: (x / 768) * 2 - 1,
        y: 1 - (y / 1024) * 2,
        z: 0
      }));
      expect(cornersClearOfStage(canvas, corners)).toBe(true);
    });

    it('holds a model inside a panel’s gap, clear of the panel', () => {
      // A rail from x 1200: the stage keeps 12 px from it, and a model 7 px
      // clear of it read as covered (preview check on #1974).
      const canvas = desk();
      const rail = document.createElement('div');
      rail.className = 'instrument-rail';
      canvas
        .closest('.viewer-area')!
        .append(placed(rail, 1200, 100, 1240, 800));
      expect(cornersClearOfStage(canvas, box(900, 100, 1193, 500))).toBe(true);
      expect(cornersClearOfStage(canvas, box(900, 100, 1205, 500))).toBe(false);
    });

    it('judges a model by its outline, not its bounding rectangle', () => {
      // A diamond whose bounding rectangle (x 300–530, y 370–700) reaches
      // over the card's corner (x 72–368, y 600–840) while the diamond's
      // own edge passes x 390 at the card's top.
      const canvas = desk();
      const ndc = (x: number, y: number) => ({
        x: (x / 1440) * 2 - 1,
        y: 1 - (y / 900) * 2,
        z: 0
      });
      const diamond = [
        ndc(300, 450),
        ndc(450, 370),
        ndc(530, 450),
        ndc(450, 700)
      ];
      expect(cornersClearOfStage(canvas, diamond)).toBe(true);
      const over = [ndc(200, 620), ndc(450, 370), ndc(530, 450), ndc(450, 700)];
      expect(cornersClearOfStage(canvas, over)).toBe(false);
    });

    it('lets a model under the Tools drawer’s fold be reframed', () => {
      const canvas = desk();
      const fold = document.createElement('div');
      fold.className = 'command-flyout';
      fold.setAttribute('data-rail-flyout', '');
      canvas.closest('.viewer-area')!.append(placed(fold, 400, 60, 640, 700));
      expect(cornersClearOfStage(canvas, box(500, 100, 900, 500))).toBe(false);
    });

    it('holds a model inside the clear stage', () => {
      expect(cornersClearOfStage(desk(), box(500, 100, 900, 800))).toBe(true);
    });
  });

  it('frames as if it were not there where it would leave only a strip', () => {
    const { area, canvas } = phoneStage();
    guide(area, 72, 90, 318, 655);
    expect(measureClearStage(canvas)!.rect.bottom).toBe(844);
  });
});

describe('measurePickFrame', () => {
  it('keeps a request’s frame beside the Tools drawer where Fit lets it go', () => {
    // 1024 × 768, docked: the drawer (a rail flyout) leaves 243 px before
    // the rail, under Fit's quarter (256) but over a request's fifth (205).
    // The request kept letting the drawer go and framed the model behind
    // it (preview check on #1974).
    const canvas = stage('docked');
    const column = placed(document.createElement('div'), 10, 260, 50, 590);
    column.className = 'workspace-column-float';
    const fold = placed(document.createElement('div'), 60, 60, 401, 740);
    fold.className = 'command-flyout';
    fold.setAttribute('data-rail-flyout', '');
    column.append(fold);
    canvas.closest('.viewer-area')!.append(column);
    expect(measureClearStageRequestFrame(canvas)!.minX).toBeCloseTo(
      ((401 + 12) / 1024) * 2 - 1,
      12
    );
    expect(measureFitFrame(canvas)!.minX).toBeCloseTo(
      ((50 + 12) / 1024) * 2 - 1,
      12
    );
  });

  it('leaves a phone’s model under its Tools drawer, which no frame avoids', () => {
    // 390 × 844: the 236 px drawer is wider than half the stage, so every
    // frame lets it go. A reframe landed the model behind it all the same
    // (review on #1983).
    const workspace = document.createElement('main');
    workspace.className = 'workspace';
    const area = document.createElement('div');
    area.className = 'viewer-area';
    const canvas = placed(document.createElement('canvas'), 0, 0, 390, 844);
    area.append(canvas);
    const fold = placed(document.createElement('div'), 48, 60, 284, 700);
    fold.className = 'command-flyout';
    fold.setAttribute('data-rail-flyout', '');
    area.append(fold);
    workspace.append(area);
    document.body.append(workspace);
    const corners = [
      [120, 250],
      [270, 250],
      [120, 380],
      [270, 380]
    ].map(([x = 0, y = 0]) => ({
      x: (x / 390) * 2 - 1,
      y: 1 - (y / 844) * 2,
      z: 0
    }));
    expect(cornersClearOfStage(canvas, corners)).toBe(true);
  });

  it('reframes a request above the command bar, as a creation frame', () => {
    // A reframe left a corner under the bar (review on #1983).
    const canvas = stage('none');
    const lane = document.createElement('div');
    lane.className = 'command-bar-lane';
    placed(lane, 200, 700, 824, 756);
    const workspace = document.createElement('main');
    workspace.className = 'workspace';
    const area = canvas.closest('.viewer-area')!;
    area.replaceWith(workspace);
    workspace.append(area, lane);
    expect(measureClearStageRequestFrame(canvas)!.minY).toBeCloseTo(
      measureCreationFrame(canvas).minY,
      12
    );
    expect(measureClearStageRequestFrame(canvas)!.minY).toBeCloseTo(
      1 - ((700 - 12) / 768) * 2,
      12
    );
  });

  it('keeps a pick clear of the open tool fold as well as the card', () => {
    const canvas = stage('docked');
    const column = placed(document.createElement('div'), 10, 260, 50, 590);
    column.className = 'workspace-column-float';
    // The fold hangs outside the column's own box.
    const fold = placed(document.createElement('div'), 60, 260, 304, 740);
    fold.className = 'command-flyout';
    column.append(fold);
    canvas.closest('.viewer-area')!.append(column);
    const frame = measurePickFrame(canvas)!;
    expect(frame.minX).toBeCloseTo(((304 + 12) / 1024) * 2 - 1, 12);
    expect(frame.maxX).toBeCloseTo(((668 - 12) / 1024) * 2 - 1, 12);
    // Narrower than Fit would frame into, but a profile fits in it.
    expect(measureFitFrame(canvas)?.minX).toBeCloseTo(
      ((50 + 12) / 1024) * 2 - 1,
      12
    );
  });
});

describe('shiftIntoFrame', () => {
  const canvas = { left: 0, top: 0, right: 1000, bottom: 800 };
  // Clear from 100px to 600px: a card over the right of the stage.
  const frame = { minX: -0.8, maxX: 0.2, minY: -1, maxY: 1 };
  const at = (left: number, right: number) => ({
    left,
    top: 200,
    right,
    bottom: 300
  });

  it('leaves a target that is already clear where it is', () => {
    expect(shiftIntoFrame(at(200, 400), canvas, frame)).toBe(0);
    expect(shiftIntoFrame(at(200, 400), canvas, undefined)).toBe(0);
  });

  it('moves a target under the card left just far enough to clear it', () => {
    expect(shiftIntoFrame(at(550, 700), canvas, frame)).toBeCloseTo(-100);
  });

  it('moves a target under the left column right', () => {
    expect(shiftIntoFrame(at(40, 160), canvas, frame)).toBeCloseTo(60);
  });

  it('centres a target wider than the clear band', () => {
    expect(shiftIntoFrame(at(300, 900), canvas, frame)).toBeCloseTo(-250);
  });

  it('keeps only the core of a target wider than the band clear', () => {
    // The region spans the stage; its arrow is under the card.
    expect(shiftIntoFrame(at(0, 900), canvas, frame, at(560, 680))).toBeCloseTo(
      -80
    );
    // Its arrow already clear, nothing moves.
    expect(shiftIntoFrame(at(0, 900), canvas, frame, at(300, 400))).toBe(0);
  });
});

describe('measureCreationFrame', () => {
  function withLane(canvas: HTMLElement, top: number) {
    const workspace = document.createElement('div');
    workspace.className = 'workspace';
    workspace.append(canvas.closest('.viewer-area')!);
    const lane = placed(document.createElement('div'), 300, top, 700, 758);
    lane.className = 'command-bar-lane';
    workspace.append(lane);
    document.body.append(workspace);
    return canvas;
  }

  it('keeps a creation preview above the command bar as well as inside the panels', () => {
    const frame = measureCreationFrame(withLane(stage('docked'), 650));
    expect(frame.minX).toBe(-1);
    expect(frame.maxX).toBeCloseTo(((668 - 12) / 1024) * 2 - 1, 12);
    expect(frame.maxY).toBe(1);
    expect(frame.minY).toBeCloseTo(1 - ((650 - 12) / 768) * 2, 12);
  });

  it('is the fit frame where no bottom lane is drawn', () => {
    const canvas = stage('docked');
    expect(measureCreationFrame(canvas)).toEqual(measureFitFrame(canvas));
  });

  it('is the whole canvas outside the workspace', () => {
    const canvas = placed(document.createElement('canvas'), 0, 0, 800, 600);
    document.body.append(canvas);
    expect(measureCreationFrame(canvas)).toEqual({
      minX: -1,
      maxX: 1,
      minY: -1,
      maxY: 1
    });
  });

  it('leaves a value chip’s room under the compact header', () => {
    // The height's chip stands over the top of what is being made: framed up
    // to the header's edge, it ended under the header's pills.
    const canvas = stage();
    const shell = document.createElement('div');
    shell.className = 'app-shell';
    shell.append(canvas.closest('.viewer-area')!);
    document.body.append(shell);
    const regular = measureCreationFrame(canvas);
    shell.dataset.shell = 'compact';
    const compact = measureCreationFrame(canvas);
    const fit = measureFitFrame(canvas) ?? { minY: -1, maxY: 1 };
    expect(regular.maxY).toBe(1);
    expect(((fit.maxY - compact.maxY) / 2) * 768).toBeCloseTo(48, 6);
    expect(compact.minY).toBe(fit.minY);
    // The same room once a keypad goes and the stage it covered is given
    // back, and only while there are chips to leave it for.
    const back = measureClearStageRequestFrame(canvas)!;
    const chips = measureClearStageRequestFrame(canvas, { chips: true })!;
    expect(((back.maxY - chips.maxY) / 2) * 768).toBeCloseTo(48, 6);
  });

  it('does not frame above a lane that takes most of the stage', () => {
    // A phone's sheet: framing into the sliver above it would shrink the
    // preview to nothing.
    const canvas = stage();
    const frame = measureCreationFrame(withLane(canvas, 120));
    expect(frame.minY).toBe(-1);
  });
});

describe('cornersWithinFrame', () => {
  const frame = { minX: -0.4, maxX: 0.6, minY: -0.5, maxY: 1 };
  const corner = (x: number, y: number, z = 0) => ({ x, y, z });

  it('holds a box whose corners are all inside the clear stage', () => {
    expect(
      cornersWithinFrame([corner(-0.4, -0.5), corner(0.6, 1)], frame)
    ).toBe(true);
  });

  it('reports a box that runs under a panel, the bar or past the canvas', () => {
    expect(cornersWithinFrame([corner(0, 0), corner(0.7, 0)], frame)).toBe(
      false
    );
    expect(cornersWithinFrame([corner(0, -0.6)], frame)).toBe(false);
    expect(cornersWithinFrame([corner(-0.5, 0)], frame)).toBe(false);
  });

  it('counts a corner behind the camera or past the far plane as outside', () => {
    expect(cornersWithinFrame([corner(0, 0, 1.2)], frame)).toBe(false);
    expect(cornersWithinFrame([corner(0, 0, -1.2)], frame)).toBe(false);
  });

  it('insets by a share of the frame, so a margin asks for more room', () => {
    // Half-sizes 0.5 and 0.75: a 0.2 margin insets 0.1 and 0.15.
    expect(cornersWithinFrame([corner(0.55, 0)], frame, 0.2)).toBe(false);
    expect(cornersWithinFrame([corner(0.5, 0.85)], frame, 0.2)).toBe(true);
    expect(cornersWithinFrame([corner(0, 0.9)], frame, 0.2)).toBe(false);
  });
});

describe('the opening fit under the workspace cover', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('follows the stage only while the cover hides the canvas', () => {
    // A warm second project built its model before the panels mounted, and
    // the fit made then ignored them (the iPad review's Mounting Bracket).
    const cover = document.createElement('div');
    cover.className = 'workspace-reveal';
    const canvas = document.createElement('canvas');
    cover.append(canvas);
    document.body.append(cover);
    cover.style.visibility = 'hidden';
    expect(openingCoverHides(canvas)).toBe(true);
    cover.style.visibility = 'visible';
    expect(openingCoverHides(canvas)).toBe(false);
    expect(openingCoverHides(document.createElement('canvas'))).toBe(false);
  });

  it('refits only for a frame that moved', () => {
    const frame = { minX: -0.82, maxX: 0.1, minY: -1, maxY: 0.9 };
    expect(sameOpeningFrame(frame, { ...frame })).toBe(true);
    expect(sameOpeningFrame(frame, { ...frame, maxX: 0.82 })).toBe(false);
    expect(sameOpeningFrame(undefined, undefined)).toBe(true);
    expect(sameOpeningFrame(frame, undefined)).toBe(false);
  });
});

describe('liftAboveFoot', () => {
  it('leaves a handle clear of the foot where it is', () => {
    expect(liftAboveFoot({ top: 300, bottom: 400 }, 450, 60)).toBe(0);
  });

  it('lifts a handle under the sheet just clear of it', () => {
    // The iPhone review: the keypad raised the sheet over the extrude
    // arrow and its value.
    expect(liftAboveFoot({ top: 420, bottom: 520 }, 450, 60)).toBe(-70);
  });

  it('keeps the top of a handle taller than the band in it', () => {
    expect(liftAboveFoot({ top: 100, bottom: 600 }, 450, 60)).toBe(-40);
    // Never down, even when the top is already above the ceiling.
    expect(liftAboveFoot({ top: 40, bottom: 600 }, 450, 60)).toBe(0);
  });
});

describe('fitFill', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  // The iPhone simulator review: Fit ran the bracket from one edge of an
  // upright phone to the other. The UI review: held landscape, the padding
  // a desktop's fit keeps left it 140 px wide on a screen six times that.
  it('fills a touch stage short of its edges, and leaves the desktop as it was', () => {
    const shell = document.createElement('div');
    shell.className = 'app-shell';
    shell.dataset.shell = 'compact';
    const canvas = document.createElement('canvas');
    shell.append(canvas);
    document.body.append(shell);
    expect(TOUCH_FIT_MARGIN).toBeGreaterThan(0);
    expect(TOUCH_FIT_MARGIN).toBeLessThan(0.2);
    expect(fitFill(canvas)).toEqual({
      margin: TOUCH_FIT_MARGIN,
      padded: false
    });
    shell.dataset.tablet = 'true';
    expect(TABLET_FIT_MARGIN).toBeLessThan(0.2);
    expect(fitFill(canvas)).toEqual({
      margin: TABLET_FIT_MARGIN,
      padded: false
    });
    delete shell.dataset.tablet;
    delete shell.dataset.shell;
    const desktop = { margin: 0, padded: true };
    expect(fitFill(canvas)).toEqual(desktop);
    expect(fitFill(document.createElement('canvas'))).toEqual(desktop);
  });
});

describe('the compact stage', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  /** As the browser measures: a DOMRect, whose sides are getters. */
  function measured(
    element: HTMLElement,
    ...[left, top, right, bottom]: [number, number, number, number]
  ) {
    element.getBoundingClientRect = () =>
      new (class {
        get left() {
          return left;
        }
        get top() {
          return top;
        }
        get right() {
          return right;
        }
        get bottom() {
          return bottom;
        }
        get width() {
          return right - left;
        }
        get height() {
          return bottom - top;
        }
      })() as DOMRect;
    return element;
  }

  /** The compact shell with its canvas full-bleed under its bars. */
  function compact(
    screen: [number, number],
    foot: number,
    { tablet = false } = {}
  ) {
    const shell = document.createElement('div');
    shell.className = 'app-shell';
    shell.dataset.shell = 'compact';
    if (tablet) shell.dataset.tablet = '';
    const workspace = document.createElement('main');
    workspace.className = 'workspace';
    measured(workspace, 0, 0, screen[0], foot);
    const area = document.createElement('div');
    area.className = 'viewer-area';
    const canvas = document.createElement('canvas');
    measured(canvas, 0, 0, ...screen);
    area.append(canvas);
    workspace.append(area);
    shell.append(workspace);
    document.body.append(shell);
    const add = (
      name: string,
      bounds: [number, number, number, number],
      attributes: Record<string, string> = {}
    ) => {
      const element = document.createElement('div');
      element.className = name;
      for (const [key, value] of Object.entries(attributes))
        element.setAttribute(key, value);
      shell.append(measured(element, ...bounds));
      return element;
    };
    return { canvas, add };
  }

  const palette = (more: Record<string, string> = {}) => ({
    'data-orientation': 'vertical',
    ...more
  });

  // The canvas runs on under the panel bar and the home indicator, so the
  // scene has no seam there; the stage still ends where the bar starts.
  it('ends at the workspace’s foot, not at the full-bleed canvas’s', () => {
    const { canvas } = compact([393, 852], 760);
    const { rect, frame } = measureClearStage(canvas)!;
    expect(rect.bottom).toBe(760);
    expect(frame!.minY).toBeCloseTo(1 - (760 / 852) * 2, 12);
  });

  // The iPad review: the opened part ran under the palette, kept 100 px
  // clear on the left. Only the opening fit, read under the cover, kept
  // clear of it: Fit measured the palette as a DOMRect and lost its sides.
  it('frames beside the inspection palette at its edge', () => {
    const { canvas, add } = compact([834, 1194], 1194, { tablet: true });
    const tools = add('inspect-palette', [774, 734, 826, 924], palette());
    expect(measureClearStage(canvas)!.rect.right).toBeCloseTo(774 - 12);
    // Folded to its grip it takes a corner, not a side.
    tools.classList.add('is-collapsed');
    expect(measureClearStage(canvas)!.rect.right).toBe(834);
    tools.classList.remove('is-collapsed');
    // In the row it stands where the row does.
    tools.setAttribute('data-in-row', '');
    expect(measureClearStage(canvas)!.rect.right).toBe(834);
  });

  it('frames beside a palette on the left, and past one parked over the middle', () => {
    const { canvas, add } = compact([393, 852], 760);
    const tools = add('inspect-palette', [8, 300, 60, 490], palette());
    expect(measureClearStage(canvas)!.rect.left).toBeCloseTo(72);
    measured(tools, 170, 300, 222, 490);
    expect(measureClearStage(canvas)!.rect).toMatchObject({
      left: 0,
      right: 393
    });
  });

  it('keeps a side sheet’s palette out of its stage too', () => {
    const { canvas, add } = compact([1194, 834], 834, { tablet: true });
    add('compact-sheet', [798, 76, 1182, 802], { 'data-detent': 'half' });
    // Left of the canvas's middle or not, it closes the stage's right.
    add('inspect-palette', [738, 450, 790, 640], palette());
    expect(measureClearStage(canvas)!.rect.right).toBeCloseTo(738 - 12);
  });

  // The iPad review: a tap on a face threw the model 300 px to the left.
  // The tray centred at the foot was taken for an inspector at the side.
  it('finds no side sheet in a tray centred along the foot', () => {
    const { canvas, add } = compact([1194, 834], 834, { tablet: true });
    const sheet = add('compact-sheet', [453, 738, 741, 802], {
      'data-detent': 'peek'
    });
    expect(compactSideSheetRect(canvas)).toBeNull();
    expect(compactFootSheetRect(canvas)?.top).toBe(738);
    measured(sheet, 798, 76, 1182, 802);
    expect(compactSideSheetRect(canvas)?.left).toBe(798);
    expect(compactFootSheetRect(canvas)).toBeNull();
    // Half of a phone's width held landscape, starting at its very middle.
    const phone = compact([736, 414], 349);
    phone.add('compact-sheet', [368, 52, 736, 349], { 'data-detent': 'half' });
    expect(compactSideSheetRect(phone.canvas)?.left).toBe(368);
  });

  // The keypad on a short phone reaches the header: a new box's values went
  // up and stood over the project's name.
  it('finds no sheet to come out from under where no stage is left', () => {
    const { canvas, add } = compact([360, 640], 548);
    add('compact-header', [0, 0, 360, 72]);
    const sheet = add('compact-sheet', [0, 484, 360, 548], {
      'data-detent': 'peek'
    });
    expect(compactFootSheetRect(canvas)?.top).toBe(484);
    sheet.dataset.detent = 'half';
    measured(sheet, 0, 161, 360, 548);
    expect(compactFootSheetRect(canvas)).toBeNull();
  });

  it('tells a sheet standing over the stage from one at rest or shut', () => {
    const { canvas, add } = compact([393, 852], 760);
    expect(compactSheetStands(canvas)).toBe(false);
    const sheet = add('compact-sheet', [0, 700, 393, 760], {
      'data-detent': 'peek'
    });
    expect(compactSheetStands(canvas)).toBe(false);
    for (const detent of ['half', 'full']) {
      sheet.dataset.detent = detent;
      expect(compactSheetStands(canvas)).toBe(true);
    }
    sheet.hidden = true;
    expect(compactSheetStands(canvas)).toBe(false);
  });

  it('counts a sheet still gliding away as over the stage', () => {
    const { canvas, add } = compact([393, 852], 760);
    const sheet = add('compact-sheet', [0, 700, 393, 760], {
      'data-detent': 'peek'
    });
    expect(compactSheetCovers(canvas)).toBe(false);
    let playState = 'running';
    sheet.getAnimations = () => [{ playState } as Animation];
    expect(compactSheetCovers(canvas)).toBe(true);
    playState = 'finished';
    expect(compactSheetCovers(canvas)).toBe(false);
    sheet.dataset.detent = 'half';
    expect(compactSheetCovers(canvas)).toBe(true);
  });

  it('counts a model under a bar of the shell as covered', () => {
    const { canvas, add } = compact([393, 852], 760);
    add('compact-header', [0, 0, 393, 111]);
    add('compact-stage-controls', [8, 636, 385, 680]);
    const at = (x: number, y: number) => ({
      x: (x / 393) * 2 - 1,
      y: 1 - (y / 852) * 2,
      z: 0
    });
    expect(cornersClearOfStage(canvas, [at(40, 200), at(350, 600)])).toBe(true);
    expect(cornersClearOfStage(canvas, [at(40, 80), at(350, 600)])).toBe(false);
    expect(cornersClearOfStage(canvas, [at(40, 200), at(350, 660)])).toBe(
      false
    );
  });
});

describe('cornersOffCanvas', () => {
  const box = (minX: number, maxX: number, minY: number, maxY: number) =>
    [minX, maxX].flatMap((x) =>
      [minY, maxY].flatMap((y) => [
        { x, y, z: 0.5 },
        { x, y, z: 0.9 }
      ])
    );

  // The iPhone simulator review: framed left of the side sheet and turned
  // upright, the bracket stood two canvas widths left of the screen.
  it('finds a model wholly past one edge or behind the camera', () => {
    expect(cornersOffCanvas(box(-3.4, -1.6, -0.2, 0.3))).toBe(true);
    expect(cornersOffCanvas(box(1.2, 2, -0.2, 0.3))).toBe(true);
    expect(cornersOffCanvas(box(-0.5, 0.5, 1.1, 1.5))).toBe(true);
    expect(
      cornersOffCanvas(box(-0.5, 0.5, -0.5, 0.5).map((c) => ({ ...c, z: 2 })))
    ).toBe(true);
  });

  it('keeps a model the canvas shows any of, zoomed in past its edges too', () => {
    expect(cornersOffCanvas(box(-0.4, 0.4, -0.3, 0.3))).toBe(false);
    expect(cornersOffCanvas(box(-1.6, -0.9, -0.2, 0.3))).toBe(false);
    expect(cornersOffCanvas(box(-4, 4, -3, 3))).toBe(false);
  });
});
