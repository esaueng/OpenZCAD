import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import { createProjectDocument } from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type DerivedBodyRepresentation,
  type SketchId
} from '@openzcad/shared';
import type { ViewportCameraState } from '@openzcad/viewport';
import {
  PREVIEW_LIVE_OUTPUTS,
  SAVE_PREVIEW_ACCOUNT_REASON,
  SAVE_PREVIEW_EDIT_LANDING_REASON,
  SAVE_PREVIEW_EXPORT_REASON,
  SAVE_PREVIEW_MEASURE_REASON,
  SAVE_PREVIEW_SHARE_REASON,
  SAVE_PREVIEW_SKETCH_REASON,
  SAVE_PREVIEW_VIEW_REASON,
  previewCameraPose,
  previewLiveOutputRefusal,
  previewOpeningCameraPose,
  previewedVersionContents,
  previewedVersionPanelNote,
  projectSectionView,
  savePreviewBlockedReason,
  savePreviewContextKey,
  viewportMeasurementAnnotations,
  viewportOverlayDocument,
  viewportSectionView,
  viewportStoredUnits,
  type PreviewLiveOutput
} from './saveStatePreview';
import { carrySectionOffset, sectionRangeForBodies } from './sectionAxisRange';

describe('save-state preview', () => {
  it('sizes the viewport by the previewed version’s stored unit (#2365)', () => {
    // A version saved before a mm → in conversion still stores millimetres.
    expect(viewportStoredUnits('inch', { document: { units: 'mm' } })).toBe(
      'mm'
    );
    expect(viewportStoredUnits('mm', { document: { units: 'inch' } })).toBe(
      'inch'
    );
    expect(viewportStoredUnits('inch', null)).toBe('inch');
  });

  it('draws none of the project’s pins over a previewed version (#2365)', () => {
    const pins = [{ id: 'kept-diameter' }, { id: 'kept-area' }];
    expect(viewportMeasurementAnnotations(pins, false)).toBe(pins);
    const hidden = viewportMeasurementAnnotations(pins, true);
    expect(hidden).toEqual([]);
    // One list across renders, so the viewer does not reinstall its labels.
    expect(viewportMeasurementAnnotations([{ id: 'other' }], true)).toBe(
      hidden
    );
  });

  it('says what does export or measure while a version is previewed', () => {
    // #2366, #2364: each refusal names both ways on — Close for the
    // project, Branch for the version on screen.
    for (const reason of [
      SAVE_PREVIEW_EXPORT_REASON,
      SAVE_PREVIEW_MEASURE_REASON,
      SAVE_PREVIEW_SHARE_REASON,
      SAVE_PREVIEW_ACCOUNT_REASON
    ]) {
      expect(reason).toMatch(/^A saved version is open for preview\. /);
      expect(reason).toMatch(/Close it to .+ the project/);
      expect(reason).toMatch(/branch it to .+ that version\.$/);
    }
  });

  it('cuts a version saved in another unit where the project’s cut is', () => {
    // The project stores inches; the version millimetres. A cut 1 in along
    // the project sits 25.4 mm along the version, and a cut moved to 10 mm
    // over the version is kept by the project as 10 mm, not 10 in.
    const live = { plane: 'XY' as const, offset: 1 };
    expect(viewportSectionView(live, 'inch', 'mm').offset).toBeCloseTo(25.4);
    expect(viewportSectionView(live, 'inch', 'inch')).toBe(live);
    const moved = { plane: 'XY' as const, offset: 10, flipped: true };
    const kept = projectSectionView(moved, 'inch', 'mm');
    expect(kept.offset).toBeCloseTo(10 / 25.4);
    expect(kept).toMatchObject({ plane: 'XY', flipped: true });
    expect(projectSectionView(moved, 'mm', 'mm')).toBe(moved);
  });

  it("carries a face cut's basis to the version's unit and back", () => {
    const live = {
      plane: 'XY' as const,
      offset: 1,
      source: {
        kind: 'sketch' as const,
        sketchId: 'sketch_1' as SketchId,
        label: 'Sketch 1'
      },
      basis: {
        origin: [2, -1, 0.5] as [number, number, number],
        normal: [0, 0.6, 0.8] as [number, number, number]
      }
    };
    const shown = viewportSectionView(live, 'inch', 'mm');
    expect(shown.offset).toBeCloseTo(25.4, 12);
    expect(shown.source).toEqual(live.source);
    expect(shown.basis?.origin[0]).toBeCloseTo(50.8, 12);
    expect(shown.basis?.origin[1]).toBeCloseTo(-25.4, 12);
    expect(shown.basis?.origin[2]).toBeCloseTo(12.7, 12);
    expect(shown.basis?.normal).toEqual([0, 0.6, 0.8]);
    const back = projectSectionView(shown, 'inch', 'mm');
    expect(back.offset).toBeCloseTo(1, 12);
    back.basis!.origin.forEach((value, axis) =>
      expect(value).toBeCloseTo(live.basis.origin[axis]!, 12)
    );
    // Scaling never edits the cut it was given.
    expect(live.basis.origin).toEqual([2, -1, 0.5]);
  });
});

