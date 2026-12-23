import type {
  ImportedFeatureKind,
  ImportedFeatureParameterName
} from '@openzcad/shared';

const KIND_LABELS: Record<ImportedFeatureKind, string> = {
  fillet: 'Fillet',
  chamfer: 'Chamfer',
  through_hole: 'Through hole',
  blind_hole: 'Blind hole',
  counterbore: 'Counterbore',
  countersink: 'Countersink',
  boss: 'Boss',
  pocket: 'Pocket',
  through_slot: 'Through slot',
  pad: 'Pad',
  faces: 'Faces'
};

const PARAMETER_LABELS: Record<
  Exclude<ImportedFeatureParameterName, 'stage_radius' | 'stage_depth'>,
  string
> = {
  radius: 'Radius',
  distance: 'Distance',
  depth: 'Depth',
  height: 'Height',
  width: 'Width',
  length: 'Length'
};

/** The name a feature model reading's kind is shown under. */
export function importedFeatureKindLabel(kind: ImportedFeatureKind): string {
  return KIND_LABELS[kind];
}

/** The name a feature dimension is shown under; stages count from 1. */
export function importedFeatureParameterLabel(
  name: ImportedFeatureParameterName,
  stage?: number
): string {
  if (name === 'stage_radius' || name === 'stage_depth') {
    const step = stage === undefined ? '' : ` ${stage + 1}`;
    return `Step${step} ${name === 'stage_radius' ? 'radius' : 'depth'}`;
  }
  return PARAMETER_LABELS[name];
}
