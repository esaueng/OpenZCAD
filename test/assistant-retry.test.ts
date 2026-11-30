import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AssistantReplyCheckError,
  AssistantStreamError,
  formatCreditReset,
  RETRY_PENDING_DELAYS_MS,
  retryPrompt,
  streamAssistantReply
} from '../apps/web/src/lib/assistantStream';

/**
 * The browser half of the message's one free retry: what it retries, how it
 * names the charged message, what it tells the model, and when it asks for
 * the credits back.
 */

const input = {
  prompt: 'Make a box 20 wide',
  digest: {
    schemaVersion: 3,
    projectId: 'proj_retry',
    name: 'Retry',
    units: 'mm' as const,
    version: 1,
    parameters: [],
    features: [],
    bodies: [],
    warnings: []
  }
};

const FIRST = '11111111-1111-4111-8111-111111111111';
const SECOND = '22222222-2222-4222-8222-222222222222';

const patchReply = {
  replyKind: 'patch',
  proposal: {
    proposalId: 'proposal_retry',
    summary: 'Set width',
    assumptions: [],
    operations: [{ kind: 'set_parameter', name: 'width', expression: '20' }]
  },
  questions: null,
  message: null,
  readings: null
};

function stream(
  reply: unknown,
  requestId: string,
  credits?: 'charged' | 'retry'
): Response {
  // The Worker names the attempt in the stream as well as in headers,
  // which a native host does not forward.
  return new Response(
    `data: ${JSON.stringify({
      type: 'openzcad.attempt',
      requestId,
      ...(credits ? { charge: credits } : {})
    })}\n\ndata: ${JSON.stringify({
      type: 'response.completed',
      response: { status: 'completed', output_text: JSON.stringify(reply) }
    })}\n\n`,
    {
      headers: {
        'content-type': 'text/event-stream',
        'x-openzcad-request-id': requestId,
        ...(credits ? { 'x-openzcad-credits': credits } : {})
      }
    }
  );
}

function errorResponse(
  status: number,
  body: Record<string, unknown>,
  requestId?: string
): Response {
  return Response.json(body, {
    status,
    headers: requestId ? { 'x-openzcad-request-id': requestId } : {}
  });
}

function urlOf(url: RequestInfo | URL): string {
  return typeof url === 'string'
    ? url
    : url instanceof URL
      ? url.href
      : url.url;
}

interface Sent {
  url: string;
  headers: Headers;
  /** The retry binding, from the query. */
  query: Record<string, string>;
  body: Record<string, unknown>;
}

