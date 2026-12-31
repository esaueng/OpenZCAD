import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react';

/** Takes a hold on the reveal; returns its release. */
type TakeHold = (required: boolean) => () => void;

const HoldContext = createContext<TakeHold | null>(null);

/** How long parts with something else to show may keep the page waiting. */
export const OPTIONAL_HOLD_MS = 800;

/**
 * Shows a page whose parts load separately in one step. Its parts mount and
 * load behind `placeholder`, each holding the reveal while it has nothing to
 * show (`useHoldReveal`), and the page appears once none does. Without it
 * every answer moved what was already on screen: Settings › Encryption
 * changed its layout four times in a quarter of a second.
 *
 * A required hold (the page's code, the account) waits as long as it takes,
 * and puts the placeholder back if one is taken later. An optional one (a
 * card that can load in view) waits {@link OPTIONAL_HOLD_MS} at most and
 * never hides a page already shown. With nothing to wait for, the page is
 * there in the first frame.
 */
export function RevealTogether({
  placeholder,
  children
}: {
  placeholder: ReactNode;
  children: ReactNode;
}) {
  // `arrived` replaced a placeholder; `shown` was there from the start.
  const [phase, setPhase] = useState<'waiting' | 'shown' | 'arrived'>(
    'waiting'
  );
  const holds = useRef({ required: 0, optional: 0 });
  const limit = useRef<number | undefined>(undefined);
  const waited = useRef(false);

  const settle = useCallback(() => {
    const { required, optional } = holds.current;
    if (required > 0 || optional > 0) waited.current = true;
    const reveal = () => {
      const next = waited.current ? 'arrived' : 'shown';
      setPhase((now) => (now === 'waiting' ? next : now));
    };
    if (required === 0 && optional > 0) {
      limit.current ??= window.setTimeout(() => {
        limit.current = undefined;
        reveal();
      }, OPTIONAL_HOLD_MS);
      return;
    }
    window.clearTimeout(limit.current);
    limit.current = undefined;
    if (required > 0) setPhase('waiting');
    else reveal();
  }, []);

  const take = useCallback<TakeHold>(
    (required) => {
      const kind = required ? 'required' : 'optional';
      holds.current[kind]++;
      settle();
      return () => {
        holds.current[kind]--;
        // A part that hands over to another (the page's code to its account,
        // the account to its cards) does so in one commit: ask after it.
        queueMicrotask(settle);
      };
    },
    [settle]
  );

  // Parts take their holds in the same commit, before this runs.
  useLayoutEffect(() => {
    settle();
    return () => {
      window.clearTimeout(limit.current);
      limit.current = undefined;
    };
  }, [settle]);

  return (
    <HoldContext.Provider value={take}>
      {phase === 'waiting' ? placeholder : null}
      <div
        className="settings-reveal"
        hidden={phase === 'waiting'}
        data-arrived={phase === 'arrived' || undefined}
      >
        {children}
      </div>
    </HoldContext.Provider>
  );
}

/**
 * Keeps the page around this part behind its placeholder while `pending`.
 * `required` for a part the page is empty without. Does nothing outside
 * {@link RevealTogether}.
 */
export function useHoldReveal(pending: boolean, required = false): void {
  const take = useContext(HoldContext);
  useLayoutEffect(
    () => (pending && take ? take(required) : undefined),
    [pending, required, take]
  );
}

/** A required hold for as long as it is mounted, such as a Suspense fallback. */
export function RevealHold() {
  useHoldReveal(true, true);
  return null;
}
