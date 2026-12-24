import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  createProjectDocument,
  listParameters,
  setParameter
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import { ParameterRow } from './ParameterRows';
const parameter = () =>
  listParameters(
    setParameter(createProjectDocument('Test', toUserId('local')), {
      name: 'holder_height',
      expression: '58'
    })
  )[0]!;
it('shows pending validation, explains refusal, and keeps what was typed to correct', async () => {
  const user = userEvent.setup();
  let finish!: (message: string) => void;
  const onSet = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      })
  );
  const onViewDetails = vi.fn();
  render(
    <ParameterRow
      parameter={parameter()}
      value={58}
      minimum={56.910504}
      onSet={onSet}
      onViewDetails={onViewDetails}
    />
  );
  expect(screen.getByText('Minimum 56.911')).toBeTruthy();
  const input = screen.getByLabelText('Expression for holder_height');
  await user.clear(input);
  await user.type(input, '55{Enter}');
  expect(screen.getByText('Checking geometry…')).toBeTruthy();
  finish('holder_height must be at least 56.910504 mm.');
  await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
  expect(input).toHaveValue('55');
  // Enter took the focus out to commit; the refusal gives it back.
  expect(input).toHaveFocus();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'holder_height must be at least 56.910504 mm. No change applied.'
  );
  await user.click(screen.getByRole('button', { name: 'View details' }));
  expect(onViewDetails).toHaveBeenCalledOnce();
  expect(input).toHaveAttribute('aria-invalid', 'true');
  expect(input).toHaveValue('55');
  await user.clear(input);
  await user.type(input, '60');
  expect(screen.queryByRole('alert')).toBeNull();
});
it('does not overwrite a newer draft when an older validation finishes', async () => {
  const user = userEvent.setup();
  let finish!: (message: string) => void;
  render(
    <ParameterRow
      parameter={parameter()}
      value={58}
      onSet={() =>
        new Promise<string>((resolve) => {
          finish = resolve;
        })
      }
    />
  );
  const input = screen.getByLabelText('Expression for holder_height');
  await user.clear(input);
  await user.type(input, '55{Enter}');
  await user.clear(input);
  await user.type(input, '62');
  finish('Old refusal');
  await waitFor(() => expect(input).toHaveValue('62'));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('previews drafts before committing and cancels the display on Escape', async () => {
  const user = userEvent.setup();
  const onPreview = vi.fn();
  const onSet = vi.fn();
  render(
    <ParameterRow
      parameter={parameter()}
      value={58}
      onSet={onSet}
      onPreview={onPreview}
    />
  );
  const input = screen.getByLabelText('Expression for holder_height');
  await user.clear(input);
  await user.type(input, '62');
  expect(onPreview).toHaveBeenLastCalledWith('holder_height', '62');
  expect(onSet).not.toHaveBeenCalled();
  await user.keyboard('{Escape}');
  expect(onPreview).toHaveBeenLastCalledWith('holder_height', null);
  expect(input).toHaveValue('58');
  expect(onSet).not.toHaveBeenCalled();
});

it('shows the refusing feature inline without requiring the activity log', async () => {
  const user = userEvent.setup();
  const refusal =
    'Feature "Round": The selected edge lineage resolves to multiple compatible candidates.';
  render(
    <ParameterRow
      parameter={parameter()}
      value={58}
      onSet={async () => refusal}
    />
  );
  const input = screen.getByLabelText('Expression for holder_height');
  await user.clear(input);
  await user.type(input, '60{Enter}');
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent(
      '“Round” no longer finds what it was picked on at this value. No change applied.'
    )
  );
  expect(input).toHaveValue('60');
  // Escape gives it up.
  await user.click(input);
  await user.keyboard('{Escape}');
  expect(input).toHaveValue('58');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'View details' })).toBeNull();
});

