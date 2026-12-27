import {
  ownEntry,
  transformStampBodyIds,
  type BooleanOperation,
  type DirectEditOperation,
  type EdgeTopologyReferenceV5,
  type FeatureNode,
  type ParamValue,
  type UnitSystem,
  type Vector3
} from '@openzcad/shared';
import {
  holeStandardLabel,
  convertLength,
  millimetresPerUnit,
  pipeThreadLabel,
  sheetMetalMaterialById,
  standardPartDesignation,
  standardPartProblem
} from '@openzcad/shared';
import { edgeSelectionName, storedLoopEdges } from './edgeLoops';
import { unitLabel } from './measurements';
import { evalParamValue, formatNumber } from './model';

/**
 * "R 2 mm · 5 edges": a blend over several edges says how many, so two
 * fillets of one radius still read apart. A single edge needs no count. The
 * size comes first: it is what a row too narrow for both has to keep.
 *
 * A rim a boolean split into four arcs is the one closed edge the user
 * clicked, and the readout said so; the row reads "R 3.8 mm · closed edge"
 * rather than a count of arcs. Without stored witnesses for every edge the
 * row keeps the plain count.
 */
function withEdgeCount(
  edgeHashes: readonly number[] | undefined,
  edgeReferences: readonly EdgeTopologyReferenceV5[] | undefined,
  value: string
): string {
  const count = new Set(edgeHashes ?? []).size;
  if (count < 2) return value;
  const edges = storedLoopEdges(edgeHashes, edgeReferences);
  // The readout's own label, lower-cased to sit mid-row: "closed edge".
  const named = edges ? edgeSelectionName(edges).label : `${count} edges`;
  const label = `${named[0]!.toLowerCase()}${named.slice(1)}`;
  return `${value} · ${label}`;
}

const BOOLEAN_JOINERS: Record<BooleanOperation, string> = {
  union: ' + ',
  subtract: ' − ',
  intersect: ' ∩ '
};

/**
 * A Boolean's operands by name, "Box 1 + Cylinder 1" (a subtract reads
 * target − tools), or how many there are when any one cannot be named.
 */
function booleanOperands(
  operation: BooleanOperation,
  bodyIds: readonly string[],
  bodyName?: (bodyId: string) => string | undefined
): string | null {
  if (bodyIds.length === 0) return null;
  const names = bodyIds.map((bodyId) => bodyName?.(bodyId)?.trim());
  if (names.every((name): name is string => Boolean(name))) {
    return names.join(ownEntry(BOOLEAN_JOINERS, operation) ?? ', ');
  }
  return `${bodyIds.length} bod${bodyIds.length === 1 ? 'y' : 'ies'}`;
}

/** What History calls a body on a row, where every other one is a body too. */
const plainBodyName = (name: string) => name.replace(/\s+Body$/, '') || name;

/**
 * What a History row shows beside its name, where that is not the whole
 * summary. A Boolean's row has its result's name already, and the body it
 * works on is the same one down the list, so the row says what was added or
 * cut, "− Boss bore": the operand that tells it from the row above. The
 * tooltip keeps the whole sentence.
 */
export function featureRowValue(
  feature: FeatureNode,
  summary: string | null,
  bodyName?: (bodyId: string) => string | undefined
): string | null {
  const data = feature.data;
  if (data.featureKind !== 'boolean' || data.targetBodyIds.length < 2)
    return summary;
  const sign = ownEntry(BOOLEAN_JOINERS, data.operation)?.trim();
  const tools = data.targetBodyIds.slice(1);
  if (!sign) return summary;
  if (tools.length > 2) return `${sign} ${tools.length} bodies`;
  const names = tools.map((bodyId) => bodyName?.(bodyId)?.trim());
  if (!names.every((name): name is string => Boolean(name))) return summary;
  return `${sign} ${names.map(plainBodyName).join(', ')}`;
}

