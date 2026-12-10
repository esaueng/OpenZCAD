import { StrictMode, createElement } from 'react';
import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import type {
  DrawRowRequest,
  DrawRowResult
} from '@openzcad/kernel-adapter/exact';
import { resetDrawRows, useDrawRows, type DrawRowAsk } from './drawRows';
import type { RequestDrawRow } from './rowBuild';

afterEach(resetDrawRows);

describe('useDrawRows', () => {
  it('asks again for a row whose request a Strict Mode replay aborted (#2855)', async () => {
    const document = createProjectDocument('Rows', toUserId('user'));
    const request: DrawRowRequest = { bodyIds: [], sections: [] };
    const asks = new Map<string, DrawRowAsk>([
      ['row_narrow|abc', { key: 'row_narrow|abc|ask', request }]
    ]);
    // Rejects once aborted, as the worker's request does; the request a
    // live hook asks answers that the row cannot be built.
    const requestDrawRow = vi.fn<RequestDrawRow>(
      (_document, _rowId, _ask, signal) =>
        new Promise<DrawRowResult>((resolve, reject) => {
          if (signal?.aborted) return reject(new Error('aborted'));
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
          queueMicrotask(() => {
            if (!signal?.aborted)
              resolve({
                kind: 'failed',
                stage: 'apply',
                reason: 'Narrow cannot be built.',
                transient: false
              } as unknown as DrawRowResult);
          });
        })
    );
    // Rendered, not `renderHook`'s wrapper: only a Strict Mode root replays
    // the effects here, aborting the first lifetime's request.
    const seen: { state?: string } = {};
    function Rows() {
      seen.state = useDrawRows(
        asks,
        true,
        document,
        requestDrawRow,
        '',
        0,
        1_000_000
      ).get('row_narrow|abc')?.state;
      return null;
    }
    render(createElement(StrictMode, null, createElement(Rows)));
    // The replay skipped the row while the aborted request held it: it is
    // asked again, and settles, instead of loading for ever.
    await waitFor(() => expect(seen.state).toBe('failed'));
    expect(requestDrawRow.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