function serve(...responses: (() => Response)[]) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      sent.push({
        url: urlOf(url),
        headers: new Headers(init?.headers),
        query: Object.fromEntries(
          new URL(urlOf(url), 'https://openzcad.test').searchParams
        ),
        body: init?.body
          ? (JSON.parse(init.body as string) as Record<string, unknown>)
          : {}
      });
      if (urlOf(url).endsWith('/api/assistant/credits/refunds')) {
        return Response.json({ refunded: true });
      }
      const next = responses.shift();
      if (!next) throw new Error('unexpected request');
      return next();
    })
  );
  return sent;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the message’s one free retry', () => {
  it('retries a provider failure, naming the charged message', async () => {
    const sent = serve(
      () =>
        errorResponse(
          504,
          { error: 'Stalled.', code: 'AI_UPSTREAM_STALLED' },
          FIRST
        ),
      () => stream(patchReply, SECOND)
    );
    await expect(streamAssistantReply(input)).resolves.toMatchObject({
      kind: 'patch'
    });
    expect(sent).toHaveLength(2);
    expect(sent[0]!.query).toEqual({});
    expect(sent[0]!.body.retryAttempt).toBe(0);
    expect(sent[1]!.query).toEqual({ retryOf: FIRST, retryReason: 'provider' });
    // Nothing the body's exact field list (an encrypted project's consent)
    // does not name.
    expect(sent[1]!.body).not.toHaveProperty('retryOf');
    expect(sent[1]!.body).toMatchObject({
      retryAttempt: 1,
      // A provider failure retries the request unchanged.
      prompt: input.prompt
    });
  });

  it('retries a preflight refusal with the failure appended', async () => {
    const sent = serve(
      () => stream(patchReply, FIRST),
      () => stream(patchReply, SECOND)
    );
    const check = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: new Error(
          'The proposed change did not pass exact geometry preflight.'
        ),
        feedback: 'Unknown identifier "wall_t".'
      })
      .mockResolvedValueOnce({ ok: true });
    await expect(streamAssistantReply(input, { check })).resolves.toMatchObject(
      {
        kind: 'patch'
      }
    );
    expect(check).toHaveBeenCalledTimes(2);
    expect(sent[1]!.query).toEqual({
      retryOf: FIRST,
      retryReason: 'preflight',
      // Says the failure was appended, so the Worker quotes it as untrusted
      // error text instead of the user's words.
      retryFeedback: 'appended'
    });
    expect(sent[1]!.body.prompt).toBe(
      `${input.prompt}\n\nThe previous reply failed: Unknown identifier "wall_t".\nRegenerate the complete reply.`
    );
    // Nothing failed in the end: no refund.
    expect(sent.some((request) => request.url.includes('refunds'))).toBe(false);
  });

  it('marks no feedback when the failure did not fit beside the prompt', async () => {
    // Review round 4, finding 1: the Worker reads failure text off a retry's
    // prompt only where the browser says it appended some, so a prompt
    // resent unchanged still matches its charged message.
    const long = { ...input, prompt: 'x'.repeat(3_990) };
    const sent = serve(
      () => stream(patchReply, FIRST),
      () => stream(patchReply, SECOND)
    );
    const check = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: new Error('Refused.'),
        feedback: 'Unknown identifier "wall_t".'
      })
      .mockResolvedValueOnce({ ok: true });
    await expect(streamAssistantReply(long, { check })).resolves.toMatchObject({
      kind: 'patch'
    });
    expect(sent[1]!.body.prompt).toBe(long.prompt);
    expect(sent[1]!.query).toEqual({
      retryOf: FIRST,
      retryReason: 'preflight'
    });
  });

  it('asks for the credits back when the retry also fails preflight', async () => {
    const sent = serve(
      () => stream(patchReply, FIRST, 'charged'),
      () => stream(patchReply, SECOND, 'retry')
    );
    const failure = new Error(
      'The proposed change did not pass exact geometry preflight. Nothing was changed.'
    );
    const check = vi.fn().mockResolvedValue({
      ok: false,
      error: failure,
      feedback: 'Unknown identifier "wall_t".'
    });
    const error = await streamAssistantReply(input, { check }).catch(
      (caught: unknown) => caught
    );
    expect(error).toBeInstanceOf(AssistantReplyCheckError);
    // The panel shows the check's own message, unchanged.
    expect((error as Error).message).toBe(failure.message);
    const refund = sent.find((request) => request.url.includes('refunds'));
    expect(refund?.body).toEqual({ requestId: FIRST });
    expect(
      sent.filter((request) => request.url.includes('proposals'))
    ).toHaveLength(2);
  });

  it('asks for nothing back when no credits were charged', async () => {
    // A personal key, or a Worker without credits, charges nothing.
    const sent = serve(
      () => stream(patchReply, FIRST),
      () => stream(patchReply, SECOND)
    );
    const check = vi.fn().mockResolvedValue({
      ok: false,
      error: new Error('Refused.'),
      feedback: 'Unknown identifier "wall_t".'
    });
    await expect(streamAssistantReply(input, { check })).rejects.toThrow(
      'Refused.'
    );
    expect(sent).toHaveLength(2);
    expect(sent.some((request) => request.url.includes('refunds'))).toBe(false);
  });

  it('never retries a refusal the model cannot fix', async () => {
    const sent = serve(() => stream(patchReply, FIRST));
    const check = vi.fn().mockResolvedValue({
      ok: false,
      error: new Error('The document changed during exact AI preflight.')
    });
    await expect(streamAssistantReply(input, { check })).rejects.toThrow(
      'The document changed'
    );
    expect(sent).toHaveLength(1);
  });

  it('retries an invalid reply on the primary with what was wrong', async () => {
    const sent = serve(
      () => stream({ replyKind: 'patch' }, FIRST),
      () => stream(patchReply, SECOND)
    );
    await expect(streamAssistantReply(input)).resolves.toMatchObject({
      kind: 'patch'
    });
    expect(sent[1]!.query.retryReason).toBe('invalid');
    expect(String(sent[1]!.body.prompt)).toContain(
      'The previous reply failed: '
    );
  });

  it('shows the first failure when the Worker refuses the retry', async () => {
    serve(
      () =>
        errorResponse(
          502,
          { error: 'Provider down.', code: 'AI_UPSTREAM_ERROR' },
          FIRST
        ),
      () =>
        errorResponse(409, {
          error: 'Already retried.',
          code: 'AI_RETRY_NOT_ALLOWED'
        })
    );
    const error = await streamAssistantReply(input).catch(
      (caught: unknown) => caught
    );
    expect(error).toBeInstanceOf(AssistantStreamError);
    expect((error as AssistantStreamError).code).toBe(
      'AI_PROVIDER_UNAVAILABLE'
    );
    expect((error as Error).message).toContain('Provider down.');
  });

  it('asks again while the Worker says the first attempt is finishing', async () => {
    // Review round 2, finding 3: the Worker binds a retry only once the
    // first attempt has settled, which can trail the reply by a moment.
    const pending = () =>
      errorResponse(409, {
        error: 'The first attempt is still finishing.',
        code: 'AI_RETRY_PENDING',
        retryAfterSeconds: 1
      });
    const sent = serve(
      () =>
        errorResponse(
          502,
          { error: 'Provider down.', code: 'AI_UPSTREAM_ERROR' },
          FIRST
        ),
      pending,
      pending,
      () => stream(patchReply, SECOND, 'retry')
    );
    await expect(streamAssistantReply(input)).resolves.toMatchObject({
      kind: 'patch'
    });
    expect(sent).toHaveLength(4);
    for (const retry of sent.slice(1)) {
      expect(retry.query).toEqual({ retryOf: FIRST, retryReason: 'provider' });
      expect(retry.body.retryAttempt).toBe(1);
    }
  });

  it('gives up after a few tries, showing the first failure', async () => {
    const pending = () =>
      errorResponse(409, {
        error: 'The first attempt is still finishing.',
        code: 'AI_RETRY_PENDING'
      });
    const sent = serve(
      () =>
        errorResponse(
          502,
          { error: 'Provider down.', code: 'AI_UPSTREAM_ERROR' },
          FIRST
        ),
      ...Array.from(
        { length: RETRY_PENDING_DELAYS_MS.length + 1 },
        () => pending
      )
    );
    const error = await streamAssistantReply(input).catch(
      (caught: unknown) => caught
    );
    expect((error as AssistantStreamError).code).toBe(
      'AI_PROVIDER_UNAVAILABLE'
    );
    expect(sent).toHaveLength(RETRY_PENDING_DELAYS_MS.length + 2);
  });

  it('does not retry a month without credits', async () => {
    const credits = {
      used: 25,
      total: 25,
      remaining: 0,
      resetsAt: '2026-12-01T00:00:00.000Z',
      plan: 'free'
    };
    const sent = serve(() =>
      errorResponse(429, {
        error: 'Out of credits.',
        code: 'AI_CREDITS_EXHAUSTED',
        credits,
        resetsAt: credits.resetsAt
      })
    );
    const error = (await streamAssistantReply(input).catch(
      (caught: unknown) => caught
    )) as AssistantStreamError;
    expect(error.code).toBe('AI_CREDITS_EXHAUSTED');
    expect(error.credits).toEqual(credits);
    expect(error.message).toBe(
      `You've used this month's assistant credits. They reset on ${formatCreditReset(credits.resetsAt)}.`
    );
    // The reset is the 1st in UTC, whatever the viewer's zone.
    expect(formatCreditReset(credits.resetsAt)).toMatch(/\b1\b/);
    expect(sent).toHaveLength(1);
  });
});