/** The app's Z-up face names, as the selection readout gives them. */
const NORMAL_FACE_NAMES: Record<string, string> = {
  'z:1': 'Top',
  'z:-1': 'Bottom',
  'x:1': 'Right',
  'x:-1': 'Left',
  'y:1': 'Back',
  'y:-1': 'Front'
};

/** "box.face.x-max" and its kin, for a face whose normal is not on an axis. */
const LINEAGE_FACE_NAMES: Record<string, string> = {
  'z-max': 'Top',
  'z-min': 'Bottom',
  'x-max': 'Right',
  'x-min': 'Left',
  'y-max': 'Back',
  'y-min': 'Front'
};

function faceDirectionName(
  normal: Vector3 | undefined,
  lineageName: string | undefined
): string | null {
  if (normal) {
    const magnitude = Math.hypot(normal.x, normal.y, normal.z);
    if (magnitude > 1e-9) {
      for (const axis of ['x', 'y', 'z'] as const) {
        const component = normal[axis] / magnitude;
        if (Math.abs(component) >= 0.999) {
          return NORMAL_FACE_NAMES[`${axis}:${component > 0 ? 1 : -1}`]!;
        }
      }
    }
  }
  const side = /\.face\.([xyz]-(?:min|max))$/.exec(lineageName ?? '')?.[1];
  return side ? LINEAGE_FACE_NAMES[side]! : null;
}

/**
 * The face a direct edit moved and by how much, so a run of seven
 * "Offset face" rows reads "Bottom · +12.5 mm", "Right · −13.5 mm" … rather
 * than seven identical names.
 */
function directEditSummary(
  operation: DirectEditOperation,
  /** A length's number in the shown unit, times `factor` (default 1). */
  num: (value: ParamValue | undefined, factor?: number) => string | null,
  unit: string
): string | null {
  const signedOffset = (value: ParamValue): string | null => {
    const offset = num(value);
    if (offset === null) return null;
    return offset.startsWith('-')
      ? `−${offset.slice(1)}`
      : offset === '0'
        ? offset
        : `+${offset}`;
  };
  switch (operation.kind) {
    case 'offset-faces': {
      // "Offset 3 faces · +2 mm": the row's name already counts the faces.
      const signed = signedOffset(operation.offset);
      return signed === null ? null : `${signed} ${unit}`;
    }
    case 'offset-face': {
      const signed = signedOffset(operation.offset);
      if (signed === null) return null;
      const face = faceDirectionName(
        operation.sourceNormal,
        operation.faceReference?.lineageName
      );
      return face ? `${face} · ${signed} ${unit}` : `${signed} ${unit}`;
    }
    case 'set-face-distance': {
      const distance = num(operation.distance);
      return distance === null ? null : `${distance} ${unit} apart`;
    }
    case 'resize-cylindrical-face': {
      // Stored as a radius, but made as a diameter: the handle, its value
      // chip and the selection's name all read Ø, so a drag released at
      // "Ø 70 mm" read "r 35 mm" in the row it made (beta recording,
      // 2026-12). Display only; the stored radius is unchanged.
      const diameter = num(operation.radius, 2);
      return diameter === null ? null : `Ø ${diameter} ${unit}`;
    }
    case 'resize-blend': {
      const radius = num(operation.newRadius);
      return radius === null ? null : `r ${radius} ${unit}`;
    }
    case 'resize-through-hole':
    case 'resize-imported-blind-hole': {
      const diameter = num(operation.diameter);
      return diameter === null ? null : `⌀ ${diameter} ${unit}`;
    }
    default:
      return null;
  }
}

/**
 * The one short value a history row shows beside a feature's name — the
 * extrude's distance, the fillet's radius — so a run of eight "Offset face"
 * rows can be told apart without opening each one.
 *
 * Lengths are in the document's own units, as every parametric value is
 * stored; angles are degrees. A value that does not evaluate returns null
 * rather than a guess: the row then shows nothing, never a wrong number.
 * A Boolean names its operands instead of a value; other kinds without a
 * single driving value (transforms, imports, sketches) return null.
 */
