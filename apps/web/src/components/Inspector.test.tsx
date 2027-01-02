import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  BodyId,
  BodyRepresentation,
  EdgeWitnessV1,
  FeatureNode,
  ImportedFeatureReading,
  ProjectDocument,
  SketchObjectData,
  TopologySelection
} from '@openzcad/shared';
import {
  createProjectDocument,
  findSketch,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  CommandManager,
  commandFactories,
  type AnyCommand
} from '@openzcad/command-system';
import {
  MATERIAL_PRESET_PROPERTIES,
  edgeTopologyWitnessHash,
  toUserId
} from '@openzcad/shared';
import type { MassPropertiesRead } from '@openzcad/kernel-adapter/exact';
import {
  forgetMassDensitySelection,
  MASS_DENSITY_STORAGE_KEY
} from '../lib/massDensityPreference';
import { BodyStats, Inspector } from './Inspector';
import { DisplayUnitsProvider } from '../lib/displayUnits';
import {
  createPrimitiveCommand,
  primitivePlacement
} from '../lib/primitivePlacement';

const bodyId = 'body-1' as BodyId;

const feature: FeatureNode = {
  id: 'feature-node-1' as FeatureNode['id'],
  parentId: null,
  revisionId: null,
  kind: 'feature',
  featureId: 'feature-1' as FeatureNode['featureId'],
  featureKind: 'fillet',
  bodyId,
  name: 'Lower rim fillet',
  data: {
    featureKind: 'fillet',
    targetBodyId: bodyId,
    edgeHashes: [11],
    radius: 2
  }
};

/** A Move still edits in its card (U09 phase 7 leaves it to its gizmo). */
const moveFeature: FeatureNode = {
  ...feature,
  featureKind: 'transform',
  name: 'Lift bracket',
  data: {
    featureKind: 'transform',
    targetBodyId: bodyId,
    transform: {
      translation: { x: 2, y: 0, z: 0 },
      rotationDeg: { x: 0, y: 0, z: 0 }
    }
  }
};

const body: BodyRepresentation = {
  bodyId,
  name: 'Mounting bracket',
  source: 'fillet',
  mesh: {
    kind: 'mesh',
    vertices: new Float32Array(),
    indices: new Uint32Array()
  },
  faceCount: 6,
  color: '#ffffff',
  exportableStep: true,
  consumed: false,
  volume: 120,
  bbox: {
    min: { x: 0, y: 0, z: 0 },
    max: { x: 10, y: 12, z: 6 }
  },
  massProperties: {
    centerOfMass: { x: 5, y: 6, z: 3 },
    inertia: [1, 2, 3, 0, 0, 0],
    principalMoments: [1, 2, 3],
    principalAxes: [
      { x: 1, y: 0, z: 0 },
      { x: 0, y: 1, z: 0 },
      { x: 0, y: 0, z: 1 }
    ]
  },
  topology: {
    faces: [
      {
        topologyId: 'face:front',
        hash: 21,
        triangleStart: 0,
        triangleCount: 2,
        geometry: {
          surfaceType: 'plane',
          area: 60,
          center: { x: 5, y: 0, z: 3 },
          normal: { x: 0, y: -1, z: 0 }
        }
      }
    ],
    edges: []
  }
};

const frontFace: TopologySelection = {
  bodyId,
  kind: 'face',
  topologyId: 'face:front',
  hash: 21
};

function makeProps(
  overrides: Partial<ComponentProps<typeof Inspector>> = {}
): ComponentProps<typeof Inspector> {
  return {
    tool: null,
    selectedFeature: feature,
    selectedSketch: null,
    selectedSketchObject: null,
    selectedBody: body,
    selectedTopology: frontFace,
    selectedEdges: [],
    scope: {},
    bodies: [{ bodyId, name: body.name, consumed: false }],
    units: 'mm',
    commandSession: {
      id: 'fillet',
      title: 'Fillet',
      target: { kind: 'face', count: 1 },
      phase: 'armed',
      error: null
    },
    featureSelectionSource: 'inferred',
    // These suites read the card a direct pick gets once it is asked for;
    // 'direct pick details' below pins that it stays closed until then.
    directPickDetails: true,
    onLaunchTool: vi.fn(),
    onCancel: vi.fn(),
    onApplyPrimitive: vi.fn(),
    onApplySketch: vi.fn(),
    onConvertSketchToFixedPlane: vi.fn(),
    onApplyTextSketch: vi.fn(),
    onEditSketchInViewport: vi.fn(),
    onApplyTransform: vi.fn(),
    onResizeThroughHole: vi.fn(),
    onRemoveFaceFeature: vi.fn(),
    onPinFeature: vi.fn(),
    onDeleteFeature: vi.fn(),
    onToggleImportedSolid: vi.fn(),
    ...overrides
  };
}

