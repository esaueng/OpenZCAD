/** Settings' head says these after every change that saved as it should. */
export const SAVED_ON_DEVICE = 'Saved on this device.';
export const SAVING_TO_PROFILE =
  'Saved on this device · saving to cloud profile…';
export const SAVED_TO_PROFILE = 'Saved to this device and cloud profile.';
/** Said each time Settings opens signed in, once the account has answered. */
export const PROFILE_CONNECTED = 'Cloud profile connected.';

/**
 * Whether the head's message only confirms what worked. A touch layout then shows
 * it beside the title for a moment; a line of its own is for what needs
 * reading (offline, a refused save, a sign-in step).
 */
export const isRoutineSave = (message: string) =>
  message === SAVED_ON_DEVICE ||
  message === SAVING_TO_PROFILE ||
  message === SAVED_TO_PROFILE ||
  message === PROFILE_CONNECTED;
