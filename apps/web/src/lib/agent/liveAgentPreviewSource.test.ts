import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * L21: the agent's preview runs through `handlePreviewPatch` in `App.tsx`
 * (its steps after the check in `aiPatchPreflight.ts`),
 * which shares its epoch, preview document and status with the in-app
 * assistant. A check the agent's session discarded (it resolves null) must
 * leave all three alone: review of #2714 found an older, discarded agent
 * check cancelling a newer assistant preview by bumping the shared epoch,
 * and a late refusal clearing a saved-version preview. The handler lives in
 * the App component, so its contract is held on the source, as
 * `statusRefusalSources.test.ts` holds the refusal sources.
 */
const app = readFileSync(resolve(__dirname, '../../App.tsx'), 'utf8');
/**
 * The sheet branch's body, in the module the gesture loads (#2861): App keeps the
 * epoch and hands it over as `stillCurrent`.
 */
const drawingRun = readFileSync(
  resolve(__dirname, '../drawing/assistantPreflight.ts'),
  'utf8'
);
/**
 * The model branch's steps after the check, in the module the check loads
 * (#2861): App keeps the epoch, the check and its failure report.
 */
const modelRun = readFileSync(
  resolve(__dirname, '../aiPatchPreflight.ts'),
  'utf8'
);

/** `showModelPatchPreview` in `aiPatchPreflight.ts`, up to the apply. */
function modelPreviewSource(): string {
  const at = modelRun.indexOf('export function showModelPatchPreview(');
  expect(at).toBeGreaterThan(-1);
  const stop = modelRun.indexOf('export async function applyModelPatch(', at);
  expect(stop).toBeGreaterThan(at);
  return modelRun.slice(at, stop);
}

/** App's host for it: the shared epoch, preview ref and token setter. */
function modelPatchHostSource(): string {
  return blockFrom(
    'function modelPatchHost(): AiPatchPreflight.ModelPatchHost {',
    'async function handlePreviewPatch('
  );
}

/** The drawing preview in `assistantPreflight.ts`, up to the apply. */
function drawingPreviewSource(): string {
  const at = drawingRun.indexOf('export async function previewDrawingPatch(');
  expect(at).toBeGreaterThan(-1);
  const stop = drawingRun.indexOf('export function applyDrawingPatch(', at);
  expect(stop).toBeGreaterThan(at);
  return drawingRun.slice(at, stop);
}

