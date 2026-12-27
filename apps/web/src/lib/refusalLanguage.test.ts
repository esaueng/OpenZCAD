import { describe, expect, it, vi } from 'vitest';
import {
  BOOLEAN_COINCIDENT_FACES,
  BOOLEAN_CREATES_SEALED_CAVITY,
  BOOLEAN_FREEFORM_FACE_CROSSED,
  BOOLEAN_SEALED_CAVITY,
  DRAFT_SEALED_CAVITY,
  BLENDS_NOT_CARRIED,
  FACE_SWEEP_BLOCKED,
  FACE_SWEEP_UNPROVEN,
  GENERIC_REFUSAL,
  MIRROR_SOURCE_UNAVAILABLE,
  SEALED_CAVITY_UNSUPPORTED,
  SHELL_ADJACENT_OPENINGS,
  SHELL_FILLET_AT_OPENING,
  SHELL_NO_FLAT_RIM,
  SOLID_OFFSET_FREEFORM,
  SOLID_OFFSET_UNCLASSIFIED,
  SPLIT_PLANE_MISSES,
  SPLIT_PLANE_ON_EDGE,
  SPLIT_CURVED_SECTION,
  SPLIT_PLANE_ON_FACE,
  SPLIT_PLANE_TOUCHES,
  TARGET_BODY_UNAVAILABLE,
  blendWallTravelLimit,
  editOperandMissingNotice,
  editTargetMissingSentence,
  plainRefusal,
  plainRefusalSentence,
  stepImportRefusal,
  withFaceSweepReading
} from './refusalLanguage';

describe('a profile its own axis crosses', () => {
  it('says what to change, keeping the kernel’s words as detail', () => {
    const raw =
      'invalid input: the profile crosses the axis of a full revolution';
    expect(plainRefusal(raw)).toMatchObject({
      message: 'The axis crosses the profile. Pick an axis outside it.',
      detail: raw
    });
  });
});

describe('stepImportRefusal', () => {
  it('offers a fresh export while retaining the complete STEP parser diagnostic', () => {
    const raw =
      'parse error: entity #999999 not found\nReferenced by ADVANCED_FACE #42.';
    expect(stepImportRefusal(raw)).toEqual({
      message:
        'This STEP file could not be read. Export a fresh STEP file from the source CAD project and try again.',
      detail: raw
    });
  });

  it('leaves other import and kernel refusals unchanged', () => {
    for (const raw of [
      'The source file contains no solid bodies.',
      'Error: unsupported STEP entity: OFFSET_SURFACE',
      'exact-only policy: the exact boolean pipeline could not produce this result',
      'glTF binary import failed: parse error: not a GLB file'
    ]) {
      expect(stepImportRefusal(raw)).toEqual({ message: raw });
    }
  });
});

