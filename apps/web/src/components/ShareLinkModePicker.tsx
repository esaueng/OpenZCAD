import { useId } from 'react';
import type { ProjectShareLinkMode } from '@openzcad/shared';

const OPTIONS: readonly { mode: ProjectShareLinkMode; label: string }[] = [
  { mode: 'view', label: 'View' },
  { mode: 'tweak', label: 'Tweak' }
];

/** What a new link's visitors may do; Tweak includes everything View does. */
export const SHARE_LINK_MODE_HINT: Record<ProjectShareLinkMode, string> = {
  view: 'Visitors can look, measure and export.',
  tweak: 'Visitors can also change parameters. Their changes stay with them.'
};

/** What a link without history shares, in place of the mode's own line. */
export const SHARE_LINK_NO_HISTORY_HINT =
  'Visitors get the finished model only: no features, sketches or parameters.';

/** The rest of what a link without history shares, under More. */
export const SHARE_LINK_NO_HISTORY_MORE =
  'Bodies you hid start hidden. The link stays as it is now until you update it.';

/**
 * What a Tweak link without history shares. The recipe reaches the
 * visitor's browser (a tweak rebuilds there), so this promises a hidden
 * feature list, not a model that cannot be reverse-engineered.
 */
export const SHARE_LINK_NO_HISTORY_TWEAK_HINT =
  'Visitors can change parameters, but never see the feature list.';

/** The rest of what a Tweak link without history shares, under More. */
export const SHARE_LINK_NO_HISTORY_TWEAK_MORE =
  'Nor the sketches or how the model was built, and a copy they make keeps the solids only. The recipe is still in their browser, hidden rather than removed. The link stays as it is now until you update it.';

/** The mode's own line for a link without history. */
export const SHARE_LINK_NO_HISTORY_MODE_HINT: Record<
  ProjectShareLinkMode,
  string
> = {
  view: 'View only: visitors get the finished solids.',
  tweak: 'Visitors can change parameters, without the feature list.'
};

/**
 * The access a new share link grants, as two native radios drawn as one
 * segmented control: arrow keys move between them, as in any radio group.
 */
export function ShareLinkModePicker({
  value,
  disabled = false,
  viewOnly = false,
  describedBy,
  onChange
}: {
  value: ProjectShareLinkMode;
  disabled?: boolean;
  /** A link without history has nothing to tweak: only View can be chosen. */
  viewOnly?: boolean;
  /** The line saying what the chosen access allows. */
  describedBy?: string;
  onChange(mode: ProjectShareLinkMode): void;
}) {
  const name = useId();
  return (
    <div
      className="sharing-link-mode"
      role="radiogroup"
      aria-label="Link access"
      aria-describedby={describedBy}
    >
      {OPTIONS.map((option) => {
        const checked = (viewOnly ? 'view' : value) === option.mode;
        return (
          // The chosen option wears a class rather than being found with
          // `:has(input:checked)`: that `:has()` sat in the on-state lists
          // above descendant rules, and any element added anywhere then
          // restyled every element under the viewer (W01, has-invalidation
          // test).
          <label
            key={option.mode}
            className={`sharing-link-mode-option${checked ? ' is-checked' : ''}`}
          >
            <input
              className="visually-hidden"
              type="radio"
              name={name}
              value={option.mode}
              checked={checked}
              disabled={disabled || (viewOnly && option.mode !== 'view')}
              onChange={() => onChange(option.mode)}
            />
            {option.label}
          </label>
        );
      })}
    </div>
  );
}