describe('direct pick details', () => {
  it('labels solid volume unavailable for a display-only mesh reference', () => {
    render(
      <BodyStats
        body={{ ...body, meshReference: true, volume: 0 }}
        units="mm"
      />
    );
    expect(screen.getByText('Unavailable for mesh reference')).toBeVisible();
  });
  it('states the unit a unitless mesh import was read in', () => {
    const document = {
      projectId: 'project_units',
      nodes: {
        feature_mesh: {
          kind: 'feature',
          bodyId: body.bodyId,
          data: {
            featureKind: 'imported-mesh',
            artifactId: 'artifact_mesh',
            sourceName: 'bracket.stl',
            triangleCount: 12,
            assumedUnits: 'mm'
          }
        }
      }
    } as unknown as ComponentProps<typeof BodyStats>['document'];
    render(
      <BodyStats
        body={{ ...body, meshReference: true, volume: 0 }}
        units="mm"
        document={document}
      />
    );
    expect(screen.getByText('file units')).toBeVisible();
    expect(
      screen.getByText('Millimeters (the file stated none)')
    ).toBeVisible();
  });
  it('gives a thin body its full extents beside the three-decimal size (#2251)', () => {
    render(
      <BodyStats
        body={{
          ...body,
          bbox: {
            min: { x: -13, y: -0.002268928, z: 0 },
            max: { x: 13, y: 0.002268928, z: 8 }
          }
        }}
        units="mm"
      />
    );
    expect(screen.getByText(/26 × 0\.005 × 8/)).toHaveAttribute(
      'title',
      '26 × 0.004537856 × 8 mm'
    );
  });
  it('identifies committed measurements when a form has unapplied values', () => {
    render(<BodyStats body={body} units="mm" lastApplied />);
    expect(screen.getByText('Measurements (last applied)')).toBeVisible();
    expect(screen.getByText('last applied model')).toBeVisible();
    expect(screen.queryByText('live')).toBeNull();
  });
  it('draws no card for an inferred face, edge or body until asked', () => {
    const picks: Array<Partial<ComponentProps<typeof Inspector>>> = [
      { selectedTopology: frontFace },
      {
        selectedTopology: {
          bodyId,
          kind: 'edge',
          topologyId: 'edge:front-top',
          hash: 22
        }
      },
      { selectedTopology: null }
    ];
    for (const pick of picks) {
      const { container, unmount } = render(
        <Inspector
          {...makeProps({
            ...pick,
            commandSession: null,
            directPickDetails: false
          })}
        />
      );
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it('draws no card for a face no feature claims until asked', () => {
    const { container } = render(
      <Inspector
        {...makeProps({
          selectedFeature: null,
          commandSession: null,
          directPickDetails: false
        })}
      />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('still opens the card for a feature pinned from History', () => {
    render(
      <Inspector
        {...makeProps({
          featureSelectionSource: 'pinned',
          directPickDetails: false
        })}
      />
    );
    expect(
      screen.getByRole('region', { name: 'Feature inspector' })
    ).toBeInTheDocument();
  });
});

describe('Inspector feature provenance', () => {
  it('keeps unresolved geometry inspectable without offering feature edits or deletion', () => {
    render(
      <Inspector
        {...makeProps({ selectedFeature: null, commandSession: null })}
      />
    );
    const inspector = screen.getByRole('region', { name: 'Feature inspector' });
    expect(
      within(inspector).getByRole('heading', { level: 2 })
    ).toHaveTextContent('Front face');
    expect(inspector).toHaveTextContent(
      'Drag a face handle, or edit its feature in History.'
    );
    expect(inspector).toHaveTextContent('120 mm³');
    expect(
      within(inspector).queryByLabelText('Radius')
    ).not.toBeInTheDocument();
    expect(
      within(inspector).queryByLabelText('More actions')
    ).not.toBeInTheDocument();
  });

  it('rejects stale Apply and Delete actions', () => {
    const props = makeProps({
      selectedFeature: moveFeature,
      commandSession: null,
      featureSelectionSource: 'pinned',
      onValidateSelection: () => false
    });
    render(<Inspector {...props} />);
    fireEvent.change(screen.getByLabelText('Move X in mm'), {
      target: { value: '3' }
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply/ }));
    expect(props.onApplyTransform).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('More actions'));
    fireEvent.click(screen.getByRole('button', { name: /Delete feature/ }));
    expect(props.onDeleteFeature).not.toHaveBeenCalled();
  });

  it('resets a form to committed values after undo, redo or a document update', () => {
    const props = makeProps({
      selectedFeature: moveFeature,
      commandSession: null,
      featureSelectionSource: 'pinned',
      documentVersion: 1
    });
    const { rerender } = render(<Inspector {...props} />);
    fireEvent.change(screen.getByLabelText('Move X in mm'), {
      target: { value: '9' }
    });
    rerender(<Inspector {...props} documentVersion={2} />);
    expect(screen.getByLabelText('Move X in mm')).toHaveValue('2');
  });

  it('renders a demoted inferred feature as a read-only object panel', () => {
    const onPinFeature = vi.fn();
    render(<Inspector {...makeProps({ onPinFeature })} />);

    const inspector = screen.getByRole('region', {
      name: 'Feature inspector'
    });
    expect(inspector).toHaveClass('object-readout');
    expect(
      within(inspector).getByRole('heading', { level: 2 })
    ).toHaveTextContent('Front face');
    expect(within(inspector).getByText('Mounting bracket')).toBeVisible();
    expect(within(inspector).getByText('Measurements')).toBeVisible();
    expect(within(inspector).getByText('120 mm³')).toBeVisible();
    expect(
      within(inspector).getByText('Mass properties (at unit density)')
    ).toBeVisible();
    expect(within(inspector).getByText('Lower rim fillet')).toBeVisible();
    expect(
      within(inspector).queryByLabelText('Radius')
    ).not.toBeInTheDocument();
    expect(
      within(inspector).queryByLabelText('More actions')
    ).not.toBeInTheDocument();
    expect(within(inspector).queryByText(/Delete/)).not.toBeInTheDocument();

    fireEvent.click(within(inspector).getByRole('button', { name: 'Edit' }));
    expect(onPinFeature).toHaveBeenCalledWith(feature);
  });

  it('renders a pinned feature as an editable form with Delete', () => {
    render(
      <Inspector
        {...makeProps({
          selectedFeature: moveFeature,
          featureSelectionSource: 'pinned'
        })}
      />
    );

    const inspector = screen.getByRole('region', {
      name: 'Feature inspector'
    });
    expect(inspector).not.toHaveClass('object-readout');
    expect(within(inspector).getByLabelText('Move X in mm')).toHaveValue('2');
    expect(
      within(inspector).getByText('Measurements (last applied)')
    ).toBeVisible();
    fireEvent.click(within(inspector).getByLabelText('More actions'));
    expect(
      within(inspector).getByRole('button', { name: /Delete feature/ })
    ).toBeVisible();
  });

  it.each([
    ['face', frontFace, 'Front face'],
    [
      'edge',
      { bodyId, kind: 'edge', topologyId: 'edge:rim', hash: 11 },
      'Edge'
    ],
    ['body', { bodyId, kind: 'body' }, body.name]
  ] as const)(
    'keeps an inferred %s read-only without a command',
    (_kind, topology, title) => {
      const props = makeProps({
        commandSession: null,
        selectedTopology: topology
      });
      render(<Inspector {...props} />);
      const inspector = screen.getByRole('region', {
        name: 'Feature inspector'
      });
      expect(inspector).toHaveClass('object-readout');
      expect(
        within(inspector).getByRole('heading', { level: 2 })
      ).toHaveTextContent(title);
      expect(within(inspector).getByText('120 mm³')).toBeVisible();
      expect(
        within(inspector).queryByLabelText('Radius')
      ).not.toBeInTheDocument();
      expect(
        within(inspector).queryByLabelText('More actions')
      ).not.toBeInTheDocument();
      fireEvent.click(within(inspector).getByRole('button', { name: 'Edit' }));
      expect(props.onPinFeature).toHaveBeenCalledWith(feature);
    }
  );

  it('refuses Edit when the inferred selection has gone stale', () => {
    const props = makeProps({ onValidateSelection: () => false });
    render(<Inspector {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(props.onPinFeature).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Radius')).not.toBeInTheDocument();
  });

  it('holds keyboard focus when Edit replaces the readout with a feature form', () => {
    function Harness() {
      const [pinned, setPinned] = useState(false);
      return (
        <Inspector
          {...makeProps({
            selectedFeature: moveFeature,
            featureSelectionSource: pinned ? 'pinned' : 'inferred',
            commandSession: null,
            onPinFeature: () => setPinned(true)
          })}
        />
      );
    }
    render(<Harness />);
    const edit = screen.getByRole('button', { name: 'Edit' });
    edit.focus();
    fireEvent.click(edit);
    expect(
      screen.getByRole('region', { name: 'Feature inspector' })
    ).toHaveFocus();
    expect(screen.getByLabelText('Move X in mm')).toHaveValue('2');
    expect(screen.getByLabelText('More actions')).toBeVisible();
  });

  it("keeps a fillet's readout and Delete but no form: it edits in place", () => {
    const onEditModelingFeature = vi.fn();
    const props = makeProps({
      commandSession: null,
      featureSelectionSource: 'pinned',
      onEditModelingFeature
    });
    render(<Inspector {...props} />);
    const inspector = screen.getByRole('region', {
      name: 'Feature inspector'
    });
    expect(within(inspector).getByText('Measurements')).toBeVisible();
    expect(
      within(inspector).queryByLabelText('Radius')
    ).not.toBeInTheDocument();
    expect(within(inspector).getByText('120 mm³')).toBeVisible();
    fireEvent.click(
      within(inspector).getByRole('button', { name: 'Edit fillet' })
    );
    expect(onEditModelingFeature).toHaveBeenCalledWith(feature);
    fireEvent.click(screen.getByLabelText('More actions'));
    expect(
      screen.getByRole('button', { name: /Delete feature/ })
    ).toBeVisible();
  });
});

describe('an edit card opened from History', () => {
  it('names its step and keeps the full title on its own row', () => {
    const document = {
      featureOrder: ['feature-0', feature.featureId, 'feature-2'],
      derived: { bodyRepresentations: {} }
    } as unknown as ProjectDocument;
    render(
      <Inspector
        {...makeProps({
          commandSession: null,
          featureSelectionSource: 'pinned',
          document
        })}
      />
    );
    const inspector = screen.getByRole('region', { name: 'Feature inspector' });
    expect(inspector).toHaveClass('edit-card');
    expect(inspector.querySelector('.panel-eyebrow')).toHaveTextContent(
      'Edit feature · Step 2 of 3'
    );
  });

  it('names no step for an object readout', () => {
    render(<Inspector {...makeProps()} />);
    expect(
      screen.getByRole('region', { name: 'Feature inspector' })
    ).not.toHaveClass('edit-card');
  });
});

describe('a split readout', () => {
  it('reads the second half from the document on screen, as the first', () => {
    const secondBodyId = 'body-2' as BodyId;
    const split: FeatureNode = {
      ...feature,
      featureKind: 'split',
      name: 'Split 1',
      data: {
        featureKind: 'split',
        targetBodyId: bodyId,
        plane: { origin: { x: 5, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } },
        secondBodyId
      }
    };
    const half = (name: string): BodyRepresentation => ({
      ...body,
      bodyId: secondBodyId,
      name
    });
    render(
      <Inspector
        {...makeProps({
          selectedFeature: split,
          featureSelectionSource: 'pinned',
          commandSession: null,
          bodyRepresentations: { [secondBodyId]: half('Half as committed') },
          massPropertiesDocument: {
            derived: {
              bodyRepresentations: { [secondBodyId]: half('Half as previewed') }
            }
          } as unknown as ProjectDocument
        })}
      />
    );
    expect(screen.getByText('Half as previewed')).toBeInTheDocument();
    expect(screen.queryByText('Half as committed')).toBeNull();
  });
});

describe('primitive card position', () => {
  it('reads a placed box from the document and applies a move with its dimensions', () => {
    const manager = new CommandManager(
      createProjectDocument('Placed', toUserId('user_inspector_place'))
    );
    manager.execute(
      createPrimitiveCommand(
        'box',
        'Box',
        { width: 30, height: 18, depth: 24 },
        { x: 10, y: 0, z: 0 }
      )
    );
    const primitive = listFeaturesInOrder(manager.document)[0]!;
    const onApplyPrimitive =
      vi.fn<
        (feature: FeatureNode, name: string, command: AnyCommand) => void
      >();
    render(
      <Inspector
        {...makeProps({
          selectedFeature: primitive,
          commandSession: null,
          featureSelectionSource: 'pinned',
          document: manager.document,
          onApplyPrimitive
        })}
      />
    );
    const cornerX = screen.getByRole('textbox', { name: 'Corner X' });
    expect(cornerX).toHaveValue('10');
    fireEvent.change(cornerX, { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply/ }));
    expect(onApplyPrimitive).toHaveBeenCalledTimes(1);
    const [feature, name, command] = onApplyPrimitive.mock.calls[0]!;
    expect(feature).toBe(primitive);
    expect(name).toBe('Box');
    manager.execute(command);
    expect(primitivePlacement(manager.document, primitive).position).toEqual({
      x: 4,
      y: 0,
      z: 0
    });
    expect(listFeaturesInOrder(manager.document)).toHaveLength(2);
  });
});

describe('imported face recognition display', () => {
  const importedBody: BodyRepresentation = {
    ...body,
    source: 'imported-step',
    topology: {
      faces: [
        {
          topologyId: 'face:counterbore',
          hash: 701,
          triangleStart: 0,
          triangleCount: 12,
          geometry: {
            surfaceType: 'cylinder',
            area: 120,
            center: { x: 0, y: 0, z: 4 },
            radius: 5,
            diameter: 10,
            axisStart: { x: 0, y: 0, z: 0 },
            axisEnd: { x: 0, y: 0, z: 8 },
            axialLength: 8
          }
        }
      ],
      edges: []
    }
  };
  const importedFace: TopologySelection = {
    bodyId,
    kind: 'face',
    topologyId: 'face:counterbore',
    hash: 701
  };

  function importedProps(
    overrides: Partial<ComponentProps<typeof Inspector>> = {}
  ): ComponentProps<typeof Inspector> {
    return makeProps({
      selectedFeature: null,
      commandSession: null,
      selectedBody: importedBody,
      selectedTopology: importedFace,
      ...overrides
    });
  }

  it('opens the face editor, not just the readout, when Edit face asks for an inferred feature', () => {
    render(
      <Inspector
        {...importedProps({
          selectedFeature: feature,
          featureSelectionSource: 'inferred',
          directPickDetails: true
        })}
      />
    );
    const inspector = screen.getByRole('region', { name: 'Feature inspector' });
    expect(inspector).toHaveClass('object-readout');
    expect(
      screen.getByRole('region', { name: 'Selected face properties' })
    ).toBeInTheDocument();
  });

  it('opens the carried face editor only for the current STEP query', () => {
    const props = importedProps({
      selectedFeature: feature,
      featureSelectionSource: 'inferred',
      directPickDetails: true,
      selectedBody: { ...importedBody, source: 'fillet' }
    });
    const query = {
      bodyId,
      faceHash: 701,
      topologyId: importedFace.topologyId
    };
    const editor = () =>
      screen.queryByRole('region', { name: 'Selected face properties' });
    const { rerender } = render(
      <Inspector {...props} recognitionQuery={query} />
    );
    expect(editor()).toBeInTheDocument();
    for (const other of [
      null,
      { ...query, faceHash: 702 },
      { ...query, topologyId: 'face:other' }
    ]) {
      rerender(<Inspector {...props} recognitionQuery={other} />);
      expect(editor()).not.toBeInTheDocument();
    }
  });

  it('shows a recognized kind with its dimensions and keeps the through-hole edit path', () => {
    const onResizeThroughHole = vi.fn();
    render(
      <Inspector
        {...importedProps({
          onResizeThroughHole,
          recognition: {
            kind: 'recognized',
            featureKind: 'counterbore',
            message: 'Counterbore recognized from the imported STEP body.',
            dimensions: {
              outerDiameter: 10,
              innerDiameter: 5,
              counterboreDepth: 2,
              totalDepth: 8
            }
          }
        })}
      />
    );
    const inspector = screen.getByRole('region', { name: 'Feature inspector' });
    expect(within(inspector).getByText('recognized')).toBeVisible();
    expect(within(inspector).getByText('Counterbore')).toBeVisible();
    expect(within(inspector).getByText('outer diameter')).toBeVisible();
    // Display-only: recognition adds rows, never a commit of its own.
    expect(
      within(inspector).queryByRole('button', { name: /Apply diameter/ })
    ).not.toBeInTheDocument();
    expect(onResizeThroughHole).not.toHaveBeenCalled();
  });

  it('marks read-only proof families as read-only beside their dimensions', () => {
    render(
      <Inspector
        {...importedProps({
          recognition: {
            kind: 'recognized',
            featureKind: 'cylindrical-boss',
            message: 'Boss recognized from the imported STEP body.',
            dimensions: { diameter: 10, height: 4 }
          }
        })}
      />
    );
    const inspector = screen.getByRole('region', { name: 'Feature inspector' });
    expect(within(inspector).getByText('Boss')).toBeVisible();
    expect(within(inspector).getByText(/read-only/)).toBeVisible();
  });

  it('shows the typed refusal reason when recognition declines', () => {
    render(
      <Inspector
        {...importedProps({
          recognition: {
            kind: 'unsupported',
            refusalReason: 'incomplete-proof',
            message:
              'The neighbouring faces do not complete any recognized feature proof.'
          }
        })}
      />
    );
    const inspector = screen.getByRole('region', { name: 'Feature inspector' });
    expect(inspector).toHaveTextContent('incomplete-proof');
    expect(inspector).toHaveTextContent(
      'The neighbouring faces do not complete any recognized feature proof.'
    );
  });

  it('narrates a pending query and a transport failure', () => {
    const { rerender } = render(
      <Inspector
        {...importedProps({ recognition: null, recognitionPending: true })}
      />
    );
    expect(screen.getByText(/Recognizing feature/)).toBeVisible();
    rerender(
      <Inspector
        {...importedProps({
          recognition: null,
          recognitionPending: false,
          recognitionError: 'worker gone'
        })}
      />
    );
    expect(screen.getByText(/worker gone/)).toBeVisible();
  });

  describe('feature model panel', () => {
    const blindHole: ImportedFeatureReading = {
      kind: 'read',
      featureKind: 'blind_hole',
      faceCount: 2,
      parameters: [
        { name: 'radius', value: 3, editable: true },
        { name: 'depth', value: 8, editable: true }
      ],
      deletable: true,
      quality: { kind: 'exact' },
      volume: 226.19,
      expect: {
        featureKind: 'blind_hole',
        parameters: [
          { name: 'radius', value: 3 },
          { name: 'depth', value: 8 }
        ]
      }
    };

    it('reads the named feature and commits one changed dimension', () => {
      const onEditImportedFeature = vi.fn();
      render(
        <Inspector
          {...importedProps({
            onEditImportedFeature,
            featureReading: blindHole
          })}
        />
      );
      const inspector = screen.getByRole('region', {
        name: 'Feature inspector'
      });
      expect(within(inspector).getByText('Blind hole')).toBeVisible();
      expect(within(inspector).getByText(/2 faces · Exact/)).toBeVisible();
      // The named feature replaces the legacy face actions.
      expect(
        within(inspector).queryByRole('button', {
          name: /Remove selected feature/
        })
      ).not.toBeInTheDocument();
      const apply = within(inspector).getByRole('button', { name: 'Apply' });
      expect(apply).toBeDisabled();
      fireEvent.change(within(inspector).getByLabelText('Radius (mm)'), {
        target: { value: '4' }
      });
      expect(apply).toBeEnabled();
      fireEvent.click(apply);
      expect(onEditImportedFeature).toHaveBeenCalledWith(
        importedFace,
        blindHole.expect,
        { kind: 'set-parameter', parameter: 'radius', value: 4 },
        'Blind hole'
      );
    });

    it('does not apply display rounding to a fitted fillet', () => {
      const onEditImportedFeature = vi.fn();
      const reading = {
        featureKind: 'fillet',
        parameters: [{ name: 'radius', value: 9.98752 }]
      } as const;
      render(
        <Inspector
          {...importedProps({
            onEditImportedFeature,
            featureReading: {
              ...blindHole,
              featureKind: 'fillet',
              parameters: [{ ...reading.parameters[0], editable: true }],
              quality: {
                kind: 'approximate',
                maxDeviation: 0.072,
                tier: 'approximate'
              },
              expect: { ...reading, parameters: [...reading.parameters] }
            }
          })}
        />
      );
      const apply = screen.getByRole('button', { name: 'Apply' });
      expect(screen.getByText(/Approximate, within 0\.072 mm$/)).toBeVisible();
      const input = screen.getByLabelText('Radius (mm)');
      expect(input).toHaveValue('9.988');
      expect(apply).toBeDisabled();
      fireEvent.change(input, { target: { value: '8' } });
      expect(apply).toBeEnabled();
      fireEvent.click(apply);
      expect(onEditImportedFeature).toHaveBeenCalledWith(
        importedFace,
        reading,
        { kind: 'set-parameter', parameter: 'radius', value: 8 },
        'Fillet'
      );
      // Restoring the initial display also restores the unedited state.
      fireEvent.change(input, { target: { value: '9.988' } });
      expect(apply).toBeDisabled();
      expect(onEditImportedFeature).toHaveBeenCalledTimes(1);
    });

    it('applies one dimension at a time', () => {
      render(
        <Inspector
          {...importedProps({
            onEditImportedFeature: vi.fn(),
            featureReading: blindHole
          })}
        />
      );
      fireEvent.change(screen.getByLabelText('Radius (mm)'), {
        target: { value: '4' }
      });
      fireEvent.change(screen.getByLabelText('Depth (mm)'), {
        target: { value: '6' }
      });
      expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
      expect(screen.getByText('Change one dimension at a time.')).toBeVisible();
    });

    it('deletes the named feature with the reading it showed', () => {
      const onEditImportedFeature = vi.fn();
      render(
        <Inspector
          {...importedProps({
            onEditImportedFeature,
            featureReading: blindHole
          })}
        />
      );
      fireEvent.click(
        screen.getByRole('button', { name: /Delete blind hole/ })
      );
      expect(onEditImportedFeature).toHaveBeenCalledWith(
        importedFace,
        blindHole.expect,
        { kind: 'delete' },
        'Blind hole'
      );
    });

    it('states an approximate reading, read-only dimensions and a refused delete', () => {
      render(
        <Inspector
          {...importedProps({
            onEditImportedFeature: vi.fn(),
            featureReading: {
              ...blindHole,
              featureKind: 'fillet',
              faceCount: 1,
              parameters: [
                {
                  name: 'radius',
                  value: 10,
                  editable: false,
                  reason: 'the band is read within a bound'
                }
              ],
              deletable: false,
              notDeletableReason: 'it consumes a face',
              quality: {
                kind: 'approximate',
                maxDeviation: 0.072,
                tier: 'recognized'
              },
              expect: { featureKind: 'fillet', parameters: [] }
            }
          })}
        />
      );
      expect(
        screen.getByText(/Approximate, within 0\.072 mm \(recognized\)$/)
      ).toBeVisible();
      expect(screen.getByText('radius')).toBeVisible();
      expect(
        screen.queryByRole('button', { name: 'Apply' })
      ).not.toBeInTheDocument();
      expect(
        screen.getByText(/Can’t delete this fillet: it consumes a face/)
      ).toBeVisible();
    });

    it('keeps the face actions when no named feature is read', () => {
      render(
        <Inspector
          {...importedProps({
            onEditImportedFeature: vi.fn(),
            featureReading: {
              ...blindHole,
              featureKind: 'faces',
              parameters: [],
              declines: [
                {
                  recognizer: 'blend',
                  reason:
                    'the face does not read as a bounded rolling-ball band'
                }
              ]
            }
          })}
        />
      );
      expect(screen.getByText('No named feature at this face.')).toBeVisible();
      expect(
        screen.getByRole('button', { name: /Remove selected feature/ })
      ).toBeVisible();
    });

    it('forgets an unapplied entry when another face is picked', () => {
      const secondFace: TopologySelection = {
        ...importedFace,
        topologyId: 'face:round',
        hash: 702
      };
      const twoFaces: BodyRepresentation = {
        ...importedBody,
        topology: {
          faces: [
            ...importedBody.topology!.faces,
            {
              ...importedBody.topology!.faces[0]!,
              topologyId: 'face:round',
              hash: 702
            }
          ],
          edges: []
        }
      };
      const round: ImportedFeatureReading = {
        ...blindHole,
        featureKind: 'fillet',
        parameters: [{ name: 'radius', value: 2, editable: true }],
        expect: {
          featureKind: 'fillet',
          parameters: [{ name: 'radius', value: 2 }]
        }
      };
      const shared = {
        onEditImportedFeature: vi.fn(),
        selectedBody: twoFaces
      };
      const { rerender } = render(
        <Inspector
          {...importedProps({ ...shared, featureReading: blindHole })}
        />
      );
      fireEvent.change(screen.getByLabelText('Radius (mm)'), {
        target: { value: '5' }
      });
      rerender(
        <Inspector
          {...importedProps({
            ...shared,
            selectedTopology: secondFace,
            featureReading: round
          })}
        />
      );
      expect(screen.getByLabelText('Radius (mm)')).toHaveValue('2');
      expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    });

    it('shows nothing of the panel without an edit callback', () => {
      render(<Inspector {...importedProps({ featureReading: blindHole })} />);
      expect(screen.queryByText('Blind hole')).not.toBeInTheDocument();
    });
  });
});

describe('on-demand mass properties in Inspector', () => {
  const lazyBody = { ...body, massProperties: undefined };

  it('replaces a committed measurement with the matching preview document', async () => {
    const committed = createProjectDocument(
      'Mass preview',
      toUserId('mass-ui')
    );
    const preview = { ...committed, derived: { ...committed.derived } };
    const previewBody = { ...lazyBody, volume: lazyBody.volume + 1 };
    let resolveCommitted!: (value: MassPropertiesRead) => void;
    const worker = {
      massProperties: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<MassPropertiesRead>((done) => {
              resolveCommitted = done;
            })
        )
        .mockResolvedValueOnce({
          status: 'ready',
          properties: {
            ...body.massProperties!,
            centerOfMass: { x: 9, y: 6, z: 3 }
          },
          epoch: 2
        })
    };
    const props = makeProps({
      selectedFeature: null,
      commandSession: null,
      selectedBody: lazyBody,
      massPropertiesDocument: committed,
      massPropertiesWorker: worker
    });
    const view = render(<Inspector {...props} />);
    fireEvent.click(screen.getByText('Mass properties (at unit density)'));
    await waitFor(() => expect(worker.massProperties).toHaveBeenCalledTimes(1));
    const oldSignal = (
      worker.massProperties.mock.calls[0] as unknown as [
        ProjectDocument,
        BodyId,
        { signal: AbortSignal }
      ]
    )[2].signal;

    view.rerender(
      <Inspector
        {...props}
        selectedBody={previewBody}
        massPropertiesDocument={preview}
      />
    );
    expect(oldSignal.aborted).toBe(true);
    await waitFor(() => expect(worker.massProperties).toHaveBeenCalledTimes(2));
    expect(worker.massProperties.mock.calls[1]?.[0]).toBe(preview);
    await waitFor(() =>
      expect(screen.getByText('9, 6, 3 mm')).toBeInTheDocument()
    );
    await act(async () => {
      resolveCommitted({
        status: 'ready',
        properties: body.massProperties!,
        epoch: 1
      });
    });
    expect(screen.getByText('9, 6, 3 mm')).toBeInTheDocument();
  });

  it('requests only when opened and shows pending then exact properties', async () => {
    const document = createProjectDocument('Mass details', toUserId('mass-ui'));
    let resolve!: (value: MassPropertiesRead) => void;
    const worker = {
      massProperties: vi.fn(
        () =>
          new Promise<MassPropertiesRead>((done) => {
            resolve = done;
          })
      )
    };
    render(
      <Inspector
        {...makeProps({
          selectedFeature: null,
          commandSession: null,
          selectedBody: lazyBody,
          massPropertiesDocument: document,
          massPropertiesWorker: worker
        })}
      />
    );
    expect(worker.massProperties).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Mass properties (at unit density)'));
    await waitFor(() => expect(worker.massProperties).toHaveBeenCalledOnce());
    const massCall = worker.massProperties.mock.calls[0] as unknown as [
      ProjectDocument,
      BodyId,
      { signal: AbortSignal }
    ];
    expect(massCall[0]).toBe(document);
    expect(massCall[1]).toBe(bodyId);
    expect(massCall[2].signal).toBeInstanceOf(AbortSignal);
    expect(screen.getByText('Measuring mass properties…')).toBeInTheDocument();
    await act(async () => {
      resolve({ status: 'ready', properties: body.massProperties!, epoch: 1 });
    });
    expect(screen.getByText('center of mass')).toBeInTheDocument();
    expect(worker.massProperties).toHaveBeenCalledTimes(1);
  });

  it('ignores a stale project result and distinguishes unavailable from errors', async () => {
    const first = createProjectDocument('Old project', toUserId('mass-ui'));
    const second = createProjectDocument('New project', toUserId('mass-ui'));
    let resolveFirst!: (value: MassPropertiesRead) => void;
    const worker = {
      massProperties: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<MassPropertiesRead>((done) => {
              resolveFirst = done;
            })
        )
        .mockResolvedValueOnce({
          status: 'unavailable',
          code: 'unsupported',
          reason: 'No live solid is available.',
          epoch: 2
        })
        .mockRejectedValueOnce(new Error('Kernel request failed'))
    };
    const props = makeProps({
      selectedFeature: null,
      commandSession: null,
      selectedBody: lazyBody,
      massPropertiesDocument: first,
      massPropertiesWorker: worker
    });
    const view = render(<Inspector {...props} />);
    fireEvent.click(screen.getByText('Mass properties (at unit density)'));
    await waitFor(() => expect(worker.massProperties).toHaveBeenCalledTimes(1));
    const firstSignal = (
      worker.massProperties.mock.calls[0] as unknown as [
        ProjectDocument,
        BodyId,
        { signal: AbortSignal }
      ]
    )[2].signal;
    view.rerender(<Inspector {...props} massPropertiesDocument={second} />);
    expect(firstSignal.aborted).toBe(true);
    await waitFor(() =>
      expect(
        screen.getByText('No live solid is available.')
      ).toBeInTheDocument()
    );
    await act(async () => {
      resolveFirst({
        status: 'ready',
        properties: body.massProperties!,
        epoch: 1
      });
    });
    expect(screen.queryByText('center of mass')).not.toBeInTheDocument();

    const changedBody = { ...lazyBody, name: 'Changed bracket' };
    view.rerender(
      <Inspector
        {...props}
        selectedBody={changedBody}
        massPropertiesDocument={second}
      />
    );
    const secondSignal = (
      worker.massProperties.mock.calls[1] as unknown as [
        ProjectDocument,
        BodyId,
        { signal: AbortSignal }
      ]
    )[2].signal;
    expect(secondSignal.aborted).toBe(true);
    await waitFor(() =>
      expect(
        screen.getByText('Mass measurement failed: Kernel request failed')
      ).toBeInTheDocument()
    );
  });
});

describe('mass properties tensor, axes and density', () => {
  afterEach(() => {
    window.localStorage.removeItem(MASS_DENSITY_STORAGE_KEY);
  });

  function committedProps(
    overrides: Partial<ComponentProps<typeof Inspector>> = {}
  ): ComponentProps<typeof Inspector> {
    return makeProps({
      selectedFeature: null,
      commandSession: null,
      ...overrides
    });
  }

  function openMassSection(): void {
    fireEvent.click(screen.getByText('Mass properties (at unit density)'));
  }

  it('shows the tensor and axes at unit density beside the existing rows', () => {
    render(<Inspector {...committedProps()} />);
    openMassSection();
    const inspector = screen.getByRole('region', { name: 'Feature inspector' });
    // Existing rows are untouched: same labels, same unit-density honesty.
    expect(within(inspector).getByText('center of mass')).toBeVisible();
    expect(within(inspector).getByText('principal inertia')).toBeVisible();
    expect(within(inspector).getByText('5, 6, 3 mm')).toBeVisible();
    // The full tensor about the centre of mass, in model axes, in mm⁵.
    expect(within(inspector).getByText('inertia tensor')).toBeVisible();
    expect(within(inspector).getByText('1 0 0')).toBeVisible();
    expect(within(inspector).getByText('0 2 0')).toBeVisible();
    expect(within(inspector).getByText(/0 0 3 mm⁵/)).toBeVisible();
    // Each principal direction, numbered to match its moment.
    expect(within(inspector).getByText('principal axes')).toBeVisible();
    expect(within(inspector).getByText('1 · (1, 0, 0)')).toBeVisible();
    expect(within(inspector).getByText('2 · (0, 1, 0)')).toBeVisible();
    expect(within(inspector).getByText('3 · (0, 0, 1)')).toBeVisible();
    // Provenance states the method without claiming a verdict it has no
    // evidence for, one tap away under Details.
    const provenance = within(inspector).getByText(
      /face geometry, not the mesh/
    );
    const fold = provenance.closest('details')!;
    expect(fold.open).toBe(false);
    fireEvent.click(fold.querySelector('summary')!);
    expect(provenance).toBeVisible();
    expect(within(inspector).queryByText(/Exact/)).not.toBeInTheDocument();
  });

  /** A project whose one body the panel shows, edited as the app does. */
  function EditedInspector({
    manager,
    shown = {},
    ...overrides
  }: {
    manager: CommandManager;
    shown?: Partial<BodyRepresentation>;
  } & Partial<ComponentProps<typeof Inspector>>) {
    const [document, setDocument] = useState(manager.document);
    return (
      <Inspector
        {...committedProps({
          selectedBody: {
            ...body,
            ...shown,
            bodyId: document.bodyOrder.at(-1)!
          },
          units: document.units,
          massPropertiesDocument: document,
          onSetBodyMaterial: (bodyId, material) => {
            manager.execute(
              commandFactories.setBodyMaterial({ bodyIds: [bodyId], material })
            );
            forgetMassDensitySelection(document.projectId);
            setDocument(manager.document);
          },
          ...overrides
        })}
      />
    );
  }

  function project(units: 'mm' | 'inch' = 'mm'): CommandManager {
    const manager = new CommandManager(
      createProjectDocument('Heavy', toUserId('mass-ui'), units)
    );
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      })
    );
    return manager;
  }

  /** The choice a build before schema v176 left in this browser. */
  function remember(projectId: string, presetId: string): void {
    window.localStorage.setItem(
      MASS_DENSITY_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        selections: { [projectId]: { kind: 'preset', presetId } }
      })
    );
  }

  const materialControl = () => screen.getByLabelText('Material density');
  const choose = (value: string) =>
    fireEvent.change(materialControl(), { target: { value } });

  it('scales mass and inertia through a steel preset in grams and g·mm²', () => {
    // 120 mm³ of steel: 7850 × 120e-9 m³ = 9.42e-4 kg = 0.942 g.
    render(<EditedInspector manager={project()} />);
    openMassSection();
    choose('preset:steel');
    const inspector = screen.getByRole('region', { name: 'Feature inspector' });
    expect(
      within(inspector).getByText('Mass properties (Steel · 7850 kg/m³)')
    ).toBeVisible();
    expect(within(inspector).getByText('0.942 g')).toBeVisible();
    // Moments [1, 2, 3] mm⁵ × 7850 kg/m³ × 1e-6 (mm⁵→g·mm² at this density).
    expect(
      within(inspector).getByText('0.008 · 0.016 · 0.024 g·mm²')
    ).toBeVisible();
    // Directions do not move with density; the centre of mass neither.
    expect(within(inspector).getByText('1 · (1, 0, 0)')).toBeVisible();
    expect(within(inspector).getByText('5, 6, 3 mm')).toBeVisible();
  });

  it('stores the material in the document for the shown body, never in the browser', () => {
    const manager = project();
    const boxId = manager.document.bodyOrder[0]!;
    render(<EditedInspector manager={manager} />);
    choose('preset:steel');
    expect(manager.document.bodyMaterials).toEqual({
      [boxId]: { kind: 'preset', presetId: 'steel' }
    });
    expect(window.localStorage.getItem(MASS_DENSITY_STORAGE_KEY)).toBeNull();
    expect(materialControl()).toHaveValue('preset:steel');
    choose('unit');
    expect(manager.document.bodyMaterials).toBeUndefined();
    expect(materialControl()).toHaveValue('unit');
  });

  it('shows a remembered choice without storing it, until a material is chosen', () => {
    const manager = project();
    const opened = manager.document;
    remember(opened.projectId, 'steel');
    render(<EditedInspector manager={manager} />);
    expect(materialControl()).toHaveValue('preset:steel');
    expect(manager.document).toBe(opened);
    choose('preset:brass');
    expect(Object.values(manager.document.bodyMaterials ?? {})).toEqual([
      { kind: 'preset', presetId: 'brass' }
    ]);
    expect(window.localStorage.getItem(MASS_DENSITY_STORAGE_KEY)).not.toContain(
      opened.projectId
    );
    expect(screen.queryByText(/Remembered in this browser/)).toBeNull();
  });

  it('shows no remembered choice once the project holds any material', () => {
    // Another device gave the first body a material; this browser remembers
    // steel for the whole project.
    const manager = project();
    const first = manager.document.bodyOrder[0]!;
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Second',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      })
    );
    manager.execute(
      commandFactories.setBodyMaterial({
        bodyIds: [first],
        material: { kind: 'preset', presetId: 'brass' }
      })
    );
    remember(manager.document.projectId, 'steel');
    render(<EditedInspector manager={manager} />);
    expect(materialControl()).toHaveValue('unit');
    expect(screen.queryByText(/Remembered in this browser/)).toBeNull();
  });

  it('saves a remembered choice to the project as it stands', () => {
    const manager = project();
    remember(manager.document.projectId, 'steel');
    render(<EditedInspector manager={manager} />);
    fireEvent.click(screen.getByText(/Mass properties \(Steel/));
    fireEvent.click(
      screen.getByRole('button', { name: 'Save material to project' })
    );
    expect(Object.values(manager.document.bodyMaterials ?? {})).toEqual([
      { kind: 'preset', presetId: 'steel' }
    ]);
    expect(
      screen.queryByRole('button', { name: 'Save material to project' })
    ).toBeNull();
  });

  it('chooses no material over a remembered one', () => {
    const manager = project();
    remember(manager.document.projectId, 'steel');
    render(<EditedInspector manager={manager} />);
    choose('unit');
    expect(manager.document.bodyMaterials).toBeUndefined();
    expect(materialControl()).toHaveValue('unit');
  });

  it('is read-only for someone who cannot edit, and says why', () => {
    const manager = project();
    manager.execute(
      commandFactories.setBodyMaterial({
        bodyIds: [manager.document.bodyOrder[0]!],
        material: { kind: 'custom', densityKgPerM3: 2700 }
      })
    );
    const onSetBodyMaterial = vi.fn();
    render(
      <EditedInspector
        manager={manager}
        onSetBodyMaterial={onSetBodyMaterial}
        materialDisabledReason="This project is view only"
      />
    );
    expect(materialControl()).toBeDisabled();
    expect(materialControl()).toHaveAttribute(
      'title',
      'This project is view only'
    );
    const input = screen.getByLabelText(
      'Custom density in kilograms per cubic meter'
    );
    expect(input).toHaveAttribute('readonly');
    fireEvent.change(input, { target: { value: '1' } });
    fireEvent.blur(input);
    expect(onSetBodyMaterial).not.toHaveBeenCalled();
    // The stored material still weighs the body: 120 mm³ at 2700 kg/m³.
    fireEvent.click(screen.getByText(/Mass properties \(Custom/));
    expect(screen.getByText('0.324 g')).toBeVisible();
  });

  it('shows the active configuration’s material over the body’s own', () => {
    const manager = project();
    const bodyIds = [manager.document.bodyOrder[0]!];
    const brass = { kind: 'preset', presetId: 'brass' } as const;
    for (const command of [
      commandFactories.setBodyMaterial({ bodyIds, material: brass }),
      commandFactories.createConfigurations({ rowId: 'a', name: 'A' }),
      commandFactories.addConfigurationColumn({
        column: { kind: 'material' },
        material: { kind: 'preset', presetId: 'steel' }
      })
    ] as AnyCommand[])
      manager.execute(command);
    render(<EditedInspector manager={manager} />);
    expect(materialControl()).toHaveValue('preset:steel');
    expect(materialControl()).toBeDisabled();
    expect(manager.document.bodyMaterials).toEqual({ [bodyIds[0]!]: brass });
  });

  it('takes a custom density as one step and refuses text without losing the last valid one', () => {
    const manager = project();
    render(<EditedInspector manager={manager} />);
    openMassSection();
    choose('custom');
    const input = screen.getByLabelText(
      'Custom density in kilograms per cubic meter'
    );
    expect(input).toHaveValue('1000');
    const steps = manager.document.commandLog.length;
    for (const typed of ['2', '27', '270', '2700'])
      fireEvent.change(input, { target: { value: typed } });
    expect(manager.document.commandLog).toHaveLength(steps);
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    expect(manager.document.commandLog).toHaveLength(steps + 1);
    // 120 mm³ at 2700 kg/m³ = 3.24e-4 kg = 0.324 g.
    expect(screen.getByText('0.324 g')).toBeVisible();
    fireEvent.change(input, { target: { value: 'not a number' } });
    // Enter keeps what is wrong in view; leaving the field gives it up.
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input).toHaveValue('not a number');
    expect(screen.getByRole('alert')).toHaveTextContent(/positive density/);
    // The refused text publishes nothing: the last valid material stands.
    fireEvent.blur(input);
    expect(screen.getByText('0.324 g')).toBeVisible();
    expect(input).toHaveValue('2700');
    expect(manager.document.commandLog).toHaveLength(steps + 1);
  });

  it('shows a preset’s strength values with their sources, and takes them into a custom material', () => {
    const manager = project();
    const boxId = manager.document.bodyOrder[0]!;
    render(<EditedInspector manager={manager} />);
    // No material, nothing to say about its strength.
    expect(screen.queryByText('Strength and stiffness')).toBeNull();
    choose('preset:steel');
    fireEvent.click(screen.getByText('Strength and stiffness'));
    expect(screen.getByText('Structural steel, ASTM A36')).toBeVisible();
    expect(screen.getByText('200 GPa')).toBeVisible();
    expect(screen.getByText('250 MPa')).toBeVisible();
    fireEvent.click(screen.getByText('Sources'));
    expect(
      screen.getByText('yield strength: ASTM A36 minimum, up to 200 mm thick')
    ).toBeVisible();
    expect(screen.queryByLabelText('yield strength in MPa')).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: 'Change as custom material' })
    );
    expect(manager.document.bodyMaterials).toEqual({
      [boxId]: {
        kind: 'custom',
        densityKgPerM3: 7850,
        properties: MATERIAL_PRESET_PROPERTIES.steel!.properties
      }
    });
    expect(screen.getByLabelText('Source of yield strength')).toHaveValue(
      'ASTM A36 minimum, up to 200 mm thick'
    );
  });

  it('edits a custom material’s values one step at a time and keeps them over a new density', () => {
    const manager = project();
    const boxId = manager.document.bodyOrder[0]!;
    const stored = () => manager.document.bodyMaterials?.[boxId];
    manager.execute(
      commandFactories.setBodyMaterial({
        bodyIds: [boxId],
        material: {
          kind: 'custom',
          densityKgPerM3: 7850,
          properties: {
            yieldStrengthMPa: { value: 250, source: 'ASTM A36 minimum' }
          }
        }
      })
    );
    render(<EditedInspector manager={manager} />);
    fireEvent.click(screen.getByText('Strength and stiffness'));
    const steps = () => manager.document.commandLog.length;
    const before = steps();
    const yieldField = screen.getByLabelText('yield strength in MPa');
    // Left as it was, or typed again another way: nothing is stored, and the
    // source stays.
    fireEvent.blur(yieldField);
    for (const same of ['250.0', '2.5e2', ' 250 ']) {
      fireEvent.change(yieldField, { target: { value: same } });
      fireEvent.blur(yieldField);
      expect(yieldField).toHaveValue('250');
    }
    expect(steps()).toBe(before);
    // A new value is not what the old source said.
    fireEvent.change(yieldField, { target: { value: '355' } });
    fireEvent.keyDown(yieldField, { key: 'Enter' });
    fireEvent.blur(yieldField);
    expect(steps()).toBe(before + 1);
    expect(stored()).toMatchObject({
      properties: { yieldStrengthMPa: { value: 355 } }
    });
    const source = screen.getByLabelText('Source of yield strength');
    expect(source).toHaveValue('');
    fireEvent.change(source, { target: { value: ' EN 10025-2 S355 ' } });
    fireEvent.blur(source);
    // Stiffness is typed in gigapascals and stored in megapascals.
    const stiffness = screen.getByLabelText('stiffness in GPa');
    expect(stiffness).toHaveValue('');
    fireEvent.change(stiffness, { target: { value: '210' } });
    fireEvent.blur(stiffness);
    const properties = {
      youngsModulusMPa: { value: 210_000 },
      yieldStrengthMPa: { value: 355, source: 'EN 10025-2 S355' }
    };
    expect(stored()).toEqual({
      kind: 'custom',
      densityKgPerM3: 7850,
      properties
    });
    const density = screen.getByLabelText(
      'Custom density in kilograms per cubic meter'
    );
    fireEvent.change(density, { target: { value: '7800' } });
    fireEvent.blur(density);
    expect(stored()).toEqual({
      kind: 'custom',
      densityKgPerM3: 7800,
      properties
    });
    // Cleared, the value is gone with its source.
    for (const field of [yieldField, stiffness]) {
      fireEvent.change(field, { target: { value: '' } });
      fireEvent.blur(field);
    }
    expect(stored()).toEqual({ kind: 'custom', densityKgPerM3: 7800 });
  });

  it('refuses a value no material has, and says what it takes', () => {
    const manager = project();
    manager.execute(
      commandFactories.setBodyMaterial({
        bodyIds: [manager.document.bodyOrder[0]!],
        material: {
          kind: 'custom',
          densityKgPerM3: 1000,
          properties: { poissonsRatio: { value: 0.3 } }
        }
      })
    );
    render(<EditedInspector manager={manager} />);
    fireEvent.click(screen.getByText('Strength and stiffness'));
    const held = manager.document;
    const field = screen.getByLabelText("Poisson's ratio");
    for (const typed of ['0.5', '-0.1', 'soft']) {
      fireEvent.change(field, { target: { value: typed } });
      fireEvent.keyDown(field, { key: 'Enter' });
      expect(field).toHaveValue(typed);
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Poisson's ratio takes a value from 0 to below 0.5."
      );
    }
    fireEvent.blur(field);
    expect(field).toHaveValue('0.3');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(manager.document).toBe(held);
  });

  it('shows strength in ksi in an inch project, and only shows it to a viewer', () => {
    const manager = project('inch');
    manager.execute(
      commandFactories.setBodyMaterial({
        bodyIds: [manager.document.bodyOrder[0]!],
        material: {
          kind: 'custom',
          densityKgPerM3: 7850,
          properties: { yieldStrengthMPa: { value: 250 } }
        }
      })
    );
    render(
      <EditedInspector
        manager={manager}
        materialDisabledReason="This project is view only"
      />
    );
    fireEvent.click(screen.getByText('Strength and stiffness'));
    expect(screen.getByText('36.2594 ksi')).toBeVisible();
    expect(screen.getAllByText('Not set')).toHaveLength(4);
    expect(screen.queryByLabelText('yield strength in ksi')).toBeNull();
    expect(
      screen.getByText('yield strength: no source given')
    ).toBeInTheDocument();
  });

  it('weighs an inch document in pounds and lb·in²', () => {
    const inchBody = {
      ...body,
      volume: 6,
      massProperties: {
        centerOfMass: { x: 0.5, y: 1, z: 1.5 },
        inertia: [6.5, 5, 2.5, 0, 0, 0] as [
          number,
          number,
          number,
          number,
          number,
          number
        ],
        principalMoments: [2.5, 5, 6.5] as [number, number, number],
        principalAxes: [
          { x: 0, y: 0, z: 1 },
          { x: 0, y: 1, z: 0 },
          { x: 1, y: 0, z: 0 }
        ] as [
          { x: number; y: number; z: number },
          { x: number; y: number; z: number },
          { x: number; y: number; z: number }
        ]
      }
    };
    render(<EditedInspector manager={project('inch')} shown={inchBody} />);
    // Unit density first: closed in⁵, unchanged shape of display.
    openMassSection();
    expect(screen.getByText(/0 0 2.5 in⁵/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('Material density'), {
      target: { value: 'preset:steel' }
    });
    // 6 in³ of steel = 0.7718 kg = 1.702 lb.
    expect(screen.getByText('1.702 lb')).toBeVisible();
    expect(screen.getByText('0.709 · 1.418 · 1.843 lb·in²')).toBeVisible();
    expect(screen.getByText('0 0 0.709 lb·in²')).toBeVisible();
    expect(screen.getByText('0.5, 1, 1.5 in')).toBeVisible();
  });
});

