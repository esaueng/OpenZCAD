import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { addDatumPlane, createProjectDocument } from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import { SketchPlanePrompt } from './SketchPlanePrompt';
import { CompactCommandRowContext } from './compact/compactSlots';

function documentWithResolvedDatum() {
  const { document, featureId } = addDatumPlane(
    createProjectDocument('Prompt', toUserId('user_sketch_prompt')),
    {
      name: 'Plane 1',
      definition: {
        kind: 'offset',
        source: { type: 'canonical', plane: 'XY', offset: 0 },
        offset: 10
      }
    }
  );
  return {
    featureId,
    document: {
      ...document,
      derived: {
        ...document.derived,
        datumFrames: {
          [featureId]: {
            origin: { x: 0, y: 0, z: 10 },
            u: { x: 1, y: 0, z: 0 },
            v: { x: 0, y: 1, z: 0 },
            normal: { x: 0, y: 0, z: 1 }
          }
        }
      }
    }
  };
}

describe('SketchPlanePrompt datum planes (R01-C)', () => {
  it('starts a sketch attached to a resolved datum by id', () => {
    const { document, featureId } = documentWithResolvedDatum();
    const onEnterSketch = vi.fn();
    render(
      <SketchPlanePrompt
        document={document}
        offsetText="0"
        datumsReady
        onOffsetTextChange={vi.fn()}
        onPickPlane={vi.fn()}
        onEnterSketch={onEnterSketch}
        onCancel={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sketch on Plane 1' }));
    expect(onEnterSketch).toHaveBeenCalledWith(
      { type: 'datum', datumFeatureId: featureId },
      'Sketching on Plane 1.'
    );
  });

  it('refuses a datum while an offset is typed, rather than dropping it', () => {
    const { document } = documentWithResolvedDatum();
    const onEnterSketch = vi.fn();
    render(
      <SketchPlanePrompt
        document={document}
        offsetText="5"
        datumsReady
        onOffsetTextChange={vi.fn()}
        onPickPlane={vi.fn()}
        onEnterSketch={onEnterSketch}
        onCancel={vi.fn()}
      />
    );
    const datum = screen.getByRole('button', { name: 'Sketch on Plane 1' });
    expect(datum).toBeDisabled();
    expect(datum).toHaveAttribute(
      'title',
      expect.stringContaining('Set it to 0')
    );
    fireEvent.click(datum);
    expect(onEnterSketch).not.toHaveBeenCalled();
  });

  it('waits for the exact rebuild before entering a datum sketch', () => {
    const { document } = documentWithResolvedDatum();
    const onEnterSketch = vi.fn();
    render(
      <SketchPlanePrompt
        document={document}
        offsetText="0"
        datumsReady={false}
        onOffsetTextChange={vi.fn()}
        onPickPlane={vi.fn()}
        onEnterSketch={onEnterSketch}
        onCancel={vi.fn()}
      />
    );
    const datum = screen.getByRole('button', { name: 'Sketch on Plane 1' });
    expect(datum).toBeDisabled();
    expect(datum).toHaveAttribute(
      'title',
      'Waiting for exact geometry before sketching on Plane 1.'
    );
    fireEvent.click(datum);
    expect(onEnterSketch).not.toHaveBeenCalled();
  });
});

// iPhone audit #5: a phone taps, has no Esc key, and needs a way out a
// finger can hit by its name.
describe('SketchPlanePrompt on a phone', () => {
  const props = () => ({
    document: createProjectDocument('Prompt', toUserId('user_sketch_prompt')),
    offsetText: '0',
    datumsReady: true,
    onOffsetTextChange: vi.fn(),
    onPickPlane: vi.fn(),
    onEnterSketch: vi.fn(),
    onCancel: vi.fn()
  });

  it('says tap and offers a labelled Cancel in the compact shell', () => {
    const shown = props();
    render(
      <CompactCommandRowContext.Provider value={{ host: null, report() {} }}>
        <SketchPlanePrompt {...shown} />
      </CompactCommandRowContext.Provider>
    );
    expect(
      screen.getByText('Tap a plane or flat face, or choose one here.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/Click/)).toBeNull();
    expect(screen.queryByText('Esc')).toBeNull();
    const cancel = screen.getByRole('button', { name: 'Cancel sketch' });
    expect(cancel).toHaveTextContent(/^Cancel$/);
    expect(cancel).not.toHaveAttribute('title');
    expect(cancel).toHaveClass('sketch-plane-dismiss', 'is-labelled');
    fireEvent.click(cancel);
    expect(shown.onCancel).toHaveBeenCalledTimes(1);
  });

  it('keeps the touch prompt in Full layout on iPhone', () => {
    const agent = vi
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (iPhone)');
    try {
      render(<SketchPlanePrompt {...props()} />);
      expect(screen.getByText(/^Tap a plane/)).toBeVisible();
      expect(
        screen.getByRole('button', { name: 'Cancel sketch' })
      ).toHaveTextContent(/^Cancel$/);
    } finally {
      agent.mockRestore();
    }
  });

  it('leaves the instruction to the step chip on the regular workspace', () => {
    render(<SketchPlanePrompt {...props()} />);
    expect(screen.queryByText(/flat face/)).toBeNull();
    const cancel = screen.getByRole('button', { name: 'Cancel sketch' });
    expect(cancel).toHaveAttribute('title', 'Cancel sketch (Esc)');
    expect(cancel.querySelector('svg')).not.toBeNull();
  });

  it('takes the keys when nothing else holds them, and arrows along the planes', () => {
    const shown = props();
    render(<SketchPlanePrompt {...shown} />);
    const plane = (name: string) => screen.getByRole('button', { name });
    expect(plane('Top (XY)')).toHaveFocus();
    fireEvent.keyDown(plane('Top (XY)'), { key: 'ArrowRight' });
    expect(plane('Front (XZ)')).toHaveFocus();
    fireEvent.keyDown(plane('Front (XZ)'), { key: 'ArrowLeft' });
    fireEvent.keyDown(plane('Top (XY)'), { key: 'ArrowLeft' });
    expect(plane('Right (YZ)')).toHaveFocus();
  });

  it('gives the focus back to what opened it when canceled', async () => {
    const shown = props();
    render(<button type="button">Sketch</button>);
    const opener = screen.getByRole('button', { name: 'Sketch' });
    opener.focus();
    const { unmount } = render(<SketchPlanePrompt {...shown} />);
    expect(screen.getByRole('button', { name: 'Top (XY)' })).toHaveFocus();
    unmount();
    await waitFor(() => expect(opener).toHaveFocus());
  });
});

describe('SketchPlanePrompt from the keyboard', () => {
  it('starts on the first plane, and the arrows walk the planes', async () => {
    const user = userEvent.setup();
    const onPickPlane = vi.fn();
    const viewKeys = vi.fn();
    window.addEventListener('keydown', viewKeys);
    try {
      render(
        <SketchPlanePrompt
          document={createProjectDocument('Keys', toUserId('user_keys'))}
          offsetText="0"
          datumsReady
          onOffsetTextChange={vi.fn()}
          onPickPlane={onPickPlane}
          onEnterSketch={vi.fn()}
          onCancel={vi.fn()}
        />
      );
      expect(screen.getByText('Top').closest('button')).toHaveFocus();
      await user.keyboard('{ArrowRight}');
      expect(screen.getByText('Front').closest('button')).toHaveFocus();
      await user.keyboard('{ArrowLeft}{ArrowLeft}');
      expect(screen.getByText('Right').closest('button')).toHaveFocus();
      // The view keeps its arrows: none of these reached it.
      expect(viewKeys).not.toHaveBeenCalled();
      await user.keyboard('{Enter}');
      expect(onPickPlane).toHaveBeenCalledExactlyOnceWith('YZ');
    } finally {
      window.removeEventListener('keydown', viewKeys);
    }
  });
});

describe('SketchPlanePrompt offset', () => {
  function setup() {
    const onPickPlane = vi.fn();
    const offset = { text: '0' };
    function Prompt() {
      const [text, setText] = useState('0');
      offset.text = text;
      return (
        <SketchPlanePrompt
          document={createProjectDocument('Offset', toUserId('user_offset'))}
          offsetText={text}
          datumsReady
          onOffsetTextChange={setText}
          onPickPlane={onPickPlane}
          onEnterSketch={vi.fn()}
          onCancel={vi.fn()}
        />
      );
    }
    render(<Prompt />);
    return {
      onPickPlane,
      offset,
      user: userEvent.setup(),
      field: screen.getByRole('spinbutton', { name: 'Sketch plane offset' }),
      top: () => screen.getByRole('button', { name: /XY/ })
    };
  }

  it('keeps a typed decimal comma', async () => {
    const { user, field, offset, onPickPlane, top } = setup();
    await user.clear(field);
    await user.type(field, '2,5');
    expect(offset.text).toBe('2,5');
    await user.click(top());
    expect(onPickPlane).toHaveBeenCalledWith('XY');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // It used to start at zero, on another plane than the one asked for.
  it('starts no sketch at an offset it cannot read, and says why', async () => {
    const { user, field, onPickPlane, top } = setup();
    await user.clear(field);
    await user.type(field, '1,234');
    await user.click(top());
    expect(onPickPlane).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('1.234 or 1234');
    expect(field).toHaveValue('1,234');
    await user.clear(field);
    await user.type(field, '1.234');
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(top());
    expect(onPickPlane).toHaveBeenCalledWith('XY');
  });
});
