import { spawn as nodeSpawn } from 'node:child_process';

/** A connect link exactly as live mode builds it, and nothing else. */
const CONNECT_URL =
  /^https?:\/\/[A-Za-z0-9.:[\]-]+\/agent-connect#[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/;

export interface OpenerCommand {
  command: string;
  args: string[];
}

/**
 * The OS opener for `url`, as a program and an argument list that never
 * passes through a shell: `open` on macOS, `xdg-open` on Linux and the BSDs
 * (only with a graphical session), and on Windows `rundll32` with the URL
 * protocol handler, which is what `start` calls without needing `cmd.exe`
 * and its quoting. Null when this machine has no way to show a browser.
 */
export function openerCommand(
  url: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv
): OpenerCommand | null {
  if (platform === 'darwin') return { command: 'open', args: [url] };
  if (platform === 'win32')
    return {
      command: 'rundll32.exe',
      args: ['url.dll,FileProtocolHandler', url]
    };
  // Without a display, xdg-open falls back to a terminal browser or fails:
  // the connect-code path serves a headless machine better.
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return null;
  return { command: 'xdg-open', args: [url] };
}

export interface OpenerOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  spawn?: typeof nodeSpawn;
  /** How long a still-running opener counts as having launched the browser. */
  settleMs?: number;
}

/**
 * Opens the connect link in the user's browser. Resolves true when the
 * opener started and exited cleanly (or is still running after `settleMs`),
 * false when there is none or it failed. Its output is discarded, so it can
 * never write into the MCP stream on stdout.
 */
export function openInBrowser(
  url: string,
  options: OpenerOptions = {}
): Promise<boolean> {
  if (!CONNECT_URL.test(url))
    return Promise.reject(new Error('Refusing to open an unexpected URL.'));
  const opener = openerCommand(
    url,
    options.platform ?? process.platform,
    options.env ?? process.env
  );
  if (!opener) return Promise.resolve(false);
  const spawn = options.spawn ?? nodeSpawn;
  return new Promise((resolve) => {
    let settled = false;
    const settle = (opened: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(opened);
    };
    let child: ReturnType<typeof nodeSpawn>;
    try {
      child = spawn(opener.command, opener.args, {
        shell: false,
        stdio: 'ignore',
        windowsHide: true
      });
    } catch {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      child.unref();
      settle(true);
    }, options.settleMs ?? 5_000);
    child.once('error', () => settle(false));
    child.once('exit', (code) => settle(code === 0));
  });
}
