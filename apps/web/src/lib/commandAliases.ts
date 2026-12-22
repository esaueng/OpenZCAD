/**
 * Other names people know a command by, by command id. Mostly what the same
 * thing is called in another CAD program or on a workshop floor: "round" for
 * a fillet, "drill" for a hole. The command bar and the Tools drawer both
 * search these (`commandSearch.ts`); neither shows them.
 *
 * A name that would answer for two commands belongs to both. Leave out words
 * the label already holds.
 */
export const COMMAND_ALIASES: Readonly<Record<string, readonly string[]>> = {
  'tool-sketch': ['draw', 'profile'],
  'tool-datum-plane': ['work plane', 'reference plane', 'construction'],
  'tool-datum-axis': ['work axis', 'construction'],
  'tool-datum-point': ['work point', 'construction'],
  'tool-datum-csys': ['coordinate system', 'origin'],
  'tool-reference-image': ['canvas', 'photo', 'picture', 'trace'],
  'tool-box': ['cube', 'block', 'cuboid', 'brick'],
  'tool-cylinder': ['rod', 'disc', 'disk', 'tube'],
  'tool-sphere': ['ball'],
  'tool-torus': ['donut', 'ring'],
  'tool-gear': ['cog', 'sprocket'],
  'tool-standard-part': ['screw', 'bolt', 'nut', 'washer', 'bearing'],
  'tool-extrude': ['pull', 'push', 'pad', 'boss', 'pocket', 'raise'],
  'tool-revolve': ['lathe', 'spin', 'turn'],
  'tool-loft': ['blend profiles', 'transition'],
  'tool-sweep': ['pipe', 'follow path'],
  'tool-helical-sweep': ['spring', 'coil', 'helix', 'spiral'],
  'tool-sheet-metal': ['bracket', 'flange'],
  'tool-fillet': ['round', 'blend', 'radius', 'smooth edge'],
  'tool-chamfer': ['bevel', 'break edge'],
  'tool-hole': ['drill', 'bore', 'tap', 'countersink', 'counterbore'],
  'tool-thread': ['screw', 'tap'],
  'tool-shell': ['hollow', 'wall'],
  'tool-rib': ['web', 'gusset'],
  'tool-wrap': ['emboss', 'engrave', 'text'],
  'tool-draft': ['taper', 'mold', 'mould'],
  'tool-solid-offset': ['grow', 'shrink'],
  'tool-transform': ['drag', 'position', 'rotate'],
  'tool-scale': ['resize', 'enlarge'],
  'tool-axis-rotate': ['turn', 'spin'],
  'tool-align': ['mate', 'snap'],
  'tool-mirror': ['flip', 'reflect', 'symmetry'],
  'tool-split': ['slice', 'divide', 'trim'],
  'tool-union': ['join', 'add', 'merge', 'combine', 'boolean'],
  'tool-subtract': ['cut', 'difference', 'boolean'],
  'tool-intersect': ['common', 'overlap', 'boolean'],
  'tool-linear-pattern': ['array', 'repeat', 'copies'],
  'tool-circular-pattern': ['array', 'polar', 'radial', 'repeat'],
  'tool-grid-pattern': ['array', 'rectangular', 'repeat'],
  'tool-point-pattern': ['array', 'repeat'],
  'tool-path-pattern': ['array', 'repeat'],
  'tool-mirror-pattern': ['repeat', 'symmetry'],
  'view-fit': ['zoom', 'frame', 'extents', 'center'],
  'view-iso': ['3d view', 'corner'],
  'view-measure': ['size', 'length'],
  'view-xray': ['transparent', 'see through'],
  'view-display': ['wireframe', 'shaded', 'edges'],
  'view-show-all': ['unhide'],
  'edit-undo': ['back', 'revert'],
  'file-save': ['checkpoint', 'commit'],
  'app-settings': ['preferences', 'options']
};
