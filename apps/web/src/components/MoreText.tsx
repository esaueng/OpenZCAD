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
