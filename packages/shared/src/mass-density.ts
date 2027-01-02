import type { UnitSystem } from './index';
import {
  MATERIAL_PROPERTY_NAMES,
  parseMaterialProperties,
  type MaterialProperties
} from './material-properties';

/**
 * Explicit density for mass-property display (ROADMAP F02).
 *
 * The kernel publishes geometric moments at unit density — `BodyMassProperties`
 * carries no material, and `BodyRepresentation.volume` is the better number
 * for `mass = density * volume` (see the type's own contract). This module is
 * the caller that knows what the part is made of: it turns a stored density
 * choice into physical mass and inertia in the document's own unit system.
 *
 * Pure arithmetic, no kernel calls: every conversion here is closed form and
 * covered against hand-computed values, so the Inspector renders these
 * without a second measurement pass.
 */

/** One material preset: density in kilograms per cubic metre (SI). */
export interface MaterialDensityPreset {
  id: string;
  label: string;
  densityKgPerM3: number;
}

/**
 * The shipped preset catalogue. Densities are nominal handbook values for
 * display arithmetic, not a material certification — a 6061 temper or an
 * infill percentage moves the real part, and the Custom entry exists for
 * exactly that reason.
 */
export const MATERIAL_DENSITY_PRESETS: readonly MaterialDensityPreset[] = [
  { id: 'steel', label: 'Steel', densityKgPerM3: 7850 },
  { id: 'aluminium-6061', label: 'Aluminium 6061', densityKgPerM3: 2700 },
  { id: 'stainless', label: 'Stainless', densityKgPerM3: 8000 },
  { id: 'brass', label: 'Brass', densityKgPerM3: 8500 },
  { id: 'titanium', label: 'Titanium', densityKgPerM3: 4430 },
  { id: 'abs', label: 'ABS', densityKgPerM3: 1040 },
  { id: 'pla', label: 'PLA', densityKgPerM3: 1240 },
  { id: 'petg', label: 'PETG', densityKgPerM3: 1270 },
  { id: 'nylon', label: 'Nylon', densityKgPerM3: 1150 },
  { id: 'oak', label: 'Oak', densityKgPerM3: 750 }
];

export function materialPresetById(id: string): MaterialDensityPreset | null {
  return MATERIAL_DENSITY_PRESETS.find((preset) => preset.id === id) ?? null;
}

/**
 * Which density the mass display uses. `unit` is the historical default —
 * geometric moments with no material — so every existing display reads
 * exactly as it did until a preset is picked. A document holds one per body
 * (`BodyMaterials`) and, with a material column, one per configuration row.
 * A custom material can hold stiffness and strength values too (schema v177);
 * a preset's are the app's own (`MATERIAL_PRESET_PROPERTIES`).
 */
export type MassDensitySelection =
  | { kind: 'unit' }
  | { kind: 'preset'; presetId: string }
  | {
      kind: 'custom';
      densityKgPerM3: number;
      /** At least one value, or absent. */
      properties?: MaterialProperties;
    };

export const UNIT_MASS_DENSITY_SELECTION: MassDensitySelection = {
  kind: 'unit'
};

/**
 * A custom density is only meaningful as a positive finite number. The upper
 * bound (100 000 kg/m³, ~4× osmium) catches unit slips — grams per cubic
 * centimetre typed as kilograms per cubic metre reads 1000× light rather
 * than refusing, but a value past any real material is refused instead of
 * silently publishing tonnes for a thimble.
 */
export const MAX_CUSTOM_DENSITY_KG_PER_M3 = 100_000;

export function parseCustomDensityKgPerM3(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= MAX_CUSTOM_DENSITY_KG_PER_M3
    ? value
    : null;
}

/**
 * Normalizes a stored selection the way the preference loader does: an
 * unknown preset id or an out-of-range custom density falls back to unit
 * density rather than to a neighbouring material, because a silently
 * substituted material publishes a wrong mass as data.
 */
export function normalizeMassDensitySelection(
  value: unknown
): MassDensitySelection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return UNIT_MASS_DENSITY_SELECTION;
  }
  const candidate = value as Partial<MassDensitySelection> &
    Record<string, unknown>;
  if (candidate.kind === 'preset' && typeof candidate.presetId === 'string') {
    return materialPresetById(candidate.presetId)
      ? { kind: 'preset', presetId: candidate.presetId }
      : UNIT_MASS_DENSITY_SELECTION;
  }
  if (candidate.kind === 'custom') {
    const density = parseCustomDensityKgPerM3(candidate.densityKgPerM3);
    if (density === null) return UNIT_MASS_DENSITY_SELECTION;
    if (!Object.hasOwn(candidate, 'properties'))
      return { kind: 'custom', densityKgPerM3: density };
    const properties = parseMaterialProperties(
      (candidate as { properties?: unknown }).properties
    );
    return properties === null
      ? UNIT_MASS_DENSITY_SELECTION
      : { kind: 'custom', densityKgPerM3: density, properties };
  }
  return UNIT_MASS_DENSITY_SELECTION;
}

/**
 * Why a stored selection cannot be kept, or null. A preset this client does
 * not know, or a bad density, would read back as unit density: refuse it
 * rather than quietly change a mass. Worded to follow what holds it.
 */
export function massDensitySelectionError(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return 'has no material.';
  const record = value as Record<string, unknown>;
  const normalized = normalizeMassDensitySelection(value) as unknown as Record<
    string,
    unknown
  >;
  const keys = Object.keys(normalized);
  return Object.keys(record).length === keys.length &&
    // `properties` that are not exactly stored values normalize to unit
    // density, so where the kinds agree they were read whole.
    keys.every((key) => key === 'properties' || record[key] === normalized[key])
    ? null
    : 'has a material this version does not know.';
}