describe("a stored basis's slider over a version in another unit", () => {
  const app = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8');
  // The project keeps millimetres; the version on screen stores inches,
  // and its one body spans z = 0 to 2 in.
  const bodies = [
    {
      consumed: false,
      bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 2 } }
    }
  ];
  const kept = {
    plane: 'XY' as const,
    offset: 0,
    source: {
      kind: 'sketch' as const,
      sketchId: 'sketch_1' as SketchId,
      label: 'Sketch 1'
    },
    basis: {
      origin: [0, 0, 25.4] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number]
    }
  };

  it('spans the body along the plane the viewport cuts on', () => {
    const shown = viewportSectionView(kept, 'mm', 'inch');
    // The cut clips at z = 1 in, so the slider runs from the body's bottom
    // to its top measured from there.
    const range = sectionRangeForBodies(shown, bodies)!;
    expect(range.min).toBeCloseTo(-1, 12);
    expect(range.max).toBeCloseTo(1, 12);
    // Measured from the unscaled origin, the slider would offer cuts
    // nowhere near the body.
    expect(sectionRangeForBodies(kept, bodies)!.min).toBeCloseTo(-25.4, 12);
    // Switching planes carries the thumb from where it is on that range.
    expect(
      carrySectionOffset({ offset: shown.offset, range }, { min: 0, max: 1 })
    ).toBeCloseTo(0.5, 12);
  });

  it('is what App measures a kept cut against, for the slider and a plane switch', () => {
    // Every range of a cut the project keeps is taken on the viewport's cut.
    expect(app).toMatch(
      /function keptSectionRange\(\s*section: SectionViewSettings\s*\)[^}]*\}[^{]*\{\s*return sectionRange\(sectionToViewport\(section\)\);/
    );
    expect(app).not.toMatch(
      /\bsectionRange\(\s*(?:viewerSettings(?:Ref\.current)?\.sectionView|previous|kept|remembered)\b/
    );
    expect(app).toMatch(/range: keptSectionRange\(previous\)/);
    expect(app).toMatch(
      /sectionRange=\{\s*viewerSettings\.sectionView\s*\?\s*keptSectionRange\(viewerSettings\.sectionView\)/
    );
    // The compact tray is handed the viewport's cut and measures it as is.
    expect(app).toMatch(
      /current: viewportViewerSettings\.sectionView \?\? null,\s*rangeFor: sectionRange,/
    );
  });
});

