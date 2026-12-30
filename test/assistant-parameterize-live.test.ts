/**
 * Asks real models to parameterize a part, in wording the app passes on
 * because it cannot read it itself. Skipped unless asked for: it needs a
 * provider and costs a little.
 *
 *   PARAMETERIZE_EVAL=1 OPENROUTER_API_KEY=… npx vitest run test/assistant-parameterize-live.test.ts
 *
 * `PARAMETERIZE_EVAL_MODELS` lists other models, separated by commas.
 * `PARAMETERIZE_EVAL_COMMAND` runs a command per request instead of calling
 * OpenRouter: it gets the prompt on stdin and the model as `$MODEL`, and
 * prints the reply. Each reply goes through the Worker's checks, the tab's
 * parser and the exact geometry preflight, so a pass is a working proposal.
 */
import { spawn } from 'node:child_process';
import {
  CAD_PATCH_OPERATION_KINDS,
  createCadDocumentDigest,
  parseAssistantReply,
  parseCadPatchProposal,
  readParameterizeRequest,
  type AssistantReply
} from '@openzcad/ai-contracts';
import { listParameters } from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import type { ProjectDocument } from '@openzcad/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { preflightCadPatch } from '../apps/web/src/lib/aiPatchPreflight';
import { streamAssistantProposal } from '../apps/web/worker/assistant';
import { loadRemusTranslators } from '../packages/kernel-adapter/src/remus-runtime';
import { importedPlate, importedStep } from './support/parametric-parts';

const COMMAND = process.env.PARAMETERIZE_EVAL_COMMAND;
const MODELS = (
  process.env.PARAMETERIZE_EVAL_MODELS ??
  'z-ai/glm-5.3-flash,openai/gpt-6-luna,anthropic/claude-haiku-5.5'
)
  .split(',')
  .map((model) => model.trim())
  .filter(Boolean);
const AT_ONCE = 8;
const REPLY_LIMIT_MS = 30_000;

/** What the user must end up with: parameter values, or no proposal. */
interface Case {
  part: 'plate' | 'bracket';
  prompt: string;
  /** The values of the new parameters, in any order. */
  values?: number[];
  name?: string;
  /** The part has no such feature, or the wording fits several. */
  asks?: true;
}

// The plate is 120 × 80 × 8 with four 5.5 mm corner holes and a 20 mm hole in
// the middle. The bracket is 100 × 60 × 40, cut down to 15 for its right 60.
const CASES: readonly Case[] = [
  { part: 'plate', prompt: 'paramiterize the corner holes', values: [5.5] },
  {
    part: 'plate',
    prompt: 'parameterize the big hole in the middle and call it bore',
    values: [20],
    name: 'bore'
  },
  {
    part: 'plate',
    prompt: 'make the corner holes a parameter and set them to 6 mm',
    values: [6]
  },
  {
    part: 'plate',
    prompt: 'parameterize the footprint, leave the thickness alone',
    values: [120, 80]
  },
  {
    part: 'plate',
    prompt: 'add parameters for whatever a customer would want to customise',
    values: [120, 80, 8, 5.5, 20]
  },
  {
    part: 'plate',
    prompt: 'parameterise the small holes and the long side, call them d and l',
    values: [5.5, 120]
  },
  {
    part: 'plate',
    prompt: 'add a parameter called w for the short side',
    values: [80],
    name: 'w'
  },
  {
    part: 'plate',
    prompt: 'I want to parameterize how thick the plate is',
    values: [8]
  },
  {
    part: 'plate',
    prompt: 'make the hole in the centre a parameter and 25 mm wide',
    values: [25]
  },
  { part: 'plate', prompt: 'parameterize the slot', asks: true },
  { part: 'plate', prompt: 'parameterize the boss on top', asks: true },
  { part: 'plate', prompt: 'parameterize the left arm', asks: true },
  {
    part: 'bracket',
    prompt: 'parameterize how tall the low shelf is',
    values: [15]
  },
  {
    part: 'bracket',
    prompt: 'parameterize how far the step is from the left',
    values: [40]
  },
  {
    part: 'bracket',
    prompt: 'parameterize the total height, name it total_h',
    values: [40],
    name: 'total_h'
  }
];

function commandReply(model: string, prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(COMMAND!, {
      shell: true,
      env: { ...process.env, MODEL: model }
    });
    let output = '';
    let errors = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (errors += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve(output) : reject(new Error(errors.slice(-500)))
    );
    child.stdin.end(prompt);
  });
}

/** Answers the Worker's own provider request from the command. */
const commandFetch = (model: string): typeof fetch =>
  async function answer(_url, init) {
    const { messages } = JSON.parse(init!.body as string) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const prompt = messages
      .map(({ content }) =>
        typeof content === 'string' ? content : JSON.stringify(content)
      )
      .join('\n\n');
    return Response.json({
      choices: [
        {
          finish_reason: 'stop',
          message: { content: await commandReply(model, prompt) }
        }
      ]
    });
  };

