import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  assemblyInterferenceOperands,
  normalizeDocument
} from '@openzcad/document-core';
import {
  requireExactBody, jointWorldFrames,
  solveAssembly,
  toUserId,
  transformPoint,
  type ProjectDocument,
  type Vector3
} from '@openzcad/shared';
import {
  buildDemoSeed,
  DEMO_DEFINITIONS,
  type DemoSeed
} from '../apps/web/src/lib/demos';

describe('shared scissors sample', () => {
  const definition = DEMO_DEFINITIONS.find((demo) => demo.key === 'scissors')!;
  let adapter: ExactKernelAdapter;
  let seed: DemoSeed;

  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
    seed = await buildDemoSeed(
      definition,
      toUserId('user_sample'),
      (document) => adapter.syncDocument(document)
    );
  }, 120_000);

  afterAll(() => adapter?.dispose());

  it('rebuilds the supplied editable geometry as three exact solids', () => {
    const { document } = seed;
    expect(document.name).toBe('Demo · Scissors');
    expect(document.units).toBe('mm');
    expect(document.featureOrder).toHaveLength(30);
    expect(document.sketchOrder).toHaveLength(11);
    expect(document.assets).toEqual({});
    expect(document.derived.warnings).toEqual([]);
    expect(document.derived.exportableBodyIds).toHaveLength(3);
    for (const id of document.derived.exportableBodyIds) {
      const body = document.derived.bodyRepresentations[id]!;
      expect(body.exportableStep).toBe(true);
      expect(body.meshReference).toBeUndefined();
      expect(requireExactBody(body).volume).toBeGreaterThan(0);
    }
    expect(normalizeDocument(document).assembly).toEqual(document.assembly);
  });

  it('preserves the working pivot and stores the complete assembly checkpoint', () => {
    const { document, saveStates } = seed;
    expect(
      document.assembly?.components.map(({ name, grounded }) => ({
        name,
        grounded
      }))
    ).toEqual([
      { name: 'Lower blade & finger loop', grounded: true },
      { name: 'Upper blade & thumb loop', grounded: false },
      { name: 'Captive pivot pin', grounded: true }
    ]);
    expect(document.assembly?.joints).toHaveLength(1);
    expect(document.assembly?.joints[0]).toMatchObject({
      // Named for what it is, not "Revolute 1" (review I61).
      name: 'Pivot',
      kind: 'revolute',
      values: [30],
      limits: [{ min: 0, max: 55 }]
    });
    expect(definition.revisions).toEqual([]);
    expect(saveStates).toHaveLength(1);
    expect(document.checkpoints).toHaveLength(1);
    expect(saveStates[0]?.assembly).toEqual(document.assembly);
    expect(saveStates[0]?.checkpoints).toEqual(document.checkpoints);
  });

  it('seeds independent copies with the current owner and deterministic identity', async () => {
    const next = await buildDemoSeed(
      definition,
      undefined,
      async () => seed.document.derived
    );
    for (const document of [seed.document, ...seed.saveStates, next.document]) {
      expect(document.projectId).toBe(definition.projectId);
      expect(document.nodes[document.rootNodeId]).toMatchObject({
        projectId: definition.projectId,
        name: definition.name
      });
      expect(document.editHistory).toBeUndefined();
    }
    expect(seed.document.ownerUserId).toBe('user_sample');
    expect(seed.saveStates[0]?.ownerUserId).toBe('user_sample');
    expect(next.document.ownerUserId).toBe('user_local_browser');
    next.document.assembly!.joints[0]!.values[0] = 10;
    expect(seed.document.assembly!.joints[0]!.values).toEqual([30]);
    const reset = await buildDemoSeed(
      definition,
      toUserId('user_sample'),
      async () => seed.document.derived
    );
    expect(reset.document.assembly!.joints[0]!.values).toEqual([30]);
  });

  it('opens the blades by spreading the finger loops, never crossing them', () => {
    const set = seed.document.assembly!;
    const joint = set.joints[0]!;
    const { min, max } = joint.limits[0]!;
    // The blades lie along +x from the pivot; the loops are on the -x side.
    // Mean of each loop part's vertices behind the pivot, in modelled space.
    function loopCentre(componentId: string): Vector3 {
      const component = set.components.find((c) => c.id === componentId)!;
      const { vertices } =
        seed.document.derived.bodyRepresentations[component.bodyId]!.mesh;
      const sum = { x: 0, y: 0, z: 0 };
      let count = 0;
      for (let i = 0; i < vertices.length; i += 3) {
        if (vertices[i]! >= -10) continue;
        sum.x += vertices[i]!;
        sum.y += vertices[i + 1]!;
        sum.z += vertices[i + 2]!;
        count += 1;
      }
      expect(count).toBeGreaterThan(0);
      return { x: sum.x / count, y: sum.y / count, z: sum.z / count };
    }
    const finger = joint.parent.componentId;
    const thumb = joint.child.componentId;
    const fingerLoop = loopCentre(finger);
    const thumbLoop = loopCentre(thumb);
    function gap(value: number): number {
      const poses = solveAssembly(set, new Map([[joint.id, [value]]])).poses;
      const a = transformPoint(poses.get(finger)!, fingerLoop);
      const b = transformPoint(poses.get(thumb)!, thumbLoop);
      return Math.hypot(a.x - b.x, a.y - b.y);
    }
    // Closed at 0: the loops sit apart, and opening only spreads them.
    expect(min).toBe(0);
    const steps = 11;
    let previous = gap(min);
    for (let step = 1; step <= steps; step += 1) {
      const next = gap(min + ((max - min) * step) / steps);
      expect(next).toBeGreaterThan(previous);
      previous = next;
    }
    expect(gap(max)).toBeGreaterThan(gap(min) * 1.5);
  });

  // #1631: the pivot's child frame sat on the upper blade's top bore edge
  // (z 4.85) and the parent's on the lower blade's bottom edge (z 0), so
  // the joint dropped the upper blade 4.85 mm through the pin's head.
  it('keeps the blades and the captive pin apart through the whole swing', async () => {
    const set = seed.document.assembly!;
    const joint = set.joints[0]!;
    const { min, max } = joint.limits[0]!;
    // The clearances the sweep relies on, read from the modelled meshes:
    // the exact check's "clear" alone may leave contact unknown.
    function zRange(componentId: string, outside = 0) {
      const component = set.components.find((c) => c.id === componentId)!;
      const { vertices } =
        seed.document.derived.bodyRepresentations[component.bodyId]!.mesh;
      const below: number[] = [];
      const above: number[] = [];
      let low = Infinity;
      let high = -Infinity;
      for (let i = 0; i < vertices.length; i += 3) {
        const z = vertices[i + 2]!;
        if (Math.hypot(vertices[i]!, vertices[i + 1]!) <= outside) continue;
        low = Math.min(low, z);
        high = Math.max(high, z);
        (z < 2.4 ? below : above).push(z);
      }
      return { low, high, below, above };
    }
    const lower = zRange(joint.parent.componentId);
    const upper = zRange(joint.child.componentId);
    const pin = set.components.find(
      (c) =>
        c.id !== joint.parent.componentId && c.id !== joint.child.componentId
    )!;
    // The pin's head and cap: wider than the Ø6.2 bores they retain.
    const collars = zRange(pin.id, 3.2);
    expect(upper.low - lower.high).toBeGreaterThanOrEqual(0.05 - 1e-6);
    expect(lower.low - Math.max(...collars.below)).toBeGreaterThanOrEqual(
      0.6 - 1e-6
    );
    expect(Math.min(...collars.above) - upper.high).toBeGreaterThanOrEqual(
      0.2 - 1e-6
    );
    const angles = [min, 12, 30, 42, max];
    for (const angle of angles) {
      const posed: ProjectDocument = {
        ...seed.document,
        assembly: {
          ...set,
          joints: [{ ...joint, values: [angle] }]
        }
      };
      const solution = solveAssembly(posed.assembly!);
      // Coaxial, and seated where it was modelled: the frames meet.
      const frames = jointWorldFrames(solution, posed.assembly!.joints[0]!)!;
      expect(frames.child.origin.x).toBeCloseTo(frames.parent.origin.x, 9);
      expect(frames.child.origin.y).toBeCloseTo(frames.parent.origin.y, 9);
      expect(frames.child.origin.z).toBeCloseTo(frames.parent.origin.z, 9);
      const upper = solution.poses.get(joint.child.componentId)!;
      expect(transformPoint(upper, { x: 0, y: 0, z: 2.45 }).z).toBeCloseTo(
        2.45,
        9
      );

      const { operands, missing } = assemblyInterferenceOperands(
        posed,
        () => true
      );
      expect(missing).toEqual([]);
      const report = await adapter.assemblyInterference(posed, operands);
      expect(report.missing).toEqual([]);
      expect(report.pairs).toHaveLength(3);
      for (const pair of report.pairs) {
        // Proven clear, and not merely touching: the blades keep their
        // 0.05 mm gap and the pin its head and cap clearances.
        expect({
          angle,
          pair: [pair.a, pair.b],
          verdict: pair.verdict.kind
        }).toEqual({ angle, pair: [pair.a, pair.b], verdict: 'clear' });
        if (pair.verdict.kind === 'clear') {
          expect(pair.verdict.touching).not.toBe(true);
        }
      }
    }
  }, 240_000);
});
