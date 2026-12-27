import { describe, expect, it } from 'vitest';
import {
  DRAW_PLACE_VIEW_GUIDANCE,
  EDGE_SELECTED_GUIDANCE,
  FEATURE_SELECTED_GUIDANCE,
  PREPARING_MODEL_GUIDANCE,
  SKETCH_PICK_PLANE_GUIDANCE,
  TOOL_ARMED_GUIDANCE,
  TWEAK_AT_REST_GUIDANCE,
  TWEAK_NO_PARAMETERS_GUIDANCE,
  SAVE_PREVIEW_GUIDANCE,
  VIEW_AT_REST_GUIDANCE,
  bodiesPickedGuidance,
  composeWorkspaceGuidance,
  faceSelectedGuidance,
  isStepChip,
  measureGuidance,
  restingGuidance,
  type Guidance,
  type WorkspaceGuidanceState
} from './workspaceGuidance';
import type { InteractionState } from './interaction/machine';
import { commandPromptChip, commandPromptText } from './interaction/prompt';

/**
 * U13 owner decision 7: each line the workspace's stage used to read has a
 * step chip of about five words beside it. The line itself is unchanged:
 * the status summary and the chip's ⓘ read it (accessible names the specs
 * use do not change).
 */
const STEPS: [string, Guidance, string, string][] = [
  [
    'model not ready',
    PREPARING_MODEL_GUIDANCE,
    'Preparing model · viewing is available; editing waits until it is ready',
    'Preparing model…'
  ],
  [
    "Draw's sheet with views",
    DRAW_PLACE_VIEW_GUIDANCE,
    'Drag a view to place it · arrow keys nudge it · Update redraws a stale sheet',
    'Drag to place a view'
  ],
  [
    'Sketch before a plane',
    SKETCH_PICK_PLANE_GUIDANCE,
    'Pick a plane or a flat face to sketch on · Esc cancels',
    'Pick a plane'
  ],
  [
    'a tool armed',
    TOOL_ARMED_GUIDANCE,
    'Enter creates · Esc cancels',
    'Enter creates'
  ],
  [
    'an edge picked',
    EDGE_SELECTED_GUIDANCE,
    'Edge selected — Fillet or Chamfer in Feature tools',
    'Fillet or Chamfer it'
  ],
  [
    'a feature picked',
    FEATURE_SELECTED_GUIDANCE,
    'Edit in the panel · Del deletes · Esc closes',
    'Edit in the panel'
  ],
  [
    'two bodies picked',
    bodiesPickedGuidance(2, 'U union · S subtract'),
    '2 bodies picked — U union · S subtract',
    '2 bodies picked'
  ],
  [
    'a face picked',
    faceSelectedGuidance(false, 'N views it head-on'),
    'Face selected — N views it head-on',
    'Face selected'
  ],
  [
    'Measure started',
    measureGuidance({ first: null, second: null }, 'Esc'),
    'Measure · pick geometry · Shift+Click totals edges · Esc exits',
    'Pick geometry to measure'
  ],
  [
    'Measure with one target',
    measureGuidance({ first: { label: 'Top face' }, second: null }, 'Esc'),
    'Top face selected · pick the second target · Enter keeps · Esc clears',
    'Pick the second target'
  ],
  [
    'Measure with two targets',
    measureGuidance({ first: { label: 'Top face' }, second: {} }, 'Esc'),
    'Enter keeps the reading · click to start over · Esc clears',
    'Enter keeps the reading'
  ]
];

describe('the step chip beside each workspace line', () => {
  it.each(STEPS)(
    '%s: the line as it was, and a step chip',
    (_, guidance, text, chip) => {
      expect(guidance.text).toBe(text);
      expect(guidance.chip).toBe(chip);
      expect(isStepChip(chip)).toBe(true);
    }
  );

  it('shows nothing at rest', () => {
    // The stage at rest says no sentence and draws no chip: the bar's own
    // resting line stays in its field, and these stay the summary's.
    for (const [guidance, text] of [
      [
        restingGuidance('Search commands · ? shortcuts'),
        'Search commands · ? shortcuts'
      ],
      [
        VIEW_AT_REST_GUIDANCE,
        'Click a body, face, or edge · Measure records what you pick'
      ],
      [TWEAK_AT_REST_GUIDANCE, 'Edit parameters'],
      [
        TWEAK_NO_PARAMETERS_GUIDANCE,
        'This model has no parameters · Build mode is where they are defined'
      ]
    ] as const) {
      expect(guidance.text).toBe(text);
      expect(guidance.chip).toBeNull();
    }
  });

  it('leaves the chip out where the pick already names the face', () => {
    const guidance = faceSelectedGuidance(true, 'N views it head-on');
    expect(guidance.text).toBe('N views it head-on');
    expect(guidance.chip).toBeNull();
  });

  it('holds a chip to a step: five words, 32 characters', () => {
    expect(isStepChip('Drag to place a view')).toBe(true);
    expect(isStepChip('Pick a plane or a flat face')).toBe(false);
    expect(isStepChip('')).toBe(false);
  });
});

