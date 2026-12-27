import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as DesktopBridge from './desktopBridge';
import type * as NativeShell from './nativeShell';
import { hostWords } from './hostWords';

const host = vi.hoisted(() => ({ ios: false, desktop: false }));

vi.mock('./nativeShell', async (importOriginal) => ({
  ...(await importOriginal<typeof NativeShell>()),
  isIosShell: () => host.ios
}));
vi.mock('./desktopBridge', async (importOriginal) => ({
  ...(await importOriginal<typeof DesktopBridge>()),
  isDesktopApp: () => host.desktop
}));

describe('hostWords', () => {
  afterEach(() => {
    host.ios = false;
    host.desktop = false;
  });

  it('names a browser only where there is one', () => {
    expect(hostWords().place).toBe('in this browser');
    host.ios = true;
    expect(Object.values(hostWords()).join(' ')).not.toMatch(/browser/i);
    expect(hostWords().place).toBe('on this device');
    host.ios = false;
    host.desktop = true;
    expect(Object.values(hostWords()).join(' ')).not.toMatch(/browser/i);
    expect(hostWords().place).toBe('on this device');
  });
});
