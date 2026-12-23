import { describe, expect, it } from 'vitest';
import {
  countLabel,
  deleteFeatureToastMessage,
  deleteFeaturesToastMessage,
  nextToast,
  statusRepeatedByToast,
  suppressFeatureToastMessage,
  toastOnDragStart,
  toastSwipeAxis,
  toastSwipeDismisses,
  toastSwipeOffset,
  type ToastModel
} from './toasts';

describe('nextToast', () => {
  const undo = { label: 'Undo', run: () => undefined };
  const trashed: ToastModel = {
    id: 1,
    message: 'Moved Hinge to the trash.',
    action: undo,
    library: true
  };

  it('carries a standing action over to a text-only notice', () => {
    const next: ToastModel = { id: 2, message: 'Exported Hinge.step.' };
    expect(nextToast(trashed, next)).toEqual({ ...next, action: undo });
    expect(nextToast({ id: 1, message: 'Saved.' }, next)).toBe(next);
    expect(nextToast(null, next)).toBe(next);
  });

  it('keeps an Undo up over plain library news about another project', () => {
    const news: ToastModel = { id: 2, message: 'Pinned Lid.', library: true };
    expect(nextToast(trashed, news)).toBe(trashed);
    // Nothing to keep once it is gone, or when it held no action.
    expect(nextToast(null, news)).toBe(news);
    expect(nextToast({ ...trashed, action: undefined }, news)).toBe(news);
  });

  it('lets a library warning or a newer action take its place', () => {
    const warning: ToastModel = {
      id: 2,
      message: 'Could not move Lid.',
      library: true,
      tone: 'warning'
    };
    expect(nextToast(trashed, warning)).toBe(warning);
    const pinned: ToastModel = {
      id: 3,
      message: 'Pinned Lid.',
      library: true,
      action: { label: 'Undo', run: () => undefined }
    };
    expect(nextToast(trashed, pinned)).toBe(pinned);
  });
});

describe('deleteFeaturesToastMessage', () => {
  it('counts the deleted steps and what rested on them', () => {
    expect(deleteFeaturesToastMessage(3, 0)).toBe('Deleted 3 features');
    expect(deleteFeaturesToastMessage(2, 1)).toBe(
      'Deleted 2 features · 1 feature depended on them'
    );
  });
});

describe('deleteFeatureToastMessage', () => {
  it('names the feature and stays quiet when nothing depended on it', () => {
    expect(deleteFeatureToastMessage('Boss', 0)).toBe('Deleted Boss');
  });

  it('says how much rested on the feature, pluralised', () => {
    expect(deleteFeatureToastMessage('Boss', 1)).toBe(
      'Deleted Boss · 1 feature depended on it'
    );
    expect(deleteFeatureToastMessage('Boss', 5)).toBe(
      'Deleted Boss · 5 features depended on it'
    );
  });
});

describe('suppressFeatureToastMessage', () => {
  it('names the feature alone when nothing newly needs repair', () => {
    expect(suppressFeatureToastMessage('Boss', false, 0)).toBe(
      'Suppressed Boss'
    );
    expect(suppressFeatureToastMessage('Boss', true, 0)).toBe('Resumed Boss');
  });

  it('counts the later features the toggle broke, pluralised', () => {
    expect(suppressFeatureToastMessage('Boss', false, 6)).toBe(
      'Suppressed Boss · 6 later features now need repair'
    );
    expect(suppressFeatureToastMessage('Boss', true, 1)).toBe(
      'Resumed Boss · 1 later feature now needs repair'
    );
  });
});

describe('countLabel', () => {
  it('picks the singular only for exactly one', () => {
    expect(countLabel(0, 'body', 'bodies')).toBe('0 bodies');
    expect(countLabel(1, 'body', 'bodies')).toBe('1 body');
    expect(countLabel(2, 'body', 'bodies')).toBe('2 bodies');
  });

  it('groups large counts with locale separators', () => {
    expect(countLabel(10_000, 'cloud project', 'cloud projects')).toBe(
      '10,000 cloud projects'
    );
  });
});

describe('statusRepeatedByToast', () => {
  it('lets an unrelated toast leave the live status alone', () => {
    // A reload offer, a failure, any notice raised while a settled status is
    // live: it restates no status, so it must not retire one.
    expect(
      statusRepeatedByToast({
        id: 7,
        message: 'A newer OpenZCAD build is available.'
      })
    ).toBeNull();
    expect(statusRepeatedByToast(null)).toBeNull();
  });

  it('names the exact status entry a toast restates', () => {
    expect(
      statusRepeatedByToast({
        id: 8,
        message: 'Deleted Boss',
        action: { label: 'Undo', run: () => undefined },
        repeatsStatusAt: 1234
      })
    ).toEqual({ toastId: 8, statusAt: 1234 });
  });
});

// Beta recording, 2026-12: the last edit's "no stable name" notice stood over
// the next drag's value bar for the whole drag.
describe('toastOnDragStart', () => {
  it('clears a text-only notice when a drag starts', () => {
    expect(
      toastOnDragStart({ id: 3, message: '“Offset face”: this selection …' })
    ).toBeNull();
    expect(
      toastOnDragStart({ id: 4, message: 'Failed', tone: 'warning' })
    ).toBeNull();
    expect(toastOnDragStart(null)).toBeNull();
  });

  it('keeps Undo in reach', () => {
    const undo = {
      id: 5,
      message: 'Deleted Box 1',
      action: { label: 'Undo', run() {} }
    };
    expect(toastOnDragStart(undo)).toBe(undo);
  });
});

describe('toast swipe', () => {
  it('reads sideways and upward swipes past the slop, never a pull down', () => {
    expect(toastSwipeAxis(3, 4)).toBeNull();
    expect(toastSwipeAxis(-20, 5)).toBe('x');
    expect(toastSwipeAxis(4, -20)).toBe('up');
    expect(toastSwipeAxis(4, 20)).toBeNull();
  });

  it('moves the card along the swipe only, never down', () => {
    expect(toastSwipeOffset('x', 30, 9)).toEqual({ x: 30, y: 0 });
    expect(toastSwipeOffset('up', 9, -30)).toEqual({ x: 0, y: -30 });
    expect(toastSwipeOffset('up', 0, 12)).toEqual({ x: 0, y: 0 });
  });

  it('dismisses a long enough swipe either way', () => {
    expect(toastSwipeDismisses('x', 55, 0)).toBe(false);
    expect(toastSwipeDismisses('x', -56, 0)).toBe(true);
    expect(toastSwipeDismisses('up', 0, -23)).toBe(false);
    expect(toastSwipeDismisses('up', 0, -24)).toBe(true);
  });
});