/**
 * #2424: a saved version open for preview is read only, and the stage line
 * used to keep Build's edit steps over it — "Drag the arrow to set the fillet
 * on edge…" among them.
 */
describe('composeWorkspaceGuidance with a saved version open (#2424)', () => {
  const idle = restingGuidance('Search commands · ? shortcuts');
  const filletArmed: InteractionState = {
    mode: 'edges',
    op: 'fillet',
    edges: [{ bodyId: 'body-1' as never, kind: 'edge', topologyId: 'edge-0' }],
    phase: 'armed',
    lastValue: null,
    error: null
  };
  const filletLine = commandPromptText(filletArmed);
  const filletCommand: Guidance | null =
    filletLine === null
      ? null
      : { text: filletLine, chip: commandPromptChip(filletArmed) };
  const build = (
    overrides: Partial<WorkspaceGuidanceState> = {}
  ): WorkspaceGuidanceState => ({
    savePreviewOpen: false,
    geometryReady: true,
    drawingMode: false,
    drawingHasViews: false,
    drawingViewPicked: false,
    readingHints: false,
    viewModeHint: VIEW_AT_REST_GUIDANCE,
    panelModeHint: null,
    command: null,
    tool: null,
    selectedBodyCount: 0,
    booleanKeys: null,
    selectedTopologyKind: null,
    faceSelectedHint: faceSelectedGuidance(false, null),
    featureSelected: false,
    idleGuidance: idle,
    ...overrides
  });
  // Every Build step that names an edit.
  const editSteps: [string, Partial<WorkspaceGuidanceState>, Guidance][] = [
    [
      "a picked edge's fillet arrow",
      { command: filletCommand },
      filletCommand!
    ],
    ['an armed tool', { tool: 'box' }, TOOL_ARMED_GUIDANCE],
    ['Sketch before a plane', { tool: 'sketch' }, SKETCH_PICK_PLANE_GUIDANCE],
    [
      'an edge picked',
      { selectedTopologyKind: 'edge' },
      EDGE_SELECTED_GUIDANCE
    ],
    ['a feature picked', { featureSelected: true }, FEATURE_SELECTED_GUIDANCE],
    [
      'two bodies picked',
      { selectedBodyCount: 2, booleanKeys: 'U union' },
      bodiesPickedGuidance(2, 'U union')
    ],
    [
      'the model still preparing',
      { geometryReady: false },
      PREPARING_MODEL_GUIDANCE
    ]
  ];

  it('reads the fillet step in Build with no preview open', () => {
    expect(filletCommand?.text).toMatch(/^Drag the arrow to set the fillet/);
  });

  for (const [name, state, normal] of editSteps) {
    it(`shows the preview line, not ${name}, while the version is open`, () => {
      const previewing = composeWorkspaceGuidance(
        build({ ...state, savePreviewOpen: true })
      );
      expect(previewing).toEqual(SAVE_PREVIEW_GUIDANCE);
      expect(previewing.text).not.toBe(normal.text);
      // Closing the preview gives the step its line back.
      expect(composeWorkspaceGuidance(build(state))).toEqual(normal);
    });
  }

  it('says the version is read only and how to edit, with no chip', () => {
    expect(SAVE_PREVIEW_GUIDANCE.text).toBe(
      'Previewing a saved version · read only · close it to edit'
    );
    expect(SAVE_PREVIEW_GUIDANCE.chip).toBeNull();
    expect(
      composeWorkspaceGuidance(
        build({ savePreviewOpen: true, readingHints: true })
      )
    ).toEqual(SAVE_PREVIEW_GUIDANCE);
  });

  it('keeps each workspace its own line with no preview open', () => {
    expect(composeWorkspaceGuidance(build())).toEqual(idle);
    expect(
      composeWorkspaceGuidance(
        build({ readingHints: true, command: filletCommand })
      )
    ).toEqual(VIEW_AT_REST_GUIDANCE);
    expect(
      composeWorkspaceGuidance(
        build({ panelModeHint: TWEAK_AT_REST_GUIDANCE, command: filletCommand })
      )
    ).toEqual(TWEAK_AT_REST_GUIDANCE);
    expect(
      composeWorkspaceGuidance(
        build({
          drawingMode: true,
          drawingHasViews: true,
          drawingViewPicked: true,
          geometryReady: false
        })
      )
    ).toEqual(DRAW_PLACE_VIEW_GUIDANCE);
    // At rest on a drawn sheet no step is in hand, so no chip (decision 7);
    // the line stays for assistive tech, as View's does.
    expect(
      composeWorkspaceGuidance(
        build({ drawingMode: true, drawingHasViews: true })
      )
    ).toEqual({ text: DRAW_PLACE_VIEW_GUIDANCE.text, chip: null });
    expect(composeWorkspaceGuidance(build({ drawingMode: true }))).toEqual(
      idle
    );
    expect(
      composeWorkspaceGuidance(
        build({ selectedTopologyKind: 'face', command: null })
      )
    ).toEqual(faceSelectedGuidance(false, null));
  });
});
