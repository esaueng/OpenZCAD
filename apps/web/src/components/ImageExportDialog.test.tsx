import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  ImageExportDialog,
  type ImageExportDialogProps
} from './ImageExportDialog';

function renderDialog(overrides: Partial<ImageExportDialogProps> = {}) {
  const props: ImageExportDialogProps = {
    viewScopeLabel: 'visible bodies (2)',
    viewSize: { width: 1200, height: 800 },
    maxSide: 8192,
    sketches: [
      { sketchId: 'sketch_a', name: 'Base outline' },
      { sketchId: 'sketch_b', name: 'Slot' }
    ],
    units: 'mm',
    onClose: vi.fn(),
    onExportPng: vi.fn(),
    onExportSvg: vi.fn(),
    ...overrides
  };
  render(<ImageExportDialog {...props} />);
  return props;
}

describe('ImageExportDialog', () => {
  it('exports the view at its own size by default, opaque with the grid', async () => {
    const props = renderDialog();
    expect(screen.getByText(/Renders visible bodies \(2\)/)).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /^View/ }).getAttribute('aria-pressed')
    ).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: /Export PNG/ }));
    expect(props.onExportPng).toHaveBeenCalledWith({
      width: 1200,
      height: 800,
      transparent: false,
      showGrid: true
    });
    expect(props.onClose).toHaveBeenCalled();
  });

  /**
   * The scope line is the only place the dialog says a selected body is
   * rendered alone, so the phone keeps it too (#2719 review).
   */
  it('names the selected body it renders, on every shell', () => {
    renderDialog({ viewScopeLabel: 'Bracket' });
    const scope = screen.getByText(
      'Renders Bracket from the current camera, without gizmos or selection highlights.'
    );
    // Asked of the line as it is drawn, not of a class name: it lost the one
    // this looked for, and then no rule could fail the test.
    document.body.dataset.shell = 'compact';
    const hides = (selector: string) => scope.closest(selector) !== null;
    try {
      expect(hides("[data-shell='compact'] .export-dialog p")).toBe(true);
      const css = readFileSync(
        resolve(__dirname, '../styles/components/compact-shell.css'),
        'utf8'
      ).replace(/\/\*[\s\S]*?\*\//g, '');
      const hidden = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter((match) => /display:\s*none/.test(match[2]!))
        .map((match) => match[1]!.trim())
        // A pseudo-element holds none of the dialog's own text.
        .filter((selector) => !selector.includes('::'));
      expect(hidden.length).toBeGreaterThan(10);
      expect(hidden.filter(hides)).toEqual([]);
    } finally {
      delete document.body.dataset.shell;
    }
  });

  it('takes a preset or typed size and a transparent background', async () => {
    const props = renderDialog();
    await userEvent.click(screen.getByRole('button', { name: /3840 × 2160/ }));
    expect(screen.getByLabelText<HTMLInputElement>('Width (px)').value).toBe(
      '3840'
    );
    await userEvent.click(screen.getByLabelText('Transparent background'));
    await userEvent.click(screen.getByLabelText('Include the grid and axes'));
    const height = screen.getByLabelText('Height (px)');
    await userEvent.clear(height);
    await userEvent.type(height, '3000');
    expect(screen.getByText(/widens the frame/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Export PNG/ }));
    expect(props.onExportPng).toHaveBeenCalledWith({
      width: 3840,
      height: 3000,
      transparent: true,
      showGrid: false
    });
  });

  it('starts the grid option from the viewport setting', async () => {
    const props = renderDialog({ initialShowGrid: false });
    expect(
      screen.getByLabelText<HTMLInputElement>('Include the grid and axes')
        .checked
    ).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: /Export PNG/ }));
    expect(props.onExportPng).toHaveBeenCalledWith(
      expect.objectContaining({ showGrid: false })
    );
  });

  it('refuses a size the device cannot render', async () => {
    const props = renderDialog({ maxSide: 4096 });
    const width = screen.getByLabelText('Width (px)');
    await userEvent.clear(width);
    await userEvent.type(width, '5000');
    expect(screen.getByRole('alert').textContent).toMatch(/16 to 4096/);
    const exportButton = screen.getByRole('button', { name: /Export PNG/ });
    expect((exportButton as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(exportButton);
    expect(props.onExportPng).not.toHaveBeenCalled();
  });

  it('holds sizes to the pixel cap it is given', async () => {
    const props = renderDialog({ maxPixels: 12_000_000 });
    await userEvent.click(screen.getByRole('button', { name: /3840 × 2160/ }));
    expect(screen.queryByRole('alert')).toBeNull();
    const height = screen.getByLabelText('Height (px)');
    await userEvent.clear(height);
    await userEvent.type(height, '4000');
    expect(screen.getByRole('alert').textContent).toMatch(/12 megapixels/);
    await userEvent.click(screen.getByRole('button', { name: /Export PNG/ }));
    expect(props.onExportPng).not.toHaveBeenCalled();
  });

  it('exports the chosen sketch as SVG, starting from the active one', async () => {
    const props = renderDialog({ initialSketchId: 'sketch_b', units: 'inch' });
    await userEvent.click(screen.getByRole('radio', { name: 'SVG' }));
    expect(screen.getByText(/at 1:1 in inches/)).toBeTruthy();
    expect(screen.getByLabelText<HTMLSelectElement>('Sketch').value).toBe(
      'sketch_b'
    );
    await userEvent.selectOptions(screen.getByLabelText('Sketch'), 'sketch_a');
    await userEvent.click(screen.getByLabelText('Transparent background'));
    await userEvent.click(screen.getByRole('button', { name: /Export SVG/ }));
    expect(props.onExportSvg).toHaveBeenCalledWith({
      sketchId: 'sketch_a',
      transparent: true
    });
    expect(props.onExportPng).not.toHaveBeenCalled();
  });

  it('exports the chosen sketch as DXF from the same picker (D04)', async () => {
    const props = renderDialog({ initialSketchId: 'sketch_b' });
    await userEvent.click(screen.getByRole('radio', { name: 'DXF' }));
    expect(screen.getByText(/DXF R12 drawing in millimeters/)).toBeTruthy();
    // A DXF has no background to leave transparent.
    expect(screen.queryByLabelText('Transparent background')).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('Sketch'), 'sketch_a');
    await userEvent.click(screen.getByRole('button', { name: /Export DXF/ }));
    expect(props.onExportSvg).toHaveBeenCalledWith({
      sketchId: 'sketch_a',
      transparent: false,
      format: 'dxf'
    });
    expect(props.onClose).toHaveBeenCalled();
  });

  it('offers DXF only when the project has a sketch', () => {
    renderDialog({ sketches: [] });
    expect(screen.queryByRole('radio', { name: 'DXF' })).toBeNull();
  });

  it('offers SVG only when the project has a sketch', () => {
    renderDialog({ sketches: [] });
    const svg = screen.getByRole<HTMLInputElement>('radio', { name: 'SVG' });
    expect(svg.disabled).toBe(true);
    expect(screen.getByText(/this project has none/)).toBeTruthy();
  });

  it('opens on SVG while the model updates, and holds the PNG until it settles', async () => {
    const props = renderDialog({
      pngUnavailable: 'Wait for the model to finish updating.'
    });
    expect(
      screen.getByRole<HTMLInputElement>('radio', { name: 'SVG' }).checked
    ).toBe(true);
    await userEvent.click(screen.getByRole('radio', { name: 'PNG' }));
    expect(screen.getByRole('alert').textContent).toMatch(/finish updating/);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: /Export PNG/ })
        .disabled
    ).toBe(true);
    await userEvent.keyboard('{Escape}');
    expect(props.onClose).toHaveBeenCalled();
  });

  // I67: Enter in Width or Height did nothing; the dialog had no form.
  it('exports with Enter in a size field, and not while the size is refused', async () => {
    const user = userEvent.setup();
    const props = renderDialog();
    const width = screen.getByLabelText('Width (px)');
    await user.clear(width);
    await user.type(width, '99999{Enter}');
    expect(props.onExportPng).not.toHaveBeenCalled();

    await user.clear(width);
    await user.type(width, '600{Enter}');
    expect(props.onExportPng).toHaveBeenCalledOnce();
    expect(props.onExportPng).toHaveBeenCalledWith({
      width: 600,
      height: 800,
      transparent: false,
      showGrid: true
    });
    expect(props.onClose).toHaveBeenCalled();
  });
});