/** One reply that never ends is a miss, not a stalled run. */
const inTime = <T>(reply: Promise<T>): Promise<T> =>
  Promise.race([
    reply,
    new Promise<never>((_resolve, reject) => {
      setTimeout(
        () => reject(new Error(`No reply in ${REPLY_LIMIT_MS / 1000} s.`)),
        REPLY_LIMIT_MS
      ).unref();
    })
  ]);

async function ask(
  model: string,
  document: ProjectDocument,
  prompt: string
): Promise<AssistantReply> {
  const response = await streamAssistantProposal(
    {
      prompt,
      digest: createCadDocumentDigest(document),
      operations: CAD_PATCH_OPERATION_KINDS
    },
    {
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY ?? 'unused',
      // A command only takes text, so it uses the route that sends the
      // schema in the prompt.
      AI_MODEL: COMMAND ? 'minimax/minimax-m3.1-flash:free' : model
    }
  );
  const events = (await response.text())
    .split('\n\n')
    .filter((block) => block.startsWith('data: {'))
    .map((block) => JSON.parse(block.slice(6)) as Record<string, unknown>);
  const text = events
    .map(
      (event) =>
        (event.response as { output_text?: string } | undefined)?.output_text ??
        (event.type === 'response.output_text.done'
          ? (event.text as string)
          : undefined)
    )
    .filter(Boolean)
    .at(-1);
  if (!text) throw new Error(JSON.stringify(events.at(-1)).slice(0, 300));
  try {
    return parseAssistantReply(JSON.parse(text));
  } catch (error) {
    throw new Error(
      `${(error as Error).message} Reply: ${text.slice(0, 400)}`,
      {
        cause: error
      }
    );
  }
}

describe('the requests put to live models', () => {
  // The app answers plain wording itself, so that would test no model.
  it.each(CASES)('needs a model for "$prompt"', ({ prompt }) => {
    expect(readParameterizeRequest(prompt)).toMatchObject({ plain: false });
  });
});

describe.runIf(process.env.PARAMETERIZE_EVAL)('live models', () => {
  let adapter: ExactKernelAdapter;
  let parts: Record<Case['part'], ProjectDocument>;
  beforeAll(async () => {
    await loadRemusTranslators();
    adapter = await createExactKernelAdapter();
    parts = {
      plate: await importedPlate(adapter),
      bracket: await importedStep(adapter)
    };
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    adapter.dispose();
  });

  /** Null when the reply does what was asked. */
  async function problem(
    { part, values, name, asks }: Case,
    reply: AssistantReply
  ): Promise<string | null> {
    if (reply.kind !== 'patch')
      return asks ? null : `answered with ${JSON.stringify(reply)}`;
    if (asks) return `proposed ${reply.proposal.summary}`;
    const document = parts[part];
    const { candidate } = await preflightCadPatch(
      document,
      parseCadPatchProposal(reply.proposal, createCadDocumentDigest(document)),
      (next, analysis) =>
        adapter.syncDocument(next, undefined, undefined, analysis),
      (next, sketchId) => adapter.solveSketch(next, sketchId)
    );
    const added = listParameters(candidate);
    const sorted = (list: number[]) => [...list].sort((a, b) => a - b).join();
    if (sorted(added.map(({ value }) => value)) !== sorted(values!))
      return `added ${added.map((item) => `${item.name}=${item.value}`).join(', ')}`;
    return name && added[0]!.name !== name
      ? `named it ${added[0]!.name}`
      : null;
  }

  it.each(MODELS)(
    '%s does what each request asks',
    async (model) => {
      if (COMMAND) vi.stubGlobal('fetch', commandFetch(model));
      const replies = new Map<Case, AssistantReply | Error>();
      const seconds: string[] = [];
      const queue = [...CASES];
      await Promise.all(
        Array.from({ length: AT_ONCE }, async () => {
          for (let next = queue.shift(); next; next = queue.shift()) {
            const item = next;
            const started = Date.now();
            replies.set(
              item,
              await inTime(ask(model, parts[item.part], item.prompt)).catch(
                (error: Error) => error
              )
            );
            seconds.push(
              `${((Date.now() - started) / 1000).toFixed(1)} s ${item.prompt}`
            );
          }
        })
      );
      const problems: string[] = [];
      for (const [item, reply] of replies) {
        const found =
          reply instanceof Error
            ? reply.message
            : await problem(item, reply).catch((error: Error) => error.message);
        if (found) problems.push(`${item.prompt}: ${found}`);
      }
      console.info(
        `${model}: ${CASES.length - problems.length} of ${CASES.length}\n${seconds.join('\n')}`
      );
      expect(problems).toEqual([]);
    },
    600_000
  );
});
