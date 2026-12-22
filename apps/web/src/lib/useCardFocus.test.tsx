import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { useCardFocus, type CardFocusOptions } from './useCardFocus';

function Card(props: CardFocusOptions & { onDone(): void }) {
  const heading = useCardFocus<HTMLHeadingElement>(props);
  return (
    <section data-card-focus="">
      <h2 ref={heading} tabIndex={-1}>
        Card
      </h2>
      <button type="button" onClick={props.onDone}>
        Close
      </button>
    </section>
  );
}

function Stage(options: CardFocusOptions) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <button type="button" onClick={() => setOpen(false)}>
        Elsewhere
      </button>
      {open && <Card {...options} onDone={() => setOpen(false)} />}
    </>
  );
}

const nextFrame = () =>
  act(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  );

describe('useCardFocus', () => {
  it('takes the focus on open and gives it back to the opener', async () => {
    const user = userEvent.setup();
    render(<Stage />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.getByRole('heading', { name: 'Card' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await nextFrame();
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();
  });

  it('leaves focus the user took out of the card where it is', async () => {
    const user = userEvent.setup();
    render(<Stage />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    await nextFrame();
    expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus();
  });

  it('asks where to go when the opener is not the answer, or takes none', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Stage onClose={() => null} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await nextFrame();
    expect(document.body).toHaveFocus();
    rerender(<Stage enabled={false} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();
  });
});
