/**
 * A sanitized, deterministic reconstruction of a real mixed-radius boss
 * history, for the face-offset and boss-resize regressions in
 * `mixed-radius-boss-history.test.ts`.
 *
 * A box and a cylinder are united into a corner boss, then rounded R2 at the
 * junction, edited by 22 face offsets and boss resizes, rounded R5, R4 and
 * R2 again, and offset further: 37 features, the last ten paused behind the
 * rollback marker exactly as the project was saved. Every step is the saved
 * feature's own data, replayed through the document-core commands; only the
 * identities are new. Feature, node and body ids are fixed `mrb` ids (step
 * index in each), and every persisted reference's producing feature — in its
 * lineage name too — is remapped to the step that now carries it. Face and
 * edge hashes are geometric fingerprints (ADR-011), independent of ids, so
 * they are kept as recorded and still resolve.
 *
 * Lengths are metres, the project's own unit.
 */
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  directEditBody,
  filletEdges,
  setNodeMetadata
} from '@openzcad/document-core';
import {
  FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY,
  toBodyId,
  toEntityId,
  toFeatureId,
  toUserId,
  type BodyId,
  type DirectEditOperation,
  type EdgeTopologyReferenceV5,
  type FeatureId,
  type ProjectDocument
} from '@openzcad/shared';

/**
 * A persisted shape with its feature ids as the plain strings written below.
 * Each is a `mixedRadiusBossFeatureId`, branded where the step is replayed.
 */
type Unbranded<T> = T extends FeatureId
  ? string
  : T extends readonly (infer U)[]
    ? Unbranded<U>[]
    : T extends object
      ? { [K in keyof T]: Unbranded<T[K]> }
      : T;

const persisted = <T>(value: Unbranded<T>): T => value as T;

type HistoryStep = (
  | {
      kind: 'primitive';
      primitiveKind: 'box' | 'cylinder';
      dimensions: Record<string, number>;
    }
  | { kind: 'union'; operands: [number, number] }
  | {
      kind: 'fillet';
      target: number;
      edgeHashes: number[];
      edgeReferences?: Unbranded<EdgeTopologyReferenceV5>[];
      size: number;
    }
  | {
      kind: 'direct-edit';
      target: number;
      operation: Unbranded<DirectEditOperation>;
    }
) & {
  name: string;
  /** Behind the rollback marker in the saved project. */
  paused?: true;
};

/**
 * The saved history in feature order. `operands` and `target` name the step
 * whose body the feature consumes.
 */
