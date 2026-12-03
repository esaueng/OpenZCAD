import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
import {
  accountUploadFailureReason,
  isRetryableUploadFailure,
  isStorageQuotaRefusal,
  sourceUploadFailureReason
} from './sourceUploadFailure';

const MiB = 1024 * 1024;

const quota = () =>
  new ApiError(
    413,
    'Account storage limit reached.',
    'ARTIFACT_QUOTA_EXCEEDED',
    {
      error: 'Account storage limit reached.',
      code: 'ARTIFACT_QUOTA_EXCEEDED',
      limitBytes: 100 * MiB
    }
  );

describe('sourceUploadFailureReason', () => {
  it('says the storage allowance is full and how large the file is', () => {
    // The reported case: a 68 MiB STEP source against the
    // 100 MiB Free allowance read only "upload failed — try again".
    expect(sourceUploadFailureReason(quota(), 71_445_507)).toBe(
      'your account storage is full (100 MB allowance; this file is 68 MB); free space in Settings › Storage'
    );
    expect(isStorageQuotaRefusal(quota())).toBe(true);
  });

  it('reads a refusal body that arrived as a raw message', () => {
    const raw = new Error(
      JSON.stringify({
        error: 'Account storage limit reached.',
        code: 'ARTIFACT_QUOTA_EXCEEDED',
        limitBytes: 100 * MiB
      })
    );
    expect(sourceUploadFailureReason(raw)).toBe(
      'your account storage is full (100 MB allowance); free space in Settings › Storage'
    );
  });

  it('names an unreachable account rather than the browser’s fetch error', () => {
    expect(sourceUploadFailureReason(new TypeError('Failed to fetch'))).toBe(
      'the account could not be reached'
    );
  });

  it('keeps the server’s own words for other refusals', () => {
    expect(
      sourceUploadFailureReason(new ApiError(409, 'Upload session expired.'))
    ).toBe('Upload session expired');
    expect(sourceUploadFailureReason(new ApiError(500, ''))).toBe(
      'the account refused it (500)'
    );
  });

  it('does not suggest freeing space for a file larger than the allowance', () => {
    expect(sourceUploadFailureReason(quota(), 110 * MiB)).toBe(
      "this file (110 MB) is larger than your account's whole 100 MB storage allowance; it needs a larger allowance or a smaller file"
    );
  });

  it('does not show a proxy error page or trace verbatim', () => {
    expect(
      sourceUploadFailureReason(
        new ApiError(502, '<html><body>Bad gateway</body></html>')
      )
    ).toBe('the account had a server error (502); try again');
    expect(
      sourceUploadFailureReason(
        new ApiError(400, 'upstream failed\n  at handler (worker.js:1)')
      )
    ).toBe('the account refused it (400)');
  });

  it('does not show a proxy’s one-line plain-text body either', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('Request Entity Too Large', {
            status: 413,
            headers: { 'content-type': 'text/plain' }
          })
      )
    );
    const error = await api
      .uploadArtifactPart('us_proxy', 'mp_1', 1, new Blob(['x']), {
        projectId: 'proj_proxy',
        payload: 'plaintext'
      })
      .catch((caught: unknown) => caught);
    vi.unstubAllGlobals();
    expect(sourceUploadFailureReason(error)).toBe(
      'the account refused it (413)'
    );
  });

  it('names an expired upload session and a lost desktop connection', () => {
    expect(
      sourceUploadFailureReason(
        new ApiError(
          503,
          'Upload session was not found or expired.',
          'UPLOAD_SESSION_EXPIRED'
        )
      )
    ).toBe('the upload session ended before it finished; try again');
    // The macOS host's native transport rejects with a string.
    expect(accountUploadFailureReason('error sending request')).toBe(
      'the account could not be reached'
    );
  });

  it('stays quiet about failures that never reached the account', () => {
    expect(
      accountUploadFailureReason(
        new Error('Cloud archival needs an account project.')
      )
    ).toBeNull();
    expect(accountUploadFailureReason(quota(), 68 * MiB)).toContain(
      'storage is full'
    );
  });
});

describe('isRetryableUploadFailure', () => {
  it('does not retry a refusal that will answer the same way', () => {
    expect(isRetryableUploadFailure(quota())).toBe(false);
    expect(isRetryableUploadFailure(new ApiError(404, 'gone'))).toBe(false);
    // A 503 that names an expired session cannot recover on a re-send…
    expect(
      isRetryableUploadFailure(
        new ApiError(503, 'expired', 'UPLOAD_SESSION_EXPIRED')
      )
    ).toBe(false);
    // …but an ordinary storage outage still can.
    expect(
      isRetryableUploadFailure(
        new ApiError(503, 'Artifact storage is unavailable.')
      )
    ).toBe(true);
  });

  it('retries the network, the server, timeouts and rate limits', () => {
    expect(isRetryableUploadFailure(new TypeError('Failed to fetch'))).toBe(
      true
    );
    expect(isRetryableUploadFailure(new ApiError(503, 'busy'))).toBe(true);
    expect(isRetryableUploadFailure(new ApiError(408, 'slow'))).toBe(true);
    expect(isRetryableUploadFailure(new ApiError(429, 'later'))).toBe(true);
    expect(isRetryableUploadFailure(new Error('flaky'))).toBe(true);
  });
});

describe('upload routes', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('carry the refusal’s status and code instead of its raw JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: 'Account storage limit reached.',
              code: 'ARTIFACT_QUOTA_EXCEEDED',
              limitBytes: 100 * MiB
            }),
            { status: 413, headers: { 'content-type': 'application/json' } }
          )
      )
    );
    const error = await api
      .uploadArtifactPart('us_quota', 'mp_1', 1, new Blob(['x']), {
        projectId: 'proj_quota',
        payload: 'plaintext'
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 413,
      code: 'ARTIFACT_QUOTA_EXCEEDED',
      message: 'Account storage limit reached.'
    });
    expect(isRetryableUploadFailure(error)).toBe(false);
  });
});
