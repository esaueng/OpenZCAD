import { describeFailure, excerpt, httpStatus, rawText } from './plainFailure';

/**
 * Why a shared link did not open, and what the visitor can do. A refusal the
 * encrypted loader worded (`describeRefusal`) is used as it is; a transport
 * failure says whether it was the connection or the server, since "Check
 * your connection" under a 500 sent visitors after the wrong problem.
 */
export function describeShareOpenFailure(
  error: unknown,
  describeRefusal: ((error: unknown) => string) | null,
  online?: boolean
): {
  message: string;
  guidance: string;
  detail?: string;
  /** The same link will be refused again. */
  retryable?: false;
} {
  const plain = describeFailure(error, {
    fallback: 'Could not open the share link.',
    ...(online === undefined ? {} : { online })
  });
  const detail = plain.detail ? { detail: plain.detail } : {};
  // A refused link: the server's own words ("Authentication required.")
  // read as the visitor's fault, and there is nothing for them to sign in to.
  const status = httpStatus(error);
  if (status === 401 || status === 403) {
    const raw = excerpt(rawText(error));
    return {
      message: 'This link no longer works. The owner may have turned it off.',
      guidance: 'Ask the owner for a new link.',
      retryable: false,
      detail: raw ? `${status}: ${raw}` : String(status)
    };
  }
  switch (plain.kind) {
    case 'offline':
      return {
        message: plain.message,
        guidance: 'The link opens once this device is back online.',
        ...detail
      };
    case 'unreachable':
      return {
        message: plain.message,
        guidance:
          'Check your connection and try again. If it keeps failing, OpenZCAD may be down for a moment.',
        ...detail
      };
    case 'server':
    case 'unreadable':
      return {
        message: plain.message,
        guidance:
          'This is not a problem with your connection or the link. If it keeps failing, ask the owner to check the link.',
        ...detail
      };
    default:
      return {
        message: describeRefusal ? describeRefusal(error) : plain.message,
        guidance:
          'Try again. If it keeps failing, ask the owner to check the link.',
        ...detail
      };
  }
}
