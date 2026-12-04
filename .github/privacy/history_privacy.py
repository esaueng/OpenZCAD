#!/usr/bin/env python3
"""Inspect Git objects as data; never check out or execute incoming code."""

import argparse
from contextlib import contextmanager
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request

OID = re.compile(r"[0-9a-f]{40}")
HEX256 = re.compile(r"[0-9a-f]{64}")
OBJECT_REFERENCE = re.compile(rb"(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])")
CHUNK = 1024 * 1024
PR_MAX_COMMITS = 512
PR_MAX_PACK_BYTES = 256 * CHUNK
PR_MAX_OBJECTS = 75_000
PR_MAX_OBJECT_BYTES = 32 * CHUNK
PR_MAX_INFLATED_BYTES = 4 * 1024 * CHUNK
PUBLIC_REPOSITORIES = tuple(sorted((
    "esaueng/remus", "esaueng/OpenZCAD", "esaueng/OpenFEA",
    "esaueng/OpenLattice3D", "esaueng/glimpse", "esaueng/isitjunk",
)))


class PrivacyError(Exception):
    """Errors intentionally contain no incoming content or identifiers."""


def fingerprint(key, domain, value):
    return hmac.digest(key, domain + b"\0" + value, "sha256").hex()


class Policy:
    def __init__(self, path, key):
        try:
            data = json.loads(Path(path).read_text(encoding="utf-8"))
            self.key = bytes.fromhex(key)
            if len(self.key) != 32 or data["version"] != 1:
                raise ValueError()
            if data["object_ledger_scope"] != list(PUBLIC_REPOSITORIES):
                raise ValueError()
            if not hmac.compare_digest(data["verification_digest"], fingerprint(self.key, b"key", b"history-privacy-v1")):
                raise ValueError()
            self.baseline = data["baseline"]
            if not OID.fullmatch(self.baseline):
                raise ValueError()
            blocked = Path(path).with_name("blocked-history.bin").read_bytes()
            if (len(blocked) % 32 or not blocked or
                    hashlib.sha256(blocked).hexdigest() != data["blocked_file_sha256"] or
                    len(blocked) // 32 != data["blocked_object_count"]):
                raise ValueError()
            self.blocked = {blocked[i:i + 32] for i in range(0, len(blocked), 32)}
            if len(self.blocked) != data["blocked_object_count"]:
                raise ValueError()
            tokens = data["identifiers"]
            if not tokens:
                raise ValueError()
            wanted = {}
            for token in tokens:
                length = token["length"]
                if (not isinstance(length, int) or not 3 <= length <= 4096 or
                        not HEX256.fullmatch(token["digest"]) or
                        not HEX256.fullmatch(token["prefix_digest"])):
                    raise ValueError()
                wanted.setdefault(token["prefix_digest"], []).append(token)
            # Only two-byte candidate prefixes are recovered, using the secret
            # key. The public policy never contains private strings or old OIDs.
            self.prefixes = {}
            for number in range(65536):
                prefix = number.to_bytes(2, "big")
                digest = fingerprint(self.key, b"prefix", prefix)
                if digest in wanted:
                    self.prefixes[prefix] = wanted.pop(digest)
            if wanted:
                raise ValueError()
            self.find = re.compile(b"(?=(" + b"|".join(re.escape(p) for p in self.prefixes) + b"))")
            self.overlap = max(42, max(t["length"] for t in tokens)) - 1
        except (KeyError, TypeError, ValueError, OSError, OverflowError):
            raise PrivacyError("Privacy policy or secret key is missing, invalid, or mismatched.") from None

    def check_oid(self, oid):
        if not OID.fullmatch(oid):
            raise PrivacyError("Invalid Git object ID.")
        if hashlib.sha256(oid.encode("ascii")).digest() in self.blocked:
            raise PrivacyError("Reintroduced Git object from redacted history; details withheld.")

    def check(self, data):
        folded = data.lower()
        for reference in OBJECT_REFERENCE.finditer(folded):
            if hashlib.sha256(reference[0]).digest() in self.blocked:
                raise PrivacyError("Reference to a replaced Git object found; details withheld.")
        for match in self.find.finditer(folded):
            for token in self.prefixes[match[1]]:
                candidate = folded[match.start():match.start() + token["length"]]
                if len(candidate) == token["length"] and hmac.compare_digest(
                        fingerprint(self.key, b"value", candidate), token["digest"]):
                    raise PrivacyError("Removed identifier found in incoming Git data; details withheld.")


def git_environment():
    # Do not pass the fingerprint key or API token to Git subprocesses.
    env = {k: v for k, v in os.environ.items()
           if k not in ("HISTORY_PRIVACY_HMAC_KEY", "GH_TOKEN", "GH_READ_TOKEN")}
    env.update(GIT_NO_REPLACE_OBJECTS="1", GIT_NO_LAZY_FETCH="1", GIT_TERMINAL_PROMPT="0")
    return env


def git(repo, *args, data=None):
    result = subprocess.run(["git", "-C", str(repo), *args], input=data,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=git_environment())
    if result.returncode:
        raise PrivacyError("Git history is unavailable or incomplete; verification refused.")
    return result.stdout


@contextmanager
def stream_git(repo, *args, stdin):
    # File-backed input avoids bidirectional pipe deadlocks. Never log output
    # from Git except values already checked by the caller.
    with subprocess.Popen(["git", "-C", str(repo), *args], stdin=stdin, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, env=git_environment()) as process:
        try:
            yield process.stdout
            if process.wait():
                raise PrivacyError("Git history is unavailable or incomplete; verification refused.")
        finally:
            if process.poll() is None:
                process.kill()


class TreeScanner:
    """Check binary tree references, including gitlinks omitted by rev-list."""

    def __init__(self, policy):
        self.policy = policy
        self.pending = b""

    def feed(self, block, final=False):
        self.pending += block
        offset = 0
        while True:
            end = self.pending.find(b"\0", offset)
            if end < 0 or len(self.pending) < end + 21:
                break
            entry = self.pending[offset:end].split(b" ", 1)
            if len(entry) != 2 or not re.fullmatch(rb"[0-7]{5,6}", entry[0]) or not entry[1]:
                raise PrivacyError("Invalid Git tree entry; verification refused.")
            # Trees store raw 20-byte IDs. Submodule targets need not exist in
            # this repository, so inspect the ID without following the gitlink.
            self.policy.check_oid(self.pending[end + 1:end + 21].hex())
            offset = end + 21
        self.pending = self.pending[offset:]
        if final and self.pending:
            raise PrivacyError("Truncated Git tree entry; verification refused.")


@contextmanager
def object_requests(repo, heads, excludes, max_objects=None):
    if not heads:
        raise PrivacyError("No history selected for verification.")
    for oid in [*heads, *excludes]:
        if not OID.fullmatch(oid):
            raise PrivacyError("Invalid Git range.")
    if git(repo, "rev-parse", "--is-shallow-repository").strip() != b"false":
        raise PrivacyError("Shallow history cannot be verified.")
    # Explicitly include annotated tags (including nested tags), even if Git's
    # revision traversal peels them before emitting its object list.
    explicit = set()
    for head in heads:
        oid = head
        seen = set()
        while True:
            if oid in seen:
                raise PrivacyError("Invalid tag chain.")
            seen.add(oid)
            explicit.add(oid.encode("ascii") + b"\n")
            kind = git(repo, "cat-file", "-t", oid).strip()
            if kind != b"tag":
                if kind != b"commit":
                    raise PrivacyError("References must resolve to commits.")
                break
            # Only owner-ref audits accept tag heads. Inspect tag contents in
            # the same streaming pass as all other objects.
            tag = git(repo, "cat-file", "tag", oid)
            target = tag.partition(b"\n")[0].removeprefix(b"object ")
            oid = target.decode("ascii")
            if not OID.fullmatch(oid):
                raise PrivacyError("Invalid tag target.")
    with tempfile.TemporaryFile() as revisions, tempfile.TemporaryFile() as requests:
        for oid in [*heads, *("^" + oid for oid in excludes)]:
            revisions.write(oid.encode("ascii") + b"\n")
        revisions.seek(0)
        requests.writelines(sorted(explicit))
        count = len(explicit)
        with stream_git(repo, "rev-list", "--objects", "--no-object-names", "--stdin",
                        stdin=revisions) as objects:
            for line in objects:
                if line not in explicit:
                    count += 1
                    if max_objects is not None and count > max_objects:
                        raise PrivacyError("PR object count exceeds the admission limit.")
                    requests.write(line)
        requests.seek(0)
        yield requests


def scan(repo, policy, heads, excludes=(), refs=()):
    for ref in refs:
        policy.check(ref.encode("utf-8"))
    count = 0
    with object_requests(repo, heads, excludes) as requests, tempfile.TemporaryFile() as input_file:
        # Separate descriptors keep cat-file's input and our verification of
        # its response order independent.
        for line in requests:
            policy.check_oid(line.rstrip(b"\n").decode("ascii"))
            input_file.write(line)
        input_file.seek(0)
        requests.seek(0)
        with stream_git(repo, "cat-file", "--batch", stdin=input_file) as objects:
            for line in requests:
                header = objects.readline().split()
                if len(header) != 3 or header[0] != line.strip() or header[1] not in (b"commit", b"tree", b"blob", b"tag"):
                    raise PrivacyError("Git object could not be read completely.")
                remaining = int(header[2])
                tail = b""
                tree = TreeScanner(policy) if header[1] == b"tree" else None
                while remaining:
                    block = objects.read(min(CHUNK, remaining))
                    if not block:
                        raise PrivacyError("Truncated Git object; verification refused.")
                    remaining -= len(block)
                    joined = tail + block
                    policy.check(joined)
                    tail = joined[-policy.overlap:]
                    if tree is not None:
                        tree.feed(block)
                if tree is not None:
                    tree.feed(b"", final=True)
                if objects.read(1) != b"\n":
                    raise PrivacyError("Invalid Git object framing.")
                count += 1
    return count


def pr_target(name, event):
    if name == "pull_request_target":
        pr = event["pull_request"]
        if (pr["head"]["repo"]["id"] != int(os.environ["GITHUB_REPOSITORY_ID"])
                or pr["base"]["ref"] != "main"):
            raise PrivacyError("External PR requires exact-head approval.")
        return pr
    if name != "workflow_dispatch" or not event.get("inputs", {}).get("audit_pr"):
        return None
    inputs = event["inputs"]
    number, head = inputs["audit_pr"], inputs.get("audit_head", "")
    if not re.fullmatch(r"[1-9][0-9]{0,9}", number) or not OID.fullmatch(head):
        raise PrivacyError("Approval requires a PR number and a full commit ID.")
    pr = api("GET", "/pulls/" + number)
    if pr["state"] != "open" or pr["base"]["ref"] != "main" or pr["head"]["sha"] != head:
        raise PrivacyError("Approved PR head is stale or ineligible.")
    return pr


def select_event(name, event, default_head):
    pr = pr_target(name, event)
    if pr is not None:
        return [pr["head"]["sha"]], [pr["head"]["ref"]], pr["head"]["sha"]
    if name == "workflow_run":
        run = event["workflow_run"]
        # Use only GitHub's event envelope. Never trust requester artifacts,
        # outputs, checkout code, a supplied repository URL, or its conclusion.
        if (run["event"] not in ("push", "merge_group") or
                run["path"].split("@", 1)[0] != ".github/workflows/history-privacy-request.yml" or
                run["head_repository"]["full_name"].lower() != os.environ["GITHUB_REPOSITORY"].lower()):
            raise PrivacyError("Untrusted audit request; verification refused.")
        head = run["head_sha"]
        return [head], [run["head_branch"]] if run.get("head_branch") else [], head
    if name in ("workflow_dispatch", "schedule"):
        head = event.get("inputs", {}).get("audit_head") or default_head
        if not OID.fullmatch(head):
            raise PrivacyError("Invalid audit target.")
        return [head], [], head
    # Branch-controlled push/merge_group definitions never receive credentials.
    raise PrivacyError("Unsupported privileged event; verification refused.")


def api(method, path, body=None):
    repository = os.environ["GITHUB_REPOSITORY"]
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repository):
        raise PrivacyError("Invalid repository context.")
    request = urllib.request.Request("https://api.github.com/repos/" + repository + path,
                                     data=json.dumps(body).encode("utf-8") if body is not None else None,
                                     method=method, headers={
                                         "Authorization": "Bearer " + os.environ["GH_READ_TOKEN" if method == "GET" else "GH_TOKEN"],
                                         "Accept": "application/vnd.github+json",
                                         "X-GitHub-Api-Version": "2022-11-28"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)
    except (urllib.error.URLError, ValueError):
        raise PrivacyError("GitHub check result could not be published; retry required.") from None


def audit_all_refs(name, event):
    # Push request payloads can peel annotated tags to their commits. Fetch all
    # owner refs so tag objects, tagger metadata and signatures are still scanned.
    return ((name in ("workflow_dispatch", "schedule") and not event.get("inputs", {}).get("audit_head"))
            or (name == "workflow_run" and event["workflow_run"]["event"] == "push"))


def prepare_repo(directory):
    repository = os.environ["GITHUB_REPOSITORY"]
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repository):
        raise PrivacyError("Invalid repository context.")
    git(directory, "init", "--bare", "--quiet", ".")
    git(directory, "remote", "add", "origin", "https://github.com/" + repository + ".git")


