import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { useRef } from 'react';
import {
  keyboardInset,
  useKeyboardInset,
  watchSheetKeyboard,
  watchShellKeyboard
} from './keyboardInset';

const previous = Object.getOwnPropertyDescriptor(window, 'visualViewport');

function fakeVisualViewport(height: number, offsetTop = 0) {
  const viewport = Object.assign(new EventTarget(), { height, offsetTop });
  Object.defineProperty(window, 'visualViewport', {
    value: viewport,
    configurable: true
  });
  return viewport;
}

afterEach(() => {
  if (previous) Object.defineProperty(window, 'visualViewport', previous);
  else Reflect.deleteProperty(window, 'visualViewport');
});

function Probe() {
  const ref = useRef<HTMLDivElement | null>(null);
  useKeyboardInset(ref);
  return <div ref={ref} data-testid="probe" />;
}

describe('the keyboard inset', () => {
  it('is what the visual viewport leaves below itself', () => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(844);
    fakeVisualViewport(480);
    expect(keyboardInset()).toBe(364);
    fakeVisualViewport(480, 100);
    expect(keyboardInset()).toBe(264);
    fakeVisualViewport(900);
    expect(keyboardInset()).toBe(0);
    vi.restoreAllMocks();
  });

  it('follows the keyboard while mounted and is removed on unmount', () => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(844);
    const viewport = fakeVisualViewport(844);
    const { getByTestId, unmount } = render(<Probe />);
    const probe = getByTestId('probe');
    expect(probe.style.getPropertyValue('--keyboard-inset')).toBe('0px');

    viewport.height = 480;
    viewport.dispatchEvent(new Event('resize'));
    expect(probe.style.getPropertyValue('--keyboard-inset')).toBe('364px');

    // Panning the visual viewport moves its bottom too.
    viewport.offsetTop = 64;
    viewport.dispatchEvent(new Event('scroll'));
    expect(probe.style.getPropertyValue('--keyboard-inset')).toBe('300px');

    unmount();
    expect(probe.style.getPropertyValue('--keyboard-inset')).toBe('');
    vi.restoreAllMocks();
  });
});

describe('the shell above the keyboard', () => {
  it('takes the whole keyboard, undoes the pan and shows the field', () => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(852);
    const scrollTo = vi.spyOn(window, 'scrollTo').mockReturnValue(undefined);
    const viewport = Object.assign(fakeVisualViewport(852), { scale: 1 });
    const shell = document.body.appendChild(document.createElement('div'));
    const field = shell.appendChild(document.createElement('input'));
    field.scrollIntoView = vi.fn();
    field.focus();
    const stop = watchShellKeyboard(shell);
    const inset = () => shell.style.getPropertyValue('--keyboard-inset');
    expect(inset()).toBe('');

    // Safari shrinks the visual viewport and pans it down to the field: the
    // pan must not count as room above the keyboard.
    viewport.height = 516;
    viewport.offsetTop = 200;
    viewport.dispatchEvent(new Event('resize'));
    expect(inset()).toBe('336px');
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    expect(field.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });

    viewport.offsetTop = 0;
    viewport.height = 852;
    viewport.dispatchEvent(new Event('resize'));
    expect(inset()).toBe('0px');

    // A pinch-zoomed page shows less of itself; no keyboard is up.
    viewport.height = 426;
    viewport.scale = 2;
    viewport.dispatchEvent(new Event('resize'));
    expect(inset()).toBe('0px');

    stop();
    expect(inset()).toBe('');
    shell.remove();
    vi.restoreAllMocks();
  });
});

describe('a sheet over the stage', () => {
  it('stands on the keyboard only while its own field has it up', () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(844);
    const scrollTo = vi.spyOn(window, 'scrollTo').mockReturnValue(undefined);
    const viewport = Object.assign(fakeVisualViewport(844), { scale: 1 });
    const sheet = document.body.appendChild(document.createElement('div'));
    const field = sheet.appendChild(document.createElement('input'));
    const search = document.body.appendChild(document.createElement('input'));
    field.scrollIntoView = vi.fn();
    const stop = watchSheetKeyboard(sheet);
    const inset = () => sheet.style.getPropertyValue('--keyboard-inset');

    // The search bar's keyboard: the browser's own pan stands.
    search.focus();
    viewport.height = 508;
    viewport.offsetTop = 200;
    viewport.dispatchEvent(new Event('resize'));
    expect(inset()).toBe('');
    expect(scrollTo).not.toHaveBeenCalled();

    // From one field to the other the keyboard stays, and says nothing.
    field.focus();
    expect(inset()).toBe('336px');
    expect(field.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    search.focus();
    vi.runAllTimers();
    expect(inset()).toBe('0px');

    stop();
    field.focus();
    expect(inset()).toBe('');
    sheet.remove();
    search.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
});
