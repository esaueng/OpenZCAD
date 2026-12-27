import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { CommandBar } from '../components/CommandBar';
import { commandBarOpenAfterToggle } from './assistantToggle';

/** The bar and the key as the workspace wires them, the assistant hidden. */
function Workspace() {
  const [barOpen, setBarOpen] = useState(false);
  const [shown, setShown] = useState(false);
  return (
    <div
      onKeyDown={(event) => {
        if (event.key !== 'j' || !event.ctrlKey) return;
        setBarOpen(commandBarOpenAfterToggle(!shown));
        setShown(!shown);
      }}
    >
      <CommandBar
        commands={[]}
        open={barOpen}
        onOpenChange={setBarOpen}
        onAsk={() => undefined}
        assistantOpen={shown}
        searchKey={null}
      />
    </div>
  );
}

const field = () => screen.getByRole<HTMLInputElement>('combobox');
const press = () => fireEvent.keyDown(field(), { key: 'j', ctrlKey: true });

describe('Ctrl+J and the command bar', () => {
  it('opens the bar with the assistant, and puts it away again', () => {
    render(<Workspace />);
    press();
    expect(field()).toHaveFocus();
    press();
    // The next bare key is the workspace's again.
    expect(field()).not.toHaveFocus();
  });

  it('keeps a bar with words in it', () => {
    render(<Workspace />);
    press();
    fireEvent.change(field(), { target: { value: 'make it 2 mm' } });
    press();
    expect(field()).toHaveFocus();
    expect(field()).toHaveValue('make it 2 mm');
  });
});
