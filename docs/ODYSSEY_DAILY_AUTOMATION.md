# ODYSSEY Daily Automation

## Schedule

The GitHub Actions workflow `.github/workflows/odyssey-daily-automation.yml` is scheduled for **03:00 Asia/Kolkata every day** (21:30 UTC on the preceding day). It can also be started manually with `workflow_dispatch`.

## Full scheduled validation

Each run:

1. Installs the repository's Node.js 24 engine dependencies.
2. Audits the pinned ODYSSEY source catalogue and Android packaged asset.
3. Verifies the 183-skill count, unique IDs, dependency references, family totals and source/Android metadata parity.
4. Runs `npm test`, including the engine and Bedrock regression tests.
5. Publishes a 30-day audit report artifact and GitHub Actions step summary.

## Automation boundary

"Full" means the complete deterministic audit and regression suite runs without a person starting it. It does **not** mean the job can safely rewrite or merge MinePilot source code, run unverified Minecraft actions, or enable the 183 ODYSSEY compositions. The current native integration explicitly keeps unsupported compositions non-executable and upstream Mineflayer code out of the Android runtime. This workflow preserves those boundaries.

Autonomous code repair would require a separately provisioned, least-privilege coding agent and a reviewable PR workflow. No AI-provider secret or agent credential is assumed or created by this change. A failed daily run is visible in Actions and includes an audit artifact; it does not silently alter application code.

## Verification required before calling it active

- Merge the pull request containing this workflow.
- Run the workflow once using `workflow_dispatch`.
- Confirm the audit and `npm test` jobs pass and the report artifact is uploaded.
- Confirm the next scheduled run appears at 03:00 IST.
