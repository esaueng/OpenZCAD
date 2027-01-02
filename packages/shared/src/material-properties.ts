import type { UnitSystem } from './index';
import type { MassDensitySelection } from './mass-density';

/**
 * L16 material data (schema v177): the stiffness, strength and thermal values
 * a simulation needs beside the density, each with where it comes from.
 *
 * A preset's values are the app's, below. A custom material's are stored with
 * it in the document (`MassDensitySelection`), in the units their names say,
 * whatever the document's unit is: converting the project changes none of
 * them. A value nobody knows is absent. It is never guessed: a solve that
 * needs it stops and says which one (`solverMaterial`).
 */
export const MATERIAL_PROPERTY_NAMES = [
  'youngsModulusMPa',
  'poissonsRatio',
  'yieldStrengthMPa',
  'thermalExpansionPerK',
  'thermalConductivityWPerMK'
] as const;

export type MaterialPropertyName = (typeof MATERIAL_PROPERTY_NAMES)[number];

export interface MaterialPropertyValue {
  value: number;
  /** Where the value comes from; absent when nobody said. */
  source?: string;
}

export type MaterialProperties = Partial<
  Record<MaterialPropertyName, MaterialPropertyValue>
>;

export const MAX_MATERIAL_SOURCE_LENGTH = 200;

/** In words, as a message or a label names them. */
export const MATERIAL_PROPERTY_LABELS: Record<MaterialPropertyName, string> = {
  youngsModulusMPa: 'stiffness',
  poissonsRatio: "Poisson's ratio",
  yieldStrengthMPa: 'yield strength',
  thermalExpansionPerK: 'thermal expansion',
  thermalConductivityWPerMK: 'heat conduction'
};

/**
 * The largest value taken, far past any real material, to catch one typed in
 * the wrong unit, such as pascals for megapascals. Poisson's ratio has the
 * solver's own range, from 0 to below 0.5.
 */
const MAX_VALUE: Record<MaterialPropertyName, number> = {
  youngsModulusMPa: 10_000_000,
  poissonsRatio: 0.5,
  yieldStrengthMPa: 100_000,
  thermalExpansionPerK: 0.001,
  thermalConductivityWPerMK: 100_000
};

export function isMaterialPropertyValue(
  name: MaterialPropertyName,
  value: unknown
): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  const max = MAX_VALUE[name];
  switch (name) {
    case 'poissonsRatio':
      return value >= 0 && value < max;
    case 'thermalExpansionPerK':
      // Some materials barely grow with heat, or shrink.
      return Math.abs(value) <= max;
    default:
      return value > 0 && value <= max;
  }
}

