import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  filletEdges,
  listFeaturesInOrder
} from '@openzcad/document-core';
import { toFeatureId, toUserId } from '@openzcad/shared';
import {
  presentedDiagnostics,
  type DiagnosticRow
} from '../../lib/diagnosticsRows';
import { DiagnosticsPanel, diagnosticCount } from './DiagnosticsPanel';

describe('DiagnosticsPanel', () => {
  it('says so when there are no warnings', () => {
    // An independent panel can be opened from the rail with nothing in it.
    expect(diagnosticCount([])).toBe(0);
    const { container } = render(<DiagnosticsPanel warnings={[]} />);
    // A line of its own, not a warning's row.
    expect(container.querySelectorAll('.diagnostic-note')).toHaveLength(1);
    expect(container.querySelector('.diagnostic-row')).toBeNull();
    expect(screen.getByText('No warnings in this model.')).toBeVisible();
  });

  it('lists each warning under the feature it names', () => {
    const warnings: DiagnosticRow[] = [
      {
        key: 'fillet',
        featureName: 'Fillet 1',
        message: 'The radius is too large for this edge.',
        detail: 'BRepFilletAPI failed'
      },
      { key: 'loose', featureName: null, message: 'A sketch is open.' }
    ];
    const { container } = render(<DiagnosticsPanel warnings={warnings} />);
    expect(diagnosticCount(warnings)).toBe(2);
    const rows = container.querySelectorAll('.diagnostic-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent(
      'Fillet 1: The radius is too large for this edge.'
    );
    expect(rows[0]).toHaveAttribute('title', 'BRepFilletAPI failed');
    expect(rows[1]?.querySelector('strong')).toBeNull();
    expect(screen.getByText('A sketch is open.')).toBeInTheDocument();
  });

  it('counts one STEP fallback diagnostic for 25 body advisories', () => {
    const reason =
      'The assembly structure could not be read. Imported flat solids. Unsupported entity MAPPED_ITEM.';
    const advisories = Array.from({ length: 25 }, (_, i) => {
      const featureName = `Box ${i + 1}`;
      return {
        featureId: toFeatureId(`feature_box_${i + 1}`),
        featureName,
        message: `Feature "${featureName}": ${reason}`,
        kind: 'advisory' as const
      };
    });
    const warnings = presentedDiagnostics([advisories[0]!.message], advisories);
    const { container } = render(<DiagnosticsPanel warnings={warnings} />);
    expect(diagnosticCount(warnings)).toBe(1);
    const rows = container.querySelectorAll('.diagnostic-row');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent(`Box 1: ${reason}`);
  });

  it('notes steps with fragile selections without counting them as warnings', () => {
    const box = addPrimitiveFeature(
      createProjectDocument('Fragile', toUserId('user_fragile_panel')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 30, height: 18, depth: 24 }
      }
    );
    const { document } = filletEdges(box, {
      name: 'Fillet 2',
      targetBodyId: box.bodyOrder[0]!,
      edgeHashes: [11],
      size: 1
    });
    const select = vi.fn();
    render(
      <DiagnosticsPanel
        warnings={[]}
        document={document}
        onSelectFeature={select}
      />
    );
    // "No warnings" straight above a note would read as denying it.
    expect(screen.queryByText('No warnings in this model.')).toBeNull();
    expect(screen.getByText('No problems found')).toBeVisible();
    expect(screen.getByText('Fillet 2').parentElement).toHaveTextContent(
      'Fillet 2 may need a new pick if earlier steps change.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show Fillet 2' }));
    expect(select).toHaveBeenCalledExactlyOnceWith(
      listFeaturesInOrder(document).at(-1)!.id
    );
    render(<DiagnosticsPanel warnings={[]} document={box} />);
    expect(screen.getAllByText(/may need a new pick/)).toHaveLength(1);
  });
});
