/** Sent as the MCP `instructions` so any agent host can plan with the tools. */
export const AGENT_API_INSTRUCTIONS = `OpenZCAD agent API. You edit parametric CAD projects through the same validated patch operations and exact-kernel preflight the in-app assistant uses.

Workflow:
1. list_projects shows the granted projects, their versions and this server's scope.
2. get_digest returns the exactly derived model: parameters, features, bodies, measured faces and edges with their ids and hashes, and editable dimensions. Plan from it; get_document returns the full canonical document when you need more.
3. get_patch_schema returns the proposal schema. A proposal lists operations; reference bodies, features, faces and edges only by ids and hashes from the digest, and use localId aliases for results created earlier in the same proposal.
4. preflight_patch checks a proposal on the exact kernel without writing anything and reports how every body changes, or why it was refused.
5. apply_patch (edit scope only) checks the proposal again and commits it as one undoable step. Pass the expectedVersion you planned against; if the project moved, read it again.

Or edit the history as text: get_history_text returns the whole feature history as OpenZCAD history text; change values, names and order, delete steps or add primitives, and send the whole text to preflight_history_text or apply_history_text with the version it came from. Problems come back with their line and column.

A refusal is final for that proposal: fix the cause it names instead of retrying unchanged. Calls are rate limited, and the exact kernel runs one call at a time.`;

/**
 * Sent by a live session (the project open in the app tab, L21): the file
 * workflow plus what only the open workspace can answer.
 */
export const AGENT_API_LIVE_INSTRUCTIONS = `${AGENT_API_INSTRUCTIONS}

This is a live session: you work on the one project open in the user's OpenZCAD tab (alias "open"), beside the user. Preflight shows your candidate in their viewport, and an applied change is one undo step in their history.
- get_selection returns what the user has selected, by the ids and hashes the digest and patch operations use: resolve "these edges" or "this face" with it.
- get_view_image returns the user's current view as a PNG image.
- undo_agent_change (edit scope) undoes your own newest change while it is still the newest step in the history; after the user has edited since, it refuses with conflict.
- Drawing-sheet operations work while the user has the sheet open in Draw; get_digest then includes the sheet's views and edges as "drawing".
The user comes first: while they are working, calls answer busy with retryAfterMs. If the user opens another project the session answers paused for good.`;
