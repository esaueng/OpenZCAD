import {
  isAgentScope,
  type AgentRateLimits,
  type AgentScope
} from '@openzcad/agent-api';

/** The deployment `--live` pairs with unless `--origin` names another. */
export const DEFAULT_LIVE_ORIGIN = 'https://beta.zcad.app';

export interface BridgeArguments {
  /** Live mode: relay to the project open in the app instead of files. */
  live: boolean;
  /** Live mode's deployment origin (normalized, no path). */
  origin: string;
  projects: string[];
  scope: AgentScope;
  limits: Partial<AgentRateLimits>;
  help: boolean;
  version: boolean;
}

export const USAGE = `openzcad-mcp — the OpenZCAD agent API (MCP) over stdio

Usage:
  openzcad-mcp --project <file.openzcad> [--project <file>...] [--scope read|preflight|edit]
  openzcad-mcp --live [--origin <deployment URL>]
  openzcad-mcp --version

File mode options:
  --project <path>        A project backup (.openzcad) the agent may use. Repeat
                          for several. Required; nothing else is reachable.
  --scope <scope>         read: list and read projects. preflight (default):
                          also check patches on the exact kernel. edit: also
                          apply checked patches to the file.
  --reads-per-minute <n>  Lower the read limit (default and maximum 120).
  --kernel-per-minute <n> Lower the exact-kernel limit (default and maximum 12).

Live mode options:
  --live                  Work on the project open in the OpenZCAD app instead
                          of files. The agent first calls connect_workspace,
                          which opens the app in your browser; you approve
                          there and choose read, preflight or edit.
  --origin <url>          The OpenZCAD deployment to pair with (default
                          ${DEFAULT_LIVE_ORIGIN}). https only; http only for
                          localhost.

  --help                  Show this text.
  --version               Print the OpenZCAD app version.

The server speaks MCP on stdin and stdout and is started by your agent host.
In file mode it opens no network connection and never contacts OpenZCAD.
In live mode it holds no project, file or account credential: it connects
only to the deployment's relay and carries end-to-end encrypted messages
between your agent and your app tab. Whatever a tool returns is sent by your
agent to its model provider under that provider's terms. In file mode,
applied changes are one undo step ("Apply agent patch") once the file is
imported into OpenZCAD; keep the server and the app on the same release.
`;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * A deployment origin for live mode: an https origin, or plain http on a
 * loopback host (local development and tests). Paths, queries, fragments
 * and credentials are refused rather than dropped.
 */
export function parseLiveOrigin(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('--origin must be a URL such as https://zcad.app.');
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  )
    throw new Error(
      '--origin must be a bare origin, such as https://zcad.app.'
    );
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
  )
    throw new Error('--origin must use https (http only for localhost).');
  return url.origin;
}

function positiveInteger(flag: string, value: string | undefined): number {
  const number = Number(value);
  if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(number))
    throw new Error(`${flag} needs a positive whole number.`);
  return number;
}

/**
 * The first argument of the MCP Bundle manifest's command line. Its host
 * fills every `${user_config.*}` field, so in this mode an empty value or a
 * placeholder left unfilled counts as not given, `--live` takes `true` or
 * `false`, and the flags of the mode not chosen are ignored.
 */
export const MCPB_ARGUMENT = '--mcpb';

function unfilled(value: string): boolean {
  return value === '' || value.startsWith('${user_config.');
}

export function parseBridgeArguments(argv: readonly string[]): BridgeArguments {
  const result: BridgeArguments = {
    live: false,
    origin: DEFAULT_LIVE_ORIGIN,
    projects: [],
    scope: 'preflight',
    limits: {},
    help: false,
    version: false
  };
  const bundle = argv[0] === MCPB_ARGUMENT;
  let scopeSeen = false;
  let originSeen = false;
  let limitsSeen = false;
  let originText: string | null = null;
  for (let index = bundle ? 1 : 0; index < argv.length; index += 1) {
    const flag = argv[index]!;
    const value = () => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--'))
        throw new Error(`${flag} needs a value.`);
      index += 1;
      return next;
    };
    /** A value, or null for a bundle field the user left empty. */
    const field = () => {
      const next = value();
      return bundle && unfilled(next) ? null : next;
    };
    switch (flag) {
      case '--help':
      case '-h':
        result.help = true;
        break;
      case '--version':
        result.version = true;
        break;
      case '--project': {
        const project = field();
        if (project !== null) result.projects.push(project);
        break;
      }
      case '--live':
        if (bundle) {
          const live = field() ?? 'false';
          if (live !== 'true' && live !== 'false')
            throw new Error('--live takes true or false here.');
          result.live = live === 'true';
        } else result.live = true;
        break;
      case '--origin': {
        if (originSeen) throw new Error('--origin may be given once.');
        originSeen = true;
        originText = field();
        break;
      }
      case '--scope': {
        if (scopeSeen) throw new Error('--scope may be given once.');
        const scope = field();
        if (scope === null) break;
        scopeSeen = true;
        if (!isAgentScope(scope))
          throw new Error('--scope must be read, preflight or edit.');
        result.scope = scope;
        break;
      }
      case '--reads-per-minute':
        limitsSeen = true;
        result.limits.readPerMinute = positiveInteger(flag, value());
        result.limits.readBurst = Math.min(30, result.limits.readPerMinute);
        break;
      case '--kernel-per-minute':
        limitsSeen = true;
        result.limits.kernelPerMinute = positiveInteger(flag, value());
        result.limits.kernelBurst = Math.min(4, result.limits.kernelPerMinute);
        break;
      default:
        throw new Error(`Unknown option ${flag}. See --help.`);
    }
  }
  if (result.help || result.version) return result;
  if (bundle) {
    // The manifest passes every field: keep only the chosen mode's.
    if (result.live) {
      result.projects = [];
      result.scope = 'preflight';
      scopeSeen = false;
    } else originText = null;
    originSeen = originText !== null;
  }
  if (originText !== null) result.origin = parseLiveOrigin(originText);
  if (result.live) {
    // The user grants the scope in the app; the open project is the only
    // one a live session reaches, and its limits run in the tab.
    if (result.projects.length > 0)
      throw new Error('--live works on the open project; drop --project.');
    if (scopeSeen)
      throw new Error('--live takes its scope from the app; drop --scope.');
    if (limitsSeen)
      throw new Error(
        '--live uses the app’s rate limits; drop the limit flags.'
      );
    return result;
  }
  if (originSeen) throw new Error('--origin needs --live.');
  if (result.projects.length === 0)
    throw new Error(
      'Grant at least one project with --project <file>, or use --live.'
    );
  return result;
}
