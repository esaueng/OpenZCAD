/**
 * Reads "parameterize this part" and its many spellings, and answers the
 * plain ones from the dimension menu alone.
 *
 * Two readers share this file. The panel answers a request it fully
 * understands without asking a model: it proposes the parameters, or asks
 * which aspect of the part is meant. The Worker gives everything else that is
 * only about parameters to the model as a short task over the same menu.
 */
import {
  analysedTopology,
  isFeatureSuppressed,
  ownEntry,
  type BodyId,
  type EditAnalysisRequest,
  type ProjectDocument
} from '@openzcad/shared';
import { listFeaturesInOrder, listParameters } from '@openzcad/document-core';
import {
  createPartDimensionMenu,
  dimensionBindingSource,
  MAX_EXPANDED_OPERATIONS,
  ONLY_SELECTED_LABEL,
  type PartDimension,
  type PartDimensionMenu
} from './part-dimensions';
import type {
  AssistantHistoryTurn,
  AssistantQuestion,
  CadPatchProposal,
  CadSelectionContext
} from './index';

/** More parameters than this are not added without asking which are wanted. */
export const MAX_UNASKED_PARAMETERS = 8;

/** Largest imported body the app measures without being asked to. */
const BACKGROUND_ANALYSIS_FACES = 64;

type Target =
  | 'size'
  | 'length'
  | 'width'
  | 'height'
  | 'thickness'
  | 'holes'
  | 'diameter'
  | 'radius'
  | 'fillets'
  | 'chamfers'
  | 'edges'
  | 'pattern'
  | 'angle'
  | 'opening';

export interface ParameterizeRequest {
  /** What the words name. Empty means the part as a whole. */
  targets: Target[];
  /** The words name the whole part, so a picked face does not narrow it. */
  whole: boolean;
  /** Every part of the document is meant, not one of them. */
  allParts: boolean;
  /** The words point at picked faces. */
  faces: boolean;
  /** "The hole diameter": how wide the holes are, not how deep. */
  across: boolean;
  /**
   * Whether the words point at a selected feature: "the selected hole" needs
   * a selection, "these holes" may also be all there are.
   */
  points: 'yes' | 'maybe' | 'no';
  /** "Only the selected one": its equals are not meant. */
  alone: boolean;
  /**
   * Every word was understood. Otherwise something in it (a name to use, a
   * new size, "the left arm") needs a reader that knows language.
   */
  plain: boolean;
}

// People type this word under time pressure: paramiterize, paramterize,
// parametrise, perameterize. The stem and the ending are what stay put. A
// perimeter is the one ordinary modelling word that looks the same.
const STEM = String.raw`(?!perimet)p[ae]r[aeiou]?m`;
const VERB = String.raw`${STEM}[a-z]{0,7}i[sz](?:e|ing|ation)?\b`;
const NOUN = String.raw`${STEM}[a-z]{0,5}(?:er|ers|or|ors)\b|params?\b`;
const PLURAL = String.raw`(?:${STEM}[a-z]{0,5}(?:ers|ors)|params)\b`;
const ADJECTIVE = String.raw`${STEM}[a-z]{0,5}ric(?:ally)?\b`;
const DEFINITE = String.raw`(?:this|that|these|those|it|the|my|our|its|everything|all|both|each|every)\b`;

const ASKS: readonly RegExp[] = [
  new RegExp(String.raw`\b${VERB}`),
  new RegExp(
    String.raw`\b(?:want|need|get|have|like)\b[^.;!?]{0,60}\b${STEM}[a-z]{0,7}i[sz]ed\b`
  ),
  new RegExp(
    String.raw`\b(?:add|create|make|give|set up|extract|introduce|define|generate|expose|insert|put|need|want|find|suggest)\b[^.;!?]{0,60}\b${PLURAL}`
  ),
  new RegExp(
    String.raw`\b(?:add|create|make|give|introduce|define|need|want)\b[^.;!?]{0,40}\b(?:${NOUN})(?:\s+(?:called|named)\s+[\w-]+)?\s+(?:for|to|that|which|on|controlling|driving|of)\b`
  ),
  new RegExp(
    String.raw`\b(?:make|turn|convert|change)\s+${DEFINITE}[^.;!?]{0,60}\ba\s+(?:named\s+|driving\s+)?(?:${NOUN})\s*(?:$|[.,;!?]|(?:and|with|so|please|called|named)\b)`
  ),
  // "make this parametric", never "make a parametric box".
  new RegExp(
    String.raw`\b(?:make|get)\s+${DEFINITE}[^.;!?]{0,60}?\b${ADJECTIVE}\s*(?:$|[.,;!?]|(?:with|so|by|using|please|for|and)\b)`
  ),
  new RegExp(
    String.raw`\b(?:make|turn|convert|change)\s+${DEFINITE}[^.;!?]{0,60}\b(?:in)?to\b[^.;!?]{0,20}\b${ADJECTIVE}`
  )
];

