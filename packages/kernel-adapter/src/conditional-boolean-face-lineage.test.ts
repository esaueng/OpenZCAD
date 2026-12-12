/**
 * #3253: a face picked while a conditional Boolean (`activeWhen`) is off went
 * stale when the Boolean turned on, even when the cut left that face exactly
 * as it was. Off, the Boolean passes its first operand through, so the face
 * keeps the operand's own name; on, it republishes the same face under its own
 * feature as `boolean.face.operand.0.<that name>`. Neither name matched the
 * other, and the face is named, so the exact-hash fallback for unnamed faces
 * did not apply either: "The selected face lineage no longer exists".
 *
 * The resolver now treats the two names as one face when they differ only by
 * a Boolean's operand-slot prefix and the face's exact witness is unchanged. A
 * face the cut does change keeps refusing.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  requireExactBody,
  toUserId,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';

import { createExactKernelAdapter, type ExactKernelAdapter } from './exact';

type Target = { kind: 'box' } | { kind: 'cylinder' } | { kind: 'cone' };

describe(
  'a face picked across a conditional Boolean toggle (#3253)',
  { timeout: 180_000 },
  () => {
    let kernel: ExactKernelAdapter;

    beforeAll(async () => {
      kernel = await createExactKernelAdapter();
    });

    afterAll(() => {
      kernel.dispose();
    });

    async function rebuilt(manager: CommandManager): Promise<ProjectDocument> {
      return manager.commitDerivedState(
        await kernel.syncDocument(manager.document)
      );
    }

    function setOn(manager: CommandManager, on: 0 | 1) {
      manager.execute(
        commandFactories.setParameter({ name: 'on', expression: String(on) })
      );
    }

    /**
     * The issue's model: a target minus an r3 × 40 bore at z −15, the cut
     * active only while `on` is nonzero. The box is 20 × 20 × 10; the
     * frustum (r12 → r6 × 30) is bored down its axis and the cylinder
     * (r10 × 20) beside it, so their walls are left alone.
     */
    function conditionalCut(on: 0 | 1, target: Target) {
      const manager = new CommandManager(
        createProjectDocument('Conditional cut', toUserId('user_3253'))
      );
      setOn(manager, on);
      manager.execute(
        commandFactories.addPrimitive(
          target.kind === 'box'
            ? {
                name: 'Block',
                primitiveKind: 'box',
                dimensions: { width: 20, depth: 20, height: 10 }
              }
            : target.kind === 'cylinder'
              ? {
                  name: 'Post',
                  primitiveKind: 'cylinder',
                  dimensions: { radius: 10, height: 20 }
                }
              : {
                  name: 'Fitting',
                  primitiveKind: 'cone',
                  dimensions: { bottomRadius: 12, topRadius: 6, height: 30 }
                }
        )
      );
      const base = manager.document.bodyOrder.at(-1)!;
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Bore',
          primitiveKind: 'cylinder',
          dimensions: { radius: 3, height: 40 }
        })
      );
      const bore = manager.document.bodyOrder.at(-1)!;
      manager.execute(
        commandFactories.transformBody({
          name: 'Place bore',
          targetBodyId: bore,
          // Off the post's axis: a coaxial bore makes the kernel move the
          // wall's seam, and the witness follows its vertices.
          translation: { x: target.kind === 'cylinder' ? 4 : 0, y: 0, z: -15 }
        })
      );
      manager.execute(
        commandFactories.booleanBodies({
          name: 'Cut',
          operation: 'subtract',
          targetBodyIds: [base, bore],
          activeWhen: 'on'
        })
      );
      return { manager, body: manager.document.bodyOrder.at(-1)! };
    }

    function face(
      document: ProjectDocument,
      bodyId: BodyId,
      lineageName: RegExp
    ) {
      const faces =
        document.derived.bodyRepresentations[bodyId]?.topology?.faces ?? [];
      const matches = faces.filter((entry) =>
        lineageName.test(entry.reference?.lineageName ?? '')
      );
      expect(matches).toHaveLength(1);
      return matches[0]!;
    }

    function thicken(
      manager: CommandManager,
      bodyId: BodyId,
      picked: ReturnType<typeof face>
    ) {
      manager.execute(
        commandFactories.thickenFace({
          name: 'T',
          targetBodyId: bodyId,
          faceHash: picked.hash,
          faceReference: picked.reference,
          thickness: 2
        })
      );
    }

    /** Every build message: a stale pick is reported in `warnings`. */
    function problems(document: ProjectDocument): string[] {
      return [
        ...document.derived.warnings,
        ...(document.derived.featureWarnings ?? []).map(
          (warning) => warning.message
        )
      ];
    }

    function thickened(document: ProjectDocument) {
      const shell = listFeaturesInOrder(document).at(-1)!;
      return requireExactBody(
        document.derived.bodyRepresentations[shell.bodyId!]!
      );
    }

    /** The same face picked afresh with the cut in its final state. */
    async function control(on: 0 | 1, target: Target, name: RegExp) {
      const { manager, body } = conditionalCut(on, target);
      const fresh = await rebuilt(manager);
      thicken(manager, body, face(fresh, body, name));
      const built = await rebuilt(manager);
      expect(problems(built)).toEqual([]);
      return thickened(built);
    }

    async function expectMatchesControl(
      document: ProjectDocument,
      on: 0 | 1,
      target: Target,
      name: RegExp
    ) {
      const actual = thickened(document);
      const expected = await control(on, target, name);
      expect(actual.volume).toBeCloseTo(expected.volume, 6);
      for (const axis of ['x', 'y', 'z'] as const) {
        expect(actual.bbox.min[axis]).toBeCloseTo(expected.bbox.min[axis], 6);
        expect(actual.bbox.max[axis]).toBeCloseTo(expected.bbox.max[axis], 6);
      }
    }

    const cases: ReadonlyArray<{
      readonly label: string;
      readonly target: Target;
      readonly base: string;
    }> = [
      {
        label: 'a flat box face',
        target: { kind: 'box' },
        base: 'primitive.box.face.y-max'
      },
      {
        label: 'a cylinder wall',
        target: { kind: 'cylinder' },
        base: 'primitive.cylinder.face.wall'
      },
      {
        label: 'a cone wall (#2200)',
        target: { kind: 'cone' },
        base: 'primitive.cone.face.wall'
      }
    ];

    for (const { label, target, base } of cases) {
      const operandName = new RegExp(
        `^boolean\\.face\\.operand\\.0\\.${base.replaceAll('.', '\\.')}$`
      );
      const ownName = new RegExp(`^${base.replaceAll('.', '\\.')}$`);

      it(`keeps ${label} picked while the cut is off when it turns on`, async () => {
        const { manager, body } = conditionalCut(0, target);
        const off = await rebuilt(manager);
        const picked = face(off, body, ownName);
        thicken(manager, body, picked);
        expect(problems(await rebuilt(manager))).toEqual([]);

        setOn(manager, 1);
        const on = await rebuilt(manager);
        // The cut renamed the face, and left it exactly as it was.
        expect(face(on, body, operandName).hash).toBe(picked.hash);
        expect(problems(on)).toEqual([]);
        await expectMatchesControl(on, 1, target, operandName);

        // And back off again.
        setOn(manager, 0);
        const offAgain = await rebuilt(manager);
        expect(problems(offAgain)).toEqual([]);
        await expectMatchesControl(offAgain, 0, target, ownName);
      });

      it(`keeps ${label} picked while the cut is on when it turns off`, async () => {
        const { manager, body } = conditionalCut(1, target);
        const on = await rebuilt(manager);
        const picked = face(on, body, operandName);
        thicken(manager, body, picked);
        expect(problems(await rebuilt(manager))).toEqual([]);

        setOn(manager, 0);
        const off = await rebuilt(manager);
        expect(face(off, body, ownName).hash).toBe(picked.hash);
        expect(problems(off)).toEqual([]);
        await expectMatchesControl(off, 0, target, ownName);
      });
    }

    it('still refuses a face the cut changes', async () => {
      const { manager, body } = conditionalCut(0, { kind: 'box' });
      const off = await rebuilt(manager);
      // The bore runs through the block's floor.
      const floor = face(off, body, /^primitive\.box\.face\.z-min$/);
      thicken(manager, body, floor);
      expect(problems(await rebuilt(manager))).toEqual([]);

      setOn(manager, 1);
      const on = await rebuilt(manager);
      const cutFloor = face(
        on,
        body,
        /^boolean\.face\.operand\.0\.primitive\.box\.face\.z-min$/
      );
      expect(cutFloor.hash).not.toBe(floor.hash);
      expect(problems(on)).toEqual([
        expect.stringMatching(/Thicken face is stale/)
      ]);
    });

    it("never moves a pick onto the tool's cavity wall", async () => {
      // Review of #3253: the block grows when the cut turns on, so its x-max
      // moves away, and the tool's x-max (the cavity wall) takes the block's
      // old place with the same unoriented witness.
      const manager = new CommandManager(
        createProjectDocument('Growing block', toUserId('user_3253b'))
      );
      setOn(manager, 0);
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Block',
          primitiveKind: 'box',
          dimensions: { width: '4 + 8 * on', height: 10, depth: '4 + 8 * on' }
        })
      );
      const block = manager.document.bodyOrder.at(-1)!;
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Slot',
          primitiveKind: 'box',
          dimensions: { width: 2, height: 10, depth: 4 }
        })
      );
      const slot = manager.document.bodyOrder.at(-1)!;
      manager.execute(
        commandFactories.transformBody({
          name: 'Place slot',
          targetBodyId: slot,
          translation: { x: 2, y: 0, z: 0 }
        })
      );
      manager.execute(
        commandFactories.booleanBodies({
          name: 'Cut',
          operation: 'subtract',
          targetBodyIds: [block, slot],
          activeWhen: 'on'
        })
      );
      const body = manager.document.bodyOrder.at(-1)!;
      const off = await rebuilt(manager);
      const side = face(off, body, /^primitive\.box\.face\.x-max$/);
      thicken(manager, body, side);
      expect(problems(await rebuilt(manager))).toEqual([]);

      setOn(manager, 1);
      const on = await rebuilt(manager);
      // The trap is real: the cavity wall carries the saved witness.
      expect(
        face(
          on,
          body,
          /^boolean\.face\.operand\.1\.primitive\.box\.face\.x-max$/
        ).hash
      ).toBe(side.hash);
      expect(problems(on)).toEqual([
        expect.stringMatching(/Thicken face is stale/)
      ]);
    });
  }
);
