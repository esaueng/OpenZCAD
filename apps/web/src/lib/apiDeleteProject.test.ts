import { afterEach, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
import { desktopFetch } from './desktopBridge';

vi.mock('./desktopBridge', () => ({ desktopFetch: vi.fn() }));

afterEach(() => vi.clearAllMocks());

const sent = () => vi.mocked(desktopFetch).mock.calls[0]!;

it('deletes unconditionally with no body, as ever', async () => {
  vi.mocked(desktopFetch).mockResolvedValue(
    new Response(null, { status: 204 })
  );
  await api.deleteProject('proj_a');
  expect(sent()).toEqual([
    '/api/projects/proj_a',
    { method: 'DELETE', credentials: 'same-origin' }
  ]);
});

it('names the document it expects, and reports the refusal by its code (#3159)', async () => {
  vi.mocked(desktopFetch).mockResolvedValue(
    Response.json(
      { error: 'Newer.', code: 'REVISION_CONFLICT', currentVersion: 4 },
      { status: 409 }
    )
  );
  const refusal: unknown = await api
    .deleteProject('proj_a', {
      expectedVersion: 3,
      expectedUpdatedAt: '2026-12-01T00:00:00.000Z'
    })
    .catch((error: unknown) => error);
  expect(sent()[1]).toMatchObject({
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: '{"expectedVersion":3,"expectedUpdatedAt":"2026-12-01T00:00:00.000Z"}'
  });
  expect(refusal).toBeInstanceOf(ApiError);
  expect(refusal).toMatchObject({
    status: 409,
    message: 'Newer.',
    code: 'REVISION_CONFLICT',
    details: { currentVersion: 4 }
  });
});
