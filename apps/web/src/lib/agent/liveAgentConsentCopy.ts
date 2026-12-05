/**
 * What a live local agent receives from an encrypted project, as its
 * consent lists it (L21 slice B5, owner decision D3). Plain data, no
 * crypto. The tools are pinned to the copy version: a tool added to the
 * live agent API fails `liveAgentConsentCopy.test.ts` until this list says
 * what it returns and `LIVE_AGENT_CONSENT_COPY_VERSION` is bumped, which
 * asks every user again.
 */
import { LIVE_AGENT_CONSENT_COPY_VERSION } from '@openzcad/shared';

export { LIVE_AGENT_CONSENT_COPY_VERSION };

/**
 * Each copy version's tools. Never edit a published entry: add the next
 * version and bump `LIVE_AGENT_CONSENT_COPY_VERSION` in `@openzcad/shared`.
 */
export const LIVE_AGENT_CONSENT_TOOLS_BY_COPY_VERSION: Readonly<
  Record<number, readonly string[]>
> = {
  1: [
    'apply_history_text',
    'apply_patch',
    'get_digest',
    'get_document',
    'get_history_text',
    'get_patch_schema',
    'get_selection',
    'get_view_image',
    'list_projects',
    'preflight_history_text',
    'preflight_patch',
    'undo_agent_change'
  ]
};

export interface LiveAgentConsentItem {
  /** The tools whose results carry it. */
  readonly tools: readonly string[];
  readonly label: string;
  readonly detail: string;
}

/** Everything the agent's tools return, in the words the dialog shows. */
export const LIVE_AGENT_CONSENT_ITEMS: readonly LiveAgentConsentItem[] = [
  {
    tools: ['list_projects', 'get_document', 'get_history_text'],
    label: 'The whole project',
    detail:
      'Its id, name and units, and the full document: every parameter, feature and sketch with any text in them, the drawing sheets with their notes, and the history as text.'
  },
  {
    tools: ['get_digest'],
    label: 'A summary of the model',
    detail:
      'Each body’s name, volume, bounding box, faces and edges with their measurements, the dimensions the app found editable, and model warnings.'
  },
  {
    tools: ['get_selection'],
    label: 'Your selection',
    detail: 'The features, bodies, faces and edges you have selected.'
  },
  {
    tools: ['get_view_image'],
    label: 'A picture of the view',
    detail:
      'An image of the viewport as it looks when the agent asks, up to 1024 pixels on its longer side.'
  },
  {
    tools: [
      'preflight_patch',
      'preflight_history_text',
      'apply_patch',
      'apply_history_text',
      'undo_agent_change'
    ],
    label: 'Results of its changes',
    detail:
      'What each checked, applied or undone change did to the model, with any errors and the bodies it changed.'
  },
  {
    tools: ['get_patch_schema'],
    label: 'Request details',
    detail: 'The list of edits this app can apply. Nothing from the project.'
  }
];

/** Where the plaintext goes, and what happens to it there. */
export const LIVE_AGENT_CONSENT_TRANSIT =
  'Tool results travel end-to-end encrypted through OpenZCAD’s relay, which can’t read them, to the agent program on your computer. That program decrypts them and passes them to the AI model it uses, under that model provider’s terms, not OpenZCAD’s.';
export const LIVE_AGENT_CONSENT_FINALITY =
  'What the agent’s model has received cannot be recalled. Disconnecting only stops later tool calls.';
