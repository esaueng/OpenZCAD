import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';

const scenes = vi.hoisted(
  () =>
    [] as {
      drawn: () => void;
      showHiddenLines: ReturnType<typeof vi.fn>;
    }[]
);
vi.mock('./modelScene', () => ({
  ModelScene: class {
    show = vi.fn();
    dispose = vi.fn();
    showHiddenLines = vi.fn();
    constructor(
      _canvas: unknown,
      _reverse: unknown,
      readonly drawn: () => void
    ) {
      scenes.push(this);
    }
  }
}));

const { default: ModelStage } = await import('./ModelStage');

type Props = ComponentProps<typeof ModelStage>;
const loading: Props = {
  view: null,
  fitKey: '',
  still: { src: '/models/spacer.webp', alt: 'Spacer preview' },
  status: 'Loading 3D view…',
  busy: true,
  unmatched: false
};
const loaded: Props = {
  ...loading,
  view: { bodies: [] },
  status: null,
  busy: false
};

function open(props: Props) {
  const page = render(<ModelStage {...props} />);
  return {
    stage: page.container.firstElementChild!,
    change: (next: Props) => page.rerender(<ModelStage {...next} />)
  };
}
const draw = () => act(() => scenes.at(-1)!.drawn());

describe('ModelStage', () => {
  afterEach(() => {
    scenes.length = 0;
  });

  it('keeps the picture behind the solid that fades in over it', () => {
    const { stage, change } = open(loading);
    const picture = screen.getByAltText('Spacer preview');
    change(loaded);
    draw();
    expect(stage).toHaveClass('is-live');
    expect(stage.firstElementChild).toBe(picture);
    // Gone from sight once the solid covers it (models.css), not before.
    expect(picture).toBeInTheDocument();
    expect(stage).not.toHaveClass('shows-still');
    change({ ...loaded, showStill: true });
    expect(stage).toHaveClass('shows-still');
  });

  it('mentions loading only once it takes a while', () => {
    const { change } = open(loading);
    expect(screen.getByText('Loading 3D view…')).toHaveClass('is-late');
    change({ ...loading, unmatched: true, status: 'Check dimensions' });
    expect(screen.getByText('Check dimensions')).not.toHaveClass('is-late');
  });

  it('shows hidden lines on request', () => {
    const { change } = open(loaded);
    expect(screen.queryByRole('button')).toBeNull();
    draw();
    const toggle = screen.getByRole('button', { name: 'Hidden lines' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(scenes[0]!.showHiddenLines).toHaveBeenLastCalledWith(true);
    // Still on in the scene that shows the model from its other side.
    change({ ...loaded, reverse: true });
    expect(scenes).toHaveLength(2);
    expect(scenes[1]!.showHiddenLines).toHaveBeenLastCalledWith(true);
  });
});
