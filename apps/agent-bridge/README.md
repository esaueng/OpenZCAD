# openzcad-mcp: the OpenZCAD agent API

A local [Model Context Protocol](https://modelcontextprotocol.io) server that
lets the AI agent of your choice read and edit an OpenZCAD project with the
same validated patch operations and exact-kernel preflight the in-app
assistant uses. Design: [L14 agent API design](../../docs/plans/l14-agent-api-design.md).

It runs on your machine over stdio. It opens no network connection, never
contacts OpenZCAD, and holds no account credentials or keys. It works on
`.openzcad` project files you grant it.

## Install

On macOS or Linux, use Node.js 22.12 or later. In OpenZCAD, find your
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
22.12 or later. In the installation settings, choose your exported project
backup and enter `read`, `preflight` (the default), or `edit` for project
access. The bundle configures the server command for you.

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

The live bridge ([roadmap L21](../../ROADMAP.md#l21)) lets an agent work on
the project open in an OpenZCAD tab instead of a file. The tab runs the same
tools against its open project, through the app's own preview, apply and
undo. `openzcad-mcp --live` relays them over an end-to-end encrypted channel;
it ships with slice B4 of the roadmap row.

To connect:

1. Open the project in OpenZCAD, signed in as its owner or an editor.
2. Ask the agent to connect to OpenZCAD. It opens an `/agent-connect#…` link
   in your browser; an OpenZCAD tab with the project open takes it.
3. The tab's card names the project and the agent's name as the agent reports
   it (not verified). Choose **Read**, **Preflight** (default) or **Edit**,
   then **Approve**. The agent cannot choose or widen its scope.
4. An end-to-end encrypted project asks for consent first, per project. It
   lists what the tools return, including a picture of the view; what the
   agent's model receives cannot be recalled.
5. A pill in the tab shows the connected agent with **Disconnect**, and
   Settings › AI Assistant › Live agents lists it.

If the agent cannot open a browser, choose **Connect an agent with a code**
from the app's command palette and enter the agent's connect code. Compare
the 40-digit code the app shows with the one the agent shows outside its
model, and continue only if they match.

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

- Project grants require POSIX ownership, permissions and no-follow file
  access, as available on macOS and Linux. The server refuses grants on Windows.
- Drawing-sheet operations need the Draw workspace, so only live mode offers
  them; this file server refuses them.
- Text features need the app's fonts, which the server does not load; a
  project with text features may not derive.
- It edits a file, not the open workspace; live mode (above) is how an agent
  reaches the open project.
