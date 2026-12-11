import { describe, expect, it } from 'vitest';
import {
  noteValidationRebuild,
  validationRebuilds,
  type ValidationRebuild
} from './validationRebuild';

describe('noteValidationRebuild', () => {
  const primary: ValidationRebuild = {
    detail: { restored: 0, replayed: 12, total: 12 },
    message: 'no-matching-prefix'
  };
  const second: ValidationRebuild = {
    detail: { restored: 4, replayed: 8, total: 12 }
  };

  it('keeps the first check’s rebuild when a second route rebuilds too', () => {
    const first = {};
    const routed = {};
    validationRebuilds.set(first, primary);
    validationRebuilds.set(routed, second);
    const pending: { rebuild?: ValidationRebuild } = {};
    noteValidationRebuild(pending, first);
    noteValidationRebuild(pending, routed);
    expect(pending.rebuild).toBe(primary);
  });

  it('keeps a first check served from cache as no rebuild', () => {
    const cached = {};
    const routed = {};
    validationRebuilds.set(cached, undefined);
    validationRebuilds.set(routed, second);
    const pending: { rebuild?: ValidationRebuild } = {};
    noteValidationRebuild(pending, cached);
    noteValidationRebuild(pending, routed);
    expect(pending.rebuild).toBeUndefined();
    expect('rebuild' in pending).toBe(true);
  });
});
