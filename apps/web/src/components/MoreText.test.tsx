import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LeadText, splitLead } from './MoreText';

describe('splitLead', () => {
  it('keeps the first sentence and folds a long tail', () => {
    expect(
      splitLead(
        'Encryption is on. Every save is sealed on this device before it leaves, and nothing readable reaches the server.'
      )
    ).toEqual({
      lead: 'Encryption is on.',
      rest: 'Every save is sealed on this device before it leaves, and nothing readable reaches the server.'
    });
  });

  it('keeps one sentence, or one with a short tail, whole', () => {
    expect(splitLead('One sentence only, however long it runs on.')).toBeNull();
    expect(splitLead('Saved. Undo it.')).toBeNull();
  });

  it('does not break inside a number or an abbreviation', () => {
    expect(
      splitLead('Use a 3.5 mm wall, e.g. the default one, for the shell here.')
    ).toBeNull();
  });
});

describe('LeadText', () => {
  it('shows the lead and keeps the rest under Details', () => {
    const { container } = render(
      <div>
        <LeadText text="Rough cut from the mesh. Release the slider to get the exact section of every body." />
      </div>
    );
    expect(container.querySelector('div')?.firstChild?.textContent).toBe(
      'Rough cut from the mesh.'
    );
    expect(screen.getByText('Details').closest('details')?.open).toBe(false);
  });
});
