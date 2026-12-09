/**
 * #2508: Windows reserves these device names in every directory. Legacy
 * Win32 path handling reads `NUL.3mf`, `nul .txt` or `COM1.tar.gz` as the
 * device itself: the part before the first dot, trailing spaces dropped, is
 * compared case-insensitively. The superscript digits count as digits there.
 * https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file
 */
const RESERVED_DEVICE_NAME = /^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])$/i;

/** True when Windows would read `name` (a file name or stem) as a device. */
export function isWindowsReservedName(name: string): boolean {
  const base = name.split('.', 1)[0] ?? '';
  return RESERVED_DEVICE_NAME.test(base.replace(/ +$/, ''));
}

/**
 * `name` with `_` after a reserved device name at its start, so `NUL.3mf`
 * becomes `NUL_.3mf` and `con` becomes `con_`; any other name is returned
 * unchanged. Works on a whole file name or on a stem an extension follows.
 */
export function avoidWindowsReservedName(name: string): string {
  if (!isWindowsReservedName(name)) return name;
  const device = (name.split('.', 1)[0] ?? '').replace(/ +$/, '');
  return `${device}_${name.slice(device.length)}`;
}
