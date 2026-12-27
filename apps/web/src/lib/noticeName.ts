import { shownProjectName } from './demoDefinitions';
import { middleEllipsis } from './middleEllipsis';

const NOTICE_NAME_LENGTH = 28;

/**
 * A name inside a one-line notice. A long one is shortened in the middle, so
 * the end of the sentence, which says what happened, is never what is cut.
 */
export function noticeName(name: string): string {
  return middleEllipsis(shownProjectName(name), NOTICE_NAME_LENGTH);
}