describe('through a native host', () => {
  /**
   * The macOS bridge and the iPad proxy forward a response's status,
   * content type and body only, and a request's path, query, content type
   * and body: what the retry and refund need must survive that.
   */
  function nativeStream(
    reply: unknown,
    requestId: string,
    credits?: 'charged' | 'retry'
  ): () => Response {
    return () =>
      new Response(stream(reply, requestId, credits).body, {
        headers: { 'content-type': 'text/event-stream' }
      });
  }

  it('keeps the retry binding and the refund without headers', async () => {
    const sent = serve(
      nativeStream(patchReply, FIRST, 'charged'),
      nativeStream(patchReply, SECOND, 'retry')
    );
    const check = vi.fn().mockResolvedValue({
      ok: false,
      error: new Error('Refused.'),
      feedback: 'Unknown identifier "wall_t".'
    });
    await expect(streamAssistantReply(input, { check })).rejects.toThrow(
      'Refused.'
    );
    const proposals = sent.filter((request) =>
      request.url.includes('proposals')
    );
    expect(proposals).toHaveLength(2);
    expect(proposals[1]!.body.retryAttempt).toBe(1);
    expect(proposals[1]!.query).toEqual({
      retryOf: FIRST,
      retryReason: 'preflight',
      retryFeedback: 'appended'
    });
    const refund = sent.find((request) => request.url.includes('refunds'));
    expect(refund?.body).toEqual({ requestId: FIRST });
  });

  it('names the charged message of a provider error without headers', async () => {
    const sent = serve(
      () =>
        Response.json(
          {
            error: 'Provider down.',
            code: 'AI_UPSTREAM_ERROR',
            requestId: FIRST,
            charge: 'charged'
          },
          { status: 502 }
        ),
      nativeStream(patchReply, SECOND, 'retry')
    );
    await expect(streamAssistantReply(input)).resolves.toMatchObject({
      kind: 'patch'
    });
    expect(sent[1]!.body.retryAttempt).toBe(1);
    expect(sent[1]!.query).toEqual({ retryOf: FIRST, retryReason: 'provider' });
  });
});

describe('retry prompts', () => {
  it('never cut the user’s words and stay within the Worker’s limit', () => {
    expect(retryPrompt('Hi')).toBe('Hi');
    const long = 'x'.repeat(3_990);
    expect(retryPrompt(long, 'Unknown identifier')).toBe(long);
    const result = retryPrompt('Make it', 'y'.repeat(5_000));
    expect(result.startsWith('Make it\n\nThe previous reply failed: ')).toBe(
      true
    );
    expect(result.length).toBeLessThanOrEqual(4_000);
    // No longer than the Worker passes on (MAX_RETRY_FEEDBACK_LENGTH).
    expect(result.match(/y+…?/)![0].length).toBeLessThanOrEqual(800);
  });
});