/**
 * One text per material, whatever order its fields were stored in. Where its
 * values come from is not part of it: see {@link sameMassDensitySelection}.
 */
export function massDensityKey(selection: MassDensitySelection): string {
  switch (selection.kind) {
    case 'unit':
      return 'unit';
    case 'preset':
      return `preset:${selection.presetId}`;
    case 'custom':
      return [
        `custom:${selection.densityKgPerM3}`,
        ...MATERIAL_PROPERTY_NAMES.flatMap((name) => {
          const entry = selection.properties?.[name];
          return entry ? [`${name}=${entry.value}`] : [];
        })
      ].join(':');
  }
}

/** The same material with the same sources: storing one over the other changes nothing. */
export function sameMassDensitySelection(
  a: MassDensitySelection,
  b: MassDensitySelection
): boolean {
  if (massDensityKey(a) !== massDensityKey(b)) return false;
  if (a.kind !== 'custom' || b.kind !== 'custom') return true;
  return MATERIAL_PROPERTY_NAMES.every(
    (name) => a.properties?.[name]?.source === b.properties?.[name]?.source
  );
}

/**
 * Resolves a selection to an SI density, or `null` for unit density.
 * `null` is not zero — it means "geometric moments, no material" — so
 * callers must keep the historical unit-density display rather than
 * multiplying by one.
 */
export function resolveDensityKgPerM3(
  selection: MassDensitySelection
): number | null {
  if (selection.kind === 'preset') {
    return materialPresetById(selection.presetId)?.densityKgPerM3 ?? null;
  }
  if (selection.kind === 'custom') {
    return parseCustomDensityKgPerM3(selection.densityKgPerM3);
  }
  return null;
}

/** Human-readable density line for the current selection, e.g. for a label. */
export function describeMassDensitySelection(
  selection: MassDensitySelection
): string {
  if (selection.kind === 'preset') {
    const preset = materialPresetById(selection.presetId);
    return preset
      ? `${preset.label} · ${preset.densityKgPerM3} kg/m³`
      : 'unit density';
  }
  if (selection.kind === 'custom') {
    const density = parseCustomDensityKgPerM3(selection.densityKgPerM3);
    return density === null ? 'unit density' : `Custom · ${density} kg/m³`;
  }
  return 'unit density';
}

/** Metres per document length unit. The inch follows the international definition. */
export const DOCUMENT_UNIT_TO_METRES: Record<UnitSystem, number> = {
  mm: 0.001,
  cm: 0.01,
  m: 1,
  inch: 0.0254
};

export const KG_PER_LB = 0.45359237;

/**
 * Physical mass of a body: density times the SI volume. `volumeDocumentUnits`
 * is `BodyRepresentation.volume`, in cubic document units.
 */
export function massKg(
  volumeDocumentUnits: number,
  units: UnitSystem,
  densityKgPerM3: number
): number {
  const metres = DOCUMENT_UNIT_TO_METRES[units];
  return densityKgPerM3 * volumeDocumentUnits * metres ** 3;
}

/**
 * One kernel inertia component (document_units^5 at unit density) in SI
 * (kg·m²). Linear in density like the mass: doubling the density doubles
 * every component, and the principal axes — directions — never move.
 */
export function inertiaSiKgM2(
  inertiaDocumentUnits5: number,
  units: UnitSystem,
  densityKgPerM3: number
): number {
  const metres = DOCUMENT_UNIT_TO_METRES[units];
  return densityKgPerM3 * inertiaDocumentUnits5 * metres ** 5;
}

export type DisplayMassUnit = 'g' | 'kg' | 'lb';

/**
 * Which mass unit a figure is shown in. Metric documents stay metric and
 * pick grams below one kilogram so a small steel bracket reads "62.8 g"
 * rather than "0.063 kg"; inch documents read pounds, the unit the rest of
 * the document already measures in.
 */
export function displayMassUnit(
  massKgValue: number,
  units: UnitSystem
): DisplayMassUnit {
  if (units === 'inch') {
    return 'lb';
  }
  return massKgValue < 1 ? 'g' : 'kg';
}

export function convertMass(massKgValue: number, to: DisplayMassUnit): number {
  switch (to) {
    case 'g':
      return massKgValue * 1000;
    case 'lb':
      return massKgValue / KG_PER_LB;
    case 'kg':
      return massKgValue;
  }
}

/** Short document length name for composed units (`in`, not `inch`). */
export function displayLengthName(units: UnitSystem): string {
  return units === 'inch' ? 'in' : units;
}

/**
 * The inertia unit belonging to a mass unit in this document's length unit:
 * `g·mm²`, `kg·mm²`, `kg·cm²`, `kg·m²`, `lb·in²`. Inertia is always shown
 * beside the mass it belongs to, in the same mass unit, so the two stay
 * consistent with each other at every density.
 */
export function displayInertiaUnit(
  massUnit: DisplayMassUnit,
  units: UnitSystem
): string {
  return `${massUnit}·${displayLengthName(units)}²`;
}

export function convertInertia(
  siKgM2: number,
  massUnit: DisplayMassUnit,
  units: UnitSystem
): number {
  const metres = DOCUMENT_UNIT_TO_METRES[units];
  const massKgPerUnit =
    massUnit === 'g' ? 0.001 : massUnit === 'lb' ? KG_PER_LB : 1;
  return siKgM2 / (massKgPerUnit * metres * metres);
}
