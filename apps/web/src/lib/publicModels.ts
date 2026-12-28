/** The public catalog is a closed list of recipes, never a lookup by project id. */
export interface ModelField {
  key: string;
  label: string;
  initial: number;
  min: number;
  max: number;
  integer?: boolean;
}

function field(
  key: string,
  label: string,
  initial: number,
  min: number,
  max: number,
  integer = false
): ModelField {
  return { key, label, initial, min, max, integer };
}

// Bounds are independent: every combination must leave material around each
// cut, avoid intersecting fins and preserve the picked finishing edges.
export const publicModels = [
  {
    slug: 'mounting-bracket',
    name: 'Mounting bracket',
    category: 'Mounting',
    description: 'L-bracket with two base holes and a raised boss.',
    fields: [
      field('width', 'Width', 80, 72, 160),
      field('mount_inset', 'Hole inset', 16, 8, 26),
      field('mount_r', 'Mounting hole radius', 3, 1, 5)
    ]
  },
  {
    slug: 'pipe-flange',
    name: 'Pipe flange',
    category: 'Components',
    description: 'Round flange with a raised hub and bolt circle.',
    fields: [
      field('bore_r', 'Bore radius', 12, 4, 18),
      field('bolt_r', 'Bolt hole radius', 3, 1, 5),
      field('bolt_count', 'Bolt holes', 6, 3, 12, true)
    ]
  },
  {
    slug: 'heat-sink',
    name: 'Heat sink',
    category: 'Components',
    description: 'Parallel fins on a solid rectangular base.',
    fields: [
      field('fin_h', 'Fin height', 22, 8, 50),
      field('fin_t', 'Fin thickness', 3, 1, 4),
      field('fin_count', 'Fins', 8, 3, 8, true)
    ]
  },
  {
    slug: 'parts-tray',
    name: 'Parts tray',
    category: 'Storage',
    description: 'Open tray for screws, fittings and small parts.',
    fields: [
      field('width', 'Width', 100, 30, 300),
      field('depth', 'Depth', 65, 30, 300),
      field('height', 'Height', 25, 10, 120),
      field('wall', 'Wall and base thickness', 2, 1, 6)
    ]
  },
  {
    slug: 'spacer',
    name: 'Spacer',
    category: 'Components',
    description: 'Cylindrical spacer with a through hole.',
    fields: [
      field('outer_d', 'Outer diameter', 16, 12, 60),
      field('bore_d', 'Bore diameter', 6, 1, 10),
      field('height', 'Height', 20, 2, 100)
    ]
  },
  {
    slug: 'adapter-plate',
    name: 'Adapter plate',
    category: 'Mounting',
    description: 'Flat plate with four inset mounting holes.',
    fields: [
      field('width', 'Width', 100, 45, 300),
      field('depth', 'Depth', 60, 45, 300),
      field('thickness', 'Thickness', 5, 1, 25),
      field('inset', 'Hole inset', 10, 7, 16),
      field('hole_d', 'Hole diameter', 5, 1, 10)
    ]
  }
] as const;

export type PublicModel = (typeof publicModels)[number];
export type ModelValues = Record<string, string>;

export function defaultsFor(model: PublicModel): ModelValues {
  return Object.fromEntries(
    model.fields.map((f) => [f.key, String(f.initial)])
  );
}

export function validDimension(field: ModelField, value: string): boolean {
  const n = Number(value);
  return (
    /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) &&
    Number.isFinite(n) &&
    n >= field.min &&
    n <= field.max &&
    (!field.integer || Number.isInteger(n))
  );
}

export function modelAtPath(path: string) {
  return publicModels.find((model) => path === '/models/' + model.slug);
}

/** The public URL carries only these numeric dimensions in millimetres.
 * No document, account identifiers, share fragments or expressions. */
export function dimensionsFromSearch(
  model: PublicModel,
  search: string
): ModelValues {
  const query = new URLSearchParams(search);
  const values = defaultsFor(model);
  for (const f of model.fields) {
    const entries = query.getAll(f.key);
    if (!entries.length) continue;
    // An invalid or ambiguous dimension must not silently export a default size.
    const raw = entries[0] ?? '';
    values[f.key] =
      entries.length === 1 && validDimension(f, raw) ? String(Number(raw)) : '';
  }
  return values;
}

export function modelPath(model: PublicModel, values?: ModelValues) {
  const query = new URLSearchParams();
  for (const f of model.fields) {
    const raw = values?.[f.key];
    if (raw && validDimension(f, raw) && Number(raw) !== f.initial)
      query.set(f.key, String(Number(raw)));
  }
  return '/models/' + model.slug + (query.size ? '?' + query.toString() : '');
}