describe('a saved version previewed under a feature of the project (#2422)', () => {
  // The project stores inches and shows inches; the version on screen was
  // saved in millimetres. Its one-inch cube holds 25.4 in every length.
  const versionBody = {
    ...body,
    volume: 25.4 ** 3,
    bbox: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 25.4, y: 25.4, z: 25.4 }
    }
  };
  const live = createProjectDocument('Inch part', toUserId('preview'), 'inch');
  const version = createProjectDocument('Inch part', toUserId('preview'), 'mm');

  function shown(overrides: Partial<ComponentProps<typeof Inspector>>) {
    render(
      <DisplayUnitsProvider units="inch">
        <Inspector
          {...makeProps({
            units: 'inch',
            selectedBody: versionBody,
            massPropertiesDocument: version,
            ...overrides
          })}
        />
      </DisplayUnitsProvider>
    );
    return screen.getByRole('region', { name: 'Feature inspector' });
  }

  it('measures the version’s body in the version’s unit with a History feature selected', () => {
    const inspector = shown({
      featureSelectionSource: 'pinned',
      commandSession: null,
      selectedTopology: null
    });
    expect(inspector).toHaveTextContent('1 × 1 × 1 in');
    expect(inspector).not.toHaveTextContent('25.4 × 25.4 × 25.4 in');
  });

  it('measures a picked face of the version in the version’s unit', () => {
    const inspector = shown({});
    expect(inspector).toHaveTextContent('1 × 1 × 1 in');
    expect(inspector).not.toHaveTextContent('25.4 × 25.4 × 25.4 in');
  });

  it('reads the project’s own body in the project’s unit', () => {
    const inspector = shown({
      selectedBody: {
        ...body,
        bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }
      },
      massPropertiesDocument: live
    });
    expect(inspector).toHaveTextContent('1 × 1 × 1 in');
  });
});