it('cancels a live preview when the row unmounts mid-edit', async () => {
  const user = userEvent.setup();
  const onPreview = vi.fn();
  const onSet = vi.fn();
  const { unmount } = render(
    <ParameterRow
      parameter={parameter()}
      value={58}
      onSet={onSet}
      onPreview={onPreview}
    />
  );
  const input = screen.getByLabelText('Expression for holder_height');
  await user.clear(input);
  await user.type(input, '62');
  expect(onPreview).toHaveBeenLastCalledWith('holder_height', '62');
  // React fires no blur on unmount: the row's own cleanup ends the preview.
  unmount();
  expect(onPreview).toHaveBeenLastCalledWith('holder_height', null);
  expect(onSet).not.toHaveBeenCalled();
});

it('leaves the preview alone when an untouched row unmounts', () => {
  const onPreview = vi.fn();
  const { unmount } = render(
    <ParameterRow
      parameter={parameter()}
      value={58}
      onSet={vi.fn()}
      onPreview={onPreview}
    />
  );
  unmount();
  expect(onPreview).not.toHaveBeenCalled();
});

it('offers Save reproduction beside View details when the host holds one', async () => {
  const user = userEvent.setup();
  const onSaveReproduction = vi.fn();
  render(
    <ParameterRow
      parameter={parameter()}
      value={58}
      onSet={async () => 'holder_height must be at least 56.910504 mm.'}
      onViewDetails={vi.fn()}
      reproductionFor={() => onSaveReproduction}
    />
  );
  const input = screen.getByLabelText('Expression for holder_height');
  await user.clear(input);
  await user.type(input, '55{Enter}');
  await user.click(
    await screen.findByRole('button', { name: 'Save reproduction' })
  );
  expect(onSaveReproduction).toHaveBeenCalledOnce();
});

it('offers no reproduction of a value that is refused for what it is', async () => {
  const user = userEvent.setup();
  render(
    <ParameterRow
      parameter={parameter()}
      value={58}
      onSet={async (_name, expression) =>
        expression === '0'
          ? 'Feature "Holder": Box height must be positive.'
          : 'Parameter "holder_height": Unknown identifier "foo" in expression.'
      }
      onViewDetails={vi.fn()}
      reproductionFor={() => vi.fn()}
    />
  );
  const input = screen.getByLabelText('Expression for holder_height');
  for (const [typed, said] of [
    ['0', 'Holder height must be more than 0. No change applied.'],
    ['foo', 'No parameter called foo. No change applied.']
  ] as const) {
    await user.clear(input);
    await user.type(input, `${typed}{Enter}`);
    await screen.findByText(said);
    expect(screen.getByRole('button', { name: 'View details' })).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Save reproduction' })
    ).toBeNull();
  }
});

describe('a decimal comma', () => {
  const row = (onSet: (name: string, expression: string) => Promise<null>) =>
    render(<ParameterRow parameter={parameter()} value={58} onSet={onSet} />);

  it('is stored with a point', async () => {
    const user = userEvent.setup();
    const onSet = vi.fn(async () => null);
    row(onSet);
    const input = screen.getByLabelText('Expression for holder_height');
    await user.clear(input);
    await user.type(input, '32,5{Enter}');
    expect(onSet).toHaveBeenCalledWith('holder_height', '32.5');
    await waitFor(() => expect(input).toHaveValue('32.5'));
  });

  it('keeps the commas between arguments', async () => {
    const user = userEvent.setup();
    const onSet = vi.fn(async () => null);
    row(onSet);
    const input = screen.getByLabelText('Expression for holder_height');
    await user.clear(input);
    await user.type(input, 'max(1, 2){Enter}');
    expect(onSet).toHaveBeenCalledWith('holder_height', 'max(1, 2)');
  });

  it('is refused where it could mean two numbers, with what was typed kept', async () => {
    const user = userEvent.setup();
    const onSet = vi.fn(async () => null);
    row(onSet);
    const input = screen.getByLabelText('Expression for holder_height');
    await user.clear(input);
    await user.type(input, '1,234{Enter}');
    expect(onSet).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      '1,234 could mean 1.234 or 1234. Type one of those. No change applied.'
    );
    expect(input).toHaveValue('1,234');
    // Left alone, it still says so.
    await user.click(document.body);
    expect(input).toHaveValue('1,234');
    expect(screen.getByRole('alert')).toBeVisible();
  });
});