describe('plainRefusal', () => {
  it('reads a typed variable-blend refusal as the not-yet sentence of its category', () => {
    const text =
      'Variable-radius fillet could not be created on 1 selected edge. edges-not-blended: blend: 1 of the edges named were not blended';
    // Untyped, this was the generic "could not build" line; typed
    // `unsupported` (exact-variable-blends.ts), it says what the kernel
    // cannot do yet. The kernel's own words stay in the detail.
    const plain = plainRefusal(text, {
      category: 'unsupported',
      code: 'edges-not-blended'
    });
    expect(plain.message).toBe(
      'The exact kernel does not support this combination of shapes yet.'
    );
    expect(plain.detail ?? '').toContain('edges-not-blended');
    expect(plainRefusal(text).message).toBe(
      'The exact kernel could not build this result.'
    );
  });

  it('says which fillets removal and resize cannot rebuild yet, by code', () => {
    const text =
      'unsupported-support-pair: resize blend: unsupported analytic support pair: plane x cone';
    const plain = plainRefusal(text, {
      category: 'unsupported',
      code: 'unsupported-support-pair'
    });
    expect(plain.message).toMatch(/can't rebuild yet/);
    expect(plain.message).not.toMatch(/plane x cone|support-pair/);
    expect(plain.detail).toBe(text);
    // A too-large radius keeps its own, more specific sentence.
    expect(
      plainRefusal(
        'radius-too-large: resize blend: radius 30 mm does not fit on the recovered sharp feature',
        { category: 'invalid_input', code: 'radius-too-large' }
      ).message
    ).toBe(
      'That radius is too large for the faces this blend joins. Try a smaller radius.'
    );
  });

  it('explains a typed blend-group diameter limit without parsing prose', () => {
    expect(
      plainRefusal('opaque detail', {
        category: 'nonconvergence',
        code: 'cylinder-diameter-unbuildable'
      }).message
    ).toBe(
      'That diameter does not fit the existing supports and fillets. Try a smaller diameter.'
    );
  });

  // esaueng/remus#1747 adds the cause; the pinned kernel sends none.
  it.each([
    [
      undefined,
      'That diameter does not fit the existing supports and fillets. Try a smaller diameter.'
    ],
    [
      'wall_meets_face',
      'That diameter does not fit the existing supports and fillets. Try a smaller diameter.'
    ],
    [
      'group_reblend_failed',
      "The fillets around this wall can't be rebuilt at that diameter. Change or remove those fillets in History, then resize the wall."
    ]
  ])('words a refused diameter by its typed cause (%s)', (reason, sentence) => {
    // As the adapter writes it: its sentence, then the kernel's.
    const raw = `${sentence}\nblend cluster: diameter 60 mm cannot be built`;
    expect(
      plainRefusal(raw, {
        category: 'internal',
        code: 'cylinder-diameter-unbuildable',
        ...(reason ? { reason } : {})
      })
    ).toEqual({
      message: sentence,
      headline: sentence,
      // The kernel's words stay behind "Why?".
      detail: raw,
      category: 'internal',
      code: 'cylinder-diameter-unbuildable'
    });
  });

  it('does not advise a smaller diameter when the fillets cannot re-fillet', () => {
    const plain = plainRefusal('opaque detail', {
      category: 'internal',
      code: 'cylinder-diameter-unbuildable',
      reason: 'group_reblend_failed'
    });
    expect(plain.headline).not.toMatch(/smaller diameter/i);
    expect(plain.message).not.toMatch(/smaller diameter/i);
  });
  it.each(['__proto__', 'constructor', 'toString'])(
    'falls back for a category named "%s"',
    (category) => {
      // A raw kernel sentence, so the category sentence is consulted.
      const plain = plainRefusal('boolean operation failed', category);
      expect(typeof plain.message).toBe('string');
      expect(plain.message.length).toBeGreaterThan(0);
    }
  );

  it('keeps a sentence the adapter wrote, and its detail', () => {
    expect(
      plainRefusal(
        'Fillet could not be created on 1 selected edge with radius 12. Try a smaller radius.'
      )
    ).toEqual({
      message:
        'Fillet could not be created on 1 selected edge with radius 12. Try a smaller radius.'
    });
    expect(
      plainRefusal(
        'This offset was refused and the body left unchanged.\n5 source faces (2 curved) became 80 result faces (0 curved)'
      )
    ).toEqual({
      message: 'This offset was refused and the body left unchanged.',
      detail: '5 source faces (2 curved) became 80 result faces (0 curved)'
    });
    expect(plainRefusal('Nothing more to say.\n  ')).toEqual({
      message: 'Nothing more to say.'
    });
  });

  it('replaces a kernel diagnostic with a plain sentence and keeps the words', () => {
    const cases: Array<[string, string]> = [
      [
        'exact-only policy: the exact boolean pipeline could not produce this result and the approximate fallback was declined',
        'The exact kernel could not build this result.'
      ],
      [
        'boolean result has degenerate topology (F=0, E=0, V=0)',
        "The resulting body wouldn't be valid."
      ],
      ['non-manifold result', "The resulting body wouldn't be valid."],
      [
        'offset_face: self-intersection trimming failed (3 loops)',
        'The resulting body would intersect itself.'
      ],
      [
        'chamfer setback does not fit: 4 mm on a 2 mm edge',
        'The blend does not fit here. Try a smaller size.'
      ],
      [
        'fillet radius must be positive at all points',
        'The radius must be greater than zero.'
      ],
      [
        'degenerate line edge: length 0',
        'The geometry collapses to nothing at this value.'
      ],
      [
        'face splitting failed: wire 3 has no edges',
        'The exact kernel could not build the result surfaces.'
      ],
      [
        "Edge 7 names face handle 12, which is not among this solid's faces.",
        'The kernel returned inconsistent topology for this body.'
      ],
      [
        'importStep: [object WebAssembly.Exception]',
        'The exact kernel crashed on this operation.'
      ],
      [
        'Through-hole diameter 40 does not fit this body: intersection failed: no overlap.',
        'The hole does not fit this body.'
      ],
      [
        'exact geometry failed',
        'The exact kernel could not build this feature.'
      ],
      [
        // The demo bracket's plate top pushed past the boss above it.
        'offset: move-face would change topology at face Some(Id(338)), edge None: swept face reaches nonadjacent face 340 before completing the move',
        'The face would run into another part of the body before it got that far.'
      ],
      [
        'offset: move-face would change topology: conical cap reaches or crosses its support apex',
        'The conical end would collapse at that distance. Try a smaller offset.'
      ],
      [
        // #2189: the kernel's own refusal of a coil pitched too finely.
        'invalid input: helical sweep coils would overlap: the profile spans 2.993766783018019 along the axis, at least the pitch 2.99',
        'The coils would overlap: one turn must climb further than the profile is tall. Increase Pitch or Height, or wind less than one full turn.'
      ],
      [
        // #2188: the adapter's, from the profile's own curves.
        'helical sweep coils would overlap: one turn carries the profile 2.997 along the axis, onto itself',
        'The coils would overlap: one turn must climb further than the profile is tall. Increase Pitch or Height, or wind less than one full turn.'
      ],
      [
        // The adapter's check ran out of the work it is allowed.
        'helical sweep coils could not be checked: the profile was not shown clear of itself one turn on within 2000000 steps',
        'The coils could not be shown to clear one another: the profile is too intricate to check this close. Increase Pitch or Height, simplify the profile, or wind less than one full turn.'
      ],
      [
        'resize blend: radial resize intersects nonincident meridian boundaries 2 and 7',
        'That diameter would make parts of the body overlap.'
      ],
      [
        'resize blend: radial resize reverses a meridian segment',
        'That diameter would collapse a wall or blend. Try a smaller change.'
      ],
      [
        'resize blend: radial resize collapses a torus ring',
        'That diameter would collapse a wall or blend. Try a smaller change.'
      ],
      [
        // A boss grown out of a sphere (2026-11-05 resize report).
        'offset: move-face does not support face Id(18) (sphere): face is adjacent to selected move boundary edge 80',
        "This face meets a curved surface that resizing and moving faces can't follow yet. Change the size on the original shape in History instead."
      ],
      [
        // The same boss once its seam with the sphere is filleted.
        'offset: move-face does not support face Id(50) (nurbs): face is adjacent to selected move boundary edge 350',
        "This face meets a fillet or freeform surface, which resizing and moving faces can't follow yet."
      ],
      [
        // A blind bore cut into the same sphere.
        'offset: move-face does not support face Id(22) (cylinder): partial-cylinder resize currently requires an outward quarter wall with radial planar sides',
        "This hole's wall doesn't end in full circles, which resizing can't follow yet. Change the size on the original shape in History instead."
      ]
    ];
    for (const [raw, sentence] of cases) {
      expect(plainRefusal(raw), raw).toEqual({
        message: sentence,
        detail: raw
      });
    }
  });

  it('reports unsupported STEP types without mistaking their names for invalid geometry', () => {
    for (const entity of ['DEGENERATE_TOROIDAL_SURFACE', 'OFFSET_SURFACE']) {
      const raw = `Error: unsupported STEP entity: ${entity}`;
      expect(
        plainRefusal(`${raw}\nImport stopped before committing the body.`)
      ).toEqual({
        message:
          'This STEP file uses a geometry type the importer does not support yet.',
        detail: `${raw}\nImport stopped before committing the body.`
      });
    }
  });

  it('falls back to a generic sentence for kernel text it has no table entry for', () => {
    expect(plainRefusal('wire 4: edge appears twice')).toEqual({
      message: 'The exact kernel could not build this result.',
      detail: 'wire 4: edge appears twice'
    });
    // The kernel's words join any detail already behind the sentence.
    expect(
      plainRefusal(
        'boolean result has only 0 solids\n2 operand faces, 0 result faces'
      )
    ).toEqual({
      message: "The resulting body wouldn't be valid.",
      detail:
        'boolean result has only 0 solids\n2 operand faces, 0 result faces'
    });
  });

  it('keeps a lost selection and a file parse error verbatim', () => {
    // The card recognises a lost selection by its wording; a parse error
    // names the broken entity, which is what the person fixing the file needs.
    expect(
      plainRefusal('face 3 no longer exists on the rebuilt body; re-pick it.')
    ).toEqual({
      message: 'face 3 no longer exists on the rebuilt body; re-pick it.'
    });
    expect(plainRefusal('parse error: entity #999999 not found')).toEqual({
      message: 'parse error: entity #999999 not found'
    });
  });
});

/**
 * Before the typed seam, every kernel-written sentence with no table entry
 * collapsed into one line whatever the engine's reason was: a domain it does
 * not support, a budget it exceeded and geometry it refused on quality all
 * read identically. The category the rebuild now records tells them apart.
 */
describe('plainRefusal with the kernel category', () => {
  const raw = 'wire 4: edge appears twice';

  it('tells three refusals apart that used to read the same', () => {
    expect(plainRefusal(raw).message).toBe(
      'The exact kernel could not build this result.'
    );
    expect(plainRefusal(raw, 'unsupported').message).toBe(
      'The exact kernel does not support this combination of shapes yet.'
    );
    expect(plainRefusal(raw, 'resource_limit').message).toBe(
      "This operation went past the exact kernel's budget for this kind of work."
    );
    expect(plainRefusal(raw, 'quality_refused').message).toBe(
      "An exact result can't be built here. Try a slightly different size or position."
    );
  });

  it('answers for every category the kernel can report', () => {
    for (const category of [
      'invalid_input',
      'invalid_topology',
      'unsupported',
      'nonconvergence',
      'resource_limit',
      'tolerance_violation',
      'quality_refused',
      'cancelled',
      'internal'
    ]) {
      const { message } = plainRefusal(raw, category);
      expect(message, category).not.toBe(
        'The exact kernel could not build this result.'
      );
      expect(message.endsWith('.'), category).toBe(true);
    }
  });

  it('falls back exactly as before for a category it does not know', () => {
    expect(plainRefusal(raw, 'a_future_kernel_category')).toEqual({
      message: 'The exact kernel could not build this result.',
      detail: raw,
      category: 'a_future_kernel_category'
    });
  });

  /**
   * A symptom the table names is more specific than any category, so the
   * hand-written sentence still wins. The category rides along regardless, so
   * a caller can branch on it whichever sentence was chosen.
   */
  it('keeps the hand-written sentence for a symptom it recognises', () => {
    expect(plainRefusal('radius must be positive', 'invalid_input')).toEqual({
      message: 'The radius must be greater than zero.',
      detail: 'radius must be positive',
      category: 'invalid_input'
    });
  });

  /** An adapter-written sentence is already plain and stays untouched. */
  it('leaves a product sentence alone and still carries the category', () => {
    const sentence =
      'Union refused: "Plate" could not be combined exactly, and an ' +
      'approximate result was declined.';
    expect(
      plainRefusal(
        `${sentence}\nKernel refusal exact_only_unattainable (quality_refused): …`,
        'quality_refused'
      )
    ).toEqual({
      message: sentence,
      detail: 'Kernel refusal exact_only_unattainable (quality_refused): …',
      category: 'quality_refused'
    });
  });

  /**
   * A refused face move the kernel typed is read from its code and cause.
   * The prose here matches no table entry, so the sentence can only have come
   * from the record (Remus #1550, `resizeCylindricalFaceDetailed`).
   */
  it('names a typed face-move refusal from its code and cause', () => {
    const raw = 'an opaque kernel sentence';
    const typed = (reason: string, neighborSurfaceType?: string) => ({
      category: 'unsupported',
      code: 'unsupported_move_face',
      reason,
      ...(neighborSurfaceType ? { neighborSurfaceType } : {})
    });
    const cases: ReadonlyArray<[ReturnType<typeof typed>, string]> = [
      [
        typed('unsupported_neighbor', 'sphere'),
        "This face meets a curved surface that resizing and moving faces can't follow yet. Change the size on the original shape in History instead."
      ],
      [
        typed('unsupported_neighbor', 'nurbs'),
        "This face meets a fillet or freeform surface, which resizing and moving faces can't follow yet."
      ],
      [
        typed('partial_reversed_wall'),
        "This hole's wall doesn't end in full circles, which resizing can't follow yet. Change the size on the original shape in History instead."
      ]
    ];
    for (const [record, sentence] of cases) {
      expect(plainRefusal(raw, record), record.reason).toEqual({
        message: sentence,
        detail: raw,
        category: 'unsupported',
        code: 'unsupported_move_face'
      });
    }
    // A sentence the verbatim rules keep does not shadow the code either.
    expect(
      plainRefusal(
        'Feature "Old face no longer exists": an opaque kernel sentence',
        typed('partial_reversed_wall')
      ).message
    ).toBe(
      "This hole's wall doesn't end in full circles, which resizing can't follow yet. Change the size on the original shape in History instead."
    );
    // A cause with no sentence of its own falls back to the category.
    expect(plainRefusal(raw, typed('unclassified')).message).toBe(
      'The exact kernel does not support this combination of shapes yet.'
    );
  });
});

describe('a Mirror whose source body is not built', () => {
  // The adapter's own record: the body to mirror has no shape at the
  // Mirror's place in the history (suppressed, or its feature failed).
  const record = {
    category: 'invalid_input',
    code: 'mirror_source_unavailable'
  } as const;
  const raw = 'Feature "Mirror 3": Mirror target is unavailable.';

  it('is worded from its code, with the adapter sentence behind Why', () => {
    expect(plainRefusal(raw, record)).toEqual({
      message: MIRROR_SOURCE_UNAVAILABLE,
      detail: raw,
      ...record
    });
    expect(MIRROR_SOURCE_UNAVAILABLE).toBe(
      "The body to mirror isn't built at this point in the history. It may be suppressed, or its feature may have failed."
    );
  });

  it('is worded from its code whatever the feature is named', () => {
    // A user's feature name matched the verbatim rule for a lost selection
    // ("no longer exists") ahead of the code (review of 72942e1).
    const named =
      'Feature "Body no longer exists": Mirror target is unavailable.';
    expect(plainRefusal(named, record)).toEqual({
      message: MIRROR_SOURCE_UNAVAILABLE,
      detail: named,
      ...record
    });
  });

  it('does not read the code from the sentence', () => {
    // The same prose without the record keeps the untyped path.
    expect(plainRefusal(raw).message).not.toBe(MIRROR_SOURCE_UNAVAILABLE);
  });
});

describe('exact-only typed refusals', () => {
  it('explains an approximate reblend refusal before generic raw-text matching', () => {
    const raw = 'exact-only policy: approximate fallback was declined';
    expect(
      plainRefusal(raw, {
        category: 'quality_refused',
        code: 'exact_only_unattainable',
        reason: 'approximate_reblend_not_permitted'
      })
    ).toEqual({
      message:
        'Resizing this face would require an approximate fillet. This edit only allows exact geometry.',
      detail: raw,
      category: 'quality_refused',
      code: 'exact_only_unattainable'
    });
  });
  it('explains exact quality refusal without inventing a fillet cause', () => {
    const raw = 'exact-only policy: exact result unavailable';
    expect(
      plainRefusal(raw, {
        category: 'quality_refused',
        code: 'exact_only_unattainable'
      }).message
    ).toBe(
      "An exact result can't be built here. Try a slightly different size or position."
    );
  });

  describe('a face move that cannot carry the blends beside the face', () => {
    // Captured from Remus on the pin, on the authored part of
    // test/offset-before-blends.test.ts: a blended union's front face pushed
    // past the junction, and the same part's top face raised.
    const partialSupport =
      'resize blend: exact reconstruction refused: remove/rebuild failed (resize blend: exact reconstruction refused: plane/cylinder support contacts are not full closed loops); exact prismatic blend translation failed (resize blend: exact reconstruction refused: blend face 106 reaches non-invariant cylinder support face 133 across edge 216); blend group route failed (offset: move-face would change topology at face Some(Id(16)), edge Some(Id(44)): moved source vertex 32 does not lie on every rebuilt incident edge)';
    const collapsedEdge =
      'resize blend: exact reconstruction refused: remove/rebuild failed (resize blend: exact reconstruction refused: plane/cylinder support contacts are not full closed loops); exact prismatic blend translation failed (resize blend: exact reconstruction refused: blend face 1833 reaches non-invariant cylinder support face 1832 across edge 3398); blend group route failed (offset: move-face would change topology at face Some(Id(15)), edge Some(Id(41)): move collapsed a non-degenerate source edge)';
    const freeformEnd =
      'resize blend: exact reconstruction refused: remove/rebuild failed (resize blend: unsupported configuration: blend end face 12 is a nurbs surface; exact removal of a band ending on curved geometry needs a curved-carrier sharp termination (line-surface piercing plus curved wire re-cut), which is not implemented); exact prismatic blend translation failed (resize blend: exact reconstruction refused: boundary edge 40 reaches non-invariant unmoved face 9)';

    it.each([
      [partialSupport, 'internal'],
      // "non-degenerate" used to read as a collapse at this value.
      [collapsedEdge, 'internal'],
      [freeformEnd, 'unsupported']
    ])('names the blends, not the last route that failed', (text, category) => {
      expect(plainRefusal(text, { category })).toEqual({
        message: BLENDS_NOT_CARRIED,
        detail: text,
        category
      });
    });

    it('leaves the sentence the adapter wrote for a measured limit', () => {
      const adapters =
        'The moving fillet would reach another face before completing this offset. Try a smaller offset.';
      expect(plainRefusal(`${adapters}\n${freeformEnd}`).message).toBe(
        adapters
      );
    });
  });

  describe('a face move that would carry a fillet off the wall it meets', () => {
    // Captured from Remus: a face moved 18 past a radius 2 fillet that rounds
    // it into a 22.5 bore wall, which the fillet leaves at a move of 17.5.
    const captured =
      'resize blend: exact reconstruction refused: blend face 707 (radius 2) has no position tangent to both moved face 708 and cylindrical wall face 725 (radius 22.5) past it: the blend leaves the wall at a move of 17.5, and 18 was asked';
    const sentence =
      'The fillet of radius 2 beside this face would run off the round wall it meets past 17.5. Try a smaller offset. For more travel, edit or remove the fillet in History.';

    it('names the travel limit and the fillet, not a blend it cannot carry', () => {
      expect(plainRefusal(captured, { category: 'internal' })).toEqual({
        message: sentence,
        detail: captured,
        category: 'internal'
      });
      expect(plainRefusal(captured).message).not.toBe(BLENDS_NOT_CARRIED);
    });

    it('shows none of the kernel ids', () => {
      const { message } = plainRefusal(captured);
      expect(message).not.toMatch(/\b(?:face|blend face) \d+|707|708|725/);
    });

    it('reads the limit signed like the move', () => {
      expect(blendWallTravelLimit(captured)).toEqual({
        limit: 17.5,
        radius: '2',
        wall: 'round wall'
      });
      // Pushed inward: an unsigned travel is given the asked move's sign.
      const inward = captured.replace('and 18 was asked', 'and -18 was asked');
      expect(blendWallTravelLimit(inward)?.limit).toBe(-17.5);
      expect(plainRefusal(inward).message).toContain('past -17.5.');
      // A signed travel stays signed.
      expect(
        blendWallTravelLimit(
          inward.replace('a move of 17.5', 'a move of -17.5')
        )?.limit
      ).toBe(-17.5);
      // Binary noise does not move the limit.
      expect(
        blendWallTravelLimit(
          captured.replace('a move of 17.5', 'a move of 17.500000000000004')
        )?.limit
      ).toBe(17.5);
    });

    it('names a wall that is not round plainly', () => {
      const planar = captured.replace('cylindrical wall', 'planar wall');
      expect(plainRefusal(planar).message).toContain(
        'would run off the wall it meets past 17.5.'
      );
    });

    it('wins over the unsupported reading inside the combined report', () => {
      const combined = `resize blend: exact reconstruction refused: remove/rebuild failed (${captured}); exact prismatic blend translation failed (resize blend: exact reconstruction refused: boundary edge 40 reaches non-invariant unmoved face 9)`;
      expect(plainRefusal(combined).message).toBe(sentence);
      expect(blendWallTravelLimit(combined)?.limit).toBe(17.5);
    });

    it('leaves a blend the kernel cannot carry unsupported', () => {
      expect(
        blendWallTravelLimit(
          'resize blend: exact reconstruction refused: remove/rebuild failed (resize blend: unsupported configuration: blend end face 12 is a nurbs surface)'
        )
      ).toBeNull();
    });
  });

  describe('a face move that would collapse a neighbouring face', () => {
    // Captured from Remus on the pin: the Front face of a 27 × 24 × 16 block
    // whose right-hand vertical edges are rounded r8.8 (see
    // test/parity/offset-face-fillet-limit.spec.ts), pushed in 9.
    const captured =
      'resize blend: exact reconstruction refused: remove/rebuild failed (resize blend: exact reconstruction refused: blend region has unsupported support surfaces ["torus", "torus", "plane", "cylinder", "cylinder", "plane", "plane", "plane"]; expected all planes or one supported analytic pair); exact prismatic blend translation failed (offset: move-face would change topology at face None, edge Some(Id(8)): line edge 8 with one moving end would reverse: a move of -9 against a fixed-to-moving extent of 6.400000000000002)';

    it('names the limit instead of an internal failure', () => {
      // Signed like the move (-9), as the adapter's typed refusal says it.
      expect(plainRefusal(captured, { category: 'internal' })).toEqual({
        message:
          'A neighbouring face would shrink to nothing past -6.4. Try a smaller offset.',
        detail: captured,
        category: 'internal'
      });
    });

    it('reads the collapse wording the same way', () => {
      expect(
        plainRefusal(
          captured.replace(
            'would reverse: a move of -9',
            'would collapse: a move of -6.4'
          )
        ).message
      ).toBe(
        'A neighbouring face would shrink to nothing past -6.4. Try a smaller offset.'
      );
      expect(
        plainRefusal(
          captured.replace(
            'would reverse: a move of -9',
            'would collapse: a move of 9'
          )
        ).message
      ).toBe(
        'A neighbouring face would shrink to nothing past 6.4. Try a smaller offset.'
      );
    });

    it('reads the kernel\'s general "operation" wording too', () => {
      // Remus #2348 leads this refusal with "operation" instead of
      // "move-face".
      const reworded = captured.replace(
        'move-face would change topology',
        'operation would change topology'
      );
      expect(reworded).not.toBe(captured);
      expect(plainRefusal(reworded).message).toBe(
        'A neighbouring face would shrink to nothing past -6.4. Try a smaller offset.'
      );
    });

    it('keeps the adapter sentence and the kernel words behind Why', () => {
      const adapter = `A neighbouring face would shrink to nothing past -6.4. Try a smaller offset.\n${captured}`;
      expect(plainRefusal(adapter, { category: 'invalid_topology' })).toEqual({
        message:
          'A neighbouring face would shrink to nothing past -6.4. Try a smaller offset.',
        detail: captured,
        category: 'invalid_topology'
      });
    });
  });
});

/**
 * QA 2026-11-14 finding #18: refusals on zcad.app led with the kernel's own
 * words — "Remus draft refused: …", `corner 139`, `face Some(Id(409))`,
 * `exact_only_unattainable (quality_refused)`, `radius-too-large: resize
 * blend`. The raw strings below are the pinned kernel's wording (read from
 * the Remus binary) with the ids the QA run reported.
 */
describe('kernel refusals named in the 2026-11-14 production QA', () => {
  const KERNEL_NOTATION =
    /Remus|Some\(|Id\(|\b[a-z]+_[a-z_]+\b|\b(?:face|edge|vertex|wire|corner) \d|-too-|not implemented/;

  const cases: Array<[string, string]> = [
    [
      'Remus draft refused: the draft moves a corner of curved face 139; re-trimming a curved neighbour against the taper is not implemented',
      "A face next to this one is curved, and re-trimming a curved face to fit isn't supported yet. Try faces that only meet flat faces."
    ],
    [
      'the chamfer has to rebuild the boundary of face 12, which carries a curved edge; re-trimming a curved boundary against the bevel is not implemented',
      "A face next to this one is curved, and re-trimming a curved face to fit isn't supported yet. Try faces that only meet flat faces."
    ],
    [
      'the cutting plane crosses curved edge 36; trimming a curve to the plane is not implemented here, and a chord across it would not be the same edge',
      "The cutting plane crosses a curved edge, which splitting can't trim yet. Move the plane so it misses fillets and curved edges."
    ],
    [
      "the cutting plane crosses inner wire 0 of face 32; that hole would stop being a hole and become a notch in the face's own boundary, which is not implemented",
      "The cutting plane runs through a hole in a face, which splitting can't handle yet. Move the plane clear of holes and openings."
    ],
    [
      'the cutting plane crosses face 18, whose surface is not planar; the section across it is not a straight edge and is not implemented',
      SPLIT_CURVED_SECTION
    ],
    [
      'the cutting plane contains edge 36 of the solid; splitting along an existing edge has no unambiguous answer',
      'The cutting plane lies exactly along an existing edge. Move the plane slightly off the edge.'
    ],
    [
      // Untyped, the touch names neither an edge nor a face: the kernel
      // words both alike (see the typed Split cases below).
      "the cutting plane does not cross the solid's interior; it only touches the body and contains edge 3 of the solid, so there is nothing to split",
      SPLIT_PLANE_TOUCHES
    ],
    [
      // Untyped, not claimed as a miss: the kernel says this of a plane
      // tangent to a sphere too.
      'invalid input: cutting plane does not split the solid (entirely on one side)',
      'Split could not cut the body along this plane. Check that the plane passes through the body.'
    ],
    [
      'Remus solid offset refused: assembly failed: wire loop walk: no unvisited edge from vertex 2685 (40 visited, 3 in loop)',
      'Solid offset could not rebuild this body exactly. The kernel did not name an unsupported face or a size limit.'
    ],
    [
      'Remus shell refused: shell interference: offset faces 4 and 9 cross',
      'The shell could not be built with this wall thickness. Try a thinner wall or different open faces.'
    ],
    [
      // Issues #1630, #2239, #2240: three shells end in this sentence, and
      // a thinner wall helps one of them. Without a typed cause the line
      // claims neither.
      "Remus shell refused: shell: unsupported configuration: a free loop of the shelled body lies in none of the opened faces' planes, so there is no face that closes it",
      'Shell cannot close this opening yet: the wall it exposes has no flat rim. Try opening different faces, or a different wall thickness.'
    ],
    [
      'resize blend: exact reconstruction refused: blend-aware planar move requires a prismatic sharp support neighborhood',
      'This face meets a fillet, and a face next to a fillet can only move when the faces around it are flat with sharp edges. Change the size on the original shape in History instead.'
    ],
    [
      'radius-too-large: resize blend: blend radius 25 exceeds the 12 available between its supports',
      'That radius is too large for the faces this blend joins. Try a smaller radius.'
    ],
    [
      // Capitalised, so it used to pass as a product sentence.
      'Offset refused at face Some(Id(409)), edge None',
      'The exact kernel could not build this result.'
    ],
    [
      'Hole refused: exact_only_unattainable (quality_refused)',
      'The exact kernel could not build this result.'
    ],
    [
      'Remus pattern journal rejected: instance 3 names no source face',
      'The exact kernel could not build this result.'
    ]
  ];

  it.each(cases)('puts %j into plain words', (raw, sentence) => {
    const plain = plainRefusal(raw);
    expect(plain).toEqual({ message: sentence, detail: raw });
    expect(plain.message).not.toMatch(KERNEL_NOTATION);
  });

  // M11 slice 1a: a Split whose plane meets no edge across the body. Slice
  // 0's coupon found the miss shown as the generic sentence, and a plane on
  // a face (every Split begun from a face pick, at offset 0) told to move off
  // an edge. The kernel text is the pinned Remus split's.
  describe('a refused Split by plane, by its typed cause', () => {
    const TOUCH =
      "split: unsupported configuration: the cutting plane does not cross the solid's interior; it only touches the body and contains edge 3 of the solid, so there is nothing to split";
    const MISS =
      'invalid input: cutting plane does not split the solid (entirely on one side)';
    const split = (category: string, reason?: string) => ({
      category,
      code: 'split_refused',
      ...(reason ? { reason } : {})
    });

    it.each([
      [MISS, split('invalid_input', 'plane_misses_body'), SPLIT_PLANE_MISSES],
      [TOUCH, split('unsupported', 'plane_on_face'), SPLIT_PLANE_ON_FACE],
      [TOUCH, split('unsupported', 'plane_on_edge'), SPLIT_PLANE_ON_EDGE]
    ])('%j as %o', (raw, typed, sentence) => {
      const plain = plainRefusal(raw, typed);
      expect(plain).toEqual({
        message: sentence,
        detail: raw,
        category: typed.category,
        code: 'split_refused'
      });
      expect(plain.message).not.toMatch(KERNEL_NOTATION);
    });

    it('says a face touch is not an edge, and an edge touch is not a face', () => {
      expect(SPLIT_PLANE_ON_FACE).not.toMatch(/edge/i);
      expect(SPLIT_PLANE_ON_EDGE).not.toMatch(/\bface\b/i);
    });

    it('claims a miss only when the cause proves one, and never reads as the generic sentence', () => {
      // The adapter records no cause for a plane tangent to a sphere, which
      // the kernel refuses with this same text (review of #2074, finding 1).
      for (const plain of [
        plainRefusal(MISS),
        plainRefusal(MISS, 'invalid_input'),
        plainRefusal(MISS, split('invalid_input'))
      ]) {
        expect(plain.message).toBe(
          'Split could not cut the body along this plane. Check that the plane passes through the body.'
        );
        expect(plain.message).not.toBe(SPLIT_PLANE_MISSES);
        expect(plain.message).not.toBe(GENERIC_REFUSAL);
      }
    });

    it('falls back to the prose table for a cause it has no sentence for', () => {
      expect(
        plainRefusal(TOUCH, split('unsupported', 'some_future_cause')).message
      ).toBe(SPLIT_PLANE_TOUCHES);
      expect(
        plainRefusal(
          'split: unsupported configuration: the cutting plane crosses curved edge 36; trimming a curve to the plane is not implemented here',
          split('unsupported')
        ).message
      ).toBe(
        "The cutting plane crosses a curved edge, which splitting can't trim yet. Move the plane so it misses fillets and curved edges."
      );
    });

    it('keeps the edge sentence for a plane through the body along an edge', () => {
      expect(
        plainRefusal(
          'split: unsupported configuration: the cutting plane contains edge 36 of the solid; splitting along an existing edge has no unambiguous answer',
          split('unsupported')
        ).message
      ).toBe(SPLIT_PLANE_ON_EDGE);
    });
  });

  it('lets the kernel category speak for a capitalised kernel line', () => {
    expect(
      plainRefusal(
        'Hole refused: exact_only_unattainable (quality_refused)',
        'quality_refused'
      ).message
    ).toBe(
      "An exact result can't be built here. Try a slightly different size or position."
    );
  });

  it('still names the wrapped operation ahead of the category', () => {
    expect(
      plainRefusal(
        'Remus draft refused: draft angle leaves face 4 without a boundary',
        'unsupported'
      ).message
    ).toBe(
      'The draft could not be built on these faces. Try a smaller angle or fewer faces.'
    );
  });

  it("keeps the STEP importer's own diagnosis of each dropped solid", () => {
    for (const sentence of [
      'Body "Part" imported, but 1 of its 2 STEP solids is not a closed solid and was dropped: solid 1 (5 faces): it is non-manifold — 1 edge is shared by more than two faces.',
      'STEP file contains no closed solids: solid 1 (5 faces): it is non-manifold — 1 edge is shared by more than two faces.',
      // Body names are not escaped, so one may carry its own quotes.
      'Body "Part "A"" imported, but 1 of its 2 STEP solids is not a closed solid and was dropped: solid 1 (5 faces): it is non-manifold — 1 edge is shared by more than two faces.'
    ]) {
      expect(plainRefusal(sentence)).toEqual({ message: sentence });
    }
  });

  it("keeps a face set offset's later-step refusal, which names its face by place", () => {
    const sentence =
      "Offsetting face 2 after the others would change the body's topology. Offset fewer faces, or a smaller distance.";
    expect(plainRefusal(sentence)).toEqual({ message: sentence });
    expect(plainRefusal(sentence, 'topology').message).toBe(sentence);
    // #2377: with the face's direction, as the Inspector lists the set.
    const named =
      "Offsetting face 1 (Back face) after the others would change the body's topology. Offset fewer faces, or a smaller distance.";
    expect(plainRefusal(named)).toEqual({ message: named });
    expect(plainRefusal(named, 'topology').message).toBe(named);
    // A step on one plane the kernel did not pin on one face names them all.
    for (const faces of ['faces 1 and 2 (Back faces)', 'faces 1, 3 and 4']) {
      const group = `Offsetting ${faces} after the others would change the body's topology. Offset fewer faces, or a smaller distance.`;
      expect(plainRefusal(group)).toEqual({ message: group });
    }
    // The kernel's own entity numbers still read as kernel text.
    expect(plainRefusal('offsetting face 2 hit edge 7').message).not.toBe(
      'offsetting face 2 hit edge 7'
    );
  });

  it('leaves product sentences with user names and face labels alone', () => {
    for (const sentence of [
      'Subtract refused: "left_bracket" and "Box 2" could not be cut exactly, and an approximate result was declined.',
      'Pick a flat face; Face 18 is curved.',
      // The STEP importer numbers a file's solids for the user to find.
      'STEP file contains no closed solids: solid 1 (5 faces): it is an open shell — 4 of its 12 edges are used by a single face, so it encloses no volume.',
      'Subtract refused: subtracting "Left block" and "Right block" would leave nothing, because the tool covers the whole body. Make the tool smaller or move it so part of the body remains.'
    ]) {
      expect(plainRefusal(sentence)).toEqual({ message: sentence });
    }
  });
});

describe('exact sweep path refusals (M04)', () => {
  it('names neither corner mode as the fix when the path turns back on itself', () => {
    const { message } = plainRefusal(
      'exact sweep path turns back on itself at joint 1'
    );
    expect(message).toContain('neither a mitre nor a round corner');
  });
});

describe('withFaceSweepReading', () => {
  // The kernel's words for a captured refusal on a threaded part, where the
  // moved face cleared the thread that "blocked" it by about 22 mm.
  const kernel =
    'offset: move-face would change topology at face Some(Id(11608)), edge None: swept face reaches nonadjacent face 11744 before completing the move';
  const refusal = { ...plainRefusal(kernel), limit: 4 };

  it('reads a swept-face refusal as the collision sentence', () => {
    expect(plainRefusal(kernel).message).toBe(FACE_SWEEP_BLOCKED);
  });

  it('says the kernel could not prove a path the mesh shows clear, without a limit', () => {
    const reworded = withFaceSweepReading(refusal, () => ({ kind: 'clear' }));
    expect(reworded.message).toBe(FACE_SWEEP_UNPROVEN);
    expect(reworded.message).toBe(
      "The geometry kernel couldn't prove this move is clear of nearby curved faces (such as a thread). Try a smaller step, or make the change before adding the thread."
    );
    // The kernel's own words stay behind it, exactly as recorded.
    expect(reworded.detail).toBe(refusal.detail);
    expect(reworded).not.toHaveProperty('limit');
  });

  it('keeps the collision sentence where the mesh shows an obstruction', () => {
    const estimate =
      'The display mesh suggests another part of the body about 6 mm in front of this face.';
    expect(
      withFaceSweepReading(refusal, () => ({ kind: 'blocked', estimate }))
    ).toEqual({ ...refusal, detail: `${estimate}\n${refusal.detail}` });
    expect(withFaceSweepReading(refusal, () => ({ kind: 'blocked' }))).toBe(
      refusal
    );
  });

  it('keeps the collision sentence when the mesh cannot say', () => {
    expect(withFaceSweepReading(refusal, () => undefined)).toBe(refusal);
    expect(withFaceSweepReading(refusal)).toBe(refusal);
  });

  it('reads the mesh only for the swept-face collision', () => {
    const read = vi.fn(() => ({ kind: 'clear' as const }));
    const other = { message: 'Unsupported adjacent surface.' };
    expect(withFaceSweepReading(other, read)).toBe(other);
    expect(read).not.toHaveBeenCalled();
  });
});

// An edit opened on a chamfer (or a fillet, a hole, …) whose body is not
// built: the bar says so from the code, and how to recover, instead of
// asking for picks on a body the viewport does not have.
describe('an edit whose target body is not built', () => {
  it('words the edit from the typed code, with the way back', () => {
    const sentence = editTargetMissingSentence(
      { code: 'target_body_unavailable' },
      'chamfer'
    );
    expect(sentence).toBe(
      "This chamfer's body isn't built at this point in the history, so there is nothing to pick. Its feature may be suppressed or may have failed: fix or restore that feature in History, or delete this chamfer."
    );
    // The bar reads it through `plainRefusal`, which keeps it as written.
    expect(plainRefusal(sentence!).message).toBe(sentence);
  });

  it("words a Mirror's own missing-source code the same way", () => {
    expect(
      editTargetMissingSentence({ code: 'mirror_source_unavailable' }, 'mirror')
    ).toBe(
      "This mirror's body isn't built at this point in the history, so there is nothing to pick. Its feature may be suppressed or may have failed: fix or restore that feature in History, or delete this mirror."
    );
  });

  it('says nothing for another code, or none', () => {
    expect(
      editTargetMissingSentence({ code: 'blend_failed' }, 'fillet')
    ).toBeNull();
    expect(editTargetMissingSentence({}, 'fillet')).toBeNull();
  });
});

// A boolean whose operand is not built keeps its re-pick (its list takes
// another body), but names the body and how to restore it, from the code.
describe('an edit whose boolean operand is not built', () => {
  const code = { code: 'target_body_unavailable' };

  it('names one operand, and whether the list is picked again', () => {
    expect(editOperandMissingNotice(code, 'Subtract 1', ['Peg'], true)).toBe(
      "Subtract 1: Peg isn't built at this point in the history · restore its feature in History, or pick its bodies again, in order."
    );
    expect(editOperandMissingNotice(code, 'Subtract 1', ['Peg'], false)).toBe(
      "Subtract 1: Peg isn't built at this point in the history · restore its feature in History, or pick another body in its place."
    );
  });

  it('names several, and stands in for one with no name', () => {
    expect(
      editOperandMissingNotice(code, 'Union 2', ['Block', null, 'Rod'], false)
    ).toBe(
      "Union 2: Block, A body and Rod aren't built at this point in the history · restore their features in History, or pick other bodies in their place."
    );
  });

  it('says nothing for another code, or with no operand to name', () => {
    expect(
      editOperandMissingNotice(
        { code: 'mirror_source_unavailable' },
        'Union 2',
        ['Peg'],
        true
      )
    ).toBeNull();
    expect(editOperandMissingNotice({}, 'Union 2', ['Peg'], true)).toBeNull();
    expect(editOperandMissingNotice(code, 'Union 2', [], true)).toBeNull();
  });
});

// K10: every feature that works on a body it does not make refused a missing
// body with a bare "… target is unavailable." Only Mirror's was typed
// (#2278); the rest now carry `target_body_unavailable`.
describe('a missing target body', () => {
  const record = {
    category: 'invalid_input',
    code: 'target_body_unavailable'
  } as const;

  it.each([
    'Transform target is unavailable.',
    'Shell target is unavailable.',
    'Draft target is unavailable.',
    'Edge modifier target is unavailable.',
    'Boolean target Bracket is unavailable.',
    'Thicken source body is unavailable.'
  ])('words %j from its code', (adapter) => {
    const raw = `Feature "Body no longer exists": ${adapter}`;
    expect(plainRefusal(raw, record)).toEqual({
      message: TARGET_BODY_UNAVAILABLE,
      detail: raw,
      ...record
    });
  });

  it('says what may have happened, and not which', () => {
    expect(TARGET_BODY_UNAVAILABLE).toBe(
      "A body this feature uses isn't built at this point in the history. It may be suppressed, or its feature may have failed."
    );
  });
});

// K10: the touch sentence covered a tangent point too. Split by x = 13 on an
// R10 r3 torus about z meets it at one point on the outer rim, and the
// kernel reports the seam edge there; the sentence said the plane "runs
// along an existing edge or face".
describe('a Split plane that only touches the body', () => {
  it('names an edge, a face and a single point, and no direction', () => {
    expect(SPLIT_PLANE_TOUCHES).toBe(
      'The cutting plane only touches the body, along an edge or a face or at a single point, so there is nothing to cut. Move the plane so it passes through the body.'
    );
    expect(SPLIT_PLANE_TOUCHES).not.toMatch(/runs along/);
  });
});

// Since Remus 2026.1.173 Split cuts spheres and tori; the kernel names a
// face "not planar" only where it could not build that one section. The
// sentence told users to cut only flat faces.
describe('a Split section the kernel could not build across a curved face', () => {
  const raw =
    'the cutting plane crosses face 18, whose surface is not planar; the section across it is not a straight edge and is not implemented';

  it('does not say curved faces cannot be cut', () => {
    const { message } = plainRefusal(raw);
    expect(message).toBe(
      "Split couldn't build the cut across a curved face at this plane. Move the plane a little, or split the body somewhere else."
    );
    expect(message).not.toMatch(/only flat faces|can't cut yet/);
  });
});

// The command bar puts the document's unit after a blend refusal's sizes;
// History and Resume read refusals through the same helper.
describe('a refused Shell, by the cause the adapter proved', () => {
  // Issues #1630, #2239 and #2240: one kernel sentence, three causes, and a
  // thinner wall helps exactly one of them.
  const kernelWords =
    "Remus shell refused: shell: unsupported configuration: a free loop of the shelled body lies in none of the opened faces' planes, so there is no face that closes it";
  const typed = (reason?: string, limit?: number) => ({
    family: 'modeling' as const,
    category: 'unsupported',
    code: 'shell_refused',
    ...(reason ? { reason } : {}),
    ...(limit !== undefined ? { limit } : {})
  });

  it('says a thinner wall will not help only where none does', () => {
    const adjacent = plainRefusal(kernelWords, typed('adjacent_openings'));
    expect(adjacent.message).toBe(SHELL_ADJACENT_OPENINGS);
    expect(adjacent.message).not.toContain('thinner');
    expect(adjacent.detail).toBe(kernelWords);
    const fillet = plainRefusal(kernelWords, typed('rounded_face_at_opening'));
    expect(fillet.message).toBe(SHELL_FILLET_AT_OPENING);
    expect(fillet.message).toContain('A thinner wall will not help');
    expect(fillet.detail).toBe(kernelWords);
  });

  it('names the wall as thick as the fillet where the adapter built it', () => {
    const typedBuild = { ...typed('rounded_face_at_opening'), builds: 2 };
    const sentence =
      'This wall is thinner than a fillet or other rounded face that runs smoothly into the open face, which Shell cannot build yet. A wall of 2 builds with the same openings.';
    expect(plainRefusal(kernelWords, typedBuild).message).toBe(sentence);
    expect(
      plainRefusalSentence(
        `Feature "Shell 1": ${kernelWords}`,
        typedBuild,
        'mm',
        'Shell 1'
      )
    ).toBe(sentence.replace('of 2 builds', 'of 2 mm builds'));
    // In another unit it never rounds under the fillet: 2.5 mm is
    // 0.0984251… in, and 0.098 in would be refused again.
    const inInches = plainRefusalSentence(
      `Feature "Shell 1": ${kernelWords}`,
      { ...typed('rounded_face_at_opening'), builds: 2.5 },
      { units: 'mm', displayUnits: 'inch' },
      'Shell 1'
    );
    const shown = Number(/A wall of ([\d.]+) in builds/.exec(inInches)?.[1]);
    expect(shown * 25.4).toBeGreaterThanOrEqual(2.5);
    expect(shown * 25.4).toBeLessThan(2.51);
    for (const builds of [0, -1, Number.NaN]) {
      expect(plainRefusal(kernelWords, { ...typedBuild, builds }).message).toBe(
        SHELL_FILLET_AT_OPENING
      );
    }
  });

  it('names the wall to stay under where a thinner wall builds', () => {
    const plain = plainRefusal(
      kernelWords,
      typed('wall_closes_round_section', 14)
    );
    expect(plain.message).toBe(
      'This wall fills a round section of the body, so no opening is left through it. Use a wall thinner than 14.'
    );
    expect(plain.message).not.toContain('will not help');
    expect(plain.detail).toBe(kernelWords);
    // A radius the kernel read a rounding step off is still said plainly.
    expect(
      plainRefusal(
        kernelWords,
        typed('wall_closes_round_section', 13.999999999999998)
      ).message
    ).toContain('thinner than 14.');
    expect(
      plainRefusal(kernelWords, typed('wall_closes_round_section', 0.375))
        .message
    ).toContain('thinner than 0.375.');
  });

  it('says only that a thinner wall builds where that is all the adapter proved', () => {
    // Review of #2457: the trial wall built a blind pocket that never came
    // near the round section, so the section is not named as the cause.
    const plain = plainRefusal(kernelWords, {
      ...typed('thinner_wall_builds'),
      builds: 13.986
    });
    expect(plain.message).toBe(
      'Shell cannot build this wall thickness yet. A wall of 13.986 builds with the same openings.'
    );
    expect(plain.message).not.toContain('round section');
    expect(plain.message).not.toContain('will not help');
    expect(plain.detail).toBe(kernelWords);
    // A rounding step in the trial wall is not printed.
    expect(
      plainRefusal(kernelWords, {
        ...typed('thinner_wall_builds'),
        builds: 13.986000000000002
      }).message
    ).toContain('A wall of 13.986 builds');
    // Without the wall that built there is nothing proved to say.
    for (const builds of [undefined, Number.NaN, 0, -3]) {
      expect(
        plainRefusal(kernelWords, {
          ...typed('thinner_wall_builds'),
          ...(builds !== undefined ? { builds } : {})
        }).message
      ).toBe(SHELL_NO_FLAT_RIM);
    }
    // The card's sentence carries the document's unit, once.
    const once = plainRefusalSentence(
      `Feature "Shell 1": ${kernelWords}`,
      { ...typed('thinner_wall_builds'), builds: 13.986 },
      'mm',
      'Shell 1'
    );
    expect(once).toBe(
      'Shell cannot build this wall thickness yet. A wall of 13.986 mm builds with the same openings.'
    );
    expect(plainRefusalSentence(once, undefined, 'mm')).toBe(once);
  });

  it('names no number it was not given', () => {
    for (const limit of [undefined, Number.NaN, 0, -3]) {
      expect(
        plainRefusal(kernelWords, typed('wall_closes_round_section', limit))
          .message
      ).toBe(
        'This wall fills a round section of the body, so no opening is left through it. Use a thinner wall.'
      );
    }
  });

  it('claims nothing about a thinner wall where no cause was proved', () => {
    for (const classification of [undefined, typed(), typed('unheard_of')]) {
      const plain = plainRefusal(kernelWords, classification);
      expect(plain.message).toBe(SHELL_NO_FLAT_RIM);
      expect(plain.message).not.toContain('will not help');
    }
  });

  it('keeps the thickness advice for a shell refused in other words', () => {
    expect(
      plainRefusal(
        'Remus shell refused: shell interference: offset faces 4 and 9 cross',
        typed()
      ).message
    ).toBe(
      'The shell could not be built with this wall thickness. Try a thinner wall or different open faces.'
    );
  });

  it("keeps the adapter's own sentence for a wall its standing walls cannot fit", () => {
    // #2153: refused before the kernel is asked, in the adapter's words.
    const sentence =
      'Shell thickness is oversized for the target solid: the walls it leaves standing would meet. Use a thinner wall.';
    expect(plainRefusal(sentence)).toEqual({ message: sentence });
  });

  it.each([
    ['mm', 'mm'],
    ['in', 'in']
  ])('writes %s after the wall limit, once', (unit) => {
    const once = plainRefusalSentence(
      `Feature "Shell 1": ${kernelWords}`,
      typed('wall_closes_round_section', 14),
      unit,
      'Shell 1'
    );
    expect(once).toBe(
      `This wall fills a round section of the body, so no opening is left through it. Use a wall thinner than 14 ${unit}.`
    );
    expect(plainRefusalSentence(once, undefined, unit)).toBe(once);
    // The sentences without a number are left as they are.
    expect(
      plainRefusalSentence(
        `Feature "Shell 1": ${kernelWords}`,
        typed('adjacent_openings'),
        unit,
        'Shell 1'
      )
    ).toBe(SHELL_ADJACENT_OPENINGS);
  });
});

describe('plainRefusalSentence', () => {
  const raw =
    'Feature "Chamfer 1": Chamfer could not be created on 1 selected edge with distance 0.5. Try a smaller distance: distance 0.095 builds here.';

  it.each([
    ['mm', 'mm'],
    ['in', 'in']
  ])('puts %s after each size', (unit) => {
    expect(plainRefusalSentence(raw, undefined, unit, 'Chamfer 1')).toBe(
      `Chamfer could not be created on 1 selected edge with distance 0.5 ${unit}. Try a smaller distance: distance 0.095 ${unit} builds here.`
    );
  });

  // Review of #2405: a quoted feature name took the unit, and a formatted
  // sentence took a second one.
  it('puts the unit after the refused size, not in a quoted feature name', () => {
    expect(
      plainRefusalSentence(
        raw.replace('Chamfer 1', 'Chamfer with distance 2 "Nominal"'),
        undefined,
        'in',
        'Chamfer with distance 2 "Nominal"'
      )
    ).toBe(
      'Chamfer could not be created on 1 selected edge with distance 0.5 in. Try a smaller distance: distance 0.095 in builds here.'
    );
  });

  it.each(['mm', 'in'])('never writes %s twice', (unit) => {
    const once = plainRefusalSentence(raw, undefined, unit, 'Chamfer 1');
    expect(plainRefusalSentence(once, undefined, unit)).toBe(once);
  });

  it('keeps a name with digits and units out of it, in mm', () => {
    expect(
      plainRefusalSentence(
        raw.replace('Chamfer 1', 'Edge 4 mm with distance 3 mm'),
        undefined,
        'mm',
        'Edge 4 mm with distance 3 mm'
      )
    ).toBe(
      'Chamfer could not be created on 1 selected edge with distance 0.5 mm. Try a smaller distance: distance 0.095 mm builds here.'
    );
  });

  it('leaves sizes bare without a unit, and words a typed code as plainRefusal does', () => {
    expect(plainRefusalSentence(raw, undefined, null, 'Chamfer 1')).toBe(
      'Chamfer could not be created on 1 selected edge with distance 0.5. Try a smaller distance: distance 0.095 builds here.'
    );
    expect(
      plainRefusalSentence(
        'Shell target is unavailable.',
        { category: 'invalid_input', code: 'target_body_unavailable' },
        'mm'
      )
    ).toBe(TARGET_BODY_UNAVAILABLE);
  });
});

// Re-check of #2405: a name holding `": ` read like the refusal, and its
// size took the unit. Units only after the lead is removed as the name.
describe('plainRefusalSentence with a name that reads like the refusal', () => {
  const name =
    'Rough": Chamfer could not be created on 1 selected edge with distance 2.';
  const raw = `Feature "${name}": Chamfer could not be created on 1 selected edge with distance 1.5. Try a smaller distance: distance 0.985 builds here.`;

  it('writes the unit after the refused size, given the name', () => {
    expect(plainRefusalSentence(raw, undefined, 'in', name)).toBe(
      'Chamfer could not be created on 1 selected edge with distance 1.5 in. Try a smaller distance: distance 0.985 in builds here.'
    );
  });

  it('writes no unit without it', () => {
    expect(plainRefusalSentence(raw, undefined, 'in')).not.toMatch(/\d in\b/);
  });
});

/**
 * Issues #2383–#2386: a body with a sealed internal cavity. The kernel text
 * is the pinned Remus's; the typed records are the ones the adapter writes
 * (`test/sealed-cavity-operations.test.ts` reads them off the real kernel).
 * Since Remus 1c7415d Split carries a cavity and Draft refuses only a taper
 * it cannot prove clear of one.
 */
describe('a refusal for a sealed internal cavity', () => {
  const KERNEL_NOTATION =
    /Remus|Some\(|Id\(|\b[a-z]+_[a-z_]+\b|\b(?:face|edge|vertex|wire|corner|shell) \d|cavity shell|outer shell/;
  const DRAFT =
    'Remus draft refused: draft: unsupported configuration: the solid has a cavity shell that the tapered face 200 is not proven to clear; a draft that would cut into or expose a cavity is not implemented';
  const SHELL =
    'Remus shell refused: shell: unsupported configuration: solid has 1 cavity shell(s); this engine rebuilds only the outer shell';
  const BOOLEAN =
    'Subtract refused: "Housing" and "Hole" could not be cut exactly because a body has a sealed internal cavity: the same subtract builds once the cavity is ignored. The exact modeling engine cannot carry this sealed cavity through the operation yet.\nKernel refusal exact_only_unattainable (quality_refused): exact-only policy: the exact boolean pipeline could not produce this result and the approximate fallback was declined';
  const modeling = (code: string) => ({
    category: 'unsupported',
    code,
    reason: 'sealed_cavity'
  });

  it.each([
    [DRAFT, modeling('draft_refused'), DRAFT_SEALED_CAVITY],
    [SHELL, modeling('shell_refused'), SEALED_CAVITY_UNSUPPORTED]
  ])('names the cavity for %j', (raw, typed, sentence) => {
    const plain = plainRefusal(raw, typed);
    expect(plain).toEqual({
      message: sentence,
      detail: raw,
      category: 'unsupported',
      code: typed.code
    });
    expect(plain.message).toMatch(/sealed internal cavity/);
    expect(plain.message).not.toMatch(KERNEL_NOTATION);
  });

  it('reads the same sentences from the kernel text alone, on an untyped path', () => {
    // A preview refuses without a record; the operation fallback would
    // answer a Draft with "Try a smaller angle or fewer faces" (#2386)
    // without naming the cavity the taper reaches.
    expect(plainRefusal(DRAFT).message).toBe(DRAFT_SEALED_CAVITY);
    expect(plainRefusal(DRAFT, 'unsupported').message).toBe(
      DRAFT_SEALED_CAVITY
    );
    expect(plainRefusal(SHELL, 'unsupported').message).toBe(
      SEALED_CAVITY_UNSUPPORTED
    );
  });

  it('gives a typed Split refusal for a cavity the general cavity sentence', () => {
    // The pinned kernel splits through or beside a cavity, so no Split
    // sentence is kept for one; a record that still says so reads plainly.
    expect(
      plainRefusal(
        'split: unsupported configuration: solid has 1 cavity shell(s); split only operates on the outer shell',
        modeling('split_refused')
      ).message
    ).toBe(SEALED_CAVITY_UNSUPPORTED);
  });

  it('offers the move that helps, and no other', () => {
    // The taper is what reaches the void, so a smaller angle is the move;
    // fewer faces is not. A boolean blocked by its cavity has none.
    expect(DRAFT_SEALED_CAVITY).toMatch(/smaller angle/);
    expect(DRAFT_SEALED_CAVITY).not.toMatch(/fewer faces/i);
    expect(BOOLEAN_SEALED_CAVITY).not.toMatch(/reposition/i);
  });

  it('names the cavity for a boolean the adapter proved it blocks', () => {
    const typed = {
      category: 'quality_refused',
      code: 'exact_only_unattainable',
      reason: 'sealed_cavity'
    };
    const plain = plainRefusal(BOOLEAN, typed);
    expect(plain.message).toBe(BOOLEAN_SEALED_CAVITY);
    expect(plain.detail).toBe(BOOLEAN);
    expect(plain.message).not.toMatch(KERNEL_NOTATION);
    expect(
      plainRefusalSentence(`Feature "Trim": ${BOOLEAN}`, typed, 'mm', 'Trim')
    ).toBe(BOOLEAN_SEALED_CAVITY);
  });

  it('keeps the category sentence for an exact-only refusal with no cause', () => {
    expect(
      plainRefusal(
        'Intersect refused: these bodies could not be intersected exactly, and an approximate result was declined. Repositioning the overlap sometimes clears it.',
        { category: 'quality_refused', code: 'exact_only_unattainable' }
      ).message
    ).toBe(
      "An exact result can't be built here. Try a slightly different size or position."
    );
  });
});

describe('a refused boolean whose cause the adapter established (issues #2333, #2161, #2175)', () => {
  const KERNEL_NOTATION =
    /Remus|Some\(|Id\(|\b[a-z]+_[a-z_]+\b|\b(?:face|edge|vertex|wire|corner|shell) \d/;
  const TAIL =
    '\nKernel refusal exact_only_unattainable (quality_refused): exact-only policy: the exact boolean pipeline could not produce this result and the approximate fallback was declined';
  const typed = (reason?: string) => ({
    category: 'quality_refused',
    code: 'exact_only_unattainable',
    ...(reason ? { reason } : {})
  });
  const cases: Array<[string, string, string]> = [
    [
      'creates_sealed_cavity',
      `Subtract refused: "Outer Body" and "Inner Body" could not be cut exactly because the tool lies entirely inside the body, so the cut would leave a sealed internal cavity. The exact modeling engine cannot build this enclosed void yet.${TAIL}`,
      BOOLEAN_CREATES_SEALED_CAVITY
    ],
    [
      'coincident_curved_faces',
      `Subtract refused: "Pad Body" and "Cut" could not be cut exactly because a cylindrical face of one lies exactly on a cylindrical face of the other. The exact modeling engine cannot work along faces that coincide. A different radius or position sometimes clears it.${TAIL}`,
      BOOLEAN_COINCIDENT_FACES
    ],
    [
      'freeform_face_crossed',
      `Subtract refused: "Pad Body" and "Cut" could not be cut exactly where one passes through a free-form (spline) face of the other. The exact modeling engine cannot always split a spline face. Moving the overlap clear of that face avoids it.${TAIL}`,
      BOOLEAN_FREEFORM_FACE_CROSSED
    ]
  ];

  it.each(cases)('names the cause for %s', (reason, raw, sentence) => {
    const plain = plainRefusal(raw, typed(reason));
    expect(plain).toEqual({
      message: sentence,
      detail: raw,
      category: 'quality_refused',
      code: 'exact_only_unattainable'
    });
    expect(plain.message).not.toMatch(KERNEL_NOTATION);
    // The category sentence it replaces named nothing a person can change.
    expect(plain.message).not.toMatch(/approximate result was declined/);
    expect(
      plainRefusalSentence(`Feature "Cut": ${raw}`, typed(reason), 'mm', 'Cut')
    ).toBe(sentence);
  });

  it('offers no move for a cavity that is the body asked for', () => {
    expect(BOOLEAN_CREATES_SEALED_CAVITY).toMatch(/sealed internal cavity/);
    expect(BOOLEAN_CREATES_SEALED_CAVITY).not.toMatch(
      /reposition|move|resize/i
    );
  });

  it('keeps the category sentence for a cause it has no words for', () => {
    expect(plainRefusal(cases[0]![1], typed('not_a_cause')).message).toBe(
      "An exact result can't be built here. Try a slightly different size or position."
    );
    // `sealed_cavity` keeps its own sentence beside the new ones.
    expect(plainRefusal(cases[0]![1], typed('sealed_cavity')).message).toBe(
      BOOLEAN_SEALED_CAVITY
    );
  });

  it('reads a cause only from a boolean the exact kernel refused', () => {
    // The same reason on another code is not this table's to answer.
    expect(
      plainRefusal('Split refused.', {
        category: 'unsupported',
        code: 'split_refused',
        reason: 'coincident_curved_faces'
      }).message
    ).not.toBe(BOOLEAN_COINCIDENT_FACES);
  });
});

/**
 * Issues #2202 and #2207: a solid offset refusal said the body's curved
 * faces were unsupported whatever the kernel said. A bore the offset would
 * close names the bore and the radius the kernel reported; the planar
 * cut-out's loop failure names no face type; the kernel's own curvature
 * limit keeps a curved-face sentence. Each kernel text is the pinned Remus
 * build's, read from the real kernel (`exact-kernel-adapter.test.ts` pins
 * the bore rows end to end).
 */
describe('a refused solid offset, by what the kernel names', () => {
  const sleeve = (distance: string) =>
    `Remus solid offset refused: invalid input: invalid input: cylinder offset collapses: radius 2.500000 + offset -${distance} <= 0`;

  it.each(['2.500000', '2.510000', '3.000000'])(
    'names the bore and the radius Remus reports at %s',
    (distance) => {
      const raw = sleeve(distance);
      expect(plainRefusal(raw)).toEqual({
        message:
          'A bore or inside round of radius 2.5 would close at this offset. Enter an offset below 2.5 to keep it.',
        detail: raw
      });
    }
  );

  it('quotes the radius as reported, not one worked out here', () => {
    expect(
      plainRefusal(
        'Remus solid offset refused: invalid input: cylinder offset collapses: radius 0.312500 + offset -0.400000 <= 0'
      ).message
    ).toBe(
      'A bore or inside round of radius 0.3125 would close at this offset. Enter an offset below 0.3125 to keep it.'
    );
  });

  it('names a groove by its minor radius', () => {
    expect(
      plainRefusal(
        'Remus solid offset refused: invalid input: invalid input: torus offset collapses: minor_radius 3.000000 + offset -4.000000 <= 0'
      ).message
    ).toBe(
      'A rounded groove or inside round of radius 3 would close at this offset. Enter an offset below 3 to keep it.'
    );
  });

  it.each([
    ['mm', 'mm'],
    ['in', 'in']
  ])('writes %s after both bore figures, once', (unit) => {
    const once = plainRefusalSentence(
      `Feature "Offset 1": ${sleeve('2.510000')}`,
      undefined,
      unit,
      'Offset 1'
    );
    expect(once).toBe(
      `A bore or inside round of radius 2.5 ${unit} would close at this offset. Enter an offset below 2.5 ${unit} to keep it.`
    );
    expect(plainRefusalSentence(once, undefined, unit)).toBe(once);
  });

  it('shows the bore limit in the display unit of a millimetre model', () => {
    expect(
      plainRefusalSentence(
        `Feature "Offset 1": ${sleeve('2.510000')}`,
        undefined,
        { units: 'mm', displayUnits: 'inch' },
        'Offset 1'
      )
    ).toBe(
      'A bore or inside round of radius 0.098 in would close at this offset. Enter an offset below 0.098 in to keep it.'
    );
  });

  it.each([
    // #2207: a box with a square through-opening, all faces planar.
    'Remus solid offset refused: offset: assembly failed: wire loop walk: no unvisited edge from vertex 164 (15 visited, 3 in loop)',
    'Remus solid offset refused: offset: assembly failed: offset face 20 has no reconstructed wire loops'
  ])('claims no face type when the kernel names none: %s', (raw) => {
    const plain = plainRefusal(raw);
    expect(plain).toEqual({ message: SOLID_OFFSET_UNCLASSIFIED, detail: raw });
    expect(plain.message).not.toMatch(/curved|fillet|flat faces/i);
  });

  it("keeps a curved-face sentence for the kernel's own curvature limit", () => {
    const raw =
      'Remus solid offset refused: invalid input: intersection failed between faces Id(0) and Id(1): NURBS surface intersection not yet implemented';
    expect(plainRefusal(raw)).toEqual({
      message: SOLID_OFFSET_FREEFORM,
      detail: raw
    });
  });

  it('leaves a curvature limit of another operation to its own rows', () => {
    expect(
      plainRefusal(
        'intersection failed between faces Id(0) and Id(1): NURBS surface intersection not yet implemented'
      ).message
    ).not.toBe(SOLID_OFFSET_FREEFORM);
  });
});