export function featureValueSummary(
  feature: FeatureNode,
  scope: Record<string, number>,
  units: UnitSystem,
  /**
   * A body's display name, for the kinds whose inputs are bodies (a
   * Boolean's operands). Without it, or for a body it cannot name, those
   * rows fall back to a count.
   */
  bodyName?: (bodyId: string) => string | undefined,
  /** I03: the unit lengths are shown in; the stored unit when absent. */
  shownUnits: UnitSystem = units
): string | null {
  const unit = unitLabel('length', shownUnits);
  /** A stored-unit length in the shown unit. */
  const shown = (value: number) => convertLength(value, units, shownUnits);
  /** A plain number: an angle, a count, a ratio. Never converted. */
  const num = (value: ParamValue | undefined): string | null => {
    if (value === undefined) {
      return null;
    }
    const resolved = evalParamValue(value, scope);
    return resolved === null ? null : formatNumber(resolved);
  };
  /** A length's number, in the shown unit, times `factor`. */
  const len = (value: ParamValue | undefined, factor = 1): string | null => {
    if (value === undefined) {
      return null;
    }
    const resolved = evalParamValue(value, scope);
    return resolved === null ? null : formatNumber(shown(resolved * factor));
  };
  const length = (value: ParamValue | undefined): string | null => {
    const text = len(value);
    return text === null ? null : `${text} ${unit}`;
  };
  /** A typed length (unit suffixes allowed), in the stored unit. */
  const storedLength = (value: ParamValue | undefined): number | null =>
    value === undefined
      ? null
      : evalParamValue(value, scope, {
          documentUnits: units,
          dimension: 'length'
        });
  const lengthValue = (value: ParamValue | undefined): string | null => {
    const resolved = storedLength(value);
    return resolved === null ? null : formatNumber(shown(resolved));
  };
  const data = feature.data;
  switch (data.featureKind) {
    case 'primitive': {
      // Primitive sizes are lengths, so a suffixed size summarises in
      // document units as the kernel builds it.
      const d = (key: string) => lengthValue(data.dimensions[key] ?? '');
      switch (data.primitiveKind) {
        case 'box': {
          // makeBox(width, height, depth) is X × Y × Z; the form calls Y
          // "Depth" and Z "Height", so this reads width × depth × height.
          const [x, y, z] = [d('width'), d('height'), d('depth')];
          return x && y && z ? `${x} × ${y} × ${z} ${unit}` : null;
        }
        case 'cylinder': {
          const [r, h] = [d('radius'), d('height')];
          return r && h ? `r ${r} · h ${h} ${unit}` : null;
        }
        case 'sphere': {
          const r = d('radius');
          return r ? `r ${r} ${unit}` : null;
        }
        case 'cone': {
          const [r1, r2, h] = [d('bottomRadius'), d('topRadius'), d('height')];
          return r1 && r2 && h ? `r ${r1}/${r2} · h ${h} ${unit}` : null;
        }
        case 'torus': {
          const [major, minor] = [d('majorRadius'), d('minorRadius')];
          return major && minor ? `R ${major} · r ${minor} ${unit}` : null;
        }
      }
      return null;
    }
    case 'extrude': {
      if (data.endCondition === 'through-all') {
        return data.throughAllSide === 'both'
          ? 'Through all, both sides'
          : 'Through all';
      }
      // F01 (v29): a draft rides after the extent, in degrees.
      const angle =
        data.draftAngleDeg === undefined ? null : num(data.draftAngleDeg);
      // F01 (v121): a start offset reads after the extent, before a draft.
      const start =
        data.startOffset === undefined
          ? null
          : evalParamValue(data.startOffset, scope, {
              documentUnits: units,
              dimension: 'length'
            });
      const started = (extent: string) =>
        // F01 (v172): a start plane reads as where it starts.
        data.startPlane
          ? `${extent} · starts at ${data.startPlane.type === 'datum' ? 'a datum plane' : (bodyName?.(data.startPlane.bodyId) ?? 'a face')}`
          : start === null || start === 0
            ? extent
            : `${extent} · starts ${formatNumber(shown(start))} ${unit} off`;
      // F01 (v126): a symmetric or two-sided extrude's back draft follows.
      const backAngle =
        data.backDraftAngleDeg === undefined
          ? null
          : num(data.backDraftAngleDeg);
      const drafted = (extent: string) => {
        const front =
          angle !== null && angle !== '0'
            ? `${started(extent)} · ${angle}° draft`
            : started(extent);
        return backAngle !== null && backAngle !== '0'
          ? `${front} · ${backAngle}° back draft`
          : front;
      };
      if (data.endCondition === 'to-next') {
        return drafted('Up to next');
      }
      if (data.endCondition === 'to-face') {
        // F01 (v113): an offset reads as how far short of (or past) the face.
        const offset =
          data.toFaceOffset === undefined
            ? null
            : evalParamValue(data.toFaceOffset, scope, {
                documentUnits: units,
                dimension: 'length'
              });
        return drafted(
          offset === null || offset === 0
            ? 'To face'
            : `To face · ${formatNumber(shown(Math.abs(offset)))} ${unit} ${offset > 0 ? 'short' : 'past'}`
        );
      }
      const distance = lengthValue(data.distance);
      if (distance === null) {
        return null;
      }
      if (data.symmetric) {
        return drafted(`${distance} ${unit} symmetric`);
      }
      const back =
        data.backDistance === undefined ? '0' : lengthValue(data.backDistance);
      if (back === null) {
        return null;
      }
      return back !== '0'
        ? drafted(`${distance} + ${back} ${unit}`)
        : drafted(`${distance} ${unit}`);
    }
    case 'revolve': {
      // Absent means a full turn (see FeatureData).
      const angle = data.angleDeg === undefined ? '360' : num(data.angleDeg);
      return angle === null ? null : `${angle}°`;
    }
    case 'helical-sweep': {
      const turns = num(data.turns);
      return turns === null ? null : `${turns} turns`;
    }
    case 'gear': {
      const teeth = num(data.teeth);
      if (teeth === null) return null;
      if (data.gearType === 'worm') {
        return teeth === '1' ? 'Worm, 1 start' : `Worm, ${teeth} starts`;
      }
      if (data.gearType === 'enveloping-worm') {
        const starts = teeth === '1' ? '1 start' : `${teeth} starts`;
        const wheel = data.mateTeeth === undefined ? null : num(data.mateTeeth);
        return wheel === null
          ? `Enveloping worm, ${starts}`
          : `Enveloping worm, ${starts}, for ${wheel}-tooth wheel`;
      }
      if (data.gearType === 'enveloping-wheel') {
        const starts =
          data.mateTeeth === undefined ? null : num(data.mateTeeth);
        return starts === null
          ? `${teeth} teeth, enveloping wheel`
          : `${teeth} teeth, enveloping wheel for ${starts}-start worm`;
      }
      if (data.gearType === 'worm-wheel') {
        const starts =
          data.mateTeeth === undefined ? null : num(data.mateTeeth);
        const wheel = data.throated ? 'throated worm wheel' : 'worm wheel';
        return starts === null
          ? `${teeth} teeth, ${wheel}`
          : `${teeth} teeth, ${wheel} for ${starts}-start worm`;
      }
      if (data.gearType === 'bevel') {
        const mate = data.mateTeeth === undefined ? null : num(data.mateTeeth);
        return mate === null
          ? `${teeth} teeth, bevel`
          : `${teeth} teeth, bevel to ${mate}`;
      }
      const helix =
        data.helixAngleDeg === undefined ? '0' : num(data.helixAngleDeg);
      return helix === null || helix === '0'
        ? `${teeth} teeth`
        : `${teeth} teeth, ${helix}° ${data.hand ?? 'right'} ${data.herringbone ? 'herringbone' : 'helix'}`;
    }
    case 'thread': {
      if (data.profile === 'npt' || data.profile === 'bspt') {
        // Schema v57 pipe threads: the callout, or the standard where the
        // face picks the size.
        const standard = data.profile === 'npt' ? 'NPT' : 'BSPT';
        return data.pipeSize === undefined
          ? `${standard}, fits the face`
          : data.profile === 'npt'
            ? pipeThreadLabel('npt', data.pipeSize)
            : `${data.pipeSize} BSPT`;
      }
      const profile =
        data.profile === 'printable'
          ? 'printable'
          : data.profile === 'iso-metric'
            ? 'ISO'
            : 'custom';
      const major =
        data.majorDiameter === undefined ? null : len(data.majorDiameter);
      const pitch = data.pitch === undefined ? null : len(data.pitch);
      const size =
        major !== null && pitch !== null
          ? `⌀ ${major} × ${pitch} ${unit}`
          : pitch !== null
            ? `pitch ${pitch} ${unit}`
            : 'fits the face';
      return `${size}, ${profile}`;
    }
    case 'standard-part': {
      // M17: the designation a bill of materials lists, "ISO 4762 M6×1 × 20
      // socket head cap screw", its length in its standard's units.
      if (standardPartProblem(data) !== null) return null;
      const lengthInUnits =
        data.length === undefined ? undefined : storedLength(data.length);
      if (lengthInUnits === null) return null;
      return standardPartDesignation(
        data,
        lengthInUnits === undefined
          ? undefined
          : lengthInUnits * millimetresPerUnit(units)
      );
    }
    case 'sheet-metal': {
      // "1.5 mm, 3 bends"; with a material preset, "1.5 mm mild steel, 3
      // bends" (the preset's name without its note, alloys as written).
      const thickness = len(data.thickness);
      if (thickness === null) return null;
      const material =
        data.materialPresetId === undefined
          ? null
          : sheetMetalMaterialById(data.materialPresetId);
      const materialName = material
        ? material.label.replace(/\s*\([^)]*\)$/u, '')
        : null;
      const count = data.bends.length;
      return `${thickness} ${unit}${
        materialName
          ? ` ${materialName.charAt(0).toLowerCase()}${materialName.slice(1)}`
          : ''
      }, ${count === 0 ? 'flat' : `${count} ${count === 1 ? 'bend' : 'bends'}`}`;
    }
    case 'hole': {
      const diameter = len(data.diameter);
      if (diameter === null) {
        return null;
      }
      // M01 (schema v64): one bore at each sketch point.
      const count = data.points
        ? ` at ${data.points.pointIds.length} points`
        : '';
      // M01 (schema v65): a standard size reads by its name.
      // M01 (schema v66): a tapped one by its thread.
      const size = data.standard
        ? data.tapped
          ? holeStandardLabel(data.standard).replace(
              / tap drill$/,
              data.tapped.cosmetic ? ' tapped (cosmetic)' : ' tapped'
            )
          : holeStandardLabel(data.standard)
        : `⌀ ${diameter} ${unit}`;
      if (data.depthMode === 'through') {
        return `${size} through${count}`;
      }
      const depth = len(data.depth);
      if (depth === null) return null;
      return data.standard
        ? `${size} × ${depth} ${unit}${count}`
        : `⌀ ${diameter} × ${depth} ${unit}${count}`;
    }
    case 'shell':
    case 'thicken':
      return length(data.thickness);
    case 'solid-offset':
      return length(data.distance);
    case 'rib':
      return `${length(data.thickness) ?? '?'} ${data.direction === 'normal' ? 'along normal' : 'in plane'}`;
    case 'wrap':
      return `${data.mode} ${length(data.depth) ?? '?'}`;
    case 'datum-plane': {
      const flip = data.definition.reverseNormal ? ' flipped' : '';
      if (data.definition.kind === 'midplane') return `midplane${flip}`;
      if (data.definition.kind === 'three-point') return `3 points${flip}`;
      if (data.definition.kind === 'parallel-point')
        return `through point${flip}`;
      if (data.definition.kind === 'normal-to-edge')
        return `square to edge${flip}`;
      if (data.definition.kind === 'edge-angle') {
        const angle = evalParamValue(data.definition.angleDeg, scope);
        return `${angle === null ? String(data.definition.angleDeg) : formatNumber(angle)}° to edge${flip}`;
      }
      // A length, so a unit-bearing offset ("1 in") still summarises.
      const offset = lengthValue(data.definition.offset);
      return offset === null ? null : `${offset} ${unit}${flip}`;
    }
    case 'datum-axis': {
      const reversed = data.definition.reverseDirection ? ' reversed' : '';
      return `${
        {
          'two-point': '2 points',
          edge: 'along edge',
          cylinder: 'cylinder axis',
          'plane-intersection': 'planes meet',
          'csys-axis': `${data.definition.kind === 'csys-axis' ? data.definition.axis : ''} axis`,
          'face-normal': 'square to face'
        }[data.definition.kind]
      }${reversed}`;
    }
    case 'datum-point':
      return {
        offset: 'at point',
        'edge-midpoint': 'edge midpoint',
        'arc-center': 'arc center',
        'axis-plane': 'axis meets plane'
      }[data.definition.kind];
    case 'datum-csys':
      return {
        'three-point': '3 points',
        plane: 'on plane',
        placement: 'placed'
      }[data.definition.kind];
    case 'draft': {
      const angle = num(data.angleDeg);
      return angle === null ? null : `${angle}°`;
    }
    case 'fillet': {
      // In the document's units, as the build reads them, so a suffixed
      // station ("4 mm") reads as it builds (#2283 review).
      const resolve = (value: ParamValue | undefined) =>
        value === undefined ? null : evalParamValue(value, scope, units);
      const text = (value: ParamValue | undefined) => {
        const resolved = resolve(value);
        return resolved === null ? null : formatNumber(shown(resolved));
      };
      const radius = text(data.radius);
      if (radius === null) {
        return null;
      }
      const end = text(data.endRadius);
      // A station's `at` runs from witness end 0; read it from the end
      // `radius` holds, which is witness end 1 on an edge run backwards
      // (#2283 review). Edges run both ways have no one such end.
      const runs = data.edgeRuns ?? [];
      const back = runs.includes(false);
      const mixed = back && runs.includes(true);
      const stations = (data.radiusStations ?? [])
        .map((s) => ({ radius: s.radius, at: back ? 1 - s.at : s.at }))
        .sort((a, b) => a.at - b.at);
      const vertexRadii = data.vertexRadii ?? [];
      // M03 (v151): a per-corner fillet's range is every radius it reaches:
      // its corners', an end no corner names (#2283) and its stations'.
      const corners = [
        ...vertexRadii.map((entry) => entry.radius),
        ...(vertexRadii.length > 0 && data.endRadius !== undefined
          ? (data.edgeHashes ?? []).flatMap((_, edge) =>
              ([0, 1] as const)
                .filter(
                  (at) =>
                    !vertexRadii.some((v) => v.edge === edge && v.end === at)
                )
                // An unnamed end keeps `radius` at the edge's start and
                // `endRadius` at its end, as the kernel ran it.
                .map((at) =>
                  (at === 0) === (data.edgeRuns?.[edge] !== false)
                    ? data.radius
                    : data.endRadius!
                )
            )
          : []),
        ...(vertexRadii.length > 0 || mixed
          ? stations.map((s) => s.radius)
          : [])
      ];
      // Stations on edges run both ways read as the range they span.
      const reached = (
        mixed && vertexRadii.length === 0 && stations.length > 0
          ? [data.radius, data.endRadius, ...corners]
          : corners
      ).map(resolve);
      // A radius that does not resolve leaves the range unknown, not narrower.
      if (reached.includes(null)) return null;
      if (reached.length > 0) {
        const low = formatNumber(shown(Math.min(...(reached as number[]))));
        const high = formatNumber(shown(Math.max(...(reached as number[]))));
        const count = stations.length;
        return withEdgeCount(
          data.edgeHashes,
          data.edgeReferences,
          vertexRadii.length === 0
            ? `R ${low}–${high} ${unit} · ${count} station${count > 1 ? 's' : ''}`
            : low === high
              ? `R ${low} ${unit} at each corner`
              : `R ${low}–${high} ${unit} by corner`
        );
      }
      // #2283: interior stations read in order along the edge, with where
      // they sit, so a station outside the end radii is never hidden.
      const via =
        end === null ? [] : stations.map((s) => text(s.radius) ?? '?');
      return withEdgeCount(
        data.edgeHashes,
        data.edgeReferences,
        // "R", as the fillet's own radius chip and Options field name it:
        // History said "r 2 mm" of the value the card had called "R".
        via.length > 0
          ? `R ${[radius, ...via, end].join(' → ')} ${unit} · ${
              via.length > 1 ? 'stations' : 'station'
            } ${stations.map((s) => `${formatNumber(s.at * 100)}%`).join(', ')}`
          : end !== null
            ? `R ${radius}–${end} ${unit}`
            : `R ${radius} ${unit}`
      );
    }
    case 'chamfer': {
      const distance = len(data.distance);
      if (distance === null) {
        return null;
      }
      const second = data.distance2 === undefined ? null : len(data.distance2);
      if (second !== null) {
        return withEdgeCount(
          data.edgeHashes,
          data.edgeReferences,
          `${distance} × ${second} ${unit}`
        );
      }
      const angle = data.angleDeg === undefined ? null : num(data.angleDeg);
      return withEdgeCount(
        data.edgeHashes,
        data.edgeReferences,
        angle !== null
          ? `${distance} ${unit} × ${angle}°`
          : `${distance} ${unit}`
      );
    }
    case 'boolean':
      return booleanOperands(data.operation, data.targetBodyIds, bodyName);
    case 'direct-edit':
      return directEditSummary(data.operation, len, unit);
    case 'pattern': {
      // M02 (schema v63): one instance per point, the original's included.
      const count =
        data.patternKind === 'points'
          ? (data.points?.pointIds.length ?? null)
          : num(data.count);
      if (count === null) {
        return null;
      }
      // M02: copies left out are counted, so "× 5" never hides a gap.
      const skipped = data.skippedInstances?.length ?? 0;
      const gap = skipped > 0 ? ` · ${skipped} skipped` : '';
      // M02 (schema v119): the one reflected copy.
      if (data.patternKind === 'mirror') return `Mirrored${gap}`;
      if (data.patternKind === 'grid') {
        // Absent count2 reads as count (see FeatureData).
        const count2 = data.count2 === undefined ? count : num(data.count2);
        // M02 (schema v163): a third direction's layers multiply on.
        const count3 = data.axis3 === undefined ? null : num(data.count3);
        if (data.axis3 !== undefined && count3 === null) return null;
        return count2 === null
          ? null
          : `${count} × ${count2}${count3 === null ? '' : ` × ${count3}`}${gap}`;
      }
      // M02 (schema v163): copies that keep the original's orientation.
      if (data.patternKind === 'circular' && data.orientation === 'uniform') {
        return `× ${count} uniform${gap}`;
      }
      // M02 (schema v120): a row spaced over its total length says so.
      // A length in the document's units, as the kernel builds it (review:
      // a suffixed total read as no number at all).
      const total =
        data.spacingMode === 'total' ? lengthValue(data.spacing) : null;
      return total !== null
        ? `× ${count} over ${total} ${unit}${gap}`
        : `× ${count}${gap}`;
    }
    case 'transform': {
      // M10 (schema v137): a linked copy counts its stamps; any other
      // transform has no single driving value.
      const stamps = transformStampBodyIds(data).length;
      return stamps > 0 ? `× ${stamps + 1} copies` : null;
    }
    default:
      return null;
  }
}
