import {
  MAX_ASSISTANT_QUESTION_OPTIONS,
  MAX_ASSISTANT_QUESTIONS
} from '@openzcad/ai-contracts';

function isJsonObject(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  } catch {
    return false;
  }
}

/**
 * The reply's JSON object without the code fence or the sentence some models,
 * small ones above all, put around it. Text that holds no single whole object
 * comes back as it was, for the caller's own check to refuse.
 */
function unwrappedJsonReply(text: string): string {
  if (isJsonObject(text)) return text;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return text;
  const inner = text.slice(start, end + 1);
  return isJsonObject(inner) ? inner : text;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const objects = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value) ? value.filter(isRecord) : [];

const said = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

/**
 * Questions a small model wrote, made fit to show. A blank or missing value
 * would otherwise cost the user the whole reply over one option.
 */
function usableQuestions(value: unknown): Array<Record<string, unknown>> {
  return objects(value)
    .slice(0, MAX_ASSISTANT_QUESTIONS)
    .flatMap((question, index) => {
      const prompt = said(question.prompt);
      if (!prompt) return [];
      const options = objects(question.options)
        .map((option) => {
          const label = said(option.label) || said(option.value);
          return { label, value: said(option.value) || label };
        })
        .filter(({ label }) => label !== '')
        .slice(0, MAX_ASSISTANT_QUESTION_OPTIONS);
      return [
        {
          id: `q${index + 1}`,
          prompt,
          options,
          allowFreeText: true,
          unit: said(question.unit) || null
        }
      ];
    });
}

/**
 * The reply as the contract has it. The short parameterize task answers with
 * `{ reply: { kind, … } }` (see `parameterizeReplySchema`); what it filled
 * decides, whatever it called it. A reply in the ordinary shape, or in none,
 * comes back unchanged.
 */
export function assistantReplyJson(text: string): string {
  const json = unwrappedJsonReply(text);
  if (!isJsonObject(json)) return json;
  const { replyKind, reply } = JSON.parse(json) as Record<string, unknown>;
  if (replyKind !== undefined || !isRecord(reply)) return json;
  const operations = objects(reply.operations);
  const questions = usableQuestions(reply.questions);
  const message = said(reply.message);
  const envelope = {
    proposal: null,
    questions: null,
    message: null,
    readings: null
  };
  if (operations.length > 0) {
    const bindings = operations.map(({ dimension, name, value }) => ({
      kind: 'bind_dimension',
      dimension,
      name,
      value: value ?? null
    }));
    return JSON.stringify({
      ...envelope,
      replyKind: 'patch',
      proposal: {
        proposalId: 'parameterize',
        summary: message || 'Adds the chosen dimensions as parameters.',
        assumptions: [],
        preserveGeometry: bindings.every(({ value }) => value === null),
        operations: bindings
      }
    });
  }
  if (questions.length > 0)
    return JSON.stringify({
      ...envelope,
      replyKind: 'questions',
      questions,
      message: message || null
    });
  return JSON.stringify({
    ...envelope,
    replyKind: 'message',
    message:
      message ||
      'I could not tell which dimension you mean. Select the face or hole, or name it another way.'
  });
}
