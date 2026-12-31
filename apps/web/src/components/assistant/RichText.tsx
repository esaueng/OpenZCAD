import { Fragment, useMemo } from 'react';
import {
  parseRichText,
  type RichTextBlock,
  type RichTextSpan
} from '../../lib/assistant/richText';

interface RichTextProps {
  text: string;
  /** Extra class on the wrapper, so a card can tune its own spacing. */
  className?: string;
}

function Spans({ spans }: { spans: RichTextSpan[] }) {
  return (
    <>
      {spans.map((span, index) => {
        const key = `${index}-${span.text}`;
        if (span.code) {
          return <code key={key}>{span.text}</code>;
        }
        if (span.bold) {
          return <strong key={key}>{span.text}</strong>;
        }
        if (span.italic) {
          return <em key={key}>{span.text}</em>;
        }
        return <Fragment key={key}>{span.text}</Fragment>;
      })}
    </>
  );
}

/** Past this a cell is prose, which wraps; a value stays on its line. */
const CELL_VALUE_LENGTH = 24;

const isProse = (spans: RichTextSpan[]) =>
  spans.reduce((length, span) => length + span.text.length, 0) >
  CELL_VALUE_LENGTH;

/**
 * A table that scrolls sideways inside itself where the panel is narrower.
 * It takes focus so the arrow keys scroll it, which Safari gives no scroller
 * of its own accord.
 */
function Table({
  table
}: {
  table: Extract<RichTextBlock, { kind: 'table' }>;
}) {
  const columns = table.header.length;
  const aligned = (column: number) => {
    const align = table.align[column];
    return align ? { textAlign: align } : undefined;
  };
  return (
    <div
      className="assistant-table"
      role="group"
      aria-label="Table"
      tabIndex={0}
    >
      <table>
        <thead>
          <tr>
            {table.header.map((spans, column) => (
              <th
                key={column}
                scope="col"
                data-prose={isProse(spans) || undefined}
                style={aligned(column)}
              >
                <Spans spans={spans} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((cells, row) => (
            <tr key={row}>
              {cells.map((spans, column) => (
                <td
                  key={column}
                  data-prose={isProse(spans) || undefined}
                  style={aligned(column)}
                >
                  <Spans spans={spans} />
                </td>
              ))}
              {cells.length < columns && (
                <td colSpan={columns - cells.length} />
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Assistant prose as elements rather than a paragraph of raw Markdown.
 *
 * Rendered through the token tree, never as HTML: a reply is model output, and
 * the workspace it lands in is a live document.
 */
export function RichText({ text, className }: RichTextProps) {
  const blocks = useMemo(() => parseRichText(text), [text]);
  return (
    <div
      className={className ? `assistant-prose ${className}` : 'assistant-prose'}
    >
      {blocks.map((block, index) => {
        if (block.kind === 'code') {
          return (
            <pre key={index}>
              <code>{block.text}</code>
            </pre>
          );
        }
        if (block.kind === 'table') {
          return <Table key={index} table={block} />;
        }
        if (block.kind === 'list') {
          const items = block.items.map((spans, itemIndex) => (
            <li key={itemIndex}>
              <Spans spans={spans} />
            </li>
          ));
          return block.ordered ? (
            <ol key={index} start={block.start}>
              {items}
            </ol>
          ) : (
            <ul key={index}>{items}</ul>
          );
        }
        return (
          <p key={index}>
            <Spans spans={block.spans} />
          </p>
        );
      })}
    </div>
  );
}