describe('direct-edit readout', () => {
  it('keeps imported mesh details labeled as current measurements', () => {
    const meshFeature: FeatureNode = {
      ...feature,
      featureKind: 'imported-mesh',
      name: 'Imported mesh',
      data: {
        featureKind: 'imported-mesh',
        artifactId: 'artifact-mesh' as Extract<
          FeatureNode['data'],
          { featureKind: 'imported-mesh' }
        >['artifactId'],
        sourceName: 'bracket.stl',
        triangleCount: 12,
        vertices: [],
        indices: []
      }
    };
    render(
      <Inspector
        {...makeProps({
          selectedFeature: meshFeature,
          selectedTopology: null,
          commandSession: null,
          featureSelectionSource: 'pinned'
        })}
      />
    );
    expect(screen.getByText('bracket.stl')).toBeVisible();
    expect(screen.getByText('Measurements')).toBeVisible();
    expect(screen.getByText('live')).toBeVisible();
    expect(screen.queryByText('last applied model')).toBeNull();
  });
  /*
    The readout printed `String()` of each stored value: raw floats with no
    unit, and the countersink angle as 1.5707963267948966 "(rad)" while the
    recognition panel above showed the same quantity in degrees.
  */
  it('rounds stored values, names the unit, and shows angles in degrees', () => {
    const directEdit = {
      ...feature,
      featureKind: 'direct-edit',
      name: 'Countersink resize',
      data: {
        featureKind: 'direct-edit',
        targetBodyId: bodyId,
        operation: {
          kind: 'resize-imported-countersink',
          faceHash: 701,
          sourceOpeningPoint: { x: 0, y: 0, z: 0 },
          sourceAxisDirection: { x: 0, y: 0, z: -1 },
          sourceBoreDiameter: 5,
          sourceSinkDiameter: 10,
          sourceAngleRadians: Math.PI / 2,
          sourceCountersinkDepth: 2.5,
          sourceTotalDepth: 8,
          boreDiameter: 'bore',
          sinkDiameter: 10.123456,
          angleRadians: Math.PI / 2
        }
      }
    } as unknown as FeatureNode;
    render(
      <Inspector
        {...makeProps({
          selectedFeature: directEdit,
          selectedTopology: null,
          commandSession: null,
          featureSelectionSource: 'pinned',
          scope: { bore: 5.5 },
          units: 'inch'
        })}
      />
    );
    const inspector = screen.getByRole('region', { name: 'Feature inspector' });
    expect(within(inspector).getByText('bore = 5.5 in')).toBeVisible();
    expect(within(inspector).getByText('10.123 in')).toBeVisible();
    expect(within(inspector).getByText('included angle')).toBeVisible();
    expect(within(inspector).getByText('90°')).toBeVisible();
    expect(within(inspector).getByText('Measurements')).toBeVisible();
    expect(within(inspector).getByText('live')).toBeVisible();
    expect(within(inspector).queryByText('last applied model')).toBeNull();
  });
  it('names an imported feature edit in its History card', () => {
    const directEdit = {
      ...feature,
      featureKind: 'direct-edit',
      name: 'Edit blind hole radius',
      data: {
        featureKind: 'direct-edit',
        targetBodyId: bodyId,
        operation: {
          kind: 'edit-feature',
          faceHash: 701,
          expect: {
            featureKind: 'blind_hole',
            parameters: [{ name: 'radius', value: 3 }]
          },
          edit: { kind: 'set-parameter', parameter: 'radius', value: 4 }
        }
      }
    } as unknown as FeatureNode;
    render(
      <Inspector
        {...makeProps({
          selectedFeature: directEdit,
          selectedTopology: null,
          commandSession: null,
          featureSelectionSource: 'pinned'
        })}
      />
    );
    expect(screen.getByText('edit imported feature')).toBeVisible();
    expect(screen.queryByText('remove face feature')).toBeNull();
  });
  /*
    #2377: a refused Offset faces edit named "face 1", but the panel showed
    only "source face: Face" and a count. It lists each face of the set by
    the number and direction name a refusal uses, from the recorded normals,
    since the body may no longer hold the faces.
  */
  it("lists an offset set's faces by number and direction", () => {
    const face = (
      hash: number,
      normal: { x: number; y: number; z: number }
    ) => ({
      faceHash: hash,
      sourceSurfaceType: 'plane',
      sourceArea: 100,
      sourceCenter: { x: 0, y: 0, z: 0 },
      sourceNormal: normal
    });
    const offsetSet = {
      ...feature,
      featureKind: 'direct-edit',
      name: 'Offset 3 faces',
      data: {
        featureKind: 'direct-edit',
        targetBodyId: bodyId,
        operation: {
          kind: 'offset-faces',
          ...face(801, { x: 0, y: 1, z: 0 }),
          offset: 1.25,
          additionalFaces: [
            face(802, { x: 1, y: 0, z: 0 }),
            face(803, { x: 0, y: 0, z: 1 }),
            face(804, { x: 0.6, y: 0, z: 0.8 })
          ]
        }
      }
    } as unknown as FeatureNode;
    render(
      <Inspector
        {...makeProps({
          selectedFeature: offsetSet,
          selectedTopology: null,
          commandSession: null,
          featureSelectionSource: 'pinned'
        })}
      />
    );
    const inspector = screen.getByRole('region', { name: 'Feature inspector' });
    // The operation's own readout, not the body's measurements below it.
    const readout = within(inspector).getByText('operation', {
      selector: 'b'
    }).parentElement!;
    const value = (label: string) =>
      within(readout).getByText(label, { selector: 'b' }).nextElementSibling
        ?.textContent;
    expect(value('faces')).toBe('4');
    expect(value('face 1')).toBe('Back face');
    expect(value('face 2')).toBe('Right face');
    expect(value('face 3')).toBe('Top face');
    expect(value('face 4')).toBe('Planar face');
    expect(within(readout).queryByText('source face')).toBeNull();
  });
});

