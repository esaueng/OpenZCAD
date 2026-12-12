import { useCallback, useRef, useState } from 'react';
import {
  addClearStageRequest,
  clearStageRequest,
  withdraw,
  withdrawClearStageRequest,
  type ClearStageRequest,
  type RequestClearStage
} from '../lib/autoCamera';

/**
 * The requests to keep the model in the clear stage (ModelViewer's
 * `clearStageRequests`), and the call that adds one. Each request is its
 * own record, so the sheet that asked can take it back (it closed, or
 * stopped standing over the stage) before it runs. Taking it back marks the
 * record at once, so a frame the viewer already queued for it sees it gone
 * before the list without it renders (review of #2712).
 */
export function useClearStageRequests(): [
  readonly ClearStageRequest[],
  RequestClearStage
] {
  const [requests, setRequests] = useState<readonly ClearStageRequest[]>([]);
  const seqRef = useRef(0);
  const request = useCallback<RequestClearStage>((options) => {
    seqRef.current += 1;
    // Read only as a number: a handler passed straight to an element gets
    // its event here.
    const since =
      typeof options?.since === 'number' ? options.since : performance.now();
    const record = clearStageRequest(
      seqRef.current,
      since,
      options?.giveBack === true,
      options?.rescue === true
    );
    setRequests((current) => addClearStageRequest(current, record));
    return () => {
      withdraw(record);
      setRequests((current) => withdrawClearStageRequest(current, record.id));
    };
  }, []);
  return [requests, request];
}