const STEPS: readonly HistoryStep[] = [
  {
    kind: 'primitive',
    name: 'Box',
    primitiveKind: 'box',
    dimensions: { width: 30, height: 18, depth: 24 }
  },
  {
    kind: 'primitive',
    name: 'Cylinder',
    primitiveKind: 'cylinder',
    dimensions: { radius: 6, height: 42 }
  },
  { kind: 'union', name: 'Union', operands: [1, 0] },
  {
    kind: 'fillet',
    name: 'Fillet',
    target: 2,
    edgeHashes: [415655668, 350898947, 2750982257, 3387471348, 1771564208],
    size: 2,
    edgeReferences: [
      {
        kind: 'edge',
        producingFeatureId: 'feat_mrb-02',
        lineageName:
          'boolean.edge.between.operand.0.primitive.cylinder.face.wall|operand.1.primitive.box.face.y-min',
        currentHash: 415655668,
        witnessVersion: 1,
        witness: {
          curveType: 'LINE',
          length: 24000000,
          closed: false,
          endpoints: [
            [6000000, 0, 0],
            [6000000, 0, 24000000]
          ],
          midpoint: [6000000, 0, 12000000]
        }
      },
      {
        kind: 'edge',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.edge.operand.1.primitive.box.edge.x.y-min.z-max',
        currentHash: 350898947,
        witnessVersion: 1,
        witness: {
          curveType: 'LINE',
          length: 24000000,
          closed: false,
          endpoints: [
            [6000000, 0, 24000000],
            [30000000, 0, 24000000]
          ],
          midpoint: [18000000, 0, 24000000]
        }
      },
      {
        kind: 'edge',
        producingFeatureId: 'feat_mrb-02',
        lineageName:
          'boolean.edge.between.operand.0.primitive.cylinder.face.wall|operand.1.primitive.box.face.z-max',
        currentHash: 2750982257,
        witnessVersion: 1,
        witness: {
          curveType: 'CIRCLE',
          length: 9424778,
          closed: false,
          endpoints: [
            [0, 6000000, 24000000],
            [6000000, 0, 24000000]
          ],
          midpoint: [0, -6000000, 24000000]
        }
      },
      {
        kind: 'edge',
        producingFeatureId: 'feat_mrb-02',
        lineageName:
          'boolean.edge.between.operand.0.primitive.cylinder.face.wall|operand.1.primitive.box.face.x-min',
        currentHash: 3387471348,
        witnessVersion: 1,
        witness: {
          curveType: 'LINE',
          length: 24000000,
          closed: false,
          endpoints: [
            [0, 6000000, 0],
            [0, 6000000, 24000000]
          ],
          midpoint: [0, 6000000, 12000000]
        }
      },
      {
        kind: 'edge',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.edge.operand.1.primitive.box.edge.y.x-min.z-max',
        currentHash: 1771564208,
        witnessVersion: 1,
        witness: {
          curveType: 'LINE',
          length: 12000000,
          closed: false,
          endpoints: [
            [0, 6000000, 24000000],
            [0, 18000000, 24000000]
          ],
          midpoint: [0, 12000000, 24000000]
        }
      }
    ]
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 3,
    operation: {
      kind: 'offset-face',
      faceHash: 3075766537,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.y-min',
        currentHash: 3075766537,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 88508067,
          centroid: [18872983, 0, 11000000],
          analytic: { kind: 'plane', normal: [0, 1000000000, 0], offset: 0 },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 489.5887327668736,
      sourceCenter: { x: 18.872983346207413, y: 0, z: 11 },
      sourceNormal: { x: 0, y: -1, z: 0 },
      offset: 3,
      ambiguousRim: 'refuse'
    }
  },
  {
    kind: 'direct-edit',
    name: 'Resize Cylinder',
    target: 3,
    operation: {
      kind: 'resize-cylindrical-face',
      faceHash: 2951210847,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.0.primitive.cylinder.face.wall',
        currentHash: 2951210847,
        witnessVersion: 1,
        witness: {
          surfaceType: 'cylinder',
          perimeter: 167913265,
          centroid: [169772, 357130, 22000000],
          analytic: {
            kind: 'cylinder',
            axis: [0, 0, 1000000000],
            axisFoot: [0, 0, 0],
            radius: 6000000
          },
          closure: { u: 'closed', v: 'open' }
        }
      },
      sourceRadius: 6,
      sourceAxisStart: { x: 0, y: 0, z: 0 },
      sourceAxisEnd: { x: 0, y: 0, z: 42 },
      concavity: 'boss',
      radius: 9
    }
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 3,
    operation: {
      kind: 'offset-face',
      faceHash: 131779868,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.y-max',
        currentHash: 131779868,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 107141593,
          centroid: [12400000, 18000000, 14000000],
          analytic: {
            kind: 'plane',
            normal: [0, 1000000000, 0],
            offset: 18000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 719.1415926535892,
      sourceCenter: { x: 12.4, y: 18, z: 14 },
      sourceNormal: { x: 0, y: 1, z: 0 },
      offset: 17,
      ambiguousRim: 'refuse'
    }
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 3,
    operation: {
      kind: 'offset-face',
      faceHash: 1681231604,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.x-max',
        currentHash: 1681231604,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 123141593,
          centroid: [30000000, 12600000, 14000000],
          analytic: {
            kind: 'plane',
            normal: [1000000000, 0, 0],
            offset: 30000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 911.1415926535891,
      sourceCenter: { x: 30, y: 12.6, z: 14 },
      sourceNormal: { x: 1, y: 0, z: 0 },
      offset: 7,
      ambiguousRim: 'refuse'
    }
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 3,
    operation: {
      kind: 'offset-face',
      faceHash: 4053612475,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.0.primitive.cylinder.face.cap.end',
        currentHash: 4053612475,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 56548668,
          centroid: [0, 0, 42000000],
          analytic: {
            kind: 'plane',
            normal: [0, 0, 1000000000],
            offset: 42000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 254.46900494077374,
      sourceCenter: {
        x: 7.196347396582171e-16,
        y: -4.440892098500626e-16,
        z: 42
      },
      sourceNormal: { x: 0, y: 0, z: 1 },
      offset: 4.5,
      ambiguousRim: 'refuse'
    }
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 3,
    operation: {
      kind: 'offset-face',
      faceHash: 2303032528,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.y-min',
        currentHash: 2303032528,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 98611074,
          centroid: [20910074, -3000000, 13237729],
          analytic: {
            kind: 'plane',
            normal: [0, 1000000000, 0],
            offset: -3000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 598.5260991527634,
      sourceCenter: { x: 20.910073818542553, y: -3, z: 13.237728601593911 },
      sourceNormal: { x: 0, y: -1, z: 0 },
      offset: -2,
      ambiguousRim: 'refuse'
    }
  },
  {
    kind: 'direct-edit',
    name: 'Resize Cylinder',
    target: 3,
    operation: {
      kind: 'resize-cylindrical-face',
      faceHash: 203583919,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.0.primitive.cylinder.face.wall',
        currentHash: 203583919,
        witnessVersion: 1,
        witness: {
          surfaceType: 'cylinder',
          perimeter: 210044962,
          centroid: [607389, 1149171, 23636364],
          analytic: {
            kind: 'cylinder',
            axis: [0, 0, 1000000000],
            axisFoot: [0, 0, 0],
            radius: 9000000
          },
          closure: { u: 'closed', v: 'open' }
        }
      },
      sourceRadius: 9,
      sourceAxisStart: { x: 0, y: 0, z: 0 },
      sourceAxisEnd: { x: 0, y: 0, z: 46.5 },
      concavity: 'boss',
      radius: 18
    }
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 3,
    operation: {
      kind: 'offset-face',
      faceHash: 4198541458,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.y-min',
        currentHash: 4198541458,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 78456817,
          centroid: [26704485, -1000000, 13201011],
          analytic: {
            kind: 'plane',
            normal: [0, 1000000000, 0],
            offset: -1000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 378.97851660997134,
      sourceCenter: { x: 26.704484844608817, y: -1, z: 13.201010766662117 },
      sourceNormal: { x: 0, y: -1, z: 0 },
      offset: 2,
      ambiguousRim: 'refuse'
    }
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 3,
    operation: {
      kind: 'offset-face',
      faceHash: 269322264,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.y-min',
        currentHash: 269322264,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 79328587,
          centroid: [26540964, -3000000, 13210382],
          analytic: {
            kind: 'plane',
            normal: [0, 1000000000, 0],
            offset: -3000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 387.98378209751814,
      sourceCenter: { x: 26.540963563596755, y: -3, z: 13.210381687767683 },
      sourceNormal: { x: 0, y: -1, z: 0 },
      offset: -6,
      ambiguousRim: 'refuse'
    }
  },
  {
    kind: 'fillet',
    name: 'Fillet 2',
    target: 3,
    edgeHashes: [2352289602, 2539382273, 2764820294, 344494127],
    size: 5
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 13,
    operation: {
      kind: 'offset-face',
      faceHash: 2173450164,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.0.primitive.cylinder.face.cap.end',
        currentHash: 2173450164,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 81681409,
          centroid: [0, 0, 46500000],
          analytic: {
            kind: 'plane',
            normal: [0, 0, 1000000000],
            offset: 46500000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 530.9291584566764,
      sourceCenter: {
        x: 9.34257419827298e-16,
        y: -1.3322676295501878e-15,
        z: 46.5
      },
      sourceNormal: { x: 0, y: 0, z: 1 },
      offset: 20,
      ambiguousRim: 'refuse'
    }
  },
  {
    kind: 'direct-edit',
    name: 'Resize Cylinder',
    target: 13,
    operation: {
      kind: 'resize-cylindrical-face',
      faceHash: 2205277442,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.0.primitive.cylinder.face.wall',
        currentHash: 2205277442,
        witnessVersion: 1,
        witness: {
          surfaceType: 'cylinder',
          perimeter: 338065963,
          centroid: [1468634, 3411757, 29090909],
          analytic: {
            kind: 'cylinder',
            axis: [0, 0, 1000000000],
            axisFoot: [0, 0, 0],
            radius: 18000000
          },
          closure: { u: 'closed', v: 'open' }
        }
      },
      sourceRadius: 18,
      sourceAxisStart: { x: 0, y: 0, z: 0 },
      sourceAxisEnd: { x: 0, y: 0, z: 61.5 },
      concavity: 'boss',
      radius: 17.5
    }
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 13,
    operation: {
      kind: 'offset-face',
      faceHash: 2095529914,
      sourceSurfaceType: 'plane',
      sourceArea: 385.5644739286902,
      sourceCenter: { x: 28.237171047075222, y: 3, z: 11 },
      sourceNormal: { x: 0, y: -1, z: 0 },
      offset: 8,
      ambiguousRim: 'refuse'
    }
  },
  {
    kind: 'direct-edit',
    name: 'Resize Cylinder',
    target: 13,
    operation: {
      kind: 'resize-cylindrical-face',
      faceHash: 3297042283,
      sourceRadius: 17.5,
      sourceAxisStart: { x: 0, y: 0, z: 0 },
      sourceAxisEnd: { x: 0, y: 0, z: 61.5 },
      concavity: 'boss',
      radius: 22.5
    }
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 13,
    operation: {
      kind: 'offset-face',
      faceHash: 2718409835,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.x-max',
        currentHash: 2718409835,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 127141593,
          centroid: [37000000, 11400000, 14000000],
          analytic: {
            kind: 'plane',
            normal: [1000000000, 0, 0],
            offset: 37000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 959.141592653589,
      sourceCenter: { x: 37, y: 11.4, z: 14 },
      sourceNormal: { x: 1, y: 0, z: 0 },
      offset: 10,
      ambiguousRim: 'refuse'
    }
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 13,
    operation: {
      kind: 'offset-face',
      faceHash: 4071833556,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.z-max',
        currentHash: 4071833556,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 155755966,
          centroid: [24463127, 17683646, 24000000],
          analytic: {
            kind: 'plane',
            normal: [0, 0, 1000000000],
            offset: 24000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 1220.1943648581853,
      sourceCenter: { x: 24.463126566887805, y: 17.683646179812214, z: 24 },
      sourceNormal: { x: 0, y: 0, z: 1 },
      offset: 15,
      ambiguousRim: 'refuse'
    }
  },
  {
    kind: 'fillet',
    name: 'Fillet 3',
    target: 13,
    edgeHashes: [2352982452],
    size: 4,
    edgeReferences: [
      {
        kind: 'edge',
        producingFeatureId: 'feat_mrb-19',
        lineageName:
          'boundary.edge.["[\\"feat_mrb-02\\",\\"boolean.face.operand.1.primitive.box.face.x-max\\"]","[\\"feat_mrb-02\\",\\"boolean.face.operand.1.primitive.box.face.z-max\\"]"]',
        currentHash: 2352982452,
        witnessVersion: 1,
        witness: {
          curveType: 'LINE',
          length: 38000000,
          closed: false,
          endpoints: [
            [47000000, -3000000, 39000000],
            [47000000, 35000000, 39000000]
          ],
          midpoint: [47000000, 16000000, 39000000]
        }
      }
    ]
  },
  {
    kind: 'fillet',
    name: 'Fillet 4',
    target: 20,
    edgeHashes: [1943095210],
    size: 2,
    edgeReferences: [
      {
        kind: 'edge',
        producingFeatureId: 'feat_mrb-20',
        lineageName:
          'boundary.edge.["[\\"feat_mrb-02\\",\\"boolean.face.operand.1.primitive.box.face.y-max\\"]","[\\"feat_mrb-02\\",\\"boolean.face.operand.1.primitive.box.face.z-max\\"]"]',
        currentHash: 1943095210,
        witnessVersion: 1,
        witness: {
          curveType: 'LINE',
          length: 41000000,
          closed: false,
          endpoints: [
            [2000000, 35000000, 39000000],
            [43000000, 35000000, 39000000]
          ],
          midpoint: [22500000, 35000000, 39000000]
        }
      }
    ]
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 21,
    operation: {
      kind: 'offset-face',
      faceHash: 881911996,
      sourceSurfaceType: 'plane',
      sourceArea: 962.1127501618761,
      sourceCenter: { x: -17.5, y: 4.957346535441982e-15, z: 66.5 },
      sourceNormal: { x: 0, y: 0, z: 1 },
      offset: 17,
      ambiguousRim: 'refuse'
    }
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 21,
    operation: {
      kind: 'offset-face',
      faceHash: 2694870676,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.z-max',
        currentHash: 2694870676,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 143757157,
          centroid: [22863127, 16883646, 39000000],
          analytic: {
            kind: 'plane',
            normal: [0, 0, 1000000000],
            offset: 39000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 986.1943649020384,
      sourceCenter: { x: 22.86312656686344, y: 16.883646183274074, z: 39 },
      sourceNormal: { x: 0, y: 0, z: 1 },
      offset: 20,
      ambiguousRim: 'refuse'
    }
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 21,
    operation: {
      kind: 'offset-face',
      faceHash: 2029128600,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.z-max',
        currentHash: 2029128600,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 143757157,
          centroid: [22863127, 16883646, 59000000],
          analytic: {
            kind: 'plane',
            normal: [0, 0, 1000000000],
            offset: 59000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 986.1943649020384,
      sourceCenter: { x: 22.86312656686344, y: 16.883646183274074, z: 59 },
      sourceNormal: { x: 0, y: 0, z: 1 },
      offset: -35,
      ambiguousRim: 'refuse'
    }
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 21,
    operation: {
      kind: 'offset-face',
      faceHash: 2528461222,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.y-max',
        currentHash: 2528461222,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 129141593,
          centroid: [27400000, 35000000, 12800000],
          analytic: {
            kind: 'plane',
            normal: [0, 1000000000, 0],
            offset: 35000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 945.1415926535888,
      sourceCenter: { x: 27.4, y: 35, z: 12.8 },
      sourceNormal: { x: 0, y: 1, z: 0 },
      offset: 30,
      ambiguousRim: 'refuse'
    }
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 21,
    operation: {
      kind: 'offset-face',
      faceHash: 1562626510,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.z-max',
        currentHash: 1562626510,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 203757157,
          centroid: [22863127, 28883646, 24000000],
          analytic: {
            kind: 'plane',
            normal: [0, 0, 1000000000],
            offset: 24000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 2216.1943649020373,
      sourceCenter: { x: 22.86312656686344, y: 28.883646183274074, z: 24 },
      sourceNormal: { x: 0, y: 0, z: 1 },
      offset: 14,
      ambiguousRim: 'refuse'
    }
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 21,
    operation: {
      kind: 'offset-face',
      faceHash: 2694870676,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.z-max',
        currentHash: 2694870676,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 143757157,
          centroid: [22863127, 16883646, 39000000],
          analytic: {
            kind: 'plane',
            normal: [0, 0, 1000000000],
            offset: 39000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 986.1943649020384,
      sourceCenter: { x: 22.86312656686344, y: 16.883646183274074, z: 39 },
      sourceNormal: { x: 0, y: 0, z: 1 },
      offset: 8,
      ambiguousRim: 'refuse'
    },
    paused: true
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 21,
    operation: {
      kind: 'offset-face',
      faceHash: 2439287498,
      sourceSurfaceType: 'plane',
      sourceArea: 962.1127501618763,
      sourceCenter: { x: -17.5, y: 7.937418864698982e-15, z: 83.5 },
      sourceNormal: { x: 0, y: 0, z: 1 },
      offset: 7,
      ambiguousRim: 'refuse'
    },
    paused: true
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 21,
    operation: {
      kind: 'offset-face',
      faceHash: 1331815906,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.z-max',
        currentHash: 1331815906,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 143757157,
          centroid: [22863127, 16883646, 47000000],
          analytic: {
            kind: 'plane',
            normal: [0, 0, 1000000000],
            offset: 47000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 986.1943649020384,
      sourceCenter: { x: 22.86312656686344, y: 16.883646183274074, z: 47 },
      sourceNormal: { x: 0, y: 0, z: 1 },
      offset: 8,
      ambiguousRim: 'refuse'
    },
    paused: true
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 21,
    operation: {
      kind: 'offset-face',
      faceHash: 1387202442,
      sourceSurfaceType: 'plane',
      sourceArea: 962.1127501618762,
      sourceCenter: { x: -17.5, y: 9.164507470863629e-15, z: 90.5 },
      sourceNormal: { x: 0, y: 0, z: 1 },
      offset: 6,
      ambiguousRim: 'refuse'
    },
    paused: true
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 21,
    operation: {
      kind: 'offset-face',
      faceHash: 2405738970,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.y-max',
        currentHash: 2405738970,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 191141593,
          centroid: [27400000, 35000000, 31400000],
          analytic: {
            kind: 'plane',
            normal: [0, 1000000000, 0],
            offset: 35000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 2278.1415926535874,
      sourceCenter: { x: 27.4, y: 35, z: 31.4 },
      sourceNormal: { x: 0, y: 1, z: 0 },
      offset: 42,
      ambiguousRim: 'refuse'
    },
    paused: true
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 21,
    operation: {
      kind: 'offset-face',
      faceHash: 4021956286,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.z-max',
        currentHash: 4021956286,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 227757157,
          centroid: [22863127, 33683646, 55000000],
          analytic: {
            kind: 'plane',
            normal: [0, 0, 1000000000],
            offset: 55000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 2708.1943649020363,
      sourceCenter: { x: 22.86312656686344, y: 33.68364618327407, z: 55 },
      sourceNormal: { x: 0, y: 0, z: 1 },
      offset: -14,
      ambiguousRim: 'refuse'
    },
    paused: true
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 21,
    operation: {
      kind: 'offset-face',
      faceHash: 2876311848,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.y-max',
        currentHash: 2876311848,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 163141593,
          centroid: [27400000, 77000000, 23000000],
          analytic: {
            kind: 'plane',
            normal: [0, 1000000000, 0],
            offset: 77000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 1676.1415926535878,
      sourceCenter: { x: 27.4, y: 77, z: 23 },
      sourceNormal: { x: 0, y: 1, z: 0 },
      offset: 30,
      ambiguousRim: 'refuse'
    },
    paused: true
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 21,
    operation: {
      kind: 'offset-face',
      faceHash: 1512576273,
      faceReference: {
        kind: 'face',
        producingFeatureId: 'feat_mrb-02',
        lineageName: 'boolean.face.operand.1.primitive.box.face.z-max',
        currentHash: 1512576273,
        witnessVersion: 1,
        witness: {
          surfaceType: 'plane',
          perimeter: 287757157,
          centroid: [22863127, 45683646, 41000000],
          analytic: {
            kind: 'plane',
            normal: [0, 0, 1000000000],
            offset: 41000000
          },
          closure: { u: 'open', v: 'open' }
        }
      },
      sourceSurfaceType: 'plane',
      sourceArea: 3938.194364902035,
      sourceCenter: { x: 22.86312656686344, y: 45.68364618327407, z: 41 },
      sourceNormal: { x: 0, y: 0, z: 1 },
      offset: 10,
      ambiguousRim: 'refuse'
    },
    paused: true
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 21,
    operation: {
      kind: 'offset-face',
      faceHash: 1428753718,
      sourceSurfaceType: 'plane',
      sourceArea: 962.112750161876,
      sourceCenter: { x: -17.5, y: 1.0216297704719042e-14, z: 96.5 },
      sourceNormal: { x: 0, y: 0, z: 1 },
      offset: 10,
      ambiguousRim: 'refuse'
    },
    paused: true
  },
  {
    kind: 'direct-edit',
    name: 'Offset face',
    target: 21,
    operation: {
      kind: 'offset-face',
      faceHash: 243948194,
      sourceSurfaceType: 'plane',
      sourceArea: 6343.878480699389,
      sourceCenter: { x: 17.22533859488485, y: 35.74288044906473, z: 0 },
      sourceNormal: { x: 0, y: 0, z: -1 },
      offset: 16,
      ambiguousRim: 'refuse'
    },
    paused: true
  }
];

/** Index of the last active step: the Top +14 offset. */
export const MIXED_RADIUS_BOSS_TOP_OFFSET_STEP = 26;

const pad = (index: number): string => String(index).padStart(2, '0');

export const mixedRadiusBossFeatureId = (index: number): FeatureId =>
  toFeatureId(`feat_mrb-${pad(index)}`);

const featureNodeId = (index: number) =>
  toEntityId(`ent_mrb-feature-${pad(index)}`);

const bodyIds = (index: number) => ({
  bodyId: toBodyId(`body_mrb-${pad(index)}`),
  bodyNodeId: toEntityId(`ent_mrb-body-${pad(index)}`)
});

export interface MixedRadiusBossHistory {
  /** All 37 features, the last ten paused, as saved. */
  document: ProjectDocument;
  /** The body every later edit targets: the last fillet's result. */
  bodyId: BodyId;
  /** Number of features in the history. */
  featureCount: number;
  /** Number of paused features at its end. */
  pausedCount: number;
}

/** Replays the saved history through the document-core commands. */
export function buildMixedRadiusBossHistory(): MixedRadiusBossHistory {
  let document = createProjectDocument(
    'Mixed-radius boss',
    toUserId('user_mixed_radius_boss'),
    'm'
  );
  const bodyOf = new Map<number, BodyId>();
  const body = (index: number): BodyId => {
    const id = bodyOf.get(index);
    if (!id) throw new Error(`Step ${index} produced no body.`);
    return id;
  };
  let lastBody: BodyId | undefined;
  STEPS.forEach((step, index) => {
    const featureIds = {
      featureId: mixedRadiusBossFeatureId(index),
      featureNodeId: featureNodeId(index)
    };
    switch (step.kind) {
      case 'primitive': {
        const ids = { ...featureIds, ...bodyIds(index) };
        document = addPrimitiveFeature(document, {
          name: step.name,
          bodyName: `${step.name} 1`,
          primitiveKind: step.primitiveKind,
          dimensions: step.dimensions,
          ids
        });
        bodyOf.set(index, ids.bodyId);
        break;
      }
      case 'union': {
        const ids = { ...featureIds, ...bodyIds(index) };
        document = booleanBodies(document, {
          name: step.name,
          bodyName: `${step.name} 1`,
          operation: 'union',
          targetBodyIds: step.operands.map(body),
          ids
        }).document;
        bodyOf.set(index, ids.bodyId);
        break;
      }
      case 'fillet': {
        const ids = { ...featureIds, ...bodyIds(index) };
        document = filletEdges(document, {
          name: step.name,
          targetBodyId: body(step.target),
          edgeHashes: step.edgeHashes,
          ...(step.edgeReferences
            ? {
                edgeReferences: persisted<EdgeTopologyReferenceV5[]>(
                  step.edgeReferences
                )
              }
            : {}),
          size: step.size,
          ids
        }).document;
        bodyOf.set(index, ids.bodyId);
        lastBody = ids.bodyId;
        break;
      }
      case 'direct-edit':
        // Replayed as saved: the operation is already the authored one.
        document = directEditBody(
          document,
          {
            name: step.name,
            targetBodyId: body(step.target),
            operation: persisted<DirectEditOperation>(step.operation),
            ids: featureIds
          },
          'replay'
        ).document;
        bodyOf.set(index, body(step.target));
        break;
    }
    if (step.paused) {
      document = setNodeMetadata(document, {
        nodeId: featureNodeId(index),
        metadata: { [FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY]: true }
      });
    }
  });
  return {
    document,
    bodyId: lastBody!,
    featureCount: STEPS.length,
    pausedCount: STEPS.filter((step) => step.paused).length
  };
}

/**
 * `document` with step `index` and every step after it paused: the history
 * rolled back to just before that feature.
 */
export function rollBackBefore(
  document: ProjectDocument,
  index: number
): ProjectDocument {
  let next = document;
  for (let step = index; step < STEPS.length; step += 1) {
    next = setNodeMetadata(next, {
      nodeId: featureNodeId(step),
      metadata: { [FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY]: true }
    });
  }
  return next;
}