def fetch_oid(repo, oid, *, bounded=False):
    if not OID.fullmatch(oid):
        raise PrivacyError("Invalid fetch target.")
    args = ["-c", "protocol.file.allow=never", "-c", "protocol.ext.allow=never",
            "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "origin", oid]
    if not bounded:
        git(repo, *args)
        return

    import resource

    # Keep incoming data packed even for a small fetch. The OS stops index-pack
    # as it writes the pack, including any bases appended to fix a thin pack.
    def limit_pack_file():
        resource.setrlimit(resource.RLIMIT_FSIZE, (PR_MAX_PACK_BYTES, PR_MAX_PACK_BYTES))

    result = subprocess.run(["git", "-C", str(repo), "-c", "fetch.unpackLimit=1", *args],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            env=git_environment(), preexec_fn=limit_pack_file)
    if result.returncode:
        raise PrivacyError("PR fetch failed or exceeded the pack limit.")


def check_pr_budget(repo, baseline, base, head):
    count = int(git(repo, "rev-list", "--count", f"--max-count={PR_MAX_COMMITS + 1}", head, "^" + base))
    if count > PR_MAX_COMMITS:
        raise PrivacyError("PR commit count exceeds the admission limit.")
    total = 0
    with object_requests(repo, [head], [baseline, base], PR_MAX_OBJECTS) as requests:
        with stream_git(repo, "cat-file", "--batch-check=%(objectsize)", stdin=requests) as sizes:
            for line in sizes:
                if not line.strip().isdigit():
                    raise PrivacyError("PR object size could not be verified.")
                size = int(line)
                total += size
                if size > PR_MAX_OBJECT_BYTES or total > PR_MAX_INFLATED_BYTES:
                    raise PrivacyError("PR inflated object bytes exceed the admission limit.")


def fetch_pr(repo, baseline, pr):
    base = pr["base"]["sha"]
    head = pr["head"]["sha"]
    for label, oid in (("baseline", baseline), ("base", base)):
        fetch_oid(repo, oid)
        # Fetch negotiation walks refs. Keep the trusted commits as pack bases
        # so the bounded fetch only needs the incoming PR pack.
        git(repo, "update-ref", "refs/admission/" + label, oid)
    fetch_oid(repo, head, bounded=True)
    check_pr_budget(repo, baseline, base, head)


def admit_pr(policy_path):
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
    pr = pr_target(os.environ["GITHUB_EVENT_NAME"], event)
    if pr is None:
        raise PrivacyError("No PR selected for admission.")
    baseline = json.loads(Path(policy_path).read_text(encoding="utf-8"))["baseline"]
    with tempfile.TemporaryDirectory(prefix="history-privacy-admission-") as directory:
        prepare_repo(directory)
        fetch_pr(directory, baseline, pr)
    print("PR history met the admission limits.")


def ci(policy_path):
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
    name = os.environ["GITHUB_EVENT_NAME"]
    pr = pr_target(name, event)
    if pr is None:
        heads, refs, report_head = select_event(name, event, os.environ["GITHUB_SHA"])
    else:
        report_head = pr["head"]["sha"]
        heads, refs = [report_head], [pr["head"]["ref"]]
    if not heads:
        print("Reference deletion: no incoming history.")
        return
    check = None
    passed = False
    try:
        if report_head:
            if not OID.fullmatch(report_head):
                raise PrivacyError("Invalid check head.")
            check = api("POST", "/check-runs", {"name": "history-privacy", "head_sha": report_head, "status": "in_progress",
                    "details_url": "https://github.com/" + os.environ["GITHUB_REPOSITORY"] + "/actions/runs/" + os.environ.get("GITHUB_RUN_ID", "")})
        policy = Policy(policy_path, os.environ.get("HISTORY_PRIVACY_HMAC_KEY", ""))
        with tempfile.TemporaryDirectory(prefix="history-privacy-") as directory:
            prepare_repo(directory)
            if pr is None:
                for oid in sorted(set([policy.baseline, *heads])):
                    fetch_oid(directory, oid)
            else:
                fetch_pr(directory, policy.baseline, pr)
            full_audit = audit_all_refs(name, event)
            if full_audit:
                git(directory, "fetch", "--quiet", "--no-recurse-submodules", "origin",
                    "+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*")
                advertised = git(directory, "for-each-ref", "--format=%(objectname) %(refname)",
                                 "refs/heads", "refs/tags").decode("utf-8").splitlines()
                # Preserve the originally requested head, even if its branch
                # moved or disappeared before this complete owner-ref audit.
                for line in advertised:
                    oid, ref = line.split(" ", 1)
                    heads.append(oid)
                    refs.append(ref)
            if check is None:
                report_head = git(directory, "rev-parse", "--verify", heads[0] + "^{commit}").decode("ascii").strip()
                check = api("POST", "/check-runs", {"name": "history-privacy", "head_sha": report_head, "status": "in_progress",
                    "details_url": "https://github.com/" + os.environ["GITHUB_REPOSITORY"] + "/actions/runs/" + os.environ.get("GITHUB_RUN_ID", "")})
            count = scan(directory, policy, heads, excludes=[] if full_audit else [policy.baseline], refs=refs)
        print(f"PASS: inspected {count} incoming Git objects; privacy details withheld.")
        passed = True
    finally:
        if check is not None:
            api("PATCH", "/check-runs/" + str(check["id"]), {
                "status": "completed", "conclusion": "success" if passed else "failure",
                "output": {"title": "History privacy " + ("passed" if passed else "failed"),
                           "summary": "Replaced history and removed identifiers checked without executing incoming code. Audit: "
                           + "https://github.com/" + os.environ["GITHUB_REPOSITORY"] + "/actions/runs/"
                           + os.environ.get("GITHUB_RUN_ID", "")
                           if passed else "History privacy verification failed. Contact a repository maintainer."}})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--policy", default=str(Path(__file__).with_name("policy.json")))
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--ci", action="store_true")
    mode.add_argument("--admit-pr", action="store_true")
    parser.add_argument("--repo", default=".")
    parser.add_argument("--head", action="append", default=[])
    parser.add_argument("--full", action="store_true", help="Also inspect the trusted baseline ancestry")
    args = parser.parse_args()
    try:
        if args.admit_pr:
            admit_pr(args.policy)
        elif args.ci:
            ci(args.policy)
        else:
            policy = Policy(args.policy, os.environ.get("HISTORY_PRIVACY_HMAC_KEY", ""))
            count = scan(args.repo, policy, args.head, () if args.full else [policy.baseline])
            print(f"PASS: inspected {count} Git objects; privacy details withheld.")
        return 0
    except (PrivacyError, KeyError, TypeError, ValueError, OSError, UnicodeError):
        # Never echo exceptions, Git diagnostics, names, filenames, or object IDs.
        print("::error::PR history admission failed or exceeded its limits." if args.admit_pr else
              "::error::History privacy verification failed; details withheld.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
