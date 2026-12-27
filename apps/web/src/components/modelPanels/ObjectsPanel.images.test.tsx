import { fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  addDatumPlane,
  addReferenceImage,
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type ArtifactId,
  type ProjectDocument,
  type ReferenceImage,
  type ReferenceImageId
} from '@openzcad/shared';
import CompactPanelBody, {
  type CompactPanelBodyProps
} from '../compact/CompactPanels';
import { ObjectsPanel, objectCount } from './ObjectsPanel';
import { useObjectsView } from './panelViews';

vi.mock('../../lib/datumPlanes', () => ({ datumPlaneRows: vi.fn(() => []) }));
vi.mock('../../lib/datumAxes', () => ({ datumAxisRows: vi.fn(() => []) }));

type PanelProps = Omit<ComponentProps<typeof ObjectsPanel>, 'view'>;

function Harness(props: PanelProps) {
  return <ObjectsPanel {...props} view={useObjectsView()} />;
}

const picture = (id: string, name: string): ReferenceImage => ({
  imageId: id as ReferenceImageId,
  name,
  contentType: 'image/jpeg',
  source: {
    marker: 'openzcad-source-ref',
    version: 1,
    hashAlgorithm: 'sha256',
    checksumSha256: 'f'.repeat(64),
    logicalBytes: 10
  },
  artifactId: 'artifact_one' as ArtifactId,
  pixelWidth: 10,
  pixelHeight: 10,
  plane: { type: 'canonical', plane: 'XY', offset: 0 },
  center: { u: 0, v: 0 },
  rotationDeg: 0,
  width: 10,
  opacity: 1
});

function props(extra: Partial<PanelProps> = {}): PanelProps {
  return {
    features: [],
    representations: {},
    document: {
      referenceImages: {
        images: [picture('rimg_a', 'Front photo'), picture('rimg_b', 'Plan')]
      }
    } as unknown as ProjectDocument,
    parameterValues: {},
    selectedFeatureNodeId: null,
    selectedSketchProfileId: null,
    selectedBodyIds: [],
    hiddenBodyIds: new Set(),
    hiddenSketchIds: new Set(),
    hiddenReferenceImageIds: new Set(['rimg_b']),
    onHiddenReferenceImageIdsChange: vi.fn(),
    selectedReferenceImageId: 'rimg_a',
    onSelectReferenceImage: vi.fn(),
    onSelectFeature: vi.fn(),
    onSelectBody: vi.fn(),
    onToggleBodyVisibility: vi.fn(),
    onToggleSketchVisibility: vi.fn(),
    ...extra
  };
}

describe('Objects image rows', () => {
  it('lists images with show/hide, counts them and opens one on click', () => {
    const panel = props();
    expect(objectCount(panel)).toBe(2);
    render(<Harness {...panel} />);
    const front = screen.getByRole('button', { name: /^Front photo/ });
    expect(front.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(front);
    expect(panel.onSelectReferenceImage).toHaveBeenCalledWith('rimg_a');
    fireEvent.click(
      screen.getByRole('button', { name: 'Hide image Front photo' })
    );
    expect(panel.onHiddenReferenceImageIdsChange).toHaveBeenLastCalledWith(
      new Set(['rimg_b', 'rimg_a'])
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show image Plan' }));
    expect(panel.onHiddenReferenceImageIdsChange).toHaveBeenLastCalledWith(
      new Set()
    );
  });

  it("leaves a phone's panel for the picture's card, but not to hide it", () => {
    // The card opened in the sheet behind the panel that asked for it.
    const onLeave = vi.fn();
    const panel = props();
    function Phone() {
      const source = {
        ...panel,
        id: 'bodies',
        views: { objects: useObjectsView() },
        onLeave
      } as unknown as CompactPanelBodyProps;
      return <CompactPanelBody {...source} />;
    }
    render(<Phone />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Hide image Front photo' })
    );
    expect(onLeave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Front photo/ }));
    expect(panel.onSelectReferenceImage).toHaveBeenCalledWith('rimg_a');
    expect(onLeave).toHaveBeenCalledOnce();
  });

  it('filters to images and by name', () => {
    render(<Harness {...props()} />);
    fireEvent.change(screen.getByLabelText('Filter objects by type'), {
      target: { value: 'images' }
    });
    expect(
      screen.getAllByRole('button', { name: /Front photo|Plan/ })
    ).not.toHaveLength(0);
    fireEvent.change(screen.getByLabelText('Find an object by name'), {
      target: { value: 'plan' }
    });
    expect(screen.queryByRole('button', { name: /Front photo/ })).toBeNull();
    expect(screen.getByRole('button', { name: /^Plan/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Filter objects by type'), {
      target: { value: 'bodies' }
    });
    expect(screen.queryByRole('button', { name: /^Plan/ })).toBeNull();
  });

  it('flags an image whose datum is suppressed, shown or hidden', () => {
    // #2343: the row offered only Hide image, as if the picture were drawn.
    const added = addDatumPlane(
      createProjectDocument('Images', toUserId('test')),
      {
        name: 'Tilted datum',
        definition: {
          kind: 'offset',
          source: { type: 'canonical', plane: 'XY', offset: 0 },
          offset: 5
        }
      }
    );
    const suppressed = structuredClone(added.document);
    const node = listFeaturesInOrder(suppressed).find(
      (feature) => feature.featureId === added.featureId
    )!;
    suppressed.nodes[node.id] = {
      ...node,
      metadata: { ...node.metadata, [FEATURE_SUPPRESSED_METADATA_KEY]: true }
    };
    let document = addReferenceImage(suppressed, {
      image: {
        ...picture('rimg_a', 'Front photo'),
        plane: { type: 'datum', datumFeatureId: added.featureId }
      }
    });
    document = addReferenceImage(document, {
      image: picture('rimg_b', 'Plan')
    });
    const panel = props({ document, hiddenReferenceImageIds: new Set() });
    const { rerender } = render(<Harness {...panel} />);
    const row = () => screen.getByRole('button', { name: /^Front photo/ });
    expect(row().textContent).toContain('plane suppressed');
    expect(row().getAttribute('aria-description')).toContain(
      'Tilted datum is suppressed'
    );
    // The eye is still the user's own choice, next to the flag.
    expect(
      screen.getByRole('button', { name: 'Hide image Front photo' })
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /^Plan/ }).textContent
    ).not.toContain('plane');
    rerender(
      <Harness {...panel} hiddenReferenceImageIds={new Set(['rimg_a'])} />
    );
    expect(row().textContent).toContain('plane suppressed');
  });
});
