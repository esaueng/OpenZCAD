import { describe, expect, it } from 'vitest';
import {
  addClearStageRequest,
  autoCameraMove,
  clearStageRequest,
  latestClearStageId,
  pendingClearStage,
  withdraw,
  withdrawClearStageRequest,
  type ClearStageRequest
} from './autoCamera';

const idle = {
  inputHeld: false,
  tweenActive: false,
  cameraRequestedAt: -Infinity,
  cameraInputAt: -Infinity
};

describe('autoCameraMove', () => {
  it('runs with the camera at rest and nothing asked for since', () => {
    expect(autoCameraMove(idle, 100)).toBe('go');
    expect(autoCameraMove({ ...idle, cameraRequestedAt: 90 }, 100)).toBe('go');
    expect(autoCameraMove({ ...idle, cameraInputAt: 90 }, 100)).toBe('go');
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

  // Review of #2712: a trackpad pan while the sheet rose was overridden by
  // its clearance on the next frame, since a swipe never holds the camera.
  it('yields to the user taking the camera after it was wanted', () => {
    expect(autoCameraMove({ ...idle, cameraInputAt: 120 }, 100)).toBe('drop');
    // Even while their hand is still on it.
    expect(
      autoCameraMove({ ...idle, cameraInputAt: 120, inputHeld: true }, 100)
    ).toBe('drop');
  });

  it('gives a tie to the user', () => {
    expect(autoCameraMove({ ...idle, cameraRequestedAt: 100 }, 100)).toBe(
      'drop'
    );
    expect(autoCameraMove({ ...idle, cameraInputAt: 100 }, 100)).toBe('drop');
  });
});

describe('clear-stage requests', () => {
  const at = (id: number, since: number) => clearStageRequest(id, since);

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

  // Review of #2712: the list without a withdrawn request renders a frame
  // or more later; a frame queued with the old list must see it gone.
  it('owes nothing for a request marked withdrawn, still listed', () => {
    const first = at(1, 10);
    const second = at(2, 20);
    const requests = [first, second];
    withdraw(second);
    expect(second.withdrawn).toBe(true);
    expect(pendingClearStage(requests, 0)).toEqual({ since: 10 });
    withdraw(first);
    expect(pendingClearStage(requests, 0)).toBeNull();
  });

  // The iPhone simulator review: a phone's side sheet closed or turned
  // upright asks for the room it took back.
  it('gives room back only when every owed request gives it back', () => {
    const back = clearStageRequest(2, 20, true);
    expect(back.giveBack).toBe(true);
    expect(at(1, 10).giveBack).toBeUndefined();
    expect(pendingClearStage([at(1, 10), back], 1)).toEqual({
      since: 20,
      giveBack: true
    });
    // A request for room outranks it: the stage is cleared as asked.
    const owed = pendingClearStage([at(1, 10), back, at(3, 15)], 1);
    expect(owed).toEqual({ since: 20 });
    expect(owed?.giveBack).toBeUndefined();
    // Withdrawn, the request for room no longer outranks it.
    const covering = at(3, 15);
    withdraw(covering);
    expect(pendingClearStage([back, covering], 1)?.giveBack).toBe(true);
  });

  // The iPhone 17 Pro Max simulator review: Fit pressed beside the side
  // sheet, then the phone turned upright, left the model off the screen.
  it('looks for a model left off the screen when any owed request does', () => {
    const turn = clearStageRequest(2, 0, false, true);
    expect(turn.rescue).toBe(true);
    expect(at(1, 10).rescue).toBeUndefined();
    expect(pendingClearStage([turn], 0)).toEqual({ since: 0, rescue: true });
    // With a request for room, still wanted as late as the newest.
    expect(pendingClearStage([at(1, 10), turn], 0)).toEqual({
      since: 10,
      rescue: true
    });
    // Beside room given back, it no longer only gives room back.
    const back = clearStageRequest(3, 20, true);
    expect(pendingClearStage([turn, back], 0)).toEqual({
      since: 20,
      rescue: true
    });
    withdraw(turn);
    expect(pendingClearStage([turn, back], 0)).toEqual({
      since: 20,
      giveBack: true
    });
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
