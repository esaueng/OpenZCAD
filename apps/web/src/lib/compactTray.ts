import { RAIL_TOOLS, type CommandContext } from './commandContext';
import { suggestedTools } from './toolRail';
import { tapWording } from './touchWording';
import {
  TOOL_GROUPS,
  TOOL_META,
  toolDisabledReason,
  type ToolAvailability,
  type ToolId
} from './tools';

/**
 * The compact workspace's Build tray (U12 slice 4; plan in
 * `docs/plans/compact-mobile-workspace-plan-2026-11-26.md`): what its row
 * shows at rest, what a running tool's step chip says, and the All tools
 * sheet's sections. Pure, so the rules are testable without a DOM.
 */

/** How many suggested tools the tray shows at rest, beside All tools. */
export const TRAY_TOOL_LIMIT = 4;

/**
 * The one word a tool carries under its icon in the All tools grid and
 * Build's tray. Most tools already have one (`short`, else a one-word
 * label); the rest get a word of their own here, so the regular tiles keep
 * theirs. The word is always part of the tool's name, its accessible name
 * (WCAG 2.5.3 Label in Name): a speech-input user says what they see.
 */
const ONE_WORD: Partial<Record<ToolId, string>> = {
  'datum-csys': 'Coord',
  'gear-teeth': 'Teeth',
  // `short` is "Points", which "Point pattern" does not contain; "Point"
  // is the datum Point's word already.
  'point-pattern': 'Pattern'
};

export function compactToolLabel(tool: ToolId): string {
  const meta = TOOL_META[tool];
  return ONE_WORD[tool] ?? meta.short ?? meta.label;
}

/**
 * The same under a tile of the All tools grid, which has two lines: one word
 * alone names nothing in "Part".
 */
export function toolTileLabel(tool: ToolId): string {
  return tool === 'standard-part'
    ? TOOL_META[tool].label
    : compactToolLabel(tool);
}

/**
 * The tools the tray suggests at rest: what the pick (or, with nothing
 * picked, the document) is ready for, as the verb rail suggests them; topped
 * up from the rail's fixed verbs that can run, so the row is never empty
 * while there is something to start. Each keeps its place from one visit to
 * the next, where a thumb finds it: only the last slot follows the hand, with
 * the tool used last that is not in the row already.
 */
export function trayTools(
  context: CommandContext,
  availability: ToolAvailability,
  recent: readonly ToolId[] = [],
  limit: number = TRAY_TOOL_LIMIT
): ToolId[] {
  const tools = suggestedTools(context, availability, [], [], limit);
  for (const tool of RAIL_TOOLS) {
    if (tools.length >= limit) break;
    if (tools.includes(tool)) continue;
    if (toolDisabledReason(tool, availability) !== null) continue;
    if (context.applies !== null && !context.applies.has(tool)) continue;
    tools.push(tool);
  }
  if (tools.length < limit) return tools;
  const kept = tools.slice(0, limit - 1);
  const [last = tools[limit - 1]!] = suggestedTools(
    context,
    availability,
    kept,
    recent,
    1
  );
  return [...kept, last];
}

export interface AllToolsSection {
  id: string;
  label: string;
  tools: readonly ToolId[];
}

/**
 * The All tools sheet's sections: the pinned or recent row first, then the
 * five groups in palette order with the rest. A tool stands once: Sketch, Box
 * and Cylinder pinned, and again in Create one row below, read as six tools.
 * A search keeps the tools whose name, short name, group or hint matches, all
 * in their groups, and drops the leading row and every group left empty.
 */
export function allToolsSections(
  query: string,
  lead: { label: string; tools: readonly ToolId[] } | null
): AllToolsSection[] {
  const needle = query.trim().toLowerCase();
  const led = new Set(needle ? [] : lead?.tools);
  const groups = TOOL_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    tools: group.tools.filter((tool) => {
      if (!needle) return !led.has(tool);
      const meta = TOOL_META[tool];
      return [
        meta.label,
        meta.short ?? '',
        compactToolLabel(tool),
        group.label,
        meta.hint
      ].some((text) => text.toLowerCase().includes(needle));
    })
  })).filter((group) => group.tools.length > 0);
  if (needle || !lead || lead.tools.length === 0) return groups;
  return [{ id: 'lead', label: lead.label, tools: lead.tools }, ...groups];
}

/**
 * The leading row of the All tools sheet: the recently launched tools, or
 * the pinned ones while nothing has been launched on this device.
 */
export function allToolsLead(
  recent: readonly ToolId[],
  pinned: readonly ToolId[]
): { label: string; tools: readonly ToolId[] } | null {
  if (recent.length > 0) return { label: 'Recent', tools: recent };
  if (pinned.length > 0) return { label: 'Pinned', tools: pinned };
  return null;
}

/**
 * The longest step chip, in characters: one short line in the tray, beside
 * Options, Cancel and Done.
 */