describe('the central preview gate (#2422)', () => {
  const outputs = Object.keys(PREVIEW_LIVE_OUTPUTS) as PreviewLiveOutput[];
  const app = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8');
  const sharing = readFileSync(
    resolve(__dirname, '../components/ProjectSharingDialog.tsx'),
    'utf8'
  );

  it('refuses every listed output while a version is previewed, and none otherwise', () => {
    expect(outputs.length).toBeGreaterThan(0);
    for (const output of outputs) {
      expect(previewLiveOutputRefusal(false, output), output).toBeNull();
      const refusal = previewLiveOutputRefusal(true, output);
      expect(refusal, output).toMatch(
        /^A saved version is open for preview\. Close it to /
      );
    }
    expect(previewLiveOutputRefusal(true, 'export-step')).toBe(
      SAVE_PREVIEW_EXPORT_REASON
    );
    expect(previewLiveOutputRefusal(true, 'share-link')).toBe(
      SAVE_PREVIEW_SHARE_REASON
    );
    expect(previewLiveOutputRefusal(true, 'save-to-account')).toBe(
      SAVE_PREVIEW_ACCOUNT_REASON
    );
    expect(previewLiveOutputRefusal(true, 'saved-views')).toBe(
      SAVE_PREVIEW_VIEW_REASON
    );
  });

  it('is asked for every listed output, and words every refusal', () => {
    // Each output is asked of the gate by its name: by a handler, by the
    // shared export scope, or by the sharing dialog's action table.
    for (const output of outputs) {
      const asked = new RegExp(
        `(?:previewBlocksLiveOutput|previewLiveOutputReason|readyExportTarget)\\(\\s*'${output}'` +
          `|previewLiveOutputRefusal\\(\\s*savePreviewActive,\\s*'${output}'` +
          `|outputRefusal\\?\\.\\('${output}'\\)` +
          `|return '${output}';`
      );
      expect(asked.test(app) || asked.test(sharing), output).toBe(true);
    }
    // No caller refuses with wording of its own: a path that did would be
    // one the gate does not know about.
    for (const source of [app, sharing]) {
      expect(source).not.toMatch(
        /SAVE_PREVIEW_(?:EXPORT|SHARE|ACCOUNT|VIEW)_REASON/
      );
    }
    // The shared export scope asks for whichever output it is starting.
    expect(app).toMatch(
      /function readyExportTarget\(output: PreviewLiveOutput, rowId: string \| null\) \{\s+if \(previewBlocksLiveOutput\(output\)/
    );
  });

  it('gates every export, slicer and account-save handler of the workspace', () => {
    // Every handler of the workspace that writes a file, opens an export
    // or saves to the account, found by name. Each asks the gate, or is
    // listed here with why it may run over a previewed version. A new
    // handler in neither set fails this test.
    const readsTheVersionOrNoModel: Record<string, string> = {
      handleExportSectionDxf:
        'drawn from the viewport, which shows the version',
      handleExportViewportPng: 'a capture of the viewport, which shows it',
      openImageExport: 'opens the dialog; its sketch export asks the gate',
      handleExportProject: 'the complete backup, every save point included',
      handleExportDiagnostics: 'a sanitized support bundle, not a model file',
      handleExportInteractionLog: 'the interaction log, not a model file'
    };
    const handlers = [
      ...app.matchAll(
        /^ {2}(?:async )?function ((?:handle|open)\w*(?:Export|Slicer|FlatPattern|MeshQuality|SaveToAccount)\w*)\(/gm
      )
    ];
    const names = handlers.map((match) => match[1]!);
    expect(names).toEqual(
      expect.arrayContaining([
        'handleExportStep',
        'handleExportIges',
        'handleExportMesh',
        'handleOpenInSlicer',
        'handleExportCncLayout',
        'handleExportFaceDxf',
        'handleExportSketchSvg',
        'handleExportConfigurationRow',
        'handleCheckMeshQuality',
        'openMeshExport',
        'openFlatPattern',
        'handleSaveToAccount'
      ])
    );
    const ungated = handlers
      .filter((match) => {
        const body = app.slice(
          match.index,
          app.indexOf('\n  }\n', match.index)
        );
        return !/previewBlocksLiveOutput\(|previewLiveOutputReason\(|readyExportTarget\('/.test(
          body
        );
      })
      .map((match) => match[1]!);
    expect(ungated.sort()).toEqual(
      Object.keys(readsTheVersionOrNoModel).sort()
    );
  });

  it('ends a preview still building when the place it was asked from is left', () => {
    const asked = {
      projectId: 'project-1',
      workspaceMode: 'build',
      revisions: ['docked', null, false, null],
      tool: null as string | null,
      sketching: false,
      editing: false,
      measuring: false
    };
    const key = savePreviewContextKey(asked);
    expect(savePreviewContextKey({ ...asked })).toBe(key);
    const left: Partial<typeof asked>[] = [
      { projectId: 'project-2' },
      { workspaceMode: 'drawing' },
      // The Revisions panel closed, hidden with the others, or left on a
      // phone.
      { revisions: ['closed', null, false, null] },
      { revisions: ['docked', null, true, null] },
      { revisions: ['docked', null, false, 'history'] },
      { tool: 'fillet' },
      { sketching: true },
      { editing: true },
      { measuring: true }
    ];
    for (const change of left) {
      expect(
        savePreviewContextKey({ ...asked, ...change }),
        JSON.stringify(change)
      ).not.toBe(key);
    }
  });

  it('reads the viewport’s overlays from the document it draws', () => {
    const live = { name: 'project' };
    const version = { name: 'version' };
    expect(viewportOverlayDocument(live, { document: version })).toBe(version);
    expect(viewportOverlayDocument(live, null)).toBe(live);
  });
});

describe('savePreviewBlockedReason (#2424)', () => {
  it('opens a version with no sketch open and no edit landing', () => {
    expect(
      savePreviewBlockedReason({ sketching: false, editLanding: false })
    ).toBeNull();
  });

  it('keeps an open sketch live: its tools would name edits the preview refuses', () => {
    expect(
      savePreviewBlockedReason({ sketching: true, editLanding: false })
    ).toBe(SAVE_PREVIEW_SKETCH_REASON);
    expect(
      savePreviewBlockedReason({ sketching: true, editLanding: true })
    ).toBe(SAVE_PREVIEW_SKETCH_REASON);
  });

  it('lets a confirmed edit land rather than withdraw it', () => {
    expect(
      savePreviewBlockedReason({ sketching: false, editLanding: true })
    ).toBe(SAVE_PREVIEW_EDIT_LANDING_REASON);
  });
});

describe('the camera over a previewed version (#2431)', () => {
  const inches: ViewportCameraState = {
    position: [2, -3, 1.5],
    target: [0.5, 0.5, 0.5],
    up: [0, 0, 1],
    orthographicHalfHeight: 1.25
  } as ViewportCameraState;

  it('frames a millimetre version opened over an inch project in millimetres', () => {
    // The project's camera stood 3.6 in from a 1 in box; the version's box
    // is 25.4 mm, so the same view stands 25.4 times further out in its
    // numbers (the reported bug opened it at the project's numbers, with a
    // face filling the viewport and the ruler reading 0.02 in).
    const pose = previewCameraPose(inches, 'inch', 'mm')!;
    expect(pose.position[0]).toBeCloseTo(50.8, 9);
    expect(pose.position[1]).toBeCloseTo(-76.2, 9);
    expect(pose.position[2]).toBeCloseTo(38.1, 9);
    expect(pose.target[0]).toBeCloseTo(12.7, 9);
    expect(pose.orthographicHalfHeight).toBeCloseTo(31.75, 9);
    expect(pose.up).toEqual([0, 0, 1]);
  });

  it('moves back by the inverse factor between versions in different units', () => {
    const mm = previewCameraPose(inches, 'inch', 'mm')!;
    const back = previewCameraPose(mm, 'mm', 'inch')!;
    back.position.forEach((value, axis) =>
      expect(value).toBeCloseTo(inches.position[axis]!, 9)
    );
    expect(back.orthographicHalfHeight).toBeCloseTo(1.25, 9);
  });

  it('moves the project’s pose as a version opens, never a pose the viewer framed the version with', () => {
    const opening = {
      projectUnits: 'inch' as const,
      viewportUnits: 'mm' as const
    };
    // The project's pose is still on screen: it moves into millimetres.
    const moved = previewOpeningCameraPose({
      ...opening,
      camera: { ...inches },
      projectPose: inches
    })!;
    expect(moved.position[0]).toBeCloseTo(50.8, 9);
    // The project had none: the viewer framed the version as it arrived,
    // in the version's millimetres already, so it is not scaled again.
    const framed: ViewportCameraState = {
      ...inches,
      position: [50.8, -76.2, 38.1]
    };
    expect(
      previewOpeningCameraPose({
        ...opening,
        camera: framed,
        projectPose: null
      })
    ).toBeNull();
    // Nor when something else moved it from the project's pose meanwhile.
    expect(
      previewOpeningCameraPose({
        ...opening,
        camera: framed,
        projectPose: inches
      })
    ).toBeNull();
  });

  it('leaves the camera alone in the same unit, or with no pose yet', () => {
    expect(previewCameraPose(inches, 'inch', 'inch')).toBeNull();
    expect(previewCameraPose(null, 'inch', 'mm')).toBeNull();
  });
});

describe('what a previewed version has, for the model panels (#2431)', () => {
  it('lists the version’s steps, bodies and images by the ids rows use', () => {
    const manager = new CommandManager(
      createProjectDocument('Preview rows', toUserId('user_2431'))
    );
    manager.execute(
      commandFactories.addSketch({
        name: 'Sketch 01',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: [{ objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }]
      })
    );
    const version = manager.document;
    const contents = previewedVersionContents({
      ...version,
      derived: {
        ...version.derived,
        bodyRepresentations: {
          ['body-box' as BodyId]: {} as DerivedBodyRepresentation
        }
      }
    });
    const sketchFeature = Object.values(version.nodes).find(
      (node) => node.kind === 'feature'
    ) as { featureId: string } | undefined;
    expect(sketchFeature).toBeDefined();
    expect([...contents.featureIds]).toEqual([sketchFeature!.featureId]);
    expect([...contents.bodyIds]).toEqual(['body-box']);
    expect(contents.imageIds.size).toBe(0);
  });

  it('heads the panels with what they list, counting what the version lacks', () => {
    const contents = {
      featureIds: new Set<string>(),
      bodyIds: new Set<string>(),
      imageIds: new Set<string>()
    };
    const steps = { one: 'step', many: 'steps' };
    expect(previewedVersionPanelNote(null, 3, steps)).toBeNull();
    expect(previewedVersionPanelNote(contents, 0, steps)).toBe(
      'Listing the project, not the previewed version.'
    );
    expect(previewedVersionPanelNote(contents, 1, steps)).toBe(
      'Listing the project, not the previewed version · 1 step not in it'
    );
  });
});

describe('the project view held over a previewed version (#2431)', () => {
  const app = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8');

  it('is held before the version goes on screen, not in an effect after it', () => {
    // The viewer is App's child: its effects run before App's. With no pose
    // to open on, it frames the version as it arrives and reports that
    // pose, so a hold taken in App's effect kept the version's pose, in the
    // version's unit, as the project's.
    const start = app.indexOf('async function handlePreviewSaveState(');
    const body = app.slice(start, app.indexOf('\n  }\n', start));
    const held = body.indexOf('suspendProjectViewRef.current();');
    const shown = body.indexOf('setPreviewDoc(shown);');
    expect(held).toBeGreaterThan(0);
    expect(shown).toBeGreaterThan(held);
    // From the latest render: the preview lands after awaits.
    expect(app).toMatch(/suspendProjectViewRef\.current = suspendProjectView;/);
  });

  it('keeps the view in the project’s unit when it ends with no pose to go back to', () => {
    // The hold has no pose when nothing had reported one: the camera on
    // screen framed the version, in its unit. Closing it (or a refresh
    // ending it) keeps that view, moved into the project's unit at once.
    expect(app).toMatch(
      /if \(restored\.pose\)\s+requestView\(\{[\s\S]{0,200}?\}\);[\s\S]{0,400}?else \{[\s\S]{0,200}?keepPreviewedViewIn\(project\.units\);/
    );
    expect(app).toMatch(
      /if \(refreshed\?\.pose\)[\s\S]{0,400}?else if \(refreshed\) keepPreviewedViewIn\(normalized\.units\);/
    );
    expect(app).toMatch(
      /function keepPreviewedViewIn\(units: UnitSystem\) \{\s+const shownUnits = previewCameraUnitsRef\.current;[\s\S]{0,200}?previewCameraPose\(shownCameraPose\(\), shownUnits, units\)[\s\S]{0,120}?instant: true/
    );
  });

  it('is let go when a preview it was held for never comes on screen', () => {
    expect(app).toMatch(
      /if \(!savePreview \|\| savePreviewActive\) return;\s+setSavePreview\(null\);[\s\S]{0,240}?resumeProjectView\(\);/
    );
  });
});
