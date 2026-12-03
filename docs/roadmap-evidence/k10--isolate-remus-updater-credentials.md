---
row: K10
---

The automatic Remus pin updater now resolves, installs, verifies and measures
supplier-selected packages in an unprivileged job. A fresh publication job
accepts only an allowlisted inert patch, validates its paths, file types and
exact manifest and lockfile transformation against the independently resolved
paired commit, and creates the repository-write App token only after that
validation. The supplier job and the credentialed Cloudflare upload do not
share dependency caches, and no dependency installation runs in the updater's
credentialed job.
