import { afterAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  transformBody
} from '@openzcad/document-core';
import { toUserId, type UnitSystem } from '@openzcad/shared';
import type { BodyMassProperties, ProjectDocument } from '@openzcad/shared';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';

/**
 * The full inertia tensor and principal axes against closed forms (F02).
 *
 * `test/body-mass-properties.test.ts` pins the centroid and the principal
 * moments; this file pins the other two thirds of the same kernel answer —
 * the six-component tensor about the centre of mass in model axes, and the
 * three directions the moments belong to. Every expectation is written out
 * from the geometry, never read back from the kernel, and the tensor, the
 * moments and the axes are tied together by the eigen-identity
 * T = R·diag(λ)·Rᵀ so the three cannot drift apart unnoticed.
 */

let adapter: ExactKernelAdapter | null = null;

afterAll(() => {
  adapter?.dispose();
  adapter = null;
});

async function massOf(document: ProjectDocument): Promise<BodyMassProperties> {
  adapter ??= await createExactKernelAdapter();
  await adapter.syncDocument(document);
  const bodyId = document.bodyOrder.at(-1)!;
  const result = adapter.readCurrentMassProperties({
    projectId: document.projectId,
    version: document.version,
    bodyId,
    epoch: adapter.currentMassPropertiesEpoch()!
  });
  expect(result.status).toBe('ready');
  if (result.status !== 'ready') throw new Error(result.reason);
  return result.properties;
}

function primitive(
  primitiveKind: 'box' | 'cylinder',
  dimensions: Record<string, number>,
  units: UnitSystem = 'mm'
): ProjectDocument {
  let doc = createProjectDocument('P', toUserId('user_inertia'), units);
  doc = addPrimitiveFeature(doc, {
    name: primitiveKind,
    primitiveKind,
    dimensions
  });
  return doc;
}

/** Relative closeness, so a tolerance means the same at every scale. */
function near(value: number, expected: number): number {
  return Math.abs(value - expected) / Math.abs(expected);
}

/**
 * Rebuilds the symmetric tensor from its eigen-answer and checks it against
 * the published six. `axes[k]` is the k-th column of R, paired with
 * `moments[k]` — the pairing the type contract promises.
 */
function expectEigenConsistent(mass: BodyMassProperties): void {
  const [iXX, iYY, iZZ, iXY, iXZ, iYZ] = mass.inertia;
  const tensor = [
    [iXX, iXY, iXZ],
    [iXY, iYY, iYZ],
    [iXZ, iYZ, iZZ]
  ];
  const axes = mass.principalAxes.map((axis) => [axis.x, axis.y, axis.z]);
  for (let row = 0; row < 3; row += 1) {
    for (let column = row; column < 3; column += 1) {
      let rebuilt = 0;
      for (let k = 0; k < 3; k += 1) {
        rebuilt +=
          mass.principalMoments[k]! * axes[k]![row]! * axes[k]![column]!;
      }
      const published = tensor[row]![column]!;
      const scale = Math.max(Math.abs(iXX), Math.abs(iYY), Math.abs(iZZ), 1);
      expect(
        Math.abs(rebuilt - published) / scale,
        `tensor[${row}][${column}]`
      ).toBeLessThan(1e-9);
    }
  }
}

function expectOrthonormalAxes(mass: BodyMassProperties): void {
  const axes = mass.principalAxes.map((axis) => [axis.x, axis.y, axis.z]);
  for (const [index, axis] of axes.entries()) {
    expect(
      near(Math.hypot(axis[0]!, axis[1]!, axis[2]!), 1),
      `axis ${index} unit length`
    ).toBeLessThan(1e-9);
  }
  for (const [left, right] of [
    [0, 1],
    [0, 2],
    [1, 2]
  ] as const) {
    const dot =
      axes[left]![0]! * axes[right]![0]! +
      axes[left]![1]! * axes[right]![1]! +
      axes[left]![2]! * axes[right]![2]!;
    expect(Math.abs(dot), `axes ${left}·${right}`).toBeLessThan(1e-9);
  }
}