const STEP_MAX_CHARS = 15;
const STEP_MAX_WORDS = 3;

const LEADING_VERBS = new Set([
  'pick',
  'click',
  'tap',
  'drag',
  'choose',
  'select',
  'draw',
  'type',
  'place',
  'set',
  'move',
  'open',
  'add',
  'turn'
]);

/** Where a hint's step ends: its next clause, or where and what for. */
const CLAUSE_BREAK =
  /\s*(?:[·:,;—(]|\s(?:to|or|and|then|first|either|instead|on|in|of|for|at|from|with|across|besides|short|off)\b)/i;

/**
 * A running tool's state in one or two words, or null while its own step
 * is the thing to say: what the command bar's state pill says, shortened.
 */
export function trayState(state: {
  locked?: boolean;
  queued?: boolean;
  refused?: boolean;
  building?: boolean;
}): string | null {
  if (state.locked || state.queued) return 'Applying';
  if (state.refused) return 'Not built';
  if (state.building) return 'Checking';
  return null;
}

/**
 * A running tool's current step as a short chip ("Pick a profile", "Tap
 * faces", "Drag radius") from the hint the command bar shows in full: its
 * verb and what it acts on, up to its next clause. The chip is the only
 * guidance a phone draws, so it keeps the verb ("Arrows" said nothing to
 * do) and gives up the words between where the line is too long. A count
 * that leads ("2 edges · drag the radius") is the pick's own chip's to say.
 * The full hint stays the bar's status for assistive technology.
 */
export function trayStep(hint: string, said?: string): string {
  // "Auto: Cut · Plate" beside "Auto": what it came to is the news.
  const lead = said && `${said.trim()}: `;
  if (lead && hint.startsWith(lead)) return trayStep(hint.slice(lead.length));
  const segments = tapWording(hint).split(' · ');
  // A hint led by what the row already says (Extrude's "Auto · Drag the
  // arrows…" beside its Options button, "Auto") gives its step from after
  // that lead: the row read "Auto · Auto" (the iPhone review).
  while (
    segments.length > 1 &&
    (/^\d+ /.test(segments[0]!) ||
      (said !== undefined &&
        trayStep(segments[0]!).toLowerCase() === said.trim().toLowerCase()))
  ) {
    segments.shift();
  }
  const text = segments.join(' · ').replace(/\s+/g, ' ').trim();
  if (text === '') return 'Pick';
  // "Tap where the hinge goes" is a thing to place.
  const place = /^\w+ where the (\w+) goes\b/i.exec(text);
  if (place) return shortStep('Place', [place[1]!], said);
  const [first = '', ...rest] = text.split(' ');
  const verb = LEADING_VERBS.has(first.toLowerCase()) ? capitalise(first) : '';
  const after = verb ? rest.join(' ') : text;
  // What the verb is for, where that is all it has: "Tap to move it".
  const purpose = /^to (\w+)/.exec(after);
  if (verb && purpose) return `${verb} to ${purpose[1]!}`;
  const phrase = ` ${after.replace(/^X, Y, Z\b/, 'XYZ')}`
    .split(CLAUSE_BREAK)[0]!
    .trim();
  return shortStep(verb, phrase.split(' ').filter(Boolean), said);
}

/**
 * `verb` and what it acts on, in the longest wording the chip holds. Beside
 * another worded button (`said`) its article goes too: a phone's tray keeps
 * to four words, Done among them.
 */
function shortStep(verb: string, words: string[], said?: string): string {
  if (words.length === 0) return verb || 'Adjust';
  const named = words.filter((word) => word.toLowerCase() !== 'the');
  const bare = named.filter((word) => !/^an?$/i.test(word));
  const line = (parts: string[]) =>
    capitalise([verb, ...parts].filter(Boolean).join(' '));
  const fits = [...(said ? [] : [named]), bare, bare.slice(-1)]
    .map(line)
    .find(
      (wording) =>
        wording.length <= STEP_MAX_CHARS &&
        wording.split(' ').length <= STEP_MAX_WORDS
    );
  return fits ?? (verb || `${line(bare).slice(0, STEP_MAX_CHARS - 1)}…`);
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The spline being placed, as the compact status line says it (U12): how
 * many points are down and what a finger does next, or why a finish was
 * refused. A finger has no Enter: Finish in the tray (or the last point again)
 * finishes the spline once it can, and a tap on the first point closes it.
 */
export function compactSplineStatus(progress: {
  points: number;
  canFinish: boolean;
  refusal?: string;
}): string {
  if (progress.refusal) return `${progress.refusal}.`;
  const count = `${progress.points} ${progress.points === 1 ? 'point' : 'points'}`;
  return progress.canFinish
    ? `Spline · ${count} · Finish, or tap the first point to close`
    : `Spline · ${count} · tap the next point`;
}
