import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  BodyId,
  DrawingAnnotation,
  DrawingAnnotationId,
  DrawingRadialDimension,
  DrawingThreadClass,
  DrawingViewId
} from '@openzcad/shared';
import { FitFields } from './DrawingWorkspace';
import type { DiameterThread } from '../lib/drawing/annotations';

/**
 * #2168: the Thread class menu offers the tapped thread's own system's
 * classes, so an incompatible class can no longer break a valid callout.
 */
afterEach(cleanup);

function bore(threadClass?: DrawingThreadClass): DrawingRadialDimension {
  return {
    annotationId: 'dann_d' as DrawingAnnotationId,
    kind: 'diameter',
    viewId: 'view_top' as DrawingViewId,
    edge: { bodyId: 'body_plate' as BodyId, hash: 7 },
    placementMm: { x: 0, y: -15 },
    ...(threadClass ? { threadClass } : {})
  };
}

function setup(selected: DrawingRadialDimension, threadSystem: DiameterThread) {
  const onUpdate = vi.fn<(annotation: DrawingAnnotation) => void>();
  render(
    <FitFields
      selected={selected}
      editable
      threadSystem={threadSystem}
      onUpdate={onUpdate}
    />
  );
  const menu = screen.getByRole<HTMLSelectElement>('combobox', {
    name: 'Thread class'
  });
  const offered = [...menu.options]
    .filter((option) => !option.disabled)
    .map((option) => option.value);
  return { onUpdate, menu, offered };
}

const ISO_965 = ['4H', '5H', '6H', '7H', '8H', '4G', '5G', '6G', '7G', '8G'];

describe('Thread class menu (#2168)', () => {
  it('offers only the metric thread’s ISO 965 classes', async () => {
    const { onUpdate, menu, offered } = setup(bore('6H'), 'metric');
    expect(offered).toEqual(['', ...ISO_965]);
    expect(menu.value).toBe('6H');
    // The UN classes are not there to choose: 6H stays.
    await expect(userEvent.selectOptions(menu, '2B')).rejects.toThrow();
    expect(onUpdate).not.toHaveBeenCalled();
    await userEvent.selectOptions(menu, '7H');
    expect(onUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({ threadClass: '7H' }),
      'Class thread'
    );
  });

  it('offers only the UN classes on an inch thread', () => {
    const { offered } = setup(bore(), 'inch');
    expect(offered).toEqual(['', '1B', '2B', '3B']);
  });

  it('offers every class while the thread is not read', () => {
    const { offered } = setup(bore(), null);
    expect(offered).toEqual(['', ...ISO_965, '1B', '2B', '3B']);
  });

  it('offers no class on a diameter that measures no tapped hole, and says why (#2213)', async () => {
    // The issue's mouth of a standalone modeled Thread: 2B broke it.
    const { onUpdate, menu, offered } = setup(bore(), 'none');
    expect(menu.disabled).toBe(true);
    expect(offered).toEqual(['']);
    expect(menu).toHaveAccessibleDescription(
      'Thread class applies only to the bore of a tapped hole. This diameter measures none, so it takes no class.'
    );
    await expect(userEvent.selectOptions(menu, '2B')).rejects.toThrow();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('lets a class stored on a diameter with no tapped hole be set back to None (#2213)', async () => {
    const { onUpdate, menu, offered } = setup(bore('2B'), 'none');
    expect(menu.disabled).toBe(false);
    expect(menu.value).toBe('2B');
    expect(offered).toEqual(['']);
    const stored = [...menu.options].find((option) => option.value === '2B')!;
    expect(stored.disabled).toBe(true);
    expect(stored.textContent).toBe('2B (not a tapped hole)');
    await userEvent.selectOptions(menu, '');
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate.mock.lastCall![0]).not.toHaveProperty('threadClass');
  });

  it('shows a stored class of the other system, disabled, and does not commit it', () => {
    const { onUpdate, menu, offered } = setup(bore('2B'), 'metric');
    expect(menu.value).toBe('2B');
    expect(offered).toEqual(['', ...ISO_965]);
    const stored = [...menu.options].find((option) => option.value === '2B')!;
    expect(stored.disabled).toBe(true);
    expect(stored.textContent).toBe('2B (other thread system)');
    // A change that lands on it anyway is refused, keeping what is stored.
    stored.selected = true;
    fireEvent.change(menu);
    expect(onUpdate).not.toHaveBeenCalled();
  });
});
