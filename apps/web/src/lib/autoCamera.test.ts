import { describe, expect, it } from 'vitest';
import {
  addClearStageRequest,
  autoCameraMove,
  latestClearStageId,
  pendingClearStage,
  withdrawClearStageRequest,
  type ClearStageRequest
} from './autoCamera';

const idle = {
  inputHeld: false,
  tweenActive: false,
  cameraRequestedAt: -Infinity
};

describe('autoCameraMove', () => {
  it('runs with the camera at rest and nothing asked for since', () => {
    expect(autoCameraMove(idle, 100)).toBe('go');
    expect(autoCameraMove({ ...idle, cameraRequestedAt: 90 }, 100)).toBe('go');
  });

  it('waits while a hand holds the camera', () => {
    expect(autoCameraMove({ ...idle, inputHeld: true }, 100)).toBe('wait');
  });

  // Review of #2712: Fit pressed while the side sheet rose was replaced by
  // the sheet's clearance glide once it settled.
  it('never cuts a glide short', () => {
    expect(autoCameraMove({ ...idle, tweenActive: true }, 100)).toBe('wait');
  });

  it('yields to a view the user asked for after it was wanted', () => {
    expect(autoCameraMove({ ...idle, cameraRequestedAt: 120 }, 100)).toBe(
      'drop'
    );
    // Even with the user's glide still running, or ended.
    expect(
      autoCameraMove(
        { ...idle, cameraRequestedAt: 120, tweenActive: true },
        100
      )
    ).toBe('drop');
  });
});

describe('clear-stage requests', () => {
  const at = (id: number, since: number): ClearStageRequest => ({ id, since });

  it('owes nothing once every request is handled', () => {
    expect(pendingClearStage([at(1, 10), at(2, 20)], 2)).toBeNull();
    expect(pendingClearStage([], 0)).toBeNull();
  });

  it('owes the newer requests, wanted as late as the newest', () => {
    expect(pendingClearStage([at(1, 10), at(2, 30), at(3, 20)], 1)).toEqual({
      since: 30
    });
  });

  // Review of #2712: a request held back by an orbit ran after its sheet
  // had closed.
  it('drops only the withdrawn request', () => {
    let requests = addClearStageRequest([], at(1, 10));
    requests = addClearStageRequest(requests, at(2, 20));
    requests = withdrawClearStageRequest(requests, 2);
    expect(pendingClearStage(requests, 0)).toEqual({ since: 10 });
    requests = withdrawClearStageRequest(requests, 1);
    expect(pendingClearStage(requests, 0)).toBeNull();
    // Withdrawing again changes nothing (and is the same list).
    expect(withdrawClearStageRequest(requests, 1)).toBe(requests);
  });

  it('keeps the newest few, and knows the latest id', () => {
    let requests: readonly ClearStageRequest[] = [];
    for (let id = 1; id <= 20; id += 1) {
      requests = addClearStageRequest(requests, at(id, id));
    }
    expect(requests.length).toBeLessThan(20);
    expect(latestClearStageId(requests)).toBe(20);
    expect(latestClearStageId([])).toBe(0);
  });
});
