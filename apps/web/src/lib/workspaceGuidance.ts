/**
 * What the regular workspace's stage says about the step in hand (U13 owner
 * decision 7): the full sentence, which the status summary keeps for
 * assistive technology and the chip's ⓘ shows, and the step chip's few
 * words. A null chip shows nothing: the workspace at rest, or a line whose
 * words are already on screen.
 */
export interface Guidance {
  /** The whole line, as the guidance lane used to read it. */
  text: string;
  /** The step chip: about five words, or null for none. */
  chip: string | null;
}

/** The most a chip says: a step, not a sentence. */
export const STEP_CHIP_MAX_WORDS = 5;
export const STEP_CHIP_MAX_CHARS = 32;

/** The idle bar's resting line: kept in the field, never a chip. */
export function restingGuidance(idleHint: string): Guidance {
  return { text: idleHint, chip: null };
}

export const PREPARING_MODEL_GUIDANCE: Guidance = {
  text: 'Preparing model · viewing is available; editing waits until it is ready',
  chip: 'Preparing model…'
};

export const DRAW_PLACE_VIEW_GUIDANCE: Guidance = {
  text: 'Drag a view to place it · arrow keys nudge it · Update redraws a stale sheet',
  chip: 'Drag to place a view'
};

export const SKETCH_PICK_PLANE_GUIDANCE: Guidance = {
  text: 'Pick a plane or a flat face to sketch on · Esc cancels',
  chip: 'Pick a plane'
};

export const TOOL_ARMED_GUIDANCE: Guidance = {
  text: 'Enter creates · Esc cancels',
  chip: 'Enter creates'
};

/** Neither tool has a shortcut, so the rail is the only route: the line
 *  names it the way the rail names itself. */
export const EDGE_SELECTED_GUIDANCE: Guidance = {
  text: 'Edge selected — Fillet or Chamfer in Feature tools',
  chip: 'Fillet or Chamfer it'
};

export const FEATURE_SELECTED_GUIDANCE: Guidance = {
  text: 'Edit in the panel · Del deletes · Esc closes',
  chip: 'Edit in the panel'
};

/** View at rest with a model: the stage rests, the line stays for AT. */
export const VIEW_AT_REST_GUIDANCE: Guidance = {
  text: 'Click a body, face, or edge · Measure records what you pick',
  chip: null
};

/** Tweak at rest: its panel is the step. */
export const TWEAK_AT_REST_GUIDANCE: Guidance = {
  text: 'Edit parameters',
  chip: null
};

export const TWEAK_NO_PARAMETERS_GUIDANCE: Guidance = {
  text: 'This model has no parameters · Build mode is where they are defined',
  chip: null
};

/** Two or more bodies picked: the boolean keys, when they are bound. */
export function bodiesPickedGuidance(
  count: number,
  keys: string | null
): Guidance {
  return {
    text: `${count} bodies picked${keys ? ` — ${keys}` : ''}`,
    chip: `${count} bodies picked`
  };
}

/**
 * A face picked. The readout at the head of the line already names the
 * face when the pick shows there, and then the chip has nothing to add.
 */
export function faceSelectedGuidance(
  pickShown: boolean,
  viewKey: string | null
): Guidance {
  return {
    text: [pickShown ? null : 'Face selected', viewKey]
      .filter(Boolean)
      .join(' — '),
    chip: pickShown ? null : 'Face selected'
  };
}

/** Measure's steps: start, the second target, keep the reading. */
export function measureGuidance(
  session: { first: { label: string } | null; second: unknown },
  exitKey: string
): Guidance {
  if (session.second) {
    return {
      text: 'Enter keeps the reading · click to start over · Esc clears',
      chip: 'Enter keeps the reading'
    };
  }
  if (session.first) {
    return {
      text: `${session.first.label} selected · pick the second target · Enter keeps · Esc clears`,
      chip: 'Pick the second target'
    };
  }
  return {
    text: `Measure · pick geometry · Shift+Click totals edges · ${exitKey} exits`,
    chip: 'Pick geometry to measure'
  };
}

/** Whether a chip says a step and no more (the unit tests hold each). */
export function isStepChip(chip: string): boolean {
  return (
    chip.trim() !== '' &&
    chip.length <= STEP_CHIP_MAX_CHARS &&
    chip.trim().split(/\s+/).length <= STEP_CHIP_MAX_WORDS
  );
}