describe('a box tensor', () => {
  it('matches I = m(b²+c²)/12 on the diagonal with vanishing products', async () => {
    // 20 × 10 × 4 about its own centre, unit density so m = V = 800.
    const mass = await massOf(
      primitive('box', { width: 20, height: 10, depth: 4 })
    );
    const volume = 800;
    const expected = {
      iXX: (volume * (10 ** 2 + 4 ** 2)) / 12,
      iYY: (volume * (20 ** 2 + 4 ** 2)) / 12,
      iZZ: (volume * (20 ** 2 + 10 ** 2)) / 12
    };
    expect(near(mass.inertia[0], expected.iXX)).toBeLessThan(1e-9);
    expect(near(mass.inertia[1], expected.iYY)).toBeLessThan(1e-9);
    expect(near(mass.inertia[2], expected.iZZ)).toBeLessThan(1e-9);
    const trace = expected.iXX + expected.iYY + expected.iZZ;
    for (const product of mass.inertia.slice(3)) {
      expect(Math.abs(product) / trace).toBeLessThan(1e-9);
    }
  }, 120_000);

  it('has the model axes as its principal axes, paired smallest-to-x', async () => {
    // Distinct side lengths so each eigen-direction is determined up to sign:
    // Ixx < Iyy < Izz, hence axis 0 is ±X, axis 1 ±Y, axis 2 ±Z. The sign of
    // an eigenvector is arbitrary, so only the absolute components are pinned.
    const mass = await massOf(
      primitive('box', { width: 20, height: 10, depth: 4 })
    );
    const [xAxis, yAxis, zAxis] = mass.principalAxes;
    for (const [axis, component] of [
      [xAxis, 'x'],
      [yAxis, 'y'],
      [zAxis, 'z']
    ] as const) {
      expect(Math.abs(axis[component])).toBeCloseTo(1, 6);
      for (const other of ['x', 'y', 'z'] as const) {
        if (other !== component) {
          expect(Math.abs(axis[other])).toBeLessThan(1e-6);
        }
      }
    }
    expectOrthonormalAxes(mass);
    expectEigenConsistent(mass);
  }, 120_000);

  it('reads the same closed form in an inch document', async () => {
    // The kernel integrates in document units: a 1 × 2 × 3 inch box has
    // volume 6 in³ and the same textbook tensor in in⁵, not a conversion of
    // the millimetre answer. SI conversion is the display layer's job.
    const mass = await massOf(
      primitive('box', { width: 1, height: 2, depth: 3 }, 'inch')
    );
    const volume = 6;
    expect(
      near(mass.inertia[0], (volume * (2 ** 2 + 3 ** 2)) / 12)
    ).toBeLessThan(1e-9);
    expect(
      near(mass.inertia[1], (volume * (1 ** 2 + 3 ** 2)) / 12)
    ).toBeLessThan(1e-9);
    expect(
      near(mass.inertia[2], (volume * (1 ** 2 + 2 ** 2)) / 12)
    ).toBeLessThan(1e-9);
    expectEigenConsistent(mass);
  }, 120_000);
});

describe('a cylinder tensor', () => {
  it('matches axial m·r²/2 and transverse m·(3r²+h²)/12', async () => {
    // r = 10, h = 20 about its own centre; the cylinder stands on Z.
    const mass = await massOf(
      primitive('cylinder', { radius: 10, height: 20 })
    );
    const volume = Math.PI * 100 * 20;
    const axial = (volume * 100) / 2;
    const transverse = (volume * (3 * 100 + 400)) / 12;
    expect(near(mass.inertia[0], transverse)).toBeLessThan(1e-9);
    expect(near(mass.inertia[1], transverse)).toBeLessThan(1e-9);
    expect(near(mass.inertia[2], axial)).toBeLessThan(1e-9);
    const trace = 2 * transverse + axial;
    for (const product of mass.inertia.slice(3)) {
      expect(Math.abs(product) / trace).toBeLessThan(1e-9);
    }
  }, 120_000);

  it('pairs the axial moment with the cylinder axis; the transverse pair stays orthonormal', async () => {
    // The two transverse moments are EQUAL, so their directions are
    // degenerate: any orthonormal pair across the axis is a correct answer,
    // and pinning one would pin eigensolver internals rather than geometry.
    const mass = await massOf(
      primitive('cylinder', { radius: 10, height: 20 })
    );
    expect(Math.abs(mass.principalAxes[0].z)).toBeCloseTo(1, 6);
    expectOrthonormalAxes(mass);
    expectEigenConsistent(mass);
  }, 120_000);
});