function isSource(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_MATERIAL_SOURCE_LENGTH &&
    value === value.trim()
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The stored values of a custom material, copied, or null when they are not
 * exactly that: at least one value, and nothing this version does not know.
 */
export function parseMaterialProperties(
  value: unknown
): MaterialProperties | null {
  if (!isRecord(value)) return null;
  const names = Object.keys(value);
  if (
    names.length === 0 ||
    !names.every((name) =>
      (MATERIAL_PROPERTY_NAMES as readonly string[]).includes(name)
    )
  )
    return null;
  const parsed: MaterialProperties = {};
  for (const name of MATERIAL_PROPERTY_NAMES) {
    if (!Object.hasOwn(value, name)) continue;
    const entry = value[name];
    if (!isRecord(entry) || !isMaterialPropertyValue(name, entry.value))
      return null;
    const sourced = Object.hasOwn(entry, 'source');
    if (Object.keys(entry).length !== (sourced ? 2 : 1)) return null;
    if (!sourced) parsed[name] = { value: entry.value };
    else if (isSource(entry.source))
      parsed[name] = { value: entry.value, source: entry.source };
    else return null;
  }
  return parsed;
}

/** What a preset's strength values are of, beyond its name. */
export interface MaterialPresetProperties {
  /** The grade or condition the values hold for. */
  grade?: string;
  /** What to know before trusting them. */
  note?: string;
  properties: MaterialProperties;
}

const MOULDED_PLASTIC =
  'For solid moulded plastic. A 3D-printed part is weaker, above all between its layers.';
const LOW_CARBON_STEEL = 'Typical of low-carbon steel (AISI 1018/1020)';
const ALUMINUM_ASSOCIATION =
  'Aluminum Association typical value for 6061-T6 (ASM data sheet)';
const MATWEB_304 = 'Typical of annealed AISI 304 (MatWeb data sheet)';
const ASM_TI64 = 'Typical of annealed Ti-6Al-4V (ASM data sheet)';
const C36000 = 'Typical of C36000 (NBM Metals data sheet)';
const GP22 = 'BASF Terluran GP-22 data sheet';
const FARAH =
  'Farah, Anderson and Langer 2016, doi:10.1016/j.addr.2016.06.012, table 1';
const EASTAR = 'Eastman Eastar 6763 data sheet';
const ZYTEL = 'DuPont Zytel 101L data sheet, conditioned';

/**
 * The presets' values, by preset id. Read from the named sources on
 * 2027-01-02. A metal's yield strength is the minimum its standard
 * guarantees, not the higher typical value, so a safety factor errs on the
 * safe side. A plastic has no such standard: its values are one common
 * grade's.
 */
export const MATERIAL_PRESET_PROPERTIES: Readonly<
  Record<string, MaterialPresetProperties>
> = {
  steel: {
    grade: 'Structural steel, ASTM A36',
    note: 'Plate thicker than 200 mm can yield from 220 MPa.',
    properties: {
      youngsModulusMPa: {
        value: 200_000,
        source: 'Typical of ASTM A36 (AZoM data sheet)'
      },
      poissonsRatio: { value: 0.29, source: LOW_CARBON_STEEL },
      yieldStrengthMPa: {
        value: 250,
        source: 'ASTM A36 minimum, up to 200 mm thick'
      },
      thermalExpansionPerK: {
        value: 11.7e-6,
        source: `${LOW_CARBON_STEEL}, 0 to 100 °C`
      },
      thermalConductivityWPerMK: { value: 51.9, source: LOW_CARBON_STEEL }
    }
  },
  'aluminium-6061': {
    grade: 'Aluminium 6061-T6',
    note: 'Welding or heating the part lowers its yield strength.',
    properties: {
      youngsModulusMPa: { value: 68_900, source: ALUMINUM_ASSOCIATION },
      poissonsRatio: {
        value: 0.33,
        source: 'Estimated from similar aluminium alloys (ASM data sheet)'
      },
      yieldStrengthMPa: {
        value: 240,
        source: 'ASTM B209 and B221 minimum for 6061-T6'
      },
      thermalExpansionPerK: {
        value: 23.6e-6,
        source: `${ALUMINUM_ASSOCIATION}, 20 to 100 °C`
      },
      thermalConductivityWPerMK: { value: 167, source: ALUMINUM_ASSOCIATION }
    }
  },
  stainless: {
    grade: 'Stainless steel 304, annealed',
    properties: {
      youngsModulusMPa: { value: 193_000, source: MATWEB_304 },
      poissonsRatio: { value: 0.29, source: MATWEB_304 },
      yieldStrengthMPa: {
        value: 205,
        source: 'ASTM A240 and A276 minimum for annealed 304'
      },
      thermalExpansionPerK: {
        value: 17.3e-6,
        source: `${MATWEB_304}, 0 to 100 °C`
      },
      thermalConductivityWPerMK: { value: 16.2, source: MATWEB_304 }
    }
  },
  brass: {
    grade: 'Free-cutting brass C36000, half hard (H02)',
    note: 'Thick rod yields sooner: from 105 MPa at 75 mm.',
    properties: {
      youngsModulusMPa: { value: 96_500, source: C36000 },
      poissonsRatio: {
        value: 0.32,
        source:
          'From the tensile and shear stiffness in the NBM Metals data sheet'
      },
      yieldStrengthMPa: {
        value: 170,
        source: 'Minimum for half-hard C36000 bar (National Bronze data sheet)'
      },
      thermalExpansionPerK: {
        value: 20.5e-6,
        source: 'Typical of C36000, 20 to 300 °C (AZoM data sheet)'
      },
      thermalConductivityWPerMK: {
        value: 115,
        source: 'Typical of C36000 (AZoM data sheet)'
      }
    }
  },
  titanium: {
    grade: 'Titanium Grade 5 (Ti-6Al-4V), annealed',
    properties: {
      youngsModulusMPa: { value: 113_800, source: ASM_TI64 },
      poissonsRatio: { value: 0.342, source: ASM_TI64 },
      yieldStrengthMPa: {
        value: 825,
        source: 'Minimum for annealed Grade 5 (RS Pro data sheet)'
      },
      thermalExpansionPerK: {
        value: 8.6e-6,
        source: `${ASM_TI64}, 20 to 100 °C`
      },
      thermalConductivityWPerMK: { value: 6.7, source: ASM_TI64 }
    }
  },
  abs: {
    grade: 'General-purpose ABS',
    note: MOULDED_PLASTIC,
    properties: {
      youngsModulusMPa: { value: 2_300, source: `${GP22}, ISO 527` },
      poissonsRatio: {
        value: 0.35,
        source: "Machinery's Handbook, 31st edition, unfilled ABS"
      },
      yieldStrengthMPa: { value: 45, source: `${GP22}, ISO 527` },
      thermalExpansionPerK: {
        value: 95e-6,
        source: `${GP22}, middle of 80 to 110 × 10⁻⁶, 23 to 80 °C`
      },
      thermalConductivityWPerMK: { value: 0.17, source: GP22 }
    }
  },
  pla: {
    grade: 'PLA',
    note: `${MOULDED_PLASTIC} It softens from about 55 °C.`,
    properties: {
      youngsModulusMPa: { value: 3_500, source: FARAH },
      poissonsRatio: { value: 0.36, source: FARAH },
      yieldStrengthMPa: {
        value: 60,
        source: 'NatureWorks Ingeo 4043D data sheet, film, ASTM D882'
      },
      thermalConductivityWPerMK: { value: 0.111, source: `${FARAH}, 48 °C` }
    }
  },
  petg: {
    grade: 'PETG',
    note: MOULDED_PLASTIC,
    properties: {
      youngsModulusMPa: { value: 2_100, source: `${EASTAR}, ISO 527` },
      poissonsRatio: {
        value: 0.38,
        source:
          'Assumed: no published value found. Rigid plastics are mostly 0.35 to 0.40'
      },
      yieldStrengthMPa: { value: 50, source: `${EASTAR}, ISO 527` },
      thermalExpansionPerK: { value: 51e-6, source: `${EASTAR}, ASTM D696` },
      thermalConductivityWPerMK: { value: 0.21, source: EASTAR }
    }
  },
  nylon: {
    grade: 'Nylon 66, in balance with room air (50 % humidity)',
    note: `${MOULDED_PLASTIC} Dry nylon is about twice as stiff.`,
    properties: {
      youngsModulusMPa: { value: 1_400, source: `${ZYTEL}, ISO 527` },
      poissonsRatio: { value: 0.43, source: `${ZYTEL}, ISO 527` },
      yieldStrengthMPa: { value: 55, source: `${ZYTEL}, ISO 527` },
      thermalExpansionPerK: {
        value: 100e-6,
        source: 'DuPont Zytel 101L data sheet, dry, along the flow'
      },
      thermalConductivityWPerMK: {
        value: 0.33,
        source: 'BASF Ultramid A3K data sheet'
      }
    }
  },
  oak: {
    note: 'Wood is many times stiffer and stronger along the grain than across it, so it has no single value.',
    properties: {}
  }
};

/** What is known of a material beside its density. */
export function materialProperties(
  selection: MassDensitySelection
): MaterialProperties {
  switch (selection.kind) {
    case 'unit':
      return {};
    case 'preset':
      return Object.hasOwn(MATERIAL_PRESET_PROPERTIES, selection.presetId)
        ? MATERIAL_PRESET_PROPERTIES[selection.presetId]!.properties
        : {};
    case 'custom':
      return selection.properties ?? {};
  }
}

/** The values a stress study needs; the solver fills in none of them. */
export interface SolverMaterial {
  youngsModulusMPa: number;
  poissonsRatio: number;
  yieldStrengthMPa: number;
}

const SOLVER_NAMES = [
  'youngsModulusMPa',
  'poissonsRatio',
  'yieldStrengthMPa'
] as const satisfies readonly (keyof SolverMaterial)[];

/** The material for a solve, or the values it needs and does not have. */
export function solverMaterial(
  selection: MassDensitySelection | null
):
  | { ok: true; material: SolverMaterial }
  | { ok: false; missing: MaterialPropertyName[]; message: string } {
  const known = selection ? materialProperties(selection) : {};
  const missing = SOLVER_NAMES.filter((name) => known[name] === undefined);
  if (missing.length === 0)
    return {
      ok: true,
      material: {
        youngsModulusMPa: known.youngsModulusMPa!.value,
        poissonsRatio: known.poissonsRatio!.value,
        yieldStrengthMPa: known.yieldStrengthMPa!.value
      }
    };
  const words = missing.map((name) => MATERIAL_PROPERTY_LABELS[name]);
  return {
    ok: false,
    missing,
    message:
      !selection || selection.kind === 'unit'
        ? 'The body has no material.'
        : `The material has no ${
            words.length > 1
              ? `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`
              : words[0]
          }.`
  };
}

/** Megapascals per ksi: a pound-force is 4.4482216152605 N, an inch 25.4 mm. */
export const MPA_PER_KSI = 4448.2216152605 / 25.4 ** 2;

/** The unit a value is shown and typed in, and how many of it one stored is. */
export interface MaterialPropertyDisplay {
  unit: string;
  toShown(stored: number): number;
  toStored(shown: number): number;
}

/**
 * Stiffness and strength follow the shown length unit, as mass does: ksi
 * beside inches, else gigapascals and megapascals. Divided rather than
 * multiplied by a fraction, so `11.7` is stored as exactly 11.7e-6.
 */
export function materialPropertyDisplay(
  name: MaterialPropertyName,
  units: UnitSystem
): MaterialPropertyDisplay {
  const same = { toShown: (v: number) => v, toStored: (v: number) => v };
  const ksi = {
    unit: 'ksi',
    toShown: (v: number) => v / MPA_PER_KSI,
    toStored: (v: number) => v * MPA_PER_KSI
  };
  switch (name) {
    case 'youngsModulusMPa':
      return units === 'inch'
        ? ksi
        : {
            unit: 'GPa',
            toShown: (v) => v / 1000,
            toStored: (v) => v * 1000
          };
    case 'yieldStrengthMPa':
      return units === 'inch' ? ksi : { unit: 'MPa', ...same };
    case 'poissonsRatio':
      return { unit: '', ...same };
    case 'thermalExpansionPerK':
      return {
        unit: 'µm/(m·K)',
        toShown: (v) => v * 1_000_000,
        toStored: (v) => v / 1_000_000
      };
    case 'thermalConductivityWPerMK':
      return { unit: 'W/(m·K)', ...same };
  }
}

/** A stored value as its field shows it, without its unit: six figures. */
export function materialPropertyText(
  name: MaterialPropertyName,
  stored: number,
  units: UnitSystem
): string {
  const { toShown } = materialPropertyDisplay(name, units);
  return String(Number(toShown(stored).toPrecision(6)));
}

/** What {@link isMaterialPropertyValue} takes, in the unit it is typed in. */
export function materialPropertyRange(
  name: MaterialPropertyName,
  units: UnitSystem
): string {
  const { unit } = materialPropertyDisplay(name, units);
  const max = materialPropertyText(name, MAX_VALUE[name], units);
  switch (name) {
    case 'poissonsRatio':
      return `from 0 to below ${max}`;
    case 'thermalExpansionPerK':
      return `from -${max} to ${max} ${unit}`;
    default:
      return `above 0 and at most ${max} ${unit}`;
  }
}
