import type {
  MeshImportFormat,
  UnitlessMeshFormat
} from '@openzcad/kernel-adapter/mesh-import-formats';
import type { UnitSystem } from '@openzcad/shared';
import { meshExtent } from '../lib/importUnits';

export type MeshImportWorkerInput =
  | {
      type: 'import';
      format: MeshImportFormat;
      file: File;
      /**
       * The units of the document the mesh is being imported into.
       *
       * Required rather than defaulted: the import's rebuild check has to be run
       * at the scale the document will store, and a caller that forgets to say
       * which that is reintroduces a file that reports success and then rebuilds
       * to nothing.
       */
      units: UnitSystem;
      /**
       * OBJ and PLY: the unit the file's numbers are in, applied before the
       * translator reads them (#2096). Millimetres when omitted.
       */
      readAs?: UnitSystem;
    }
  | { type: 'import-stl'; file: File }
  /**
   * The raw extent of an OBJ or PLY, for the unit prompt, without the kernel:
   * the import itself runs once the unit is known.
   */
  | { type: 'inspect-unitless'; format: UnitlessMeshFormat; file: File };

export type MeshImportWorkerRequest = MeshImportWorkerInput & {
  requestId: string;
};

export type MeshImportWorkerResult =
  | {
      type: 'result';
      requestId: string;
      ok: true;
      /** Packed for `postMessage`, unpacked by the client. */
      vertices: Float64Array;
      indices: Uint32Array;
      triangleCount: number;
      extent?: number[];
      /** The length unit the file declared, when it declares one. */
      sourceUnit?: string;
    }
  | {
      type: 'result';
      requestId: string;
      ok: false;
      error: string;
    };

/**
 * One mesh file read into triangles, in a worker that lives for that one file.
 *
 * The translator and the kernel it hands the arena document to are both
 * synchronous WASM: a hostile file that takes minutes cannot be interrupted,
 * only terminated with its worker. Running it here rather than in the
 * workspace geometry worker also keeps the parse's heap away from the kernel
 * holding the open document, and lets a cancelled import release both at once.
 */
self.onmessage = async (event: MessageEvent<MeshImportWorkerRequest>) => {
  const request = event.data;
  try {
    if (request.type === 'import-stl') {
      const { parseStl } = await import('@openzcad/io-stl');
      const { vertices, indices, triangleCount } = parseStl(
        await request.file.arrayBuffer(),
        request.file.name,
        true
      );
      const result: MeshImportWorkerResult = {
        type: 'result',
        requestId: request.requestId,
        ok: true,
        vertices,
        indices,
        triangleCount,
        extent: meshExtent(vertices)
      };
      self.postMessage(result, { transfer: [vertices.buffer, indices.buffer] });
      return;
    }
    if (request.type === 'inspect-unitless') {
      const { unitlessMeshExtent } =
        await import('@openzcad/kernel-adapter/mesh-import-formats');
      const extent = unitlessMeshExtent(
        request.format,
        new Uint8Array(await request.file.arrayBuffer())
      );
      const result: MeshImportWorkerResult = {
        type: 'result',
        requestId: request.requestId,
        ok: true,
        vertices: new Float64Array(0),
        indices: new Uint32Array(0),
        triangleCount: 0,
        ...(extent ? { extent } : {})
      };
      self.postMessage(result);
      return;
    }
    // Keep history replay and the other exact modeling operations out of
    // this one-file worker. The translator still loads the same kernel.
    const { importMeshFile } =
      await import('@openzcad/kernel-adapter/mesh-file-import');
    const mesh = await importMeshFile(
      request.format,
      new Uint8Array(await request.file.arrayBuffer()),
      request.units,
      request.readAs
    );
    const vertices = Float64Array.from(mesh.vertices);
    const indices = Uint32Array.from(mesh.indices);
    const result: MeshImportWorkerResult = {
      type: 'result',
      requestId: request.requestId,
      ok: true,
      vertices,
      indices,
      triangleCount: mesh.triangleCount,
      ...(mesh.sourceUnit === undefined ? {} : { sourceUnit: mesh.sourceUnit })
    };
    self.postMessage(result, { transfer: [vertices.buffer, indices.buffer] });
  } catch (error) {
    const result: MeshImportWorkerResult = {
      type: 'result',
      requestId: request.requestId,
      ok: false,
      error: error instanceof Error ? error.message : 'Mesh import failed.'
    };
    self.postMessage(result);
  }
};

export {};
