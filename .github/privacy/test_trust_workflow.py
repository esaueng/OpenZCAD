"""Regress the credential boundary with no production credentials."""
from pathlib import Path
import re
import unittest


class WorkflowTrustTests(unittest.TestCase):
    def test_privileged_workflow_uses_trusted_events_environment_and_publisher(self):
        workflow = Path(__file__).parents[1] / 'workflows' / 'history-privacy.yml'
        text = workflow.read_text()
        events = text.split('permissions:', 1)[0]
        self.assertNotRegex(events, r'(?m)^  (push|merge_group|pull_request):')
        for event in ('pull_request_target:', 'workflow_run:', 'workflow_dispatch:', 'schedule:'):
            self.assertIn(event, events)
        self.assertIn('environment: history-privacy', text)
        self.assertNotRegex(text, r'(?m)^\s+checks: write$')
        self.assertIn('permission-checks: write', text)
        self.assertIn('GH_TOKEN: ${{ steps.publisher.outputs.token }}', text)
        self.assertRegex(text, r'uses: actions/create-github-app-token@[0-9a-f]{40}')
        self.assertEqual(text.count('ref: ${{ github.workflow_sha }}'), 2)
        self.assertEqual(text.count("github.ref == 'refs/heads/main'"), 2)
        self.assertIn('persist-credentials: false', text)
        self.assertNotRegex(text, r'ref:.*pull_request\.head')

    def test_only_successful_admission_can_open_protected_path_for_a_pr(self):
        workflow = Path(__file__).parents[1] / 'workflows' / 'history-privacy.yml'
        text = workflow.read_text()
        admission, protected = text.split('  history-privacy-audit:', 1)
        self.assertIn('github.event.pull_request.head.repo.id == github.event.repository.id', admission)
        self.assertIn("github.event_name == 'workflow_dispatch' && inputs.audit_pr != ''", admission)
        self.assertIn('--admit-pr', admission)
        self.assertNotIn('secrets.', admission)
        self.assertNotIn('environment:', admission)
        self.assertIn('needs: pr-admission', protected)
        self.assertIn("needs.pr-admission.result == 'success'", protected)
        self.assertNotIn("'pull_request_target'", protected)

    def test_metadata_edits_do_not_duplicate_pr_audits(self):
        workflow = Path(__file__).parents[1] / 'workflows' / 'history-privacy.yml'
        text = workflow.read_text()
        self.assertNotIn('edited', text.split('  workflow_run:', 1)[0])
        self.assertIn('github.event.pull_request.number || inputs.audit_pr || github.run_id', text)
        self.assertIn("cancel-in-progress: ${{ github.event_name == 'pull_request_target' }}", text)

    def test_requester_has_no_credentials_or_write_permissions(self):
        text = (Path(__file__).parents[1] / 'workflows' / 'history-privacy-request.yml').read_text()
        self.assertNotIn('secrets.', text)
        self.assertNotIn('environment:', text)
        self.assertNotRegex(text, r':\s*write\b')
        for event in ('push:', 'merge_group:'):
            self.assertIn(event, text)
        # Pull-request heads are audited by pull_request_target alone; main,
        # tags and queue candidates must keep requesting the all-refs audit.
        self.assertRegex(text, r"""  push:\n    branches: \[main\]\n    tags: \[['"]\*\*['"]\]\n  merge_group:\n""")
        self.assertNotRegex(text, r'(?m)^  pull_request')

    def test_identity_verdict_has_one_protected_publisher(self):
        workflows = Path(__file__).parents[1] / 'workflows'
        # The read-only duplicate is gone; nothing branch-controlled may
        # reintroduce a job that looks like the required context.
        self.assertFalse((workflows / 'commit-privacy.yml').exists())
        publishers = [path.name for path in sorted(workflows.glob('*.yml'))
                      if 'commit_privacy.py' in path.read_text()]
        self.assertEqual(publishers, ['history-privacy.yml'])
        text = (workflows / 'history-privacy.yml').read_text()
        self.assertIn('python3 .github/privacy/commit_privacy.py --publish', text)
        self.assertIn('GH_READ_TOKEN: ${{ github.token }}', text)
