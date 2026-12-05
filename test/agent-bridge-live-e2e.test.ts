/**
 * L21 B4 end to end: spawn `openzcad-mcp --live` (the built bundle in CI,
 * the sources otherwise) against the agent relay's Worker routes and
 * Durable Objects behind a real loopback WebSocket endpoint, and pair it
 * with a Node-side tab that runs the tab's own pipe code. A fake OS opener
 * records the connect link instead of starting a browser. The network
 * tripwire preloaded into the shim allows the relay's address and nothing
 * else.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseAgentChannelFragment } from '@openzcad/crypto/post-quantum';
import worker from '../apps/web/worker/index';
import { parseAgentConnectCode } from '../apps/web/src/lib/agent/relayAgentPipe';
import { encodeSlotId } from '../apps/web/src/lib/agent/relayChannel';
import {
  APP_ORIGIN,
  SESSION_COOKIE,
  connectTab,
  relayEnvironment
} from './support/agent-live-peer';
import {
  startAgentRelayServer,
  type AgentRelayServer
} from './support/agent-relay-server';

const SOURCE_BIN = fileURLToPath(
  new URL('../apps/agent-bridge/bin/openzcad-mcp.mjs', import.meta.url)
);
const DIST = fileURLToPath(
  new URL('../apps/agent-bridge/dist', import.meta.url)
);
const TRIPWIRE = fileURLToPath(
  new URL('./fixtures/network-tripwire.mjs', import.meta.url)
);

type Message = {
  jsonrpc: '2.0';
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

/** A minimal MCP host over the shim's stdio, with server requests too. */
class LiveClient {
  readonly child: ChildProcessWithoutNullStreams;
  stderr = '';
  readonly notifications: Message[] = [];
  readonly serverRequests: Message[] = [];
  /** Responses received, in all. */
  answered = 0;
  private buffer = '';
  private nextId = 1;
  private readonly waiting = new Map<number, (message: Message) => void>();
  private readonly watchers: (() => void)[] = [];
  readonly exited: Promise<number | null>;