/** App's sheet branch of `handlePreviewPatch`, which hands over to it. */
function appDrawingBranch(): string {
  const handler = blockFrom(
    'async function handlePreviewPatch(',
    'function handleApplyPatch('
  );
  const at = handler.indexOf('if (isDrawingProposal(proposal)) {');
  expect(at).toBeGreaterThan(-1);
  const stop = handler.indexOf('if (drawingModeRef.current)\n      return {');
  expect(stop).toBeGreaterThan(at);
  return handler.slice(at, stop);
}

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
    // App awaits the check, returns on a discarded one, then awaits the
    // module that shows it (asked for beside the check) and hands the result
    // straight over; nothing in between changes what is shown.
    const checked = handler.search(/const preflight = await pending;/);
    expect(checked).toBeGreaterThan(-1);
    const withdrawn = handler.search(
      /const preflight = await pending;\s*if \(!preflight\)\s*return \{ ok: false, reason: 'The agent withdrew this check\.' \};\s*const run = await load;/
    );
    expect(withdrawn).toBe(checked);
    const handedOver = handler.indexOf(
      'return run.showModelPatchPreview(modelPatchHost(), {',
      checked
    );
    expect(handedOver).toBeGreaterThan(checked);
    expect(handler.slice(checked, handedOver)).not.toMatch(
      /aiPreviewEpochRef\.current\s*(\+\+|\+=|=)|setPreviewDoc|setStatus|setDrawingPreview|setClearStageRequest/
    );
    const run = modelPreviewSource();
    const discarded = run.search(/if \(!preflight\)\s*return/);
    expect(discarded).toBeGreaterThan(-1);
    // Nothing between the awaited check and its discard return touches the
    // shared epoch, preview document or status.
    const between = run.slice(0, discarded);
    expect(between).not.toMatch(
      /previewEpoch|setPreviewDoc|setStatus|setDrawingPreview|requestClearStage|assistantPreview/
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

  it('makes the agent wait while the assistant checks or shows a preview', () => {
    // An agent preview starting would take the shared epoch from the
    // assistant's check under way, or replace the proposal it shows.
    const handler = blockFrom(
      'async function handlePreviewPatch(',
      'function handleApplyPatch('
    );
    const assistantBranch = handler.slice(handler.indexOf('} else {'));
    expect(assistantBranch).toMatch(
      /assistantPreviewRef\.current\.checking \+= 1;[\s\S]*?preflightCadPatch\([\s\S]*?\.finally\(\(\) => \{\s*assistantPreviewRef\.current\.checking -= 1;/
    );
    // The shown candidate and its token are written through App's own ref
    // and setter.
    expect(modelPatchHostSource()).toMatch(
      /assistantPreview: assistantPreviewRef,\s*setAssistantPreviewToken,\s*setPreviewDoc,/
    );
    const shown = modelPreviewSource();
    expect(shown).toMatch(
      /host\.assistantPreview\.current\.shown = agentCheck\s*\?\s*null\s*:\s*preflight\.candidate;[\s\S]{0,700}?host\.setPreviewDoc\(preflight\.candidate\)/
    );
    // Between the check and a render that processes its candidate, the
    // render's `previewDoc` is still the last one: the handoff stays busy.
    // The token is queued in the same batch as the preview, so only a render
    // that processed the preview clears it; another render (a transition
    // resumed first) does not.
    // Each preview takes a fresh token: a reused one would let a render still
    // holding the previous preview clear the next one's handoff.
    expect(shown).toMatch(
      /const token = \+\+host\.assistantPreview\.current\.tokens;\s*host\.assistantPreview\.current\.unrendered = token;\s*host\.setAssistantPreviewToken\(token\);\s*\}\s*host\.setPreviewDoc\(preflight\.candidate\)/
    );
    const render = blockFrom(
      'const liveAgentHostRef = useRef<LiveAgentHost | null>(null);',
      'liveAgentHostRef.current = {'
    );
    expect(render).toMatch(
      /if \(assistantPreviewRef\.current\.unrendered === assistantPreviewToken\)\s*assistantPreviewRef\.current\.unrendered = 0;/
    );
    const busy = blockFrom('userBusy: () =>', 'editRefusal: (drawing) =>');
    expect(busy).toMatch(/assistantPreviewRef\.current\.checking > 0/);
    expect(busy).toMatch(/assistantPreviewRef\.current\.unrendered !== 0/);
    expect(busy).toMatch(/previewDoc === assistantPreviewRef\.current\.shown/);
  });

  it('shows nothing for a discarded agent sheet check, and keeps no auto-dimension plan for it', () => {
    // L21 B6: an agent's drawing check runs in the drawing branch, which
    // must return on a discarded (null) check before drawing a preview or a
    // status, and must not leave its plan for the assistant's Apply.
    expect(appDrawingBranch()).toMatch(
      /run\.previewDrawingPatch\(drawingPatchHost\(\), \{[\s\S]*agentCheck\s*\}\)/
    );
    const branch = drawingPreviewSource();
    const checked = branch.indexOf('await agentCheck()');
    expect(checked).toBeGreaterThan(-1);
    const discarded = branch.search(/if \(agentCheck && !agent\)\s*return/);
    expect(discarded).toBeGreaterThan(checked);
    expect(branch.slice(checked, discarded)).not.toMatch(
      /stillCurrent\s*=|setPreviewDoc|setStatus|setDrawingPreview/
    );
    expect(branch).toMatch(/host\.autoDimensionPreview\.current =\s*!agent &&/);
  });

  it('undoes for the agent only on the document it read, never past a parked refusal', () => {
    const undo = blockFrom(
      'undo: (expected) => {',
      'preflight: (base, proposal, derive)'
    );
    const guard = undo.indexOf(
      'managerRef.current?.document !== expected || shownParkedRefusal'
    );
    expect(guard).toBeGreaterThan(-1);
    expect(undo.indexOf('handleUndo()')).toBeGreaterThan(guard);
  });

  it('draws a sheet preview only on the document it was checked on', () => {
    // It replaces the sheet's annotations: over a later edit, or a copy
    // adopted at the same version (Use the cloud version), it would hide it.
    // A save keeps the version and the sheets, and keeps the preview.
    expect(app).toMatch(
      /const shownDrawingPreview =\s*drawingPreview\?\.version === doc\?\.version \? drawingPreview : null;/
    );
    expect(app).toMatch(/previewAnnotations=\{shownDrawingPreview\}/);
    expect(app).not.toMatch(/previewAnnotations=\{drawingPreview\}/);
    expect(drawingPreviewSource()).toMatch(
      /host\.setDrawingPreview\(\{\s*sheetId: sheet\.sheetId,\s*annotations: sheet\.annotations \?\? \[\],\s*version: current\.version\s*\}\)/
    );
    const hydrate = blockFrom(
      'function hydrateDocumentInner(',
      'setSelectedFeatureNode(null);'
    );
    // A preview still being checked (its module loading, its check under
    // way) was checked on the replaced document too: the epoch withdraws it.
    expect(hydrate).toMatch(
      /setDoc\(normalized\);\s*setPreviewDoc\(null\);[\s\S]*setDrawingPreview\(null\);\s*aiPreviewEpochRef\.current \+= 1;\s*$/
    );
    // The sheet branch rechecks the epoch after each await (the module's
    // load in App, the agent's check in the run), before it publishes
    // anything.
    const appBranch = appDrawingBranch();
    const imported = appBranch.indexOf(
      "await import('./lib/drawing/assistantPreflight')"
    );
    expect(imported).toBeGreaterThan(-1);
    expect(appBranch).toMatch(
      /stillCurrent: \(\) => epoch === aiPreviewEpochRef\.current/
    );
    const branch = drawingPreviewSource();
    const published = branch.indexOf('host.setDrawingPreview({');
    const checked = branch.indexOf('await agentCheck()');
    expect(checked).toBeGreaterThan(-1);
    // Once on arrival (the load App awaited), once after the agent's check.
    const loaded = branch.search(/if \(!stillCurrent\(\)\)/);
    expect(loaded).toBeGreaterThan(-1);
    expect(loaded).toBeLessThan(checked);
    const rechecked = branch.slice(checked).search(/if \(!stillCurrent\(\)\)/);
    expect(rechecked).toBeGreaterThan(-1);
    expect(checked + rechecked).toBeLessThan(published);
  });
});
