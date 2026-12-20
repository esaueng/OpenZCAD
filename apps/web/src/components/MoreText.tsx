import type { ReactNode } from 'react';

/**
 * Detail kept one tap away: a short line stays on the page, and the
 * explanation behind it opens under a "More" toggle. Use it where the
 * longer copy still helps someone (a consequence, a limit, a how-to), not
 * to hide the one line a control needs.
 */
export function MoreText({
  children,
  summary = 'More',
  className
}: {
  children: ReactNode;
  /** The toggle's word; "More" unless the detail has a better name. */
  summary?: string;
  className?: string;
}) {
  return (
    <details className={className ? `more-text ${className}` : 'more-text'}>
      <summary>{summary}</summary>
      <div className="more-text-body">{children}</div>
    </details>
  );
}

/**
 * Where a long sentence-run should break: after its first sentence, when
 * what follows is long enough to be worth folding away. Null keeps the text
 * whole (one sentence, or a short tail).
 */
export function splitLead(
  text: string,
  minRest = 40
): { lead: string; rest: string } | null {
  // A sentence ends at . ! ? or … followed by a space and a capital, a
  // digit or an opening quote; "e.g. this" and "3.5 mm" do not end one.
  const match = /[.!?…](?=\s+["“‘(]?[A-Z0-9])/.exec(text);
  if (!match) return null;
  const cut = match.index + 1;
  const rest = text.slice(cut).trim();
  if (rest.length < minRest) return null;
  return { lead: text.slice(0, cut).trim(), rest };
}

/**
 * A run of sentences shown as its first one, with the rest under
 * "Details". Short text stays whole. For strings only: copy with links or
 * markup inside writes its own `MoreText`.
 */
export function LeadText({
  text,
  summary = 'Details',
  className,
  minRest
}: {
  text: string;
  summary?: string;
  className?: string;
  minRest?: number;
}) {
  const split = splitLead(text, minRest);
  if (!split) return <>{text}</>;
  return (
    <>
      {split.lead}
      <MoreText summary={summary} className={className}>
        {split.rest}
      </MoreText>
    </>
  );
}