  constructor(
    bin: string,
    cwd: string,
    args: string[],
    env: NodeJS.ProcessEnv
  ) {
    this.child = spawn(process.execPath, ['--import', TRIPWIRE, bin, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd,
      env
    });
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (text: string) => {
      this.stderr += text;
      this.wake();
    });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (text: string) => {
      this.buffer += text;
      let newline: number;
      while ((newline = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 1);
        // Every stdout line must be one protocol message.
        const message = JSON.parse(line) as Message;
        if (message.method && message.id !== undefined)
          this.serverRequests.push(message);
        else if (message.method) this.notifications.push(message);
        else {
          this.answered += 1;
          this.waiting.get(message.id as number)?.(message);
          this.waiting.delete(message.id as number);
        }
        this.wake();
      }
    });
    this.exited = new Promise((resolve) => this.child.on('close', resolve));
  }

  private wake() {
    for (const watcher of this.watchers.splice(0)) watcher();
  }

  /** Resolves once `check` holds, re-checked on every output. */
  // The deadline only decides how a failure reads; it is sized for a loaded
  // CI shard and stays inside the suite's 120 s test timeout.
  async until(check: () => boolean, what: string, ms = 60_000) {
    const deadline = Date.now() + ms;
    while (!check()) {
      if (Date.now() > deadline)
        throw new Error(
          `Timed out waiting for ${what}. stderr: ${this.stderr}`
        );
      await new Promise<void>((resolve) => {
        this.watchers.push(resolve);
        setTimeout(resolve, 100);
      });
    }
  }

  send(message: Record<string, unknown>) {
    this.child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`
    );
  }

  request(method: string, params?: unknown): Promise<Message> {
    const id = this.nextId++;
    const answer = new Promise<Message>((resolve) =>
      this.waiting.set(id, resolve)
    );
    this.send({ id, method, params });
    return Promise.race([
      answer,
      this.exited.then((code) => {
        throw new Error(`openzcad-mcp exited (${code}): ${this.stderr}`);
      })
    ]);
  }

  async call(name: string, args: Record<string, unknown> = {}) {
    const response = await this.request('tools/call', {
      name,
      arguments: args
    });
    const result = response.result as {
      content: { text: string }[];
      structuredContent: Record<string, unknown>;
      isError: boolean;
    };
    return { ...result.structuredContent, isError: result.isError } as Record<
      string,
      unknown
    > & { isError: boolean; error?: { code: string; message: string } };
  }

  async toolNames(): Promise<string[]> {
    const response = await this.request('tools/list');
    return (response.result!.tools as { name: string }[]).map(
      (tool) => tool.name
    );
  }

  async initialize(capabilities: Record<string, unknown> = {}) {
    const response = await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities,
      clientInfo: { name: 'l21-e2e', version: '1' }
    });
    this.send({ method: 'notifications/initialized' });
    return response;
  }

  listChanges(): number {
    return this.notifications.filter(
      (message) => message.method === 'notifications/tools/list_changed'
    ).length;
  }

  async close() {
    this.child.stdin.end();
    return this.exited;
  }
}

const packaged = process.env.OPENZCAD_TEST_AGENT_BUNDLE === '1';
const suite = `openzcad-mcp --live through the relay (${packaged ? 'packaged' : 'source'})`;

describe.runIf(process.platform !== 'win32')(
  suite,
  { timeout: 120_000 },
  () => {
    let directory: string;
    let bin: string;
    let opened: string;
    let server: AgentRelayServer;

    const start = (options: { openerFails?: boolean } = {}) =>
      new LiveClient(bin, directory, ['--live', '--origin', server.origin], {
        ...process.env,
        PATH: `${join(directory, 'opener')}:${process.env.PATH ?? ''}`,
        DISPLAY: ':0',
        OPENZCAD_TEST_OPENED: opened,
        OPENZCAD_TEST_OPENER_FAILS: options.openerFails ? '1' : '',
        OPENZCAD_TRIPWIRE_ALLOW: server.origin.replace('http://', '')
      });

    /** The connect link the fake opener received, newest last. */
    const openedLinks = async () =>
      (await readFile(opened, 'utf8').catch(() => ''))
        .split('\n')
        .filter(Boolean);

    beforeAll(async () => {
      directory = await mkdtemp(join(tmpdir(), 'openzcad-mcp-live-'));
      opened = join(directory, 'opened.txt');
      // A stand-in for the OS opener: records its one argument.
      const opener = join(directory, 'opener');
      await mkdir(opener);
      const script = `#!/bin/sh
[ "$#" -eq 1 ] || exit 64
[ -n "$OPENZCAD_TEST_OPENER_FAILS" ] && exit 3
printf '%s\\n' "$1" >> "$OPENZCAD_TEST_OPENED"
`;
      for (const name of ['xdg-open', 'open']) {
        await writeFile(join(opener, name), script);
        await chmod(join(opener, name), 0o755);
      }
      bin = SOURCE_BIN;
      if (packaged) {
        const install = join(directory, 'openzcad-mcp');
        await cp(DIST, install, { recursive: true });
        bin = join(install, 'openzcad-mcp.mjs');
      }
      const { env, relays } = relayEnvironment();
      server = await startAgentRelayServer({
        fetch: worker.fetch,
        env,
        relays,
        appOrigin: APP_ORIGIN,
        sessionCookie: SESSION_COOKIE
      });
    });

    afterAll(async () => {
      await server?.close();
      if (directory) await rm(directory, { recursive: true, force: true });
    });

    it('pairs through the connect link, lists and calls tools, and reports a tab disconnect', async () => {
      const client = start();
      try {
        const init = await client.initialize();
        expect(init.result).toMatchObject({
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: 'openzcad' }
        });
        expect(await client.toolNames()).toEqual(['connect_workspace']);
        const early = await client.call('list_projects');
        expect(early.isError).toBe(true);
        expect(early.error?.code).toBe('not_connected');

        const before = (await openedLinks()).length;
        const connect = await client.call('connect_workspace');
        expect(connect).toMatchObject({
          isError: false,
          status: 'waiting_for_approval'
        });
        const links = await openedLinks();
        expect(links).toHaveLength(before + 1);
        const link = links.at(-1)!;
        expect(link.startsWith(`${server.origin}/agent-connect#`)).toBe(true);
        const pairing = parseAgentChannelFragment(link.split('#')[1]!);
        const slotId = encodeSlotId(pairing.slotId);
        // The secret reaches the browser only, never the agent's transcript.
        const secretText = link.split('.').at(-1)!;
        expect(JSON.stringify(connect)).not.toContain(secretText);
        expect(client.stderr).not.toContain(secretText);
        expect(server.openedSlots).toContain(slotId);

        const tab = await connectTab({
          origin: server.origin,
          slotId,
          secret: pairing.secret
        });
        expect(tab.relay.comparisonCode).toBeNull();
        // The shim forwards its host's initialize first: the card's name.
        expect(await tab.relay.clientInfo).toEqual({
          name: 'l21-e2e',
          version: '1'
        });
        expect(client.listChanges()).toBe(0);
        tab.serve('read');
        await client.until(() => client.listChanges() === 1, 'list_changed');

        const tools = await client.toolNames();
        expect(tools).toContain('list_projects');
        expect(tools).not.toContain('apply_patch');
        expect(tools.at(-1)).toBe('connect_workspace');
        const listed = await client.call('list_projects');
        expect(listed.isError).toBe(false);
        expect(listed.projects).toEqual([
          expect.objectContaining({
            alias: 'open',
            name: 'Bracket',
            version: 7
          })
        ]);
        // A scope refusal comes back from the tab as a tool result too.
        const refused = await client.call('apply_patch', {
          project: 'open',
          expectedVersion: 7,
          proposal: {}
        });
        expect(refused.isError).toBe(true);

        // The user disconnects in the tab.
        tab.relay.pipe.close();
        expect(await tab.relay.closed).toEqual({ reason: 'closed' });
        await client.until(() => client.listChanges() === 2, 'list_changed');
        expect(await client.toolNames()).toEqual(['connect_workspace']);
        const after = await client.call('list_projects');
        expect(after.isError).toBe(true);
        expect(after.error?.message).toMatch(/closed the live session/);
        expect(after.error?.message).toMatch(/connect_workspace/);
      } finally {
        expect(await client.close(), client.stderr).toBe(0);
      }
      expect(client.stderr).toContain('NETWORK-ALLOWED');
      expect(client.stderr).not.toContain('NETWORK-TRIPWIRE');
    });

    it('connects with a code: both ends hold traffic until each confirms the check code', async () => {
      const client = start({ openerFails: true });
      try {
        await client.initialize({ elicitation: {} });
        const connect = await client.call('connect_workspace');
        expect(connect).toMatchObject({
          isError: false,
          status: 'waiting_for_code'
        });
        const slotId = parseAgentConnectCode(
          ` ${connect.connectCode as string} `
        );
        expect(slotId).not.toBeNull();

        const tab = await connectTab({
          origin: server.origin,
          slotId: slotId!,
          secret: null
        });
        const code = tab.relay.comparisonCode;
        expect(code).toMatch(/^\d{5}( \d{5}){7}$/);
        tab.serve('read');

        // The shim asks its user, through the host's own prompt.
        await client.until(
          () => client.serverRequests.length === 1,
          'the elicitation'
        );
        const ask = client.serverRequests[0]!;
        expect(ask.method).toBe('elicitation/create');
        expect(ask.params!.message).toContain(code);
        expect(client.stderr).toContain(code);
        // Unconfirmed on both ends: no tool, and nothing reached the tab.
        expect((await client.call('list_projects')).error?.code).toBe(
          'not_connected'
        );
        expect(await client.toolNames()).toEqual(['connect_workspace']);
        expect(tab.received).toEqual([]);

        client.send({
          id: ask.id,
          result: { action: 'accept', content: { confirm: true } }
        });
        // The shim has confirmed, the tab not yet: still held at the tab.
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(tab.received).toEqual([]);
        expect(client.listChanges()).toBe(0);

        tab.relay.confirm();
        await client.until(() => client.listChanges() === 1, 'list_changed');
        expect(tab.received[0]).toContain('"initialize"');
        const listed = await client.call('list_projects');
        expect(listed.isError).toBe(false);
        tab.relay.pipe.close();
      } finally {
        expect(await client.close(), client.stderr).toBe(0);
      }
      expect(client.stderr).not.toContain('NETWORK-TRIPWIRE');
    });

    it('ends the session when the user declines the check code in the agent host', async () => {
      const client = start({ openerFails: true });
      try {
        await client.initialize({ elicitation: {} });
        const connect = await client.call('connect_workspace');
        const tab = await connectTab({
          origin: server.origin,
          slotId: connect.connectCode as string,
          secret: null
        });
        tab.serve('read');
        await client.until(
          () => client.serverRequests.length === 1,
          'the elicitation'
        );
        client.send({
          id: client.serverRequests[0]!.id,
          result: { action: 'decline' }
        });
        expect((await tab.relay.closed).reason).toBe('peer-closed');
        tab.relay.confirm();
        expect(tab.received).toEqual([]);
        const after = await client.call('list_projects');
        expect(after.error?.message).toMatch(/check code was not confirmed/);
      } finally {
        expect(await client.close(), client.stderr).toBe(0);
      }
    });

    it('refuses a tab that holds the wrong secret', async () => {
      const client = start();
      try {
        await client.initialize();
        await client.call('connect_workspace');
        const link = (await openedLinks()).at(-1)!;
        const pairing = parseAgentChannelFragment(link.split('#')[1]!);
        const wrong = new Uint8Array(pairing.secret);
        wrong[0]! ^= 1;
        await expect(
          connectTab({
            origin: server.origin,
            slotId: encodeSlotId(pairing.slotId),
            secret: wrong
          })
        ).rejects.toMatchObject({ code: 'pairing-failed' });
        await client.until(
          () => /Pairing failed/.test(client.stderr),
          'the pairing refusal'
        );
        const after = await client.call('list_projects');
        expect(after.isError).toBe(true);
        expect(after.error?.message).toMatch(/Pairing failed/);
        // The slot is spent: the right secret cannot use it afterwards.
        await expect(
          connectTab({
            origin: server.origin,
            slotId: encodeSlotId(pairing.slotId),
            secret: pairing.secret
          })
        ).rejects.toMatchObject({ code: 'relay-refused' });
        // Re-pairing works on a fresh slot.
        await client.call('connect_workspace');
        const fresh = parseAgentChannelFragment(
          (await openedLinks()).at(-1)!.split('#')[1]!
        );
        expect(fresh.slotId).not.toEqual(pairing.slotId);
        const tab = await connectTab({
          origin: server.origin,
          slotId: encodeSlotId(fresh.slotId),
          secret: fresh.secret
        });
        tab.serve('read');
        await client.until(() => client.listChanges() === 1, 'list_changed');
        tab.relay.pipe.close();
      } finally {
        expect(await client.close(), client.stderr).toBe(0);
      }
      expect(client.stderr).not.toContain('NETWORK-TRIPWIRE');
    });

    it('refuses a tab claim that is not signed in', async () => {
      const client = start();
      try {
        await client.initialize();
        await client.call('connect_workspace');
        const pairing = parseAgentChannelFragment(
          (await openedLinks()).at(-1)!.split('#')[1]!
        );
        server.signedIn = false;
        await expect(
          connectTab({
            origin: server.origin,
            slotId: encodeSlotId(pairing.slotId),
            secret: pairing.secret
          })
        ).rejects.toMatchObject({ code: 'relay-refused' });
      } finally {
        server.signedIn = true;
        expect(await client.close(), client.stderr).toBe(0);
      }
    });

    it('delivers every answer to a host that reads slowly after closing stdin, then exits', async () => {
      // The shim's stdout is a socket pair, as when a Node host spawns it
      // (writes then complete asynchronously, unlike into a Linux pipe).
      // Its other end is a reader that takes 48 bytes every 400 ms for
      // about 14.6 s from its start (past the 10 s a stall exit would allow
      // after stdin closes, however long the shim takes to start), far
      // slower than the shim writes, then reads the rest at full speed. Every answer must arrive whole, and the shim must
      // still exit on its own once they are out.
      const count = 30_000;
      const reader = spawn(
        'sh',
        [
          '-c',
          `sleep 2.6
i=0
while [ $i -lt 30 ]; do
  dd bs=48 count=1 2>/dev/null
  sleep 0.4
  i=$((i + 1))
done
cat`
        ],
        { stdio: ['pipe', 'pipe', 'ignore'] }
      );
      const chunks: Buffer[] = [];
      reader.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
      const read = new Promise<void>((resolve) =>
        reader.on('close', () => resolve())
      );
      const host = spawn(
        process.execPath,
        ['--import', TRIPWIRE, bin, '--live', '--origin', server.origin],
        {
          cwd: directory,
          stdio: ['pipe', reader.stdin, 'pipe'],
          env: {
            ...process.env,
            OPENZCAD_TRIPWIRE_ALLOW: server.origin.replace('http://', '')
          }
        }
      );
      // Only the shim holds the reader's input now, so it ends with the shim.
      reader.stdin.destroy();
      let stderr = '';
      host.stderr.setEncoding('utf8');
      host.stderr.on('data', (text: string) => (stderr += text));
      const exited = new Promise<number | null>((resolve) =>
        host.on('close', resolve)
      );
      const started = Date.now();
      const lines: Record<string, unknown>[] = [
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'slow', version: '1' }
          }
        },
        { jsonrpc: '2.0', method: 'notifications/initialized' }
      ];
      for (let index = 0; index < count; index += 1)
        lines.push({ jsonrpc: '2.0', id: 10_000 + index, method: 'ping' });
      host.stdin.end(lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
      expect(await exited, stderr).toBe(0);
      expect(Date.now() - started).toBeGreaterThan(10_000);
      await read;
      const received = Buffer.concat(chunks)
        .toString('utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Message);
      const answered = new Set(
        received
          .filter(
            (message) => typeof message.id === 'number' && message.id >= 10_000
          )
          .map((message) => message.id)
      );
      expect(answered.size).toBe(count);
    });
  }
);
