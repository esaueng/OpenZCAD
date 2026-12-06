# openzcad-mcp: the OpenZCAD agent API

A local [Model Context Protocol](https://modelcontextprotocol.io) server that
lets the AI agent of your choice read and edit an OpenZCAD project with the
same validated patch operations and exact-kernel preflight the in-app
assistant uses. Design: [L14 agent API design](../../docs/plans/l14-agent-api-design.md).

It runs on your machine over stdio and has two modes:

- **File mode** (`--project`) works on `.openzcad` project files you grant
  it. It opens no network connection, never contacts OpenZCAD, and holds no
  account credentials or keys.
- **Live mode** (`--live`) connects the agent to the project open in your
  OpenZCAD tab, through an end-to-end encrypted relay. See
  [Live mode](#live-mode).

## Install

Use Node.js 22.12 or later: on macOS or Linux for file mode, and also on
Windows for live mode. In OpenZCAD, find your
app version under **Settings → Advanced → About this build**. Download the
matching `openzcad-mcp-<version>.tar.gz` or `openzcad-mcp-<version>.mcpb`
from [GitHub Releases](https://github.com/esaueng/OpenZCAD/releases), along
with `openzcad-mcp-<version>.sha256`. Check that the source commit in the
release notes starts with the commit shown in **About this build**. Commits
with the same app version can use different Remus kernel pins. If the commits
differ, build from the checkout for your app's commit to use its exact kernel.
Compare the downloaded file's hash with its line in the checksum file before
installing:

```sh
shasum -a 256 openzcad-mcp-<version>.tar.gz
# For the MCP Bundle, use the .mcpb filename instead.
```

Replace `<version>` with the version you downloaded.

### Tarball

Extract the archive with `tar -xzf openzcad-mcp-<version>.tar.gz`. Move the
whole extracted directory to the location you want to keep it in. Run
`node /path/to/openzcad-mcp-<version>/openzcad-mcp.mjs --version` to confirm
it matches the app, then use that launcher path in the configuration below.

### MCP Bundle

Open the `.mcpb` file in an MCP Bundle-compatible host that supports Node.js
22.12 or later. In the installation settings, either turn on **Live mode**
(and change the OpenZCAD address if you do not use `https://beta.zcad.app`),
or leave it off, choose your exported project backup and enter `read`,
`preflight` (the default), or `edit` for project access. The bundle
configures the server command for you.

### Build from source

From a checkout, run `pnpm install --frozen-lockfile` and
`pnpm --filter @openzcad/agent-bridge build`. You can move the resulting
`apps/agent-bridge/dist` directory anywhere and run its launcher with Node.js.
For source development, point your host at
`apps/agent-bridge/bin/openzcad-mcp.mjs`.

## Use

1. In OpenZCAD, export the project: **File → Export project**. An encrypted
   project is decrypted in your browser for the export, exactly as a manual
   backup is.
2. Make the file yours alone if it is not already: `chmod go-w Block.openzcad`.
   The server refuses a file another user owns or can write, or one under any folder
   its group or other users can write (unless the folder has the sticky bit, as `/tmp` does)
   or that another account owns.
   It checks again on every read and write, and refuses a file that was moved
   or replaced by a link after it started.
3. Configure the project and scope in your MCP Bundle settings, or add the
   standalone launcher to your MCP host's configuration:

   ```json
   {
     "mcpServers": {
       "openzcad": {
         "command": "node",
         "args": [
           "/path/to/openzcad-mcp/openzcad-mcp.mjs",
           "--project",
           "/path/to/Block.openzcad",
           "--scope",
           "edit"
         ]
       }
     }
   }
   ```

4. Ask your agent for the change. When it is done, import the file into
   OpenZCAD with **Import project** on the projects screen (or File → Import project…). The agent's change is one undo step, labelled
   **Apply agent patch**.

## Scope

Granted on the command line, never requested by the agent:

| `--scope`             | Tools                                                                      |
| --------------------- | -------------------------------------------------------------------------- |
| `read`                | `list_projects`, `get_document`, `get_digest`, `get_patch_schema`          |
| `preflight` (default) | `read` plus `preflight_patch`, which checks a patch and writes nothing     |
| `edit`                | `preflight` plus `apply_patch`, the only tool that writes the project file |

Only the files named with `--project` are reachable; tools address them by
alias or project id, never by path.

## Limits

One exact-kernel job runs at a time and one more may wait. Each server
process allows 120 read calls and 12 exact-kernel calls a minute (bursts of 30
and 4); `--reads-per-minute` and `--kernel-per-minute` can lower these. A
request line is at most 2 MiB, `get_document` at most 4 MiB. A derivation is
asked to stop after 120 s; one kernel operation cannot be interrupted, so a
very large one can run longer, but a call past its budget never writes.

## Privacy

Whatever a tool returns — the document, the digest, preflight reports — goes
from your agent to its model provider under that provider's terms. OpenZCAD
does not choose or reach that provider. The in-app assistant's consent dialog
does not apply here: granting a file to an agent is that consent.

## Live mode

Live mode ([roadmap L21](../../ROADMAP.md#l21)) lets an agent work on the
project open in your OpenZCAD tab instead of on a file. The tab runs the
tools on its open project, through the app's own preview, apply and undo.
`openzcad-mcp --live` only carries messages: it loads no kernel and holds no
project, file grant or account credential, so it also runs on Windows.

### Set up

Add the launcher to your MCP host's configuration with `--live`. Add
`--origin` if you do not use the default deployment, `https://beta.zcad.app`:
for example `https://zcad.app` or your self-hosted address. Only `https`
origins are accepted (plain `http` only for `localhost`).

```json
{
  "mcpServers": {
    "openzcad": {
      "command": "node",
      "args": [
        "/path/to/openzcad-mcp/openzcad-mcp.mjs",
        "--live",
        "--origin",
        "https://zcad.app"
      ]
    }
  }
}
```

### Connect

1. Open the project in OpenZCAD, signed in as its owner or an editor.
2. Ask your agent to connect. Until it does, its only OpenZCAD tool is
   `connect_workspace`.
3. `connect_workspace` opens a relay slot and opens
   `<origin>/agent-connect#…` in your default browser. The part after `#` is a
   one-time 256-bit pairing secret. Browsers never send it to the server, and
   the agent's model never sees it: the tool's answer does not contain it.
   The link reaches your browser as a program argument, so process auditing
   on your own machine (Windows command-line logging, say) can record it;
   it is good for one connection only and expires unclaimed after 5 minutes.
   An OpenZCAD tab that has a project open and no other connection
   request waiting takes the link. If none does, the tab the link opened
   keeps it and shows the card once a project is open there.
4. The tab's card names the project and the agent's name as the agent
   reports it (not verified). Choose what the agent may do, **Read**,
   **Preflight** (the default) or **Edit**, then **Approve**. The agent never
   chooses or widens its own scope.
5. An end-to-end encrypted project also needs your consent before the
   agent's session starts; OpenZCAD asks for it the first time, and again
   after you revoke it. It is per project and separate from the AI
   Assistant's consent. It lists what the tools return, including a picture
   of the view; what the agent's model receives cannot be recalled.
   Settings › Encryption › Local agent access revokes it.
6. A pill in the tab shows the connected agent with **Disconnect**, and
   Settings › AI Assistant › Live agents lists it.
7. The agent's tool list then changes to the tools you allowed
   (`notifications/tools/list_changed`). `connect_workspace` stays listed so
   the agent can connect again after a session ends.

**Connect with a code.** When no browser can be opened (a headless or remote
machine), `connect_workspace` answers with a short connect code instead. The
agent shows it to you, and you enter it in OpenZCAD under **Connect an agent
with a code** in the command palette. That code passes through the agent's
model provider, so this path also has you compare a 40-digit check code:
OpenZCAD shows one and offers **Approve** only after you click **Codes
match**, and your agent host asks you to confirm the one it received (an MCP
elicitation prompt, which the model cannot answer for you; the code is also
written to the server's log). Confirm on both sides only if the two codes
match exactly. Nothing reaches the project before both sides confirm. A host
without elicitation support cannot use this path.

A session ends when you disconnect in the app, sign out or close the tab,
lose edit access, or revoke the agent's consent on an encrypted project;
after 30 minutes without traffic; or when the account's relay allowance runs
out. Opening another project pauses it (see below). The agent's next call then fails with a message that says
why, and it can call `connect_workspace` again.

### What the relay can see

The connection goes through the deployment's relay (a Durable Object on its
Worker). Messages are end-to-end encrypted between this process and your tab
(hybrid P-256 + ML-KEM-768 key exchange, AES-256-GCM; see the
[channel protocol](../../docs/plans/l21-agent-channel-protocol.md)), and the
relay forwards them without storing or logging them. It can see:

- the slot id, and the network address that opened it;
- the account that claimed the slot from the tab;
- when each end connected and disconnected;
- the size and time of every message.

It cannot read or change the messages, and it never receives the pairing
secret. Relay traffic counts against your plan: one live session at a time
and 1 GiB a month on Free, three sessions and 10 GiB a month on Premium.
Whatever a tool returns still goes from your agent to its model provider,
as in file mode.

This process connects only to the configured deployment's relay route. It
replaces every other network API with a refusal.

### Live-only tools

A live session serves one project, under the alias `open`, with the scope the
user chose in the app. It also lists tools that need the open workspace; the
file server never lists them:

| Tool                | Scope     | Does                                                                                                                                                                                                                         |
| ------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_selection`     | read      | The user's selection: features, bodies, and faces and edges by the topology ids, hashes and exact references that `get_digest` lists and patch operations take, in pick order.                                               |
| `get_view_image`    | read      | The user's current view, drawn offscreen without moving it, as an MCP PNG image: longer side at most 1024 px, at most 2 MiB (refused rather than sent larger). Refused while there is no model or the viewport is not shown. |
| `undo_agent_change` | edit      | Undoes the session's own newest applied change through the app's Undo. Refused with `conflict`, changing nothing, once the user has edited, undone or redone anything since.                                                 |
| Drawing operations  | preflight | `preflight_patch` and `apply_patch` accept drawing-sheet proposals while the user has the sheet open in Draw; `get_digest` then includes it as `drawing`. Otherwise they are refused with that reason.                       |

Every live call answers `busy` with `retryAfterMs` while the user is working
(a gesture, a typed value or a check, an edit session, a tool, a preview,
a rebuild); a plain face or edge selection does not count, so the agent can
read it. Once the user opens another project, every call answers `paused`.
The rate limits above apply unchanged.

## Limitations

- File-mode project grants require POSIX ownership, permissions and
  no-follow file access, as available on macOS and Linux. The server refuses
  grants on Windows; live mode works there.
- Drawing-sheet operations need the Draw workspace, so only live mode offers
  them; this file server refuses them.
- Text features need the app's fonts, which the server does not load; a
  project with text features may not derive.
- File mode edits a file, not the open workspace; live mode (above) is how
  an agent reaches the open project.
