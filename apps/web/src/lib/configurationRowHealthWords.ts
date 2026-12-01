import type {
  ConfigurationRow,
  FeatureId,
  FeatureNode
} from '@openzcad/shared';
import type {
  ConfigurationRowFailedFeature,
  ConfigurationRowFailure,
  ConfigurationRowHealth
} from './configurationRowHealth';

/**
 * F06 (#2463): a configuration row's health in the app's words, for the
 * configuration table and Assemble's parts. Read only by panels that load
 * on their own, so it stays out of the entry chunk. Names come from the
 * model's features: a sketch is named by its sketch feature.
 */

/** What the indicator can take the user to. */
export type ConfigurationRowHealthTarget =
  | { kind: 'sketch'; featureId: FeatureId; name: string }
  | { kind: 'feature'; featureId: FeatureId; name: string };

/** A row's health as the configuration table shows it. */
export interface ConfigurationRowHealthView {
  health: ConfigurationRowHealth;
  /** OK, Stand-in, Failed, Checking or Not checked. */
  label: string;
  /** The plain-language detail (`describeRowHealth`). */
  message: string;
  /** The sketch or feature to go to, when there is one. */
  target: ConfigurationRowHealthTarget | null;
}

/** "Constraints conflict" reads "constraints conflict" mid-sentence. */
function midSentence(text: string): string {
  const trimmed = text.trim().replace(/\.$/, '');
  return /^[A-Z][a-z]/.test(trimmed)
    ? trimmed[0]!.toLowerCase() + trimmed.slice(1)
    : trimmed;
}

/** A sentence ends with one full stop. */
function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** The sketch feature of a failed solve's sketch. */
function sketchFeature(
  features: readonly FeatureNode[],
  sketchId: string
): FeatureNode | undefined {
  return features.find(
    (feature) =>
      feature.data.featureKind === 'sketch' &&
      feature.data.sketchId === sketchId
  );
}

/**
 * The failed sketch's name: its feature's, or the one the solve's words
 * give ("Boss is Over-constrained.") once the sketch is gone.
 */
function sketchName(
  features: readonly FeatureNode[],
  failure: ConfigurationRowFailure
): string | null {
  const feature = failure.sketchId
    ? sketchFeature(features, failure.sketchId)
    : undefined;
  if (feature) return feature.name;
  const ending = failure.status ? ` is ${failure.status}.` : null;
  return ending && failure.reason.endsWith(ending)
    ? failure.reason.slice(0, -ending.length)
    : null;
}

/** The feature's current name, or the one the build gave. */
function featureName(
  features: readonly FeatureNode[],
  feature: ConfigurationRowFailedFeature
): string {
  return (
    features.find((node) => node.featureId === feature.featureId)?.name ??
    feature.name
  );
}

/**
 * A row's health in the app's words, led by the row's name: "Large: sketch
 * Boss can't be solved — constraints conflict."
 */
export function describeRowHealth(
  features: readonly FeatureNode[],
  rowName: string,
  health: ConfigurationRowHealth
): string {
  switch (health.kind) {
    case 'ok':
      return `${rowName} builds.`;
    case 'checking':
      return `Checking ${rowName} after the last change…`;
    case 'unchecked':
      return health.reason
        ? sentence(
            `${rowName} couldn't be checked — ${midSentence(health.reason)}`
          )
        : `${rowName} is not checked: no assembly part or drawing view shows it.`;
    case 'stand-in': {
      const [first, ...rest] = health.features;
      if (!first)
        return health.waiting
          ? `${rowName}: built without a font or an imported file that is still loading.`
          : `${rowName}: a feature does not build in this configuration.`;
      const more =
        rest.length === 0
          ? ''
          : ` (and ${rest.length} more feature${rest.length === 1 ? '' : 's'})`;
      return sentence(
        `${rowName}: ${featureName(features, first)} doesn't build in this configuration${more} — ${midSentence(first.message)}`
      );
    }
    case 'failed': {
      const { failure } = health;
      switch (failure.stage) {
        case 'solve': {
          const name = sketchName(features, failure);
          if (name !== null && failure.status)
            return sentence(
              `${rowName}: sketch ${name} can't be solved — ${midSentence(failure.status)}`
            );
          return sentence(
            `${rowName}: a sketch can't be solved — ${midSentence(failure.reason)}`
          );
        }
        case 'apply': {
          // The table's own refusals lead with the row; it is said once.
          const prefix = `Configuration "${rowName}": `;
          const reason = failure.reason.startsWith(prefix)
            ? failure.reason.slice(prefix.length)
            : failure.reason;
          return sentence(
            `${rowName}: its values can't be applied — ${reason.trim()}`
          );
        }
        case 'build': {
          // A sketch the row drives failed in its rebuild (a linked sheet
          // that cannot follow the row's moved edge): named as a solve is.
          const name = failure.sketchId ? sketchName(features, failure) : null;
          if (name !== null && failure.status)
            return sentence(
              `${rowName}: sketch ${name} can't be solved — ${midSentence(failure.status)}`
            );
          return sentence(
            `${rowName}: the model can't be built — ${midSentence(failure.reason)}`
          );
        }
      }
    }
  }
}

/** A short label for the indicator: OK, Stand-in, Failed… */
export function rowHealthLabel(health: ConfigurationRowHealth): string {
  switch (health.kind) {
    case 'ok':
      return 'OK';
    case 'stand-in':
      return 'Stand-in';
    case 'failed':
      return 'Failed';
    case 'checking':
      return 'Checking';
    case 'unchecked':
      return health.reason ? "Couldn't check" : 'Not checked';
  }
}

/** The sketch or feature a row's health points at, when it still exists. */
export function rowHealthTarget(
  features: readonly FeatureNode[],
  health: ConfigurationRowHealth
): ConfigurationRowHealthTarget | null {
  if (health.kind === 'failed' && health.failure.sketchId) {
    const sketch = sketchFeature(features, health.failure.sketchId);
    return sketch
      ? { kind: 'sketch', featureId: sketch.featureId, name: sketch.name }
      : null;
  }
  if (health.kind === 'stand-in')
    for (const failed of health.features) {
      const node = features.find(
        (feature) => feature.featureId === failed.featureId
      );
      if (node)
        return { kind: 'feature', featureId: node.featureId, name: node.name };
    }
  return null;
}

/** Each row's health in `health`, worded for the table. */
export function rowHealthViews(
  rows: readonly Pick<ConfigurationRow, 'id' | 'name'>[],
  features: readonly FeatureNode[],
  health: ReadonlyMap<string, ConfigurationRowHealth>
): Map<string, ConfigurationRowHealthView> {
  const views = new Map<string, ConfigurationRowHealthView>();
  for (const row of rows) {
    const entry = health.get(row.id);
    if (!entry) continue;
    views.set(row.id, {
      health: entry,
      label: rowHealthLabel(entry),
      message: describeRowHealth(features, row.name, entry),
      target: rowHealthTarget(features, entry)
    });
  }
  return views;
}
