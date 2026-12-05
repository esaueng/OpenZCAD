import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  addDatumPlane,
  addSketchFeature,
  createProjectDocument
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type { SectionViewSettings } from '@openzcad/viewport/types';
import { sectionRangeForBodies } from '../lib/sectionAxisRange';
import type { SectionFacePick } from '../lib/sectionFacePick';
import {
  SECTION_NOTHING_TO_CUT,
  SECTION_ON_PLANE_LABEL,
  sectionCutOnDatum,
  sectionCutOnSketch,
  sectionOnPlaneItemState
} from '../lib/sectionPlanePick';
import { ContextMenu } from './ContextMenu';

/**
 * "Section on this plane" on a sketch's or a datum's History row, as App's
 * `featureMenuEntries` builds it: enabled when the plane cuts something,
 * otherwise disabled with the reason a click would be refused.
 */

const cube = [
  {
    bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 40, y: 40, z: 40 } },
    consumed: false
  }
];
const overCube = (section: SectionViewSettings) =>
  sectionRangeForBodies(section, cube);

function renderItem(pick: SectionFacePick, onSelect = vi.fn()) {
  render(
    <ContextMenu
      menu={{
        x: 10,
        y: 10,
        items: [
          { id: 'edit', label: 'Edit properties' },
          {
            id: 'section-on-plane',
            label: SECTION_ON_PLANE_LABEL,
            ...sectionOnPlaneItemState(pick)
          }
        ]
      }}
      onSelect={onSelect}
      onClose={() => {}}
    />
  );
  return {
    onSelect,
    item: screen.getByRole('menuitem', { name: /^Section on this plane/ })
  };
}

function sketchDocument() {
  return addSketchFeature(
    createProjectDocument('Menu sketch', toUserId('user_section_menu')),
    {
      name: 'Rib sketch',
      planeRef: { type: 'canonical', plane: 'YZ', offset: 15 }
    }
  );
}

describe('Section on this plane', () => {
  it('runs on a sketch row whose plane cuts the model', () => {
    const { document, sketchId } = sketchDocument();
    const { item, onSelect } = renderItem(
      sectionCutOnSketch(document, sketchId, overCube)
    );
    expect(item).toBeEnabled();
    fireEvent.click(item);
    expect(onSelect).toHaveBeenCalledWith('section-on-plane');
  });

  it('is disabled, saying why, with nothing on screen to cut', () => {
    const { document, sketchId } = sketchDocument();
    const { item, onSelect } = renderItem(
      sectionCutOnSketch(document, sketchId, () => null)
    );
    expect(item).toBeDisabled();
    expect(item).toHaveTextContent(SECTION_NOTHING_TO_CUT);
    fireEvent.click(item);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('is disabled on a datum row whose plane has not resolved', () => {
    const planed = addDatumPlane(
      createProjectDocument('Menu datum', toUserId('user_section_menu')),
      {
        name: 'Lid plane',
        definition: {
          kind: 'offset',
          source: { type: 'canonical', plane: 'XY', offset: 0 },
          offset: 10
        }
      }
    );
    const unresolved: ProjectDocument = {
      ...planed.document,
      derived: { ...planed.document.derived, datumFrames: {} }
    };
    const { item } = renderItem(
      sectionCutOnDatum(unresolved, planed.featureId, overCube)
    );
    expect(item).toBeDisabled();
    expect(item).toHaveTextContent(
      '"Lid plane" has not resolved, so there is no plane to cut on.'
    );
  });
});
