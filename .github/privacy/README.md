# History privacy checks

`history-privacy` prevents replaced Git objects and removed identifiers from
entering protected history. It supplements `commit-privacy` and secret scanning.

## What is inspected

- Incoming raw commits: authors, committers, messages, signatures and merge parents.
- Every newly reachable tree and blob, including filenames, binary data and files
  deleted again before the branch tip.
- Annotated and nested tags and incoming branch/tag names.
- Raw binary tree references, including submodule/gitlink targets that Git's
  object traversal deliberately does not follow. Submodules are never fetched.
- Fingerprints of objects replaced by both October 16, 2026 redaction passes.
- Full-length textual references to those replaced object IDs, including pins.

The blocked-object ledger is the union for all six public Esau repositories.
A dependency pin or gitlink cannot point at another project's retired object
merely because that object is absent from this repository's object database.
The policy requires the complete public-repository scope.

The baseline is an audited, immutable clean commit recorded in `policy.json`.
Incoming history is compared to that fixed commit, rather than trusting the
previous push tip, PR commit-list limits, replace refs, or retained PR/cache refs.
Manual dispatch and the daily audit inspect all advertised owner branches and
tags, including baseline ancestry. The daily default-branch run also detects
old branches/tags whose own history lacks the new push workflow.
Missing objects, shallow history, invalid policy and missing/mismatched
keys fail verification.

`blocked-history.bin` contains sorted 32-byte SHA-256 fingerprints of **old object
IDs**, not the original IDs or their contents. Its checksum and count are recorded
in the policy. This avoids publishing pointers to removed GitHub objects.

Removed identifiers remain in the operator's local private denylist. Public
policy entries contain lengths and domain-separated HMAC-SHA256 fingerprints of
each case-folded byte string and its two-byte prefix. The random 256-bit key is
the protected `history-privacy` environment secret `HISTORY_PRIVACY_HMAC_KEY`. Short prefixes are
recovered in memory using the key; efficient prefix searches select candidates
for full HMAC comparison. Neither private strings nor the key are committed.
Do not replace keyed fingerprints with unsalted hashes of private identifiers.

## Trust and merge enforcement

Both audit jobs check out the immutable `github.workflow_sha` of the trusted
workflow on protected `main`. Scanner and policy changes follow the same
review and merge protections as the workflow. PR events use
`pull_request_target` for PRs into `main`, so incoming code cannot change
the audit.
The privileged workflow has no `push` or `merge_group` trigger. A separate,
unprivileged requester runs those events; its completion triggers the audit from
the default branch through `workflow_run`. The audit trusts only GitHub event
metadata for the exact owner-repository head and requester workflow path (with
or without GitHub's ref suffix); it
ignores requester conclusions, outputs and artifacts. Every push request audits
all advertised owner branches/tags as well as the originally requested head, so
annotated-tag objects and their metadata cannot be lost by event peeling.
The requester runs for pushes to `main`, tag pushes and merge-queue candidates.
Same-repository PR updates and retargets to `main` go through a read-only
admission job. Each new audit run cancels the previous one for that PR. Edits
limited to title or description skip admission and leave active runs in place.
An external PR gets no App verdict until a maintainer reviews
its exact head and runs **History privacy** from `main` with `audit_pr` set to
the PR number and `audit_head` set to the full reviewed SHA. A changed head
requires fresh authorization.

PR admission caps commits beyond the PR base at 512 and the incoming Git pack
at 256 MiB. Objects newly reachable from the PR head relative to the base and
policy baseline are limited to 75,000 objects, 32 MiB per object and 4 GiB
total inflated bytes. Admission runs without protected secrets. The protected
job rechecks the exact head and the same limits on its fresh fetch. The PR
privacy scan still checks the range from the policy baseline. The scheduled
full owner-ref audit and the merge queue keep their existing scan scope.
Incoming Git objects are fetched into a fresh bare repository as data. The audit
never checks out incoming trees, runs their programs, installs their dependencies,
loads their configuration or uploads their contents as artifacts. Git subprocesses
do not inherit the HMAC key or API token.

The job publishes a separate `history-privacy` check explicitly on the PR head
(or merge-group candidate). This matters because `pull_request_target` itself
runs on the default-branch SHA. The workflow job is named
`history-privacy-audit` to distinguish it from the required head check.

Require both `history-privacy` and `commit-privacy` from the dedicated **Esau History Privacy** GitHub App
in protected-main status checks, alongside all existing checks. The App has only
checks write and mandatory metadata read access, installed on these six public
repositories. Its job token is restricted to the current repository and revoked
after use. An Actions-app check with the same name cannot satisfy either binding.
The protected History workflow publishes the authoritative identity verdict
using pinned policy/code. The read-only `commit-privacy.yml` convenience check
that repeated it on every pull-request push was removed; it could never satisfy
the App-bound requirement.
Read-only metadata API requests use the Actions token with contents and pull
requests read permission. Check publication uses the dedicated App token.

Provision the HMAC key and `HISTORY_PRIVACY_APP_PRIVATE_KEY` only as environment
secrets, and `HISTORY_PRIVACY_APP_CLIENT_ID` as a repository variable. The
`history-privacy` environment must use **selected branches and tags**, allowing
only branch `main`. Remove any remaining bootstrap tag exception. Do not allow
arbitrary protected branches, tag patterns, or merge-queue branches to access
these credentials.
Delete the superseded repository-level HMAC secret after migration.

Keep admin enforcement enabled and force pushes disabled. Preserve active merge
queues and their existing review rules. Provision credentials and verify a real
App-published passing audit before enforcing the App-specific required check.

A maintainer dispatch from `main` with just `audit_head` can also audit an exact
owner commit or merge-group candidate. A dispatch without inputs audits all
owner refs.
Regenerate keyed fingerprints when rotating the key; do not rotate only
the secret. A new redaction must add the replaced objects to the blocked set and
extend local denylist coverage before refreshing the public policy.

## Validation and limits

Run `python3 -m unittest discover -s .github/privacy -p 'test_*.py'`.
Tests use synthetic identifiers and disposable Git repositories only. They do not
require the production key. Local full-history verification can use
`history_privacy.py --repo REPO --head FULL_SHA --full` with the key provided only
through the environment.

CI checks run after GitHub receives a push. Required checks protect merging into
`main`; they cannot retract a public branch/tag upload or replace a server-side
pre-receive hook. Keep the local Git privacy guard installed and verified before
every push. These checks cover known removed identifiers and replaced objects;
they do not infer every possible new secret, encoded representation, or private
identifier. Existing general secret scans continue to serve that separate role.