const REFUSES = new RegExp(
  String.raw`\b(?:un|de|non|not|never|without|no|dont|don't|doesnt|doesn't|stop|avoid|undo)\b[^.;,!?]{0,24}\b${STEM}`
);
/** Asks about parameters rather than for them. */
const WONDERS =
  /^(?:how|why|what|whats|what's|which|when|where|who|is|are|does|do|did|has|have|explain|describe|tell)\b/;

// "Add a few parameters" makes parameters; "create a box with parameters" makes
// a box, so the words between may not turn to something else.
const GAP = String.raw`(?!(?:and|then|with|using|from|by|via|whose|that|which|driven)\b)[\w'-]+`;
const NAMED_SOON = String.raw`(?!(?:\s+${GAP}){0,8}?\s+(?:${NOUN}|${ADJECTIVE}|${VERB}))`;
const SOON = String.raw`(?!(?:\s+${GAP}){0,8}?\s+(?:${NOUN}))`;
const OPENS = String.raw`(?:^|[.;,!?:]\s*|\b(?:and|then|also|plus|after|afterwards|before|while|but|please|can you|could you|to|now|next|first)\s+)`;

const RESIZED = String.raw`(?:longer|shorter|wider|narrower|taller|higher|lower|thicker|thinner|deeper|shallower|bigger|larger|smaller)`;

/**
 * Other modelling work in the same breath. It takes the general task, which
 * has every operation; the short one can only bind dimensions.
 */
const OTHER_WORK: readonly RegExp[] = [
  new RegExp(
    String.raw`${OPENS}(?:build|design|model|draw|sketch|construct)(?:\s+(?:me|us))?\s+(?:a|an|some|two|three|four|\d)`
  ),
  new RegExp(
    String.raw`(?:${OPENS}(?:add|create|make|insert|put|generate|introduce|define)(?:\s+(?:me|us))?|\b(?:want|need|like|give me|get me))\s+(?:a|an|some|another|two|three|four|\d+)\b${SOON}`
  ),
  // "Add ribs", but not "add hole parameters".
  new RegExp(
    String.raw`${OPENS}(?:add|create|insert|put)\s+(?:(?:more|extra|new|mounting|screw)\s+)*(?:holes|ribs|fillets|chamfers|slots|pockets|bosses|walls|legs|feet|threads|tabs|gussets)\b${SOON}`
  ),
  // A new size for the part, or work done with the parameters it has.
  new RegExp(String.raw`\b${RESIZED}\b`),
  new RegExp(
    String.raw`\b(?:using|with|from|by|via)\s+(?:(?:the|my|our|its|these|those)\s+)?(?:existing|current|same|other)\s+(?:${NOUN})`
  ),
  new RegExp(
    String.raw`${OPENS}(?:drill|cut|extrude|revolve|shell|hollow|mirror|delete|remove|move|rotate|scale|split|join|merge|combine|export|copy|duplicate|replace|engrave|emboss|subtract|union|simplify|thicken)\b(?!\s+(?:depth|height|distance|size|width|angle)s?\b)${NAMED_SOON}`
  ),
  // Parameters the document already has; binding a dimension cannot touch them.
  new RegExp(
    String.raw`${OPENS}(?:rename|relabel|delete|remove|merge|combine)\s+(?:(?!and\b|then\b)[\w'-]+\s+){0,4}?(?:${NOUN})`
  ),
  // "fillet the edges" is work; "fillet radius" names a dimension.
  new RegExp(
    String.raw`${OPENS}(?:fillet|chamfer|round|bevel|pattern|offset)\s+(?:the|all|every|each|its|this|these|those|both|it|them)\b`
  )
];

const TARGET_WORDS: ReadonlyArray<readonly [Target, RegExp]> = [
  ['holes', /^(?:holes?|bores?|counterbores?|countersinks?)$/],
  ['diameter', /^diameters?$/],
  ['radius', /^(?:radius|radii|radiuses)$/],
  ['fillets', /^(?:fillets?|rounds|rounded|roundings?)$/],
  ['chamfers', /^(?:chamfers?|bevels?)$/],
  ['edges', /^(?:edges?|corners?)$/],
  ['pattern', /^(?:patterns?|spacings?|pitch)$/],
  ['angle', /^(?:angles?|drafts?)$/],
  ['opening', /^(?:openings?|gap)$/],
  ['length', /^lengths?$/],
  ['width', /^widths?$/],
  ['height', /^heights?$/],
  ['thickness', /^(?:thickness|thicknesses|walls?)$/],
  ['size', /^(?:overall|envelope|extents?)$/]
];

/** A word that only says more about the one before it. */
const COVERED: ReadonlyArray<readonly [Target, readonly Target[]]> = [
  ['diameter', ['holes']],
  ['radius', ['holes', 'fillets', 'chamfers', 'edges']],
  ['edges', ['fillets', 'chamfers']]
];

/** One feature word, which may describe the word after it: "hole diameter". */
const DESCRIBES =
  /^(?:hole|bore|counterbore|countersink|fillet|round|chamfer|bevel|edge|corner|wall|pattern|opening|gap)$/;
const OF_OR_ON = new Set(['of', 'on', 'at', 'in', 'around', 'near', 'by']);
const ARTICLES = new Set(
  'the a an all each every both its this that these those my our'.split(' ')
);

const targetOf = (word: string | undefined): Target | undefined =>
  word === undefined
    ? undefined
    : TARGET_WORDS.find(([, pattern]) => pattern.test(word))?.[0];

const covers = (by: Target, target: Target) =>
  COVERED.some(([covered, all]) => covered === target && all.includes(by));

/**
 * What "corner holes" or "chamfers on the holes" adds to the words alone.
 * Two features named together usually narrow each other, to a choice the
 * words do not settle; read apart they would name every hole and every
 * corner. `except` lists what the pair only mentions.
 */
function narrowed(words: string): { clear: boolean; except: Target[] } {
  const tokens = words.match(/[a-z']+|[^a-z'\s]+/g) ?? [];
  const except: Target[] = [];
  let clear = true;
  const relate = (about: Target, named: Target) => {
    if (about === named || covers(about, named) || covers(named, about)) return;
    // "Hole spacing" is a spacing; an opening is its own width.
    if (about === 'holes' && named === 'pattern') except.push('holes');
    else if (about === 'opening' && named === 'width') except.push('width');
    else clear = false;
  };
  for (const [index, word] of tokens.entries()) {
    const target = targetOf(word);
    if (!target) continue;
    const next = targetOf(tokens[index + 1]);
    if (next && DESCRIBES.test(word)) relate(target, next);
    if (!OF_OR_ON.has(tokens[index + 1] ?? '')) continue;
    let after = index + 2;
    while (ARTICLES.has(tokens[after] ?? '')) after += 1;
    const owner = targetOf(tokens[after]);
    if (owner) relate(owner, target);
  }
  return { clear, except };
}

/** "parameterize the size", not "make it parametric so I can change the size". */
const NAMES_THE_SIZE = new RegExp(
  String.raw`\b(?:${VERB}|(?:${NOUN})\s+for)\s+(?:(?:just|only)\s+)?the\s+(?:main\s+|basic\s+)?size\b`
);

const PART_NOUN = String.raw`(?:part|parts|body|bodies|model|design|object|piece|component|solid|step|stp|file|assembly)`;
const WHOLE_WORD = new RegExp(
  String.raw`^(?:${PART_NOUN}|everything|whole|entire|fully|completely)$`
);
/** Where the selected feature is: "the selected hole of this part". */
const ON_THE_PART = new RegExp(
  String.raw`\b(?:of|on|in|from)\s+(?:(?:the|this|that|my|our|its)\s+)?(?:(?:imported|selected|whole|entire|step)\s+)*${PART_NOUN}\b`,
  'g'
);
const POINTS =
  /\b(selected|picked|highlighted|this|that|these|those)\s+(?:(?:selected|picked|highlighted|single|two|three|four|equal|round|small|big|large)\s+)*([a-z]+)/g;

function pointsAtFeature(words: string): ParameterizeRequest['points'] {
  const found = [...words.replace(/\bso that\b/g, 'so').matchAll(POINTS)]
    .filter(
      ([, , noun]) =>
        targetOf(noun) !== undefined ||
        /^(?:ones?|faces?|surfaces?)$/.test(noun!)
    )
    .map(([phrase, word]) =>
      /^th[eo]se$/.test(word!) && !/selected|picked|highlighted/.test(phrase)
        ? 'maybe'
        : 'yes'
    );
  return found.includes('yes') ? 'yes' : (found[0] ?? 'no');
}

const FILLER = new Set(
  `a able add adjustable adjust all also an and any app appropriate are as at auto automatic automatically be
  best body both by can change changeable clean control convert could create define dimension dimensions do drive driving each easily
  editable edit every expose extract feature features few find for from fully generate geometry get give go good
  great hello help hey hi highlighted i id im i'm imported import in intelligently into introduce it its it's just key kindly
  let lets let's like main make maker me meaningful measurement measurements modify more my name named names
  native need needed new nice now of ok okay on only or our out picked please properly put quickly quick
  relevant resize resizable select selected selecting selection sensible sensibly set should size sizes smart smartly so
  some something suggest suitable that the their them then there these they thing this those to turn up us use
  useful using value values want we what whatever will with would you your i'd id'd`
    .split(/\s+/)
    .filter(Boolean)
);

function normalized(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\bset\s+up\b/g, 'set up')
    .replace(/\bauto[\s-]+(?=p[ae]r)/g, 'auto ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * What the parameters are for: "so I can make it longer later". It ends where
 * another instruction may start ("so I can resize it, then add a hole"),
 * unless the next word only goes on about the size ("longer and wider").
 */
const PURPOSE = new RegExp(
  String.raw`\b(?:so\s+(?:that\s+)?(?:i|we|you|they|people|customers?|users?|others|it\s+(?:can|could|is\s+eas(?:y|ier)))|for when\s+(?:i|we|you|they))\b(?:(?!(?:,|\b(?:and|then|also|plus|but|after|afterwards|before|while|next|please)\b)(?!\s*(?:(?:and|or)\s+)?${RESIZED}\b))[^.;!?])*`,
  'g'
);

/**
 * "The longer edge" and "each larger hole" tell which are meant; "make it
 * longer" and "make each larger" are work.
 */
const TELLS_WHICH = new RegExp(
  String.raw`\b(the(?=\s+${RESIZED}\b)|(?:its|each|every|two|three|four)(?=\s+${RESIZED}\s+(?:holes?|bores?|edges?|corners?|fillets?|chamfers?|walls?|sides?|faces?|steps?|slots?|arms?|ones?)\b))\s+${RESIZED}\b`,
  'g'
);

const asksOtherWork = (words: string): boolean => {
  const work = words.replace(PURPOSE, ' ').replace(TELLS_WHICH, '$1');
  return OTHER_WORK.some((pattern) => pattern.test(work));
};

/**
 * The request when `text` only asks for parameters on what already exists;
 * null for anything else, including a request that also asks for other work.
 */
export function readParameterizeRequest(
  text: string
): ParameterizeRequest | null {
  const words = normalized(text);
  if (
    !words ||
    words.length > 600 ||
    WONDERS.test(words) ||
    REFUSES.test(words) ||
    !ASKS.some((pattern) => pattern.test(words)) ||
    asksOtherWork(words)
  )
    return null;
  const targets = new Set<Target>();
  let whole = false;
  let allParts = false;
  let faces = false;
  let plain = true;
  const parameterWord = new RegExp(
    String.raw`^(?:${VERB}|${NOUN}|${ADJECTIVE}|${STEM}[a-z]{0,7}i[sz]ed)$`
  );
  const alone =
    /\b(?:only|just)\s+(?:the\s+)?(?:(?:selected|picked|highlighted)|(?:this|that)(?:\s+(?:one|single))?)\b/.test(
      words
    );
  // A number, a name in quotes or a formula is something to read, not skip.
  if (/[\d"“”`=_*+/]/.test(words)) plain = false;
  const points = pointsAtFeature(words);
  // "The selected hole of this part" is still that hole.
  const read = points === 'no' ? words : words.replace(ON_THE_PART, ' ');
  for (const word of read.split(/[^a-z']+/).filter(Boolean)) {
    if (parameterWord.test(word)) continue;
    if (WHOLE_WORD.test(word)) {
      whole = true;
      if (word === 'parts' || word === 'bodies' || word === 'assembly')
        allParts = true;
      continue;
    }
    if (/^(?:faces?|surfaces?)$/.test(word)) {
      faces = true;
      continue;
    }
    const target = targetOf(word);
    if (target) targets.add(target);
    // "One hole" is a choice to make; "only the selected one" is made.
    else if (!FILLER.has(word) && !(alone && word === 'one')) plain = false;
  }
  const across =
    targets.has('holes') && (targets.has('diameter') || targets.has('radius'));
  // "hole diameter" and "wall thickness" name one thing, not two.
  for (const [target, by] of COVERED)
    if (by.some((other) => targets.has(other))) targets.delete(target);
  const { clear, except } = narrowed(words);
  if (!clear) plain = false;
  for (const target of except) targets.delete(target);
  if (/\boverall (?:length|width|height|thickness)\b/.test(words))
    targets.delete('size');
  if (targets.size === 0 && NAMES_THE_SIZE.test(words)) targets.add('size');
  return {
    targets: [...targets],
    whole,
    allParts,
    faces,
    across,
    points,
    alone,
    plain
  };
}

/**
 * Whether a turn belongs to a parameterize request: it is one, or it answers
 * questions that followed one. The conversation is the Worker's only record
 * of what an answer such as "6 mm" was about.
 */
export function continuesParameterizeRequest(
  prompt: string,
  history: readonly AssistantHistoryTurn[] = []
): boolean {
  if (readParameterizeRequest(prompt)) return true;
  if (asksOtherWork(normalized(prompt))) return false;
  let index = history.length - 1;
  if (history[index]?.role !== 'assistant') return false;
  let questioned = false;
  for (; index >= 0; index -= 1) {
    const turn = history[index]!;
    if (turn.role === 'assistant') {
      // A finished step (a proposal, a statement) ends the exchange.
      if (!turn.text.includes('?')) return false;
      questioned = true;
      continue;
    }
    if (turn.answeredQuestionId !== undefined) continue;
    return questioned && readParameterizeRequest(turn.text) !== null;
  }
  return false;
}

export const PARAMETERIZE_PART_QUESTION = 'parameterize_part';
export const PARAMETERIZE_ASPECT_QUESTION = 'parameterize_aspect';
export const PARAMETERIZE_EXTENT_QUESTION = 'parameterize_extent';

const OWN_QUESTIONS: ReadonlySet<string> = new Set([
  PARAMETERIZE_PART_QUESTION,
  PARAMETERIZE_ASPECT_QUESTION,
  PARAMETERIZE_EXTENT_QUESTION
]);

/** Whether these answers are to questions the planner itself asked. */
export function answersParameterizeQuestion(
  answers: ReadonlyArray<{ questionId: string }>
): boolean {
  return (
    answers.length > 0 &&
    answers.every(({ questionId }) => OWN_QUESTIONS.has(questionId))
  );
}

const ANSWER_SEPARATOR = '; ';

/** The options a multiple-choice answer names, or null when it is typed. */
export function pickedOptions(
  question: Pick<AssistantQuestion, 'options'>,
  answer: string
): string[] | null {
  const parts = answer
    .split(ANSWER_SEPARATOR)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 0 &&
    parts.every((part) =>
      question.options.some((option) => option.value === part)
    )
    ? parts
    : null;
}

/** Adds or removes one option from a multiple-choice answer. */
export function toggledOption(
  question: Pick<AssistantQuestion, 'options'>,
  answer: string,
  value: string
): string {
  const picked = new Set(pickedOptions(question, answer) ?? []);
  if (!picked.delete(value)) picked.add(value);
  return question.options
    .map((option) => option.value)
    .filter((option) => picked.has(option))
    .join(ANSWER_SEPARATOR);
}

export type ParameterizePlan =
  /** Bind these; nothing changes size. */
  | { kind: 'propose'; proposal: CadPatchProposal }
  | { kind: 'ask'; preamble: string; questions: AssistantQuestion[] }
  | { kind: 'explain'; message: string }
  /** Too large or too fresh to have been measured yet. */
  | { kind: 'measure'; analysis: EditAnalysisRequest }
  /** Only a model can read what is asked for, on this selection. */
  | { kind: 'model'; selection: CadSelectionContext };

interface Group {
  value: string;
  rows: PartDimension[];
}

const EVERYTHING = 'Everything';
const ALL_PARTS = 'All parts';

const isOverall = (row: PartDimension) => row.label.includes('Overall ');

/** The recommended rows as the choices a person would name. */
function aspectGroups(rows: readonly PartDimension[]): Group[] {
  const sizes = rows.filter((row) => row.aspect === 'size');
  const overall = sizes.filter(isOverall);
  const rest = sizes.filter((row) => !isOverall(row));
  const about = (aspect: PartDimension['aspect']) =>
    rows.filter((row) => row.aspect === aspect);
  return [
    ...(overall.length > 0
      ? [
          { value: 'Overall size', rows: overall },
          { value: 'Walls and steps', rows: rest }
        ]
      : [{ value: 'Sizes', rows: rest }]),
    { value: 'Holes', rows: about('holes') },
    { value: 'Fillets and chamfers', rows: about('edges') },
    { value: 'Patterns', rows: about('pattern') },
    {
      value: 'Angles and positions',
      rows: [...about('angle'), ...about('position')]
    }
  ].filter((group) => group.rows.length > 0);
}

function measuredText(row: PartDimension): string {
  if (row.unit === 'count') return String(row.value);
  return row.unit === 'deg' ? `${row.value}°` : `${row.value} ${row.unit}`;
}

function listed(items: readonly string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

const parameterCount = (count: number) =>
  count === 1 ? '1 parameter' : `${count} parameters`;

/**
 * The names for a choice of rows. The menu numbers equal names over all its
 * rows; picking only the second hole should not leave a lone `..._2`.
 */
function chosenNames(
  menu: Pick<PartDimensionMenu, 'dimensions'>,
  rows: readonly PartDimension[]
): Map<PartDimension, string> {
  const taken = new Set(rows.map((row) => row.name));
  return new Map(
    rows.map((row) => {
      const base = row.name.replace(/_\d+$/, '');
      // A row still offering the bare name proves the document leaves it free.
      if (
        base === row.name ||
        taken.has(base) ||
        !menu.dimensions.some((other) => other.name === base)
      )
        return [row, row.name];
      taken.add(base);
      return [row, base];
    })
  );
}

/** As many of the rows, in menu order, as one undoable step can hold. */
function fittingRows(rows: readonly PartDimension[]): PartDimension[] {
  let operations = 0;
  return rows.filter((row) => {
    // One declaration, and one edit for each feature it drives.
    const cost = 1 + row.count;
    if (operations + cost > MAX_EXPANDED_OPERATIONS) return false;
    operations += cost;
    return true;
  });
}

/** The reviewed proposal that makes exactly these rows parameters. */
export function proposalForDimensions(
  menu: Pick<PartDimensionMenu, 'dimensions' | 'scope'>,
  rows: readonly PartDimension[],
  notes: readonly string[] = []
): CadPatchProposal {
  const wanted = rows.length;
  rows = fittingRows(rows);
  if (rows.length < wanted)
    notes = [
      ...notes,
      `${wanted - rows.length} more dimensions did not fit in one step. Apply this, then ask again for the rest.`
    ];
  const names = chosenNames(menu, rows);
  // The opening recipe rebuilds the body it is measured on.
  const preserves = rows.every((row) => row.aspect !== 'opening');
  return {
    proposalId: `parameterize-${rows.map((row) => row.key).join('.')}`.slice(
      0,
      96
    ),
    summary: `${parameterCount(rows.length)} will be added at the current size: ${listed(
      rows.map((row) => `${names.get(row)} (${measuredText(row)})`)
    )}.${preserves ? ' The shape stays as it is.' : ''}`,
    assumptions: [
      ...rows
        .filter((row) => row.count > 1)
        .map(
          (row) =>
            `${names.get(row)} drives ${row.count} features that are the same size now, so they change together.`
        ),
      ...notes
    ],
    operations: rows.map((row) => ({
      kind: 'bind_dimension' as const,
      dimension: row.id,
      name: names.get(row)!,
      value: null,
      source: dimensionBindingSource(menu, row)
    })),
    preserveGeometry: preserves
  };
}

function targetRows(
  rows: readonly PartDimension[],
  target: Target
): PartDimension[] {
  const labelled = (pattern: RegExp) => (row: PartDimension) =>
    pattern.test(row.label.toLowerCase());
  switch (target) {
    case 'holes':
      return rows.filter((row) => row.aspect === 'holes');
    case 'fillets':
      return rows.filter(
        (row) => row.aspect === 'edges' && labelled(/fillet|round|radius/)(row)
      );
    case 'chamfers':
      return rows.filter(
        (row) => row.aspect === 'edges' && labelled(/chamfer/)(row)
      );
    case 'edges':
    case 'pattern':
    case 'angle':
    case 'opening': {
      const aspect = target;
      return rows.filter((row) => row.aspect === aspect);
    }
    case 'diameter':
      return rows.filter(
        (row) => row.aspect !== 'pattern' && labelled(/diameter/)(row)
      );
    case 'radius':
      return rows.filter(labelled(/radius/));
    case 'size': {
      const sizes = rows.filter((row) => row.aspect === 'size');
      const overall = sizes.filter(isOverall);
      return overall.length > 0 ? overall : sizes;
    }
    default: {
      // The overall one when there is one; "wall thickness" has no overall.
      const exact = rows.filter(
        (row) => row.aspect === 'size' && row.name === target
      );
      return exact.length > 0
        ? exact
        : rows.filter(
            (row) =>
              row.aspect === 'size' &&
              (row.name.includes(target) || labelled(new RegExp(target))(row))
          );
    }
  }
}

const TARGET_NOUN: Record<Target, string> = {
  size: 'overall size',
  length: 'length',
  width: 'width',
  height: 'height',
  thickness: 'thickness',
  holes: 'hole size',
  diameter: 'diameter',
  radius: 'radius',
  fillets: 'fillet',
  chamfers: 'chamfer',
  edges: 'fillet or chamfer',
  pattern: 'pattern',
  angle: 'angle',
  opening: 'opening'
};

function liveBodies(document: ProjectDocument): BodyId[] {
  return document.bodyOrder.filter((bodyId) => {
    const body = ownEntry(document.derived.bodyRepresentations, bodyId);
    return body !== undefined && !body.consumed;
  });
}

function scopedBodies(
  document: ProjectDocument,
  selection: CadSelectionContext
): BodyId[] {
  const live = liveBodies(document);
  const picked = new Set<string>([
    ...selection.bodyIds,
    ...selection.topologies.map((topology) => topology.bodyId)
  ]);
  const chosen = live.filter((bodyId) => picked.has(bodyId));
  return chosen.length > 0 ? chosen : live;
}

/**
 * An imported body whose dimensions are not measured yet: it is still being
 * analysed, or it has more faces than are measured in the background.
 */
function unmeasuredImport(
  document: ProjectDocument,
  bodyIds: readonly BodyId[]
): BodyId | null {
  const imported = new Set(
    listFeaturesInOrder(document).flatMap((feature) =>
      feature.data.featureKind === 'imported-step' &&
      feature.bodyId &&
      !isFeatureSuppressed(feature)
        ? [feature.bodyId]
        : []
    )
  );
  return (
    bodyIds.find((bodyId) => {
      if (!imported.has(bodyId)) return false;
      if (document.derived.editAnalysis?.bodyId === bodyId) return false;
      const body = ownEntry(document.derived.bodyRepresentations, bodyId);
      return (
        analysedTopology(body) === undefined ||
        (body?.faceCount ?? 0) > BACKGROUND_ANALYSIS_FACES
      );
    }) ?? null
  );
}

/** Body names as the user sees them, told apart when two are the same. */
function partNames(
  document: ProjectDocument,
  bodyIds: readonly BodyId[]
): Array<{ bodyId: BodyId; name: string }> {
  const used = new Set<string>();
  return bodyIds.map((bodyId, index) => {
    const base =
      ownEntry(document.derived.bodyRepresentations, bodyId)?.name.trim() ||
      `Part ${index + 1}`;
    // The separator of a multiple choice may not appear inside one.
    let name = base.replaceAll(';', ',');
    for (let suffix = 2; used.has(name); suffix += 1)
      name = `${base.replaceAll(';', ',')} (${suffix})`;
    used.add(name);
    return { bodyId, name };
  });
}

const MAX_LISTED_PARTS = 5;

function askForPart(
  document: ProjectDocument,
  bodyIds: readonly BodyId[]
): ParameterizePlan {
  const parts = partNames(document, bodyIds).slice(0, MAX_LISTED_PARTS);
  return {
    kind: 'ask',
    preamble:
      bodyIds.length > parts.length
        ? `This document has ${bodyIds.length} parts. If yours is not listed, select it and ask again.`
        : '',
    questions: [
      {
        id: PARAMETERIZE_PART_QUESTION,
        prompt: 'Which part should get parameters?',
        options: [
          ...parts.map(({ name }) => ({ label: name, value: name })),
          { label: ALL_PARTS, value: ALL_PARTS }
        ],
        allowFreeText: false,
        unit: null
      }
    ]
  };
}

function askForAspects(
  groups: readonly Group[],
  preamble: string
): ParameterizePlan {
  return {
    kind: 'ask',
    preamble,
    questions: [
      {
        id: PARAMETERIZE_ASPECT_QUESTION,
        prompt: 'Which dimensions should become parameters?',
        options: [
          ...groups.map((group) => ({
            label: `${group.value} (${group.rows.length})`,
            value: group.value
          })),
          ...(groups.length > 1
            ? [{ label: EVERYTHING, value: EVERYTHING }]
            : [])
        ],
        multiple: true,
        allowFreeText: true,
        unit: null
      }
    ]
  };
}

function nothingToBind(
  document: ProjectDocument,
  menu: PartDimensionMenu
): ParameterizePlan {
  const names = listParameters(document).map((parameter) => parameter.name);
  if (names.length > 0)
    return {
      kind: 'explain',
      message: `Every dimension I can measure here is already driven by a parameter. The document has ${listed(
        names.slice(0, 12)
      )}${names.length > 12 ? ` and ${names.length - 12} more` : ''}.`
    };
  return {
    kind: 'explain',
    message:
      menu.skippedRelational > 0
        ? 'This part is drawn from sketch coordinates that no relation holds together, so changing one alone would break the shape. Add dimensions to the sketch, then ask again.'
        : 'I could not find a dimension on this part that can be changed exactly. That is usual for freeform surfaces and for meshes. If one face or hole matters, select it, choose Analyze selected geometry, and ask again.'
  };
}

/** What a row measures, without the feature's own name before it. */
const measureOf = (row: PartDimension): string =>
  row.label.slice(row.label.lastIndexOf(': ') + 1);

const NOTHING_SELECTED =
  'Nothing that fits is selected. Select the one you mean in the viewport, then ask again.';
const UNTRACED =
  'I cannot tie what is selected to one size that can become a parameter.';
/** Features with faces of their own, so a pick tells which one is meant. */
const HAS_OWN_FACE: ReadonlySet<Target> = new Set([
  'holes',
  'diameter',
  'radius',
  'fillets',
  'chamfers',
  'edges'
]);

/** A row for one picked member of a group of equal features. */
const standsAlone = (row: PartDimension): boolean =>
  row.label.startsWith(ONLY_SELECTED_LABEL);

/** Every dimension worth a parameter, without asking; null when there is none. */
export function createWholePartProposal(
  document: ProjectDocument,
  selection: CadSelectionContext
): CadPatchProposal | null {
  const menu = createPartDimensionMenu(document, selection);
  const rows = menu.dimensions.filter((row) => row.recommended);
  return rows.length > 0 ? proposalForDimensions(menu, rows) : null;
}

/**
 * Answers a parameterize request from the measured menu, or says that a
 * model has to read it.
 */
export function planParameterize(
  document: ProjectDocument,
  selection: CadSelectionContext,
  request: ParameterizeRequest,
  answers: ReadonlyArray<{ questionId: string; value: string }> = []
): ParameterizePlan {
  const answer = (questionId: string) =>
    answers.find((item) => item.questionId === questionId)?.value;
  if (!request.plain && answers.length === 0)
    return { kind: 'model', selection };

  const live = liveBodies(document);
  let bodies = scopedBodies(document, selection);
  let scoped = selection;
  const part = answer(PARAMETERIZE_PART_QUESTION);
  if (part !== undefined && part !== ALL_PARTS) {
    const named = partNames(document, live).find(({ name }) => name === part);
    if (!named) return { kind: 'model', selection };
    bodies = [named.bodyId];
    scoped = { ...selection, bodyIds: bodies, topologies: [] };
  } else if (part === ALL_PARTS) {
    bodies = live;
    scoped = { ...selection, bodyIds: [], topologies: [] };
  }

  const byModel: ParameterizePlan = { kind: 'model', selection: scoped };
  const unmeasured = unmeasuredImport(document, bodies);
  const menu = createPartDimensionMenu(document, scoped);
  if (
    part === undefined &&
    answers.length === 0 &&
    bodies.length > 1 &&
    bodies.length === live.length &&
    !request.allParts
  )
    return askForPart(document, live);
  if (unmeasured && bodies.length === 1) {
    const faces = request.whole
      ? []
      : scoped.topologies.flatMap((item) =>
          item.kind === 'face' && typeof item.hash === 'number'
            ? [item.hash]
            : []
        );
    return {
      kind: 'measure',
      analysis: {
        bodyId: unmeasured,
        faceHashes: faces.length <= 2 ? faces : []
      }
    };
  }
  if (live.length === 0 && menu.dimensions.length === 0)
    return {
      kind: 'explain',
      message:
        'There is no part here to parameterize yet. Model or import one, then ask again.'
    };

  const notes = unmeasured
    ? [
        `${ownEntry(document.derived.bodyRepresentations, unmeasured)?.name ?? 'One part'} is too large to measure along with the others. Select it and ask again for its dimensions.`
      ]
    : [];
  const propose = (rows: readonly PartDimension[]): ParameterizePlan => ({
    kind: 'propose',
    proposal: proposalForDimensions(menu, rows, notes)
  });
  const recommended = menu.dimensions.filter((row) => row.recommended);
  /**
   * The rows that drive the picked features and nothing else; null when one
   * of them cannot change by itself, which no choice of rows may hide.
   */
  const separateRows = (
    rows: readonly PartDimension[]
  ): PartDimension[] | null => {
    if (menu.alone.some((ids) => ids.length === 0)) return null;
    const ids = new Set(menu.alone.flat());
    const own = rows.filter((row) => ids.has(row.id));
    return own.length > 0 ? own : null;
  };
  /** What is selected has no row, so the user chooses instead of the app. */
  const offerInstead = (): ParameterizePlan => {
    const groups = aspectGroups(recommended);
    return groups.length > 0
      ? askForAspects(groups, `${UNTRACED} These are what I can offer.`)
      : {
          kind: 'explain',
          message: `${UNTRACED} A formula may already drive it.`
        };
  };
  /** "Only the selected one": exactly that feature, or say why not. */
  const proposeAlone = (rows: readonly PartDimension[]): ParameterizePlan => {
    const own = separateRows(rows);
    if (own) return propose(own);
    if (rows.length > 0)
      return {
        kind: 'explain',
        message:
          'I cannot make only what is selected a parameter: part of it has no size of its own, or shares its size with others that would change too. Select one at a time, or ask again without "only".'
      };
    return scoped.topologies.length > 0
      ? offerInstead()
      : { kind: 'explain', message: NOTHING_SELECTED };
  };
  /** Proposes the rows, after asking whether one picked feature means all. */
  const proposeExtent = (rows: readonly PartDimension[]): ParameterizePlan => {
    const together = rows.filter((row) => !standsAlone(row));
    // Nothing to ask when the picked ones cannot change by themselves.
    if (together.length === rows.length || !separateRows(rows))
      return propose(together);
    const equal = Math.max(...together.map((row) => row.count), 0);
    const all = `All ${equal} equal ones`;
    const extent = answer(PARAMETERIZE_EXTENT_QUESTION);
    if (extent === undefined)
      return {
        kind: 'ask',
        preamble: '',
        questions: [
          {
            id: PARAMETERIZE_EXTENT_QUESTION,
            prompt: `There are ${equal} equal ones on this part. What should the parameter drive?`,
            options: [
              { label: all, value: all },
              { label: ONLY_SELECTED_LABEL, value: ONLY_SELECTED_LABEL }
            ],
            allowFreeText: false,
            unit: null
          }
        ]
      };
    return extent === ONLY_SELECTED_LABEL
      ? proposeAlone(rows)
      : propose(together);
  };
  const opening = menu.dimensions.find((row) => row.aspect === 'opening');

  const aspects = answer(PARAMETERIZE_ASPECT_QUESTION);
  if (aspects !== undefined) {
    const groups = aspectGroups(recommended);
    const picked = aspects.split(ANSWER_SEPARATOR).map((item) => item.trim());
    if (picked.includes(EVERYTHING))
      return recommended.length > 0
        ? propose(recommended)
        : nothingToBind(document, menu);
    const chosen = picked.map((value) =>
      groups.find((group) => group.value === value)
    );
    // Typed words, or a group the part no longer has.
    if (chosen.some((group) => group === undefined)) return byModel;
    const keys = new Set(
      chosen.flatMap((group) => group!.rows.map((row) => row.key))
    );
    return propose(recommended.filter((row) => keys.has(row.key)));
  }

  if (request.targets.length > 0) {
    if (request.targets.includes('opening')) {
      // It rebuilds the body the others are measured on, so it goes alone.
      return opening && request.targets.length === 1
        ? propose([opening])
        : byModel;
    }
    const picked = request.whole
      ? []
      : menu.dimensions.filter((row) => row.selected);
    const pool =
      picked.length > 0
        ? picked
        : menu.dimensions.filter((row) => !standsAlone(row));
    const pointed =
      request.points !== 'no' &&
      !request.whole &&
      request.targets.some((target) => HAS_OWN_FACE.has(target));
    if (pointed && menu.unmeasured > 0) {
      if (picked.length === 0) return offerInstead();
      notes.push(
        'Part of the selection has no size that can become a parameter, or a formula already drives it, so it is left out.'
      );
    }
    const missing: Target[] = [];
    const chosen = new Set<PartDimension>();
    for (const target of request.targets) {
      const named = targetRows(pool, target);
      const rows =
        target === 'holes' && request.across
          ? named.filter((row) => /diameter|radius/i.test(measureOf(row)))
          : named;
      const best = request.alone
        ? rows
        : rows.filter((row) => row.recommended || standsAlone(row));
      if (rows.length === 0) missing.push(target);
      (best.length > 0 ? best : rows).forEach((row) => chosen.add(row));
    }
    if (missing.length > 0) {
      const groups = aspectGroups(recommended);
      const absent = `I found no ${listed(
        missing.map((target) => TARGET_NOUN[target])
      )} on this part that can be changed exactly.`;
      return groups.length > 0
        ? askForAspects(groups, `${absent} These are what I can offer.`)
        : { kind: 'explain', message: absent };
    }
    const rows = menu.dimensions.filter((row) => chosen.has(row));
    if (picked.length > 0) {
      if (request.alone) return proposeAlone(rows);
    } else if (
      !request.whole &&
      // Without a fitting pick, "this hole" is clear when there is one.
      rows.reduce((total, row) => total + row.count, 0) > 1 &&
      (request.alone ||
        (pointed && (request.points === 'yes' || scoped.topologies.length > 0)))
    )
      return proposeAlone([]);
    return rows.length <= MAX_UNASKED_PARAMETERS * 2
      ? proposeExtent(rows)
      : byModel;
  }

  const selectedRows = request.whole
    ? []
    : menu.dimensions.filter((row) => row.selected && row.aspect !== 'opening');
  // A selected part is itself the one that is meant.
  if (
    request.alone &&
    !request.whole &&
    (scoped.topologies.length > 0 || scoped.bodyIds.length === 0)
  )
    return proposeAlone(selectedRows);
  if (selectedRows.length > 0) {
    return proposeExtent(selectedRows);
  }
  // A picked face without a size of its own.
  if (request.faces) return byModel;

  if (recommended.length === 0) {
    return opening ? propose([opening]) : nothingToBind(document, menu);
  }
  if (recommended.length > MAX_UNASKED_PARAMETERS) {
    const groups = aspectGroups(recommended);
    return askForAspects(
      groups,
      `I measured ${recommended.length}${menu.complete ? '' : '+'} dimensions that can become parameters.`
    );
  }
  return propose(recommended);
}
