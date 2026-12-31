import { describe, expect, it } from 'vitest';
import { describeShareOpenFailure } from './shareOpenFailure';

describe('describeShareOpenFailure', () => {
  it('says to try again once when the server cannot be reached', () => {
    const { message, guidance } = describeShareOpenFailure(
      new TypeError('Failed to fetch'),
      null,
      true
    );
    expect(message).toMatch(/could not be reached\. Try again/);
    expect(guidance).toMatch(/^Check your connection/);
    expect(guidance).not.toMatch(/try again/i);
  });
});
