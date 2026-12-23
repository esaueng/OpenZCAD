import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { RotateCcw, Search, X } from 'lucide-react';
import { KEYMAP_LIMITS, type KeymapOverrides } from '@openzcad/shared';
import {
  bindingHolders,
  bindingRefusal,
  chordFromEvent,
  chordTaken,
  KEYMAP_COMMANDS,
  KEYMAP_GROUPS,
  referenceKeyLabel,
  resolveKeymap,
  withBindings,
  withoutOverride,
  type KeymapCommand
} from '../lib/keymap';
import { referenceKeyShown } from '../lib/platformShortcut';
import { countLabel } from '../lib/toasts';
import { useConfirm } from './ConfirmDialog';
import { ShortcutKeys } from './ShortcutKeys';

interface KeymapEditorProps {
  overrides: KeymapOverrides;
  /** Settings › General › "Confirm destructive actions". */
  confirmDestructive?: boolean;
  onChange(overrides: KeymapOverrides): void;
}

/** A binding as every menu and tooltip on this device writes it. */
function shownChord(chord: string): string {
  return referenceKeyShown(referenceKeyLabel(chord));
}

/** The overrides with `chords` taken from every command `id` clashes with. */
function chordsFreed(
  overrides: KeymapOverrides,
  id: string,
  chords: readonly string[]
): KeymapOverrides {
  const keymap = resolveKeymap(overrides);
  return chords
    .flatMap((chord) => bindingHolders(keymap, id, chord))
    .reduce(
      (next, holder) =>
        withBindings(
          next,
          holder.id,
          keymap.bindings(holder.id).filter((bound) => !chords.includes(bound))
        ),
      overrides
    );
}

/**
 * Settings' remapping table: every command in the keymap registry, with its
 * live keys, a way to add or remove one, and a reset per command and for all
 * of them. A key that is already taken is refused with every command that
 * holds it named, rather than silently moved: Replace beside the refusal
 * moves it, in the one change that makes the binding. Reset follows the same
 * rule: a default another command now holds is refused by name, and the
 * command keeps its current keys rather than falling silently to Unassigned.
 */
