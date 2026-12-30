import {
  answersParameterizeQuestion,
  readParameterizeRequest,
  type ParameterizeRequest
} from '@openzcad/ai-contracts';
import type { AssistantAnswer, AssistantEntry } from './conversation';

export interface ParameterizeAsk {
  request: ParameterizeRequest;
  /** Every answer given since the request, the newest included. */
  answers: AssistantAnswer[];
}

/**
 * The parameterize request a turn is about: the turn itself, or the ask its
 * answers go back to. The app asks at most a part and then an aspect, so an
 * answer to the second card still needs the one given on the first.
 */
export function parameterizeAsk(
  entries: readonly AssistantEntry[],
  text: string,
  answers?: readonly AssistantAnswer[],
  answeredEntryId?: string
): ParameterizeAsk | null {
  if (!answers) {
    const request = readParameterizeRequest(text);
    return request && { request, answers: [] };
  }
  if (!answersParameterizeQuestion(answers)) return null;
  const collected = [...answers];
  const card = entries.findIndex((entry) => entry.id === answeredEntryId);
  for (let index = card - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    // A proposal ended the exchange these answers would belong to.
    if (entry.kind === 'proposal') return null;
    if (entry.kind !== 'user') continue;
    if (entry.answers.length === 0) {
      const request = readParameterizeRequest(entry.text);
      return request && { request, answers: collected };
    }
    for (const answer of entry.answers)
      if (!collected.some((item) => item.questionId === answer.questionId))
        collected.push(answer);
  }
  return null;
}
