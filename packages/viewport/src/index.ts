/**
 * The viewport framework.
 *
 * This package projects the derived model and reports what the pointer is
 * over. It never imports React and never mutates document or kernel state:
 * it emits intent, and the app turns that intent into commands.
 */

export * from './types';
export * from './sectionPlane';
export * from './motion';
export * from './input/wheelGesture';

// Rendering: meshes, materials, lighting, grid, and camera fitting.
export * from './render/scene';
export * from './render/studio';
export * from './render/semantics';
export * from './render/selectionTint';
export * from './render/edgeOverlay';
export * from './render/navigationEdges';
export * from './render/ambientOcclusion';
export * from './render/translucentEdges';
export {
  installSilhouetteUpdates,
  updateSilhouettes
} from './render/silhouette';
export { applyCoplanarBodyDepthSlots } from './render/coplanarBodies';

// Camera: the controller that owns cameras/controls/projection/glides,
// plus standard view poses and screen-space projection math.
export * from './camera/CameraController';
export * from './camera/depthRange';
export * from './camera/scale';
export * from './camera/stageFrame';
export * from './camera/views';

// Picking: raycasting and topology resolution, mesh classification, body
// resolution, and edge hit ordering.
export * from './pick/PickService';
export * from './pick/depthCycle';
export * from './pick/edgeChain';
export * from './pick/meshes';
export * from './pick/edges';

// Snapping: what a pointer can lock onto, and the candidates topology gives.
export * from './snap/SnapEngine';
export * from './snap/topologySnaps';
export * from './snap/measureSnaps';

// Selection: hover/preselect state and its overlays.
export * from './selection/SelectionManager';
export * from './selection/boxSelect';
export * from './selection/topologyBoxSelect';
export * from './selection/boundaryEdgesOfFace';
export * from './selection/faceHighlightGeometry';
export * from './selection/wholeFace';
export * from './selection/analyticCylinderGhost';

// Gizmos: the shared drag-rig contract, the selection-first handles built
// on it, and the move/rotate handle geometry, snapping, and focus.
export * from './gizmo/DragRig';
export * from './gizmo/rigs';
export * from './gizmo/angleRig';
export * from './gizmo/linearRig';
export * from './gizmo/coilRig';
export * from './gizmo/faceSweepProfile';
export * from './gizmo/move';
export * from './gizmo/screenDragAxis';
export * from './gizmo/edgeBlendFrame';
export * from './gizmo/centerAlign';
export * from './gizmo/moveTransform';
export * from './gizmo/cylinderRadiusPreview';
export * from './render/drawnPoints';
export * from './gizmo/offsetBodyPreview';
export * from './gizmo/faceSetTicks';

// Input: pointer gesture classification and drag-session bookkeeping.
export * from './input/bindings';
export * from './input/GestureRouter';
export * from './input/RightClickGestureTracker';
export * from './input/touchGestures';
export * from './input/spaceMouse';

// Scene graph: disposal, labels, display modes, and preview geometry.
export * from './scene/HudLayer';
export * from './scene/TopologyPickList';
export * from './scene/objects';
export * from './scene/exactSection';
export * from './scene/sectionOverlap';
export * from './scene/drawnBodies';
export * from './scene/moveCopyPreview';

// Labels: screen-space dimension label layout.
export * from './labels/dimensionLabel';
export * from './labels/calloutLayout';
export * from './labels/pmiCardLayout';
export * from './annotation/dimensionGraphic';
export * from './selection/hoverDwell';

export * from './gizmo/cylinderProfilePreview';
export * from './gizmo/stepStretchPreview';
export * from './gizmo/bodyGhost';
