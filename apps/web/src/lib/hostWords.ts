import { isDesktopApp } from './desktopBridge';
import { isIosShell } from './nativeShell';

export interface HostWords {
  /** "this device": what holds the work, as a subject or an object. */
  name: string;
  /** "on this device": where the work is kept. */
  place: string;
  /** "App storage": the space it takes there. */
  storage: string;
}

const APP: HostWords = {
  name: 'this device',
  place: 'on this device',
  storage: 'App storage'
};
const BROWSER: HostWords = {
  name: 'this browser',
  place: 'in this browser',
  storage: 'Browser storage'
};

/**
 * What this copy of OpenZCAD calls the place its local work lives, for copy
 * the web app and the native apps share. An app has no browser to name: the
 * iPhone and iPad app told people their projects were "in this browser". One
 * set of words, so Storage, Privacy and the activity log agree.
 */
export function hostWords(): HostWords {
  return isIosShell() || isDesktopApp() ? APP : BROWSER;
}
