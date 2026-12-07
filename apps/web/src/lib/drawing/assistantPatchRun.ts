/**
 * D06: the assistant's drawing-sheet proposals, previewed on the sheet in
 * Draw and applied as one step.
 *
 * These lived inline in `App.tsx`. Each began by loading
 * `./assistantPreflight`, which this module imports, so they load at that
 * same point instead of with the app: the entry chunk stays under its size
 * budget (scripts/report-bundle-sizes.mjs) by moving gesture-only code out.
 * The workspace keeps the edit check, the epoch, and the catch that turns a
 * failure (a load failure included) into the outcome it reports.
 */
import type { AnyCommand } from '@openzcad/command-system';
import type { CadPatchProposal } from '@openzcad/ai-contracts';
import type {
  DrawingAnnotation,
  DrawingSheetId,
  ProjectDocument
} from '@openzcad/shared';
import type { AssistantPreviewOutcome } from '../../components/assistant/AssistantPanel';
import type { LiveAgentCheck } from '../agent/liveAgentWorkspace';
import type { DrawingAssistantSource } from './assistantContext';
import {
  preflightDrawingPatch,
  previewedAutoDimensionCommands,
  type AutoDimensionPreview
} from './assistantPreflight';

/** What a drawing proposal reads from, and shows in, the workspace. */
export interface DrawingPatchHost {
  /** The project's document as it is now. */
  liveDocument(): ProjectDocument | undefined;
  /** The sheet on screen in Draw, or null outside Draw. */
  assistantSource(): DrawingAssistantSource | null;
  /** The auto-dimension plan the last preview kept for its Apply. */
  autoDimensionPreview: { current: AutoDimensionPreview | null };
  setDrawingPreview(
    preview: {
      sheetId: DrawingSheetId;
      annotations: DrawingAnnotation[];
      version: number;
    } | null
  ): void;
  setStatus(message: string): void;
  requestTransaction(label: string, commands: AnyCommand[]): boolean;
}

/**
 * Shows `proposal`'s annotations on its sheet. `stillCurrent` is false once
 * a newer preview replaced this one. Throws what the caller reports.
 */
export async function previewDrawingPatch(
  host: DrawingPatchHost,
  input: {
    current: ProjectDocument;
    proposal: CadPatchProposal;
    stillCurrent: () => boolean;
    /** L21: a connected agent's exact check, run in place of this one. */
    agentCheck?: () => Promise<LiveAgentCheck | null>;
  }
): Promise<AssistantPreviewOutcome> {
  const { current, proposal, stillCurrent, agentCheck } = input;
  if (!stillCurrent())
    return { ok: false, reason: 'A newer preview replaced this one.' };
  // L21: an agent's sheet check, which its own Apply commits.
  const agent = agentCheck && (await agentCheck())?.drawing;
  if (agentCheck && !agent)
    return { ok: false, reason: 'The agent withdrew this check.' };
  if (!stillCurrent())
    return { ok: false, reason: 'A newer preview replaced this one.' };
  const { sheet, leftOut, commands } =
    agent ?? preflightDrawingPatch(current, proposal, host.assistantSource());
  // Kept for Apply, which applies exactly this plan.
  host.autoDimensionPreview.current =
    !agent &&
    proposal.operations.some(
      (operation) => operation.kind === 'auto_dimension_drawing'
    )
      ? { proposal, document: current, commands }
      : null;
  host.setDrawingPreview({
    sheetId: sheet.sheetId,
    annotations: sheet.annotations ?? [],
    version: current.version
  });
  // An auto-dimension request says what its scope leaves out.
  host.setStatus(
    leftOut.length > 0
      ? `Previewing the proposed annotations. Left out: ${leftOut.join('; ')}.`
      : 'Previewing the proposed annotations.'
  );
  return { ok: true };
}

/**
 * Applies `proposal` to the sheet as `label`, exactly as previewed for an
 * auto-dimension request. Resolves whether it was applied; throws what the
 * caller reports.
 */
export function applyDrawingPatch(
  host: DrawingPatchHost,
  input: { current: ProjectDocument; proposal: CadPatchProposal; label: string }
): boolean {
  const { current, proposal, label } = input;
  const live = host.liveDocument();
  if (!live || live !== current)
    throw new Error(
      'The document changed while the proposal was checked. Review it again.'
    );
  const commands =
    previewedAutoDimensionCommands(
      proposal,
      host.autoDimensionPreview.current,
      current
    ) ??
    preflightDrawingPatch(current, proposal, host.assistantSource()).commands;
  const applied = host.requestTransaction(label, commands);
  if (applied) host.setDrawingPreview(null);
  return applied;
}
