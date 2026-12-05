import { sectionBasisGeometry } from '@openzcad/viewport/section-plane';
import type {
  SectionPlaneId,
  SectionViewSettings
} from '@openzcad/viewport/types';

/** How the rails' Section buttons and the cut's chip name each plane. */
export const SECTION_PLANE_LABELS: Record<SectionPlaneId, string> = {
  XY: 'XY plane',
  XZ: 'XZ plane',
  YZ: 'YZ plane'
};

type SectionNaming = Pick<SectionViewSettings, 'plane' | 'source' | 'basis'>;

/**
 * The stored label of a cut on a face, datum or sketch, when that is the
 * plane on screen: a cut whose basis is missing or not a plane falls back to
 * its axis (see `sectionPlaneGeometry`), and is named for it. Null for an
 * axis cut.
 */
export function sectionSourceLabel(section: SectionNaming): string | null {
  const { source } = section;
  if (!source || source.kind === 'axis') return null;
  return sectionBasisGeometry(section) ? source.label : null;
}

/** What the chip, menus and status line call a cut: "XY plane", or its label. */
export function sectionLabel(section: SectionNaming): string {
  return sectionSourceLabel(section) ?? SECTION_PLANE_LABELS[section.plane];
}

/**
 * The short name of a cut, inside a sentence that names it a section: "XY"
 * in "Exported the XY section", or a face, datum or sketch cut's label.
 */
export function sectionName(section: SectionNaming): string {
  return sectionSourceLabel(section) ?? section.plane;
}
