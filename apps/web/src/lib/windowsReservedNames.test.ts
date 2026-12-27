import { describe, expect, it } from 'vitest';

import { drawingExportFileName } from './drawing/sheetExport';
import { exportFileStem } from './model';
import { animationFileName } from './motionExport/animationExport';
import {
  avoidWindowsReservedName,
  isWindowsReservedName
} from '@openzcad/shared';

/**
 * #2508: legacy Win32 path handling reads `NUL.3mf` as the NUL device, so
 * no export name may start with a reserved device name.
 * https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file
 */
const DEVICES = [
  'CON',
  'PRN',
  'AUX',
  'NUL',
  ...Array.from({ length: 10 }, (_, digit) => `COM${digit}`),
  ...Array.from({ length: 10 }, (_, digit) => `LPT${digit}`),
  'COM¹',
  'COM²',
  'COM³',
  'LPT¹',
  'LPT²',
  'LPT³'
];

describe('Windows reserved device names (#2508)', () => {
  it.each(DEVICES)(
    'recognizes %s in any case, with or without an extension',
    (device) => {
      for (const name of [
        device,
        device.toLowerCase(),
        `${device}.3mf`,
        `${device.toLowerCase()}.tar.gz`,
        `${device}  .txt`,
        `${device}.`,
        `${device}...`
      ]) {
        expect(isWindowsReservedName(name)).toBe(true);
        expect(isWindowsReservedName(avoidWindowsReservedName(name))).toBe(
          false
        );
      }
    }
  );

  it('puts the suffix after the device name and keeps the rest', () => {
    expect(avoidWindowsReservedName('NUL')).toBe('NUL_');
    expect(avoidWindowsReservedName('nul.3mf')).toBe('nul_.3mf');
    expect(avoidWindowsReservedName('Com1.v2.step')).toBe('Com1_.v2.step');
    expect(avoidWindowsReservedName('AUX .txt')).toBe('AUX_ .txt');
    expect(avoidWindowsReservedName('LPT³.')).toBe('LPT³_.');
  });

  it('leaves names that only resemble a device alone', () => {
    for (const name of [
      'NULL.3mf',
      'Console',
      'CON-1.stl',
      'COM10.3mf',
      'LPT',
      'COM',
      'my NUL.3mf',
      '_NUL',
      'part.NUL',
      'openzcad-part'
    ]) {
      expect(isWindowsReservedName(name)).toBe(false);
      expect(avoidWindowsReservedName(name)).toBe(name);
    }
  });

  it('keeps every export stem clear of a device name', () => {
    expect(exportFileStem('NUL')).toBe('NUL_');
    expect(exportFileStem('  con ')).toBe('con_');
    expect(exportFileStem('com1.v2')).toBe('com1_.v2');
    expect(exportFileStem('NUL.')).toBe('NUL_.');
    // Non-ASCII is dropped: a superscript device leaves a plain `COM`.
    expect(exportFileStem('COM¹')).toBe('COM');
    expect(exportFileStem('Bracket')).toBe('Bracket');
    expect(exportFileStem('')).toBe('openzcad-part');
    // An example downloads under the name the top bar shows.
    expect(exportFileStem('Demo · Mounting Bracket')).toBe('Mounting-Bracket');
    for (const device of DEVICES) {
      expect(isWindowsReservedName(`${exportFileStem(device)}.3mf`)).toBe(
        false
      );
    }
  });

  it('names drawings clear of a device name', () => {
    expect(drawingExportFileName('NUL', 'Sheet 1', 'pdf')).toBe(
      'NUL_-Sheet-1.pdf'
    );
    expect(drawingExportFileName('con.v2', 'PRN', 'dxf')).toBe(
      'con_.v2-PRN_.dxf'
    );
    expect(drawingExportFileName('', 'AUX', 'svg')).toBe(
      'openzcad-part-AUX_.svg'
    );
  });

  it('names motion study animations clear of a device name', () => {
    expect(animationFileName('NUL', 'Spin', 'gif')).toBe('NUL - Spin.gif');
    expect(animationFileName('nul.v2', 'Spin', 'gif')).toBe(
      'nul_.v2 - Spin.gif'
    );
    expect(animationFileName('COM¹.', 'Spin', 'webm')).toBe('COM¹ - Spin.webm');
    expect(animationFileName('COM¹.x', 'Spin', 'webm')).toBe(
      'COM¹_.x - Spin.webm'
    );
  });
});
