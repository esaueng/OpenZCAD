import {
  AGENT_API_INSTRUCTIONS,
  McpSession,
  createAgentApi,
  serveMcpLines
} from '@openzcad/agent-api';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import { preflightCadPatch } from '../../web/src/lib/aiPatchPreflight';
import type { BridgeArguments } from './args';
import { FileWorkspace, openGrants } from './fileWorkspace';
import { installNetworkGuard, type BridgeIo } from './main';

/** File mode: the granted project files, served on the exact kernel. */
export async function runFileMode(
  args: BridgeArguments,
  version: string,
  io: BridgeIo
): Promise<number> {
  installNetworkGuard();
  let grants;
  try {
    grants = await openGrants(args.projects);
  } catch (error) {
    io.stderr.write(`openzcad-mcp: ${(error as Error).message}\n`);
    return 2;
  }
  const workspace = new FileWorkspace(grants, (resolveSourceBytes) =>
    createExactKernelAdapter({ resolveSourceBytes })
  );
  const api = createAgentApi({
    workspace,
    preflight: preflightCadPatch,
    scope: args.scope,
    limits: args.limits
  });
  const session = new McpSession({
    api,
    serverInfo: { name: 'openzcad', version },
    instructions: AGENT_API_INSTRUCTIONS,
    log: (message) => io.stderr.write(`openzcad-mcp: ${message}\n`)
  });
  io.stderr.write(
    `openzcad-mcp: serving ${grants.map((grant) => grant.alias).join(', ')} with ${args.scope} scope\n`
  );
  try {
    await serveMcpLines(
      io.stdin as AsyncIterable<Uint8Array | string>,
      (line) => io.stdout.write(line),
      session
    );
  } finally {
    await workspace.dispose();
  }
  return 0;
}
