import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * L21: the agent's preview runs through `handlePreviewPatch` in `App.tsx`,
 * which shares its epoch, preview document and status with the in-app
 * assistant. A check the agent's session discarded (it resolves null) must
 * leave all three alone: review of #2714 found an older, discarded agent
 * check cancelling a newer assistant preview by bumping the shared epoch,
 * and a late refusal clearing a saved-version preview. The handler lives in
 * the App component, so its contract is held on the source, as
 * `statusRefusalSources.test.ts` holds the refusal sources.
 */
const app = readFileSync(resolve(__dirname, '../../App.tsx'), 'utf8');

/** The source of the function or member that starts at `start`. */
function blockFrom(start: string, end: string): string {
  const at = app.indexOf(start);
  expect(at, start).toBeGreaterThan(-1);
  const stop = app.indexOf(end, at + start.length);
  expect(stop, end).toBeGreaterThan(at);
  return app.slice(at, stop);
}

describe('the agent preview path in App.tsx', () => {
  it('returns on a discarded agent check before changing what is shown', () => {
    const handler = blockFrom(
      'async function handlePreviewPatch(',
      'function handleApplyPatch('
    );
    const checked = handler.indexOf('await (agentCheck?.() ??');
    expect(checked).toBeGreaterThan(-1);
    const after = handler.slice(checked);
    const discarded = after.search(/if \(!preflight\)\s*return/);
    expect(discarded).toBeGreaterThan(-1);
    // Nothing between the awaited check and its discard return touches the
    // shared epoch, preview document or status.
    const between = after.slice(0, discarded);
    expect(between).not.toMatch(
      /aiPreviewEpochRef\.current\s*(\+\+|\+=|=)|setPreviewDoc|setStatus|setDrawingPreview|setClearStageRequest/
    );
  });

  it('hands the agent check to the preview path without touching the epoch', () => {
    const host = blockFrom(
      'liveAgentHostRef.current = {',
      'apply: ({ base, proposal, commands, label })'
    );
    const preview = host.slice(host.indexOf('preview:'));
    expect(preview).toMatch(/handlePreviewPatch\(proposal, check\)/);
    expect(preview).not.toMatch(/aiPreviewEpochRef/);
  });
});