describe('tensor, moments and axes agree', () => {
  it('rebuilds the tensor from every body the suite measures', async () => {
    for (const document of [
      primitive('box', { width: 20, height: 20, depth: 20 }),
      primitive('box', { width: 20, height: 10, depth: 4 }),
      primitive('cylinder', { radius: 10, height: 20 })
    ]) {
      expectEigenConsistent(await massOf(document));
    }
  }, 180_000);
});

/**
 * #2353: a rotated body's products against the closed form R·D·Rᵀ.
 *
 * Every body above sits on the model axes, so its products are zero and a
 * reversed sign is invisible. Here the primitive is turned about two axes, so
 * all three products are large, and each is checked against the rotated
 * body-frame tensor written out from the geometry. `inertia` is the TENSOR
 * (`Ixy = −∫xy dm`), the matrix the panel prints and whose eigenpairs are the
 * published moments and axes; R·D·Rᵀ is exactly that matrix.
 *
 * R is built here as Rz·Ry·Rx from the three elementary turns, the order a
 * Move composes (`transformMatrix`). The centroid is checked against the same
 * R about an off-body pivot first, so a wrong R fails as a wrong centroid
 * rather than passing as a wrong tensor.
 */
type Matrix3 = [
  [number, number, number],
  [number, number, number],
  [number, number, number]
];

function multiply(left: Matrix3, right: Matrix3): Matrix3 {
  const out: Matrix3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0]
  ];
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      for (let k = 0; k < 3; k += 1) {
        out[row]![column]! += left[row]![k]! * right[k]![column]!;
      }
    }
  }
  return out;
}

function eulerRotation(degrees: { x: number; y: number; z: number }): Matrix3 {
  const [a, b, c] = [degrees.x, degrees.y, degrees.z].map(
    (value) => (value * Math.PI) / 180
  ) as [number, number, number];
  const rx: Matrix3 = [
    [1, 0, 0],
    [0, Math.cos(a), -Math.sin(a)],
    [0, Math.sin(a), Math.cos(a)]
  ];
  const ry: Matrix3 = [
    [Math.cos(b), 0, Math.sin(b)],
    [0, 1, 0],
    [-Math.sin(b), 0, Math.cos(b)]
  ];
  const rz: Matrix3 = [
    [Math.cos(c), -Math.sin(c), 0],
    [Math.sin(c), Math.cos(c), 0],
    [0, 0, 1]
  ];
  return multiply(rz, multiply(ry, rx));
}

/** R·diag(d)·Rᵀ: the body-frame principal tensor on model axes. */
function rotatedTensor(
  rotation: Matrix3,
  diagonal: readonly [number, number, number]
): Matrix3 {
  const scaled: Matrix3 = rotation.map((row) =>
    row.map((value, column) => value * diagonal[column]!)
  ) as Matrix3;
  const transposed = [0, 1, 2].map((row) =>
    [0, 1, 2].map((column) => rotation[column]![row]!)
  ) as Matrix3;
  return multiply(scaled, transposed);
}

const PIVOT = { x: 5, y: -4, z: 3 };

function placed(
  document: ProjectDocument,
  rotationDeg: { x: number; y: number; z: number }
): ProjectDocument {
  return transformBody(document, {
    name: 'Turn',
    targetBodyId: document.bodyOrder.at(-1)!,
    translation: { x: 0, y: 0, z: 0 },
    rotationDeg,
    pivot: PIVOT
  }).document;
}

/**
 * Pins the centroid at p + R·(c₀ − p), then all six tensor entries against
 * R·D·Rᵀ. Products are compared to the trace so each tolerance means the
 * same thing, and each is first required to be large enough that a reversed
 * sign could not hide inside that tolerance.
 */
