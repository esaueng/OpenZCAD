import { Check, Layers3, X } from 'lucide-react';
import { platformShortcutLabel } from '../lib/platformShortcut';

interface ProfileQuickActionProps {
  profileName: string;
  profileCount?: number;
  /** The live key that extrudes from here; no keycap when unbound. */
  extrudeKey?: string;
  onExtrude(): void;
  onDismiss(): void;
}

export function ProfileQuickAction({
  profileName,
  profileCount = 1,
  extrudeKey,
  onExtrude,
  onDismiss
}: ProfileQuickActionProps) {
  return (
    <div
      className="profile-quick-action"
      role="region"
      aria-label="Selected closed profile"
    >
      <span className="profile-ready-icon">
        <Check size={14} aria-hidden="true" />
      </span>
      <span className="profile-quick-copy">
        <strong>
          {profileCount} closed profile{profileCount === 1 ? '' : 's'} selected
        </strong>
        <small>{profileName}</small>
      </span>
      <button type="button" className="profile-extrude" onClick={onExtrude}>
        <Layers3 size={15} aria-hidden="true" />
        Extrude
        {extrudeKey && <kbd>{platformShortcutLabel(extrudeKey)}</kbd>}
      </button>
      <button
        type="button"
        className="profile-dismiss"
        aria-label="Deselect profile"
        onClick={onDismiss}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