describe('Inspector sketch editing (S04)', () => {
  function sketchProps(objects: SketchObjectData[]) {
    const manager = new CommandManager(
      createProjectDocument('Sketches', toUserId('user_inspector'))
    );
    manager.execute(
      commandFactories.addSketch({
        name: 'Plate',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects
      })
    );
    const document = manager.document;
    const sketch = findSketch(document, document.sketchOrder[0]!)!;
    const sketchFeature = listFeaturesInOrder(document).find(
      (candidate) => candidate.featureKind === 'sketch'
    )!;
    const first = document.nodes[sketch.objectIds[0]!];
    return makeProps({
      document,
      selectedFeature: sketchFeature,
      selectedSketch: sketch,
      selectedSketchObject: first?.kind === 'sketch-object' ? first.data : null,
      selectedBody: null,
      selectedTopology: null,
      commandSession: null,
      featureSelectionSource: 'pinned'
    });
  }

  it('keeps a sketch of held lines out of the one-shape form', () => {
    const corners = [
      [0, 0],
      [20, 0],
      [20, 12],
      [0, 12]
    ] as const;
    const sides: SketchObjectData[] = corners.map(([x1, y1], index) => {
      const [x2, y2] = corners[(index + 1) % 4]!;
      return { objectKind: 'line', x1, y1, x2, y2 };
    });
    const props = sketchProps(sides);
    render(<Inspector {...props} />);
    const inspector = screen.getByRole('region', { name: 'Feature inspector' });
    expect(inspector).toHaveTextContent('4 objects');
    expect(
      within(inspector).queryByRole('button', { name: 'Apply' })
    ).not.toBeInTheDocument();
    fireEvent.click(
      within(inspector).getByRole('button', { name: 'Edit sketch in viewport' })
    );
    expect(props.onEditSketchInViewport).toHaveBeenCalled();
    expect(props.onApplySketch).not.toHaveBeenCalled();
  });

  it('still edits a sketch that is one parametric rectangle', () => {
    render(
      <Inspector
        {...sketchProps([
          {
            objectKind: 'rectangle',
            width: 20,
            height: 12,
            centerX: 10,
            centerY: 6
          }
        ])}
      />
    );
    const inspector = screen.getByRole('region', { name: 'Feature inspector' });
    expect(
      within(inspector).getByRole('button', { name: 'Apply' })
    ).toBeInTheDocument();
  });

  it('keeps a lone projected circle out of the one-shape form (I01)', () => {
    // Apply there would rebuild a plain circle and drop the edge link.
    const witness: EdgeWitnessV1 = {
      curveType: 'CIRCLE',
      length: 1,
      closed: true,
      center: [0, 0, 0],
      axis: null
    };
    const props = sketchProps([
      {
        objectKind: 'circle',
        centerX: 0,
        centerY: 0,
        radius: 4,
        projection: {
          mode: 'linked',
          source: {
            bodyId: 'body_post' as never,
            edgeReference: {
              kind: 'edge',
              producingFeatureId: 'feat_post' as never,
              lineageName: 'edge.rim',
              currentHash: edgeTopologyWitnessHash(witness),
              witnessVersion: 1,
              witness
            }
          }
        }
      }
    ]);
    render(<Inspector {...props} />);
    const inspector = screen.getByRole('region', { name: 'Feature inspector' });
    expect(inspector).toHaveTextContent('1 object');
    expect(
      within(inspector).queryByRole('button', { name: 'Apply' })
    ).not.toBeInTheDocument();
    expect(props.onApplySketch).not.toHaveBeenCalled();
  });
});