function expectRotatedTensor(
  mass: BodyMassProperties,
  rotationDeg: { x: number; y: number; z: number },
  localCenter: readonly [number, number, number],
  diagonal: readonly [number, number, number]
): void {
  const rotation = eulerRotation(rotationDeg);
  const pivot = [PIVOT.x, PIVOT.y, PIVOT.z];
  const center = [0, 1, 2].map(
    (row) =>
      pivot[row]! +
      [0, 1, 2].reduce(
        (sum, k) => sum + rotation[row]![k]! * (localCenter[k]! - pivot[k]!),
        0
      )
  );
  expect(mass.centerOfMass.x).toBeCloseTo(center[0]!, 9);
  expect(mass.centerOfMass.y).toBeCloseTo(center[1]!, 9);
  expect(mass.centerOfMass.z).toBeCloseTo(center[2]!, 9);

  const expected = rotatedTensor(rotation, diagonal);
  const trace = diagonal[0] + diagonal[1] + diagonal[2];
  const [iXX, iYY, iZZ, iXY, iXZ, iYZ] = mass.inertia;
  for (const [label, published, closed] of [
    ['Ixx', iXX, expected[0][0]],
    ['Iyy', iYY, expected[1][1]],
    ['Izz', iZZ, expected[2][2]]
  ] as const) {
    expect(Math.abs(published - closed) / trace, label).toBeLessThan(1e-9);
  }
  for (const [label, published, closed] of [
    ['Ixy', iXY, expected[0][1]],
    ['Ixz', iXZ, expected[0][2]],
    ['Iyz', iYZ, expected[1][2]]
  ] as const) {
    expect(Math.abs(closed) / trace, `${label} is large`).toBeGreaterThan(0.01);
    expect(Math.abs(published - closed) / trace, label).toBeLessThan(1e-9);
  }
}

describe('a rotated tensor (#2353)', () => {
  // The issue's cylinder: r = 2.5, h = 7, standing on Z from the origin.
  const radius = 2.5;
  const height = 7;
  const cylinderVolume = Math.PI * radius ** 2 * height;
  const axial = (cylinderVolume * radius ** 2) / 2;
  const transverse = (cylinderVolume * (3 * radius ** 2 + height ** 2)) / 12;
  const cylinderCenter = [0, 0, height / 2] as const;
  const cylinderDiagonal = [transverse, transverse, axial] as const;

  // The issue's 4 × 6 × 2 box, its corner on the origin.
  const boxVolume = 4 * 6 * 2;
  const boxCenter = [2, 3, 1] as const;
  const boxDiagonal = [
    (boxVolume * (6 ** 2 + 2 ** 2)) / 12,
    (boxVolume * (4 ** 2 + 2 ** 2)) / 12,
    (boxVolume * (4 ** 2 + 6 ** 2)) / 12
  ] as const;

  it('has zero products when the turn is zero (control)', async () => {
    const none = { x: 0, y: 0, z: 0 };
    for (const [document, center, diagonal] of [
      [
        placed(primitive('cylinder', { radius, height }), none),
        cylinderCenter,
        cylinderDiagonal
      ],
      [
        placed(primitive('box', { width: 4, height: 6, depth: 2 }), none),
        boxCenter,
        boxDiagonal
      ]
    ] as const) {
      const mass = await massOf(document);
      const trace = diagonal[0] + diagonal[1] + diagonal[2];
      expect(mass.centerOfMass.x).toBeCloseTo(center[0], 9);
      expect(mass.centerOfMass.y).toBeCloseTo(center[1], 9);
      expect(mass.centerOfMass.z).toBeCloseTo(center[2], 9);
      for (const [index, moment] of diagonal.entries()) {
        expect(near(mass.inertia[index]!, moment)).toBeLessThan(1e-9);
      }
      for (const product of mass.inertia.slice(3)) {
        expect(Math.abs(product) / trace).toBeLessThan(1e-9);
      }
    }
  }, 120_000);

  it('matches R·D·Rᵀ for a cylinder turned about X and Y', async () => {
    const turn = { x: 35, y: -50, z: 0 };
    const mass = await massOf(
      placed(primitive('cylinder', { radius, height }), turn)
    );
    expectRotatedTensor(mass, turn, cylinderCenter, cylinderDiagonal);
    // The axial moment is the smallest here (h > r·√3), and it belongs to
    // the turned cylinder axis R·ẑ.
    const axis = eulerRotation(turn).map((row) => row[2]);
    const first = mass.principalAxes[0];
    expect(
      Math.abs(first.x * axis[0]! + first.y * axis[1]! + first.z * axis[2]!)
    ).toBeCloseTo(1, 9);
    expectEigenConsistent(mass);
  }, 120_000);

  it('matches R·D·Rᵀ for a box turned about X and Z', async () => {
    const turn = { x: 25, y: 0, z: 40 };
    const mass = await massOf(
      placed(primitive('box', { width: 4, height: 6, depth: 2 }), turn)
    );
    expectRotatedTensor(mass, turn, boxCenter, boxDiagonal);
    expectEigenConsistent(mass);
  }, 120_000);
});