export function KeymapEditor({
  overrides,
  confirmDestructive = true,
  onChange
}: KeymapEditorProps) {
  const keymap = resolveKeymap(overrides);
  const [capturing, setCapturing] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{
    id: string;
    message: string;
    /** The change Replace makes, where the key can be taken over. */
    replaced?: KeymapOverrides;
  } | null>(null);
  const [filter, setFilter] = useState('');
  const { confirm, dialog: confirmDialog } = useConfirm();
  const customized = Object.keys(overrides).length;
  const editorRef = useRef<HTMLDivElement | null>(null);
  // A removed key's button goes with its chip, and focus fell to <body>
  // (13 November review I9). It moves to the chip that took its place, the
  // one before it when it was last, or the row's Add key once none is left.
  const pendingFocusRef = useRef<{ commandId: string; index: number } | null>(
    null
  );
  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;
    const row = Array.from(
      editorRef.current?.querySelectorAll<HTMLElement>(
        '[data-keymap-command]'
      ) ?? []
    ).find((element) => element.dataset.keymapCommand === pending.commandId);
    if (!row) return;
    const removes = row.querySelectorAll<HTMLButtonElement>(
      '.keymap-chip button'
    );
    const target =
      removes.length > 0
        ? removes[Math.min(pending.index, removes.length - 1)]
        : row.querySelector<HTMLButtonElement>('.keymap-actions button');
    target?.focus();
  }, [overrides]);

  const capture = (command: KeymapCommand, event: KeyboardEvent) => {
    if (event.key === 'Tab') {
      // Focus moves on; the capture ends with it (onBlur).
      return;
    }
    // Settings closes on Escape and the workspace never sees these keys
    // while it is open; here they belong to the capture alone.
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      setCapturing(null);
      return;
    }
    const chord = chordFromEvent(event.nativeEvent);
    if (!chord) {
      // A modifier on its own: wait for the key it modifies.
      return;
    }
    const bindings = keymap.bindings(command.id);
    const refused = bindingRefusal(keymap, command.id, chord);
    if (refused) {
      setRefusal({
        id: command.id,
        message: refused,
        ...(bindingHolders(keymap, command.id, chord).length > 0 &&
        bindings.length < KEYMAP_LIMITS.chordsPerCommand
          ? {
              replaced: withBindings(
                chordsFreed(overrides, command.id, [chord]),
                command.id,
                [...bindings, chord]
              )
            }
          : {})
      });
      return;
    }
    setCapturing(null);
    setRefusal(null);
    onChange(withBindings(overrides, command.id, [...bindings, chord]));
  };

  const resetAll = async () => {
    setCapturing(null);
    setRefusal(null);
    if (
      confirmDestructive &&
      !(await confirm({
        title: `Reset ${countLabel(customized, 'custom shortcut', 'custom shortcuts')}?`,
        body: 'Every command goes back to its default keys.',
        confirmLabel: 'Reset shortcuts',
        tone: 'reset'
      }))
    ) {
      return;
    }
    onChange({});
  };

  // By name, or by a key as it is printed: "fillet", "ctrl+k".
  const wanted = filter.trim().toLowerCase();
  const matching = KEYMAP_COMMANDS.filter(
    (command) =>
      !wanted ||
      command.label.toLowerCase().includes(wanted) ||
      keymap
        .bindings(command.id)
        .some((chord) => shownChord(chord).toLowerCase() === wanted)
  );

  return (
    <div className="keymap-editor" ref={editorRef}>
      <div className="keymap-editor-bar">
        <label className="keymap-filter">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={filter}
            placeholder="Filter commands"
            aria-label="Filter commands"
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => {
              // Escape clears the filter before it closes Settings.
              if (event.key === 'Escape' && filter) {
                event.stopPropagation();
                setFilter('');
              }
            }}
          />
        </label>
        <p role="status">
          {customized === 0
            ? 'All at their defaults'
            : `${customized} customized`}
        </p>
        <button
          type="button"
          className="secondary"
          disabled={customized === 0}
          onClick={() => void resetAll()}
        >
          <RotateCcw size={14} aria-hidden="true" />
          Reset all shortcuts
        </button>
      </div>
      {confirmDialog}
      {matching.length === 0 ? (
        <p className="keymap-empty">No command matches “{filter.trim()}”.</p>
      ) : null}
      <div className="settings-control-groups">
        {KEYMAP_GROUPS.map((group) => {
          const commands = matching.filter(
            (command) => command.group === group.id
          );
          if (commands.length === 0) return null;
          return (
            <section className="settings-control-group" key={group.id}>
              <header>
                <h4>{group.title}</h4>
                <span>
                  {countLabel(commands.length, 'command', 'commands')}
                </span>
              </header>
              <dl>
                {commands.map((command) => {
                  const bindings = keymap.bindings(command.id);
                  const active = capturing === command.id;
                  const refused = refusal?.id === command.id ? refusal : null;
                  return (
                    <div
                      className="settings-control-row"
                      key={command.id}
                      data-keymap-command={command.id}
                    >
                      <dt>
                        <strong>{command.label}</strong>
                        {refused ? (
                          <span className="keymap-refusal">
                            <small role="alert">{refused.message}</small>
                            {refused.replaced ? (
                              <button
                                type="button"
                                aria-label={`Replace: use it for ${command.label}`}
                                // Kept from the capture's blur, which would
                                // take the prompt away under the press.
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={(event) => {
                                  // This button goes with the refusal it
                                  // answers; the row's Add key has the focus
                                  // after any other key is made, so it does
                                  // here (it fell to <body>).
                                  event.currentTarget
                                    .closest('.settings-control-row')
                                    ?.querySelector<HTMLElement>(
                                      '.keymap-actions button'
                                    )
                                    ?.focus({ preventScroll: true });
                                  setCapturing(null);
                                  setRefusal(null);
                                  if (refused.replaced)
                                    onChange(refused.replaced);
                                }}
                              >
                                Replace
                              </button>
                            ) : null}
                          </span>
                        ) : active ? (
                          <small>Press the new shortcut · Esc cancels</small>
                        ) : null}
                      </dt>
                      <dd>
                        <span className="settings-control-keys">
                          {bindings.length === 0 ? (
                            <span className="keymap-unbound">Unassigned</span>
                          ) : (
                            bindings.map((chord, index) => (
                              <span className="keymap-chip" key={chord}>
                                <kbd>
                                  <ShortcutKeys label={shownChord(chord)} />
                                </kbd>
                                <button
                                  type="button"
                                  className="icon-button"
                                  aria-label={`Remove ${shownChord(chord)} from ${command.label}`}
                                  onClick={() => {
                                    setRefusal(null);
                                    pendingFocusRef.current = {
                                      commandId: command.id,
                                      index
                                    };
                                    onChange(
                                      withBindings(
                                        overrides,
                                        command.id,
                                        bindings.filter(
                                          (bound) => bound !== chord
                                        )
                                      )
                                    );
                                  }}
                                >
                                  <X size={12} aria-hidden="true" />
                                </button>
                              </span>
                            ))
                          )}
                        </span>
                        <span className="keymap-actions">
                          <button
                            type="button"
                            className={`secondary${active ? ' is-capturing' : ''}`}
                            aria-pressed={active}
                            aria-label={`Add a shortcut for ${command.label}`}
                            onClick={() => {
                              setRefusal(null);
                              setCapturing(active ? null : command.id);
                            }}
                            onKeyDown={
                              active
                                ? (event) => capture(command, event)
                                : undefined
                            }
                            onBlur={() => {
                              if (active) setCapturing(null);
                            }}
                          >
                            {active ? 'Press keys…' : 'Add key'}
                          </button>
                          {command.id in overrides && (
                            <button
                              type="button"
                              className="secondary"
                              aria-label={`Reset ${command.label}`}
                              onClick={() => {
                                // Every default another command holds, and
                                // each of its holders: Replace takes them all.
                                const taken = command.defaults.flatMap(
                                  (chord) =>
                                    chordTaken(
                                      chord,
                                      bindingHolders(keymap, command.id, chord)
                                    ) ?? []
                                );
                                if (taken.length > 0) {
                                  setRefusal({
                                    id: command.id,
                                    message: taken.join(' '),
                                    replaced: withoutOverride(
                                      chordsFreed(
                                        overrides,
                                        command.id,
                                        command.defaults
                                      ),
                                      command.id
                                    )
                                  });
                                  return;
                                }
                                setRefusal(null);
                                onChange(
                                  withoutOverride(overrides, command.id)
                                );
                              }}
                            >
                              Reset
                            </button>
                          )}
                        </span>
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </section>
          );
        })}
      </div>
    </div>
  );
}
