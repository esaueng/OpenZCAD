import { useMemo, useState } from 'react';
import { Pin } from 'lucide-react';
import { commandFactories } from '@openzcad/command-system';
import {
  ownEntry,
  createId,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';
import type { AssemblyExecute } from '../../lib/assembly/assembleWorkspace';
import { assemblyName } from '../../lib/assembly/assemblyUi';
import { AssemblySheetClose } from './AssemblyFloat';

export interface AssemblyFirstRunCardProps {
  document: ProjectDocument;
  execute: AssemblyExecute;
  /** A notice after the components are made (the toast). */
  onAnnounce(message: string): void;
}

/** Bodies a component can be made from: shown, not consumed by a feature. */
export function assemblyCandidateBodies(
  document: ProjectDocument
): { bodyId: BodyId; name: string }[] {
  return document.bodyOrder.flatMap((bodyId) => {
    const body = ownEntry(document.derived.bodyRepresentations, bodyId);
    if (!body || body.consumed) return [];
    return [{ bodyId, name: assemblyName(body.name, 'Body') }];
  });
}

/**
 * Assemble's first run (AS01): no components yet, so the workspace offers to
 * make one per body, every body checked and the first one grounded. One
 * command, so a single undo takes the whole assembly back out.
 */
export function AssemblyFirstRunCard({
  document,
  execute,
  onAnnounce
}: AssemblyFirstRunCardProps) {
  const bodies = useMemo(() => assemblyCandidateBodies(document), [document]);
  const [excluded, setExcluded] = useState<ReadonlySet<BodyId>>(new Set());
  const [grounded, setGrounded] = useState<ReadonlySet<BodyId> | null>(null);
  // Grounds the first body until the user chooses otherwise.
  const groundedIds = grounded ?? new Set(bodies[0] ? [bodies[0].bodyId] : []);
  const chosen = bodies.filter((body) => !excluded.has(body.bodyId));
  const count = chosen.length;
  // Only a ticked body can be fixed: an unticked one is not added at all.
  const fixedIds = new Set(
    chosen.filter((b) => groundedIds.has(b.bodyId)).map((b) => b.bodyId)
  );

  const toggle = (
    set: ReadonlySet<BodyId>,
    bodyId: BodyId
  ): ReadonlySet<BodyId> => {
    const next = new Set(set);
    if (next.has(bodyId)) next.delete(bodyId);
    else next.add(bodyId);
    return next;
  };

  /**
   * Ticks or unticks a body. Unticking the only fixed one hands "fixed" to
   * the first body still ticked, so the assembly never starts with nothing
   * holding it (the user can still unfix that one on purpose).
   */
  const toggleIncluded = (bodyId: BodyId) => {
    const nextExcluded = toggle(excluded, bodyId);
    setExcluded(nextExcluded);
    if (!nextExcluded.has(bodyId) || !fixedIds.has(bodyId)) return;
    const remaining = bodies.filter((b) => !nextExcluded.has(b.bodyId));
    if (remaining.some((b) => fixedIds.has(b.bodyId))) return;
    const heir = remaining[0];
    const next = new Set(groundedIds);
    next.delete(bodyId);
    if (heir) next.add(heir.bodyId);
    setGrounded(next);
  };

  const create = () => {
    if (count === 0) return;
    const components = chosen.map((body) => ({
      componentId: createId<'AssemblyComponent'>('comp'),
      name: body.name,
      bodyId: body.bodyId,
      grounded: fixedIds.has(body.bodyId)
    }));
    if (!execute(commandFactories.addAssemblyComponents({ components })))
      return;
    const groundedCount = components.filter((c) => c.grounded).length;
    onAnnounce(
      count === 1
        ? `1 part · ${groundedCount} fixed. Next: add a second part to move it`
        : `${count} parts · ${groundedCount} fixed. Next: Make it move`
    );
  };

  return (
    <section
      className="assembly-first-run"
      aria-labelledby="assembly-first-run-title"
    >
      <div className="assembly-first-run-head">
        <h2 id="assembly-first-run-title" className="assembly-first-run-title">
          Start an assembly
        </h2>
        <AssemblySheetClose />
      </div>
      <p className="assembly-muted">
        {bodies.length === 0
          ? 'No bodies yet. Model one in Build first.'
          : bodies.length === 1
            ? 'Add this body as the first part. A joint needs a second one to move.'
            : 'Tick the bodies that are parts. Fixed parts stay put; joints move the rest.'}
      </p>
      {bodies.length === 0 ? null : (
        <>
          <ul className="assembly-first-run-list" aria-label="Bodies">
            {bodies.map((body) => {
              const included = !excluded.has(body.bodyId);
              const isGrounded = fixedIds.has(body.bodyId);
              return (
                <li key={body.bodyId} className="assembly-first-run-row">
                  <label className="assembly-check" title={body.name}>
                    <input
                      type="checkbox"
                      checked={included}
                      onChange={() => toggleIncluded(body.bodyId)}
                    />
                    <span className="assembly-first-run-name">{body.name}</span>
                  </label>
                  <button
                    type="button"
                    className={`assembly-fix${isGrounded ? ' is-fixed' : ''}`}
                    aria-pressed={isGrounded}
                    aria-label={`Fix ${body.name} in place`}
                    title={isGrounded ? 'Fixed in place' : 'Fix in place'}
                    disabled={!included}
                    onClick={() =>
                      setGrounded(toggle(groundedIds, body.bodyId))
                    }
                  >
                    <span>{isGrounded ? 'Fixed' : 'Fix'}</span>
                    <Pin size={13} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="assembly-first-run-foot">
            {count < bodies.length ? (
              <p className="assembly-muted">
                {count === 0
                  ? 'Tick a body to add it.'
                  : 'You can add the rest later.'}
              </p>
            ) : null}
            <button
              type="button"
              className="primary"
              disabled={count === 0}
              onClick={create}
            >
              Add {count} {count === 1 ? 'part' : 'parts'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
