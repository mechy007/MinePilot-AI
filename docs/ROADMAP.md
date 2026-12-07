# MinePilot development roadmap

## Integration checkpoint — 2026-12-07

The current `main` branch includes the dependency-aware Bedrock gameplay execution foundation and the latest movement reliability hardening:

- PR #145: shared Bedrock gameplay orchestration and verified action transactions.
- PR #147: per-cell terrain freshness and authoritative observation timestamps.
- PR #148: renewable manual movement holds, bounded Android input dispatch and stop priority.
- PR #149: server-observed position feedback and navigation recovery signals.
- PR #150: validated inventory count snapshots and fail-closed malformed-data handling.
- PR #151: fail-closed inventory adapter exception handling.
- PR #152: safe skill-readiness evaluation when inventory adapters throw.
- PR #154: isolate native skill readiness failures per skill.
- PR #155: distinguish Android IPC queue receipts from runtime state and server-position evidence.
- PR #156: cancel held joystick/action/look pointers on STOP, tab changes, app pause and destruction.
- PR #146: daily ODYSSEY catalogue/dependency audit at 03:00 Asia/Kolkata.

PRs #154, #155 and #156 are merged. Each passed all five PR workflows before merge: Engine CI, Bedrock SDK Smoke, Bedrock Connection Validation, Android Shell APK and Android Node Runtime Probe. PR #155 and #156 ARM64 builds passed APK-content and 16 KB alignment checks. Fresh post-merge Engine CI, Bedrock SDK Smoke and Android Shell APK checks on `main` commit `8ba17cec` were triggered and must be checked separately.

**This is automated verification, not live-world acceptance.** The latest Node-enabled ARM64 debug artifact was produced by [Android Node Runtime Probe run #47779121835](https://github.com/mechy007/MinePilot-AI/actions/runs/47779121835), from the PR #156 head after its five checks passed. Download the `minepilot-android-arm64-friend-world-debug` artifact from that run. It is a debug artifact, not a signed production release.

No live Android Minecraft PE friend-world acceptance test has been recorded. Real device testing must still verify joystick movement, camera look, simultaneous movement/button input, STOP while a pointer remains held, tab/app lifecycle cancellation, authoritative position feedback, collision recovery, respawn, sustained-session stability and the three-second basic-action target. Do not interpret connection dry-run, packet tests or APK verification as live gameplay success. The 183 ODYSSEY entries remain a catalogue, not 183 proven executable Bedrock skills.

Target: Minecraft Bedrock 1.26.66.1 on the Vivo V2544 with 8 GB RAM.

| Phase | Status | Acceptance work remaining |
| --- | --- | --- |
| 0. Android and networking | Complete (owner-confirmed) | Preserve the accepted Android/networking path with regression coverage for identity, friend discovery, join, spawn, world packets and reconnect. |
| 1. Gameplay controls | In progress | Verify physics-backed joystick, camera look, jump/sprint/sneak, simultaneous actions, STOP/touch cancellation, follow, collision navigation and server reconciliation in a live world. |
| 2. Autonomy | In progress | Wire planning to verified gameplay; validate persistent world memory, multistep goals and recovery. |
| 3. Advanced gameplay | Not started | Verify construction, survival, defensive combat, farming, exploration and storage tasks. |
| 4. Android experience | In progress | Improve authenticated world selection, live session/task reporting, emergency stop, accessibility and settings. |
| 5. Stability and optimization | Not started | Profile sustained sessions on the 8 GB target: memory, battery, cleanup, recovery and Android lifecycle behavior. |
| 6. Testing and release | In progress | Keep CI and APK workflows passing; complete live device/gameplay acceptance before signing a release APK. |


## Physics-based movement integration

The active movement branch replaces the opt-in fixed-step input writer with a
single Bedrock physics controller shared by manual joystick and autonomous
navigation. It uses pinned Bedrock 1.26.60 block-state hashes and collision
shapes from LiteLDev/bedboo, a 20 Hz PlayerAuthInput queue, loaded-terrain
checks, and server correction reconciliation.

The Android controls target 360-degree analog movement, turning, vertical
look, jump, sprint and sneak. Unknown terrain, missing movement authority, and
unacknowledged movement fail closed. CI and Android ARM64 friend-world testing
are still required before declaring real-world movement verified.

The [Android test guide](ANDROID-APP-STATUS.md) records the current build, verification procedure and limitations. Check [pull requests](https://github.com/mechy007/MinePilot-AI/pulls) and [workflow runs](https://github.com/mechy007/MinePilot-AI/actions) for current commits, CI results, and APK artifacts.


## Project-wide redesign and cleanup

The redesign is being carried out on the dedicated `redesign/full-project-overhaul` branch. It preserves the working friend-world connection path and the existing movement implementation while improving the Android control experience and removing obsolete project clutter.

Completed in the first pass:
- Removed the unused legacy starter activity; DashboardActivity is the only launcher.
- Added shared Android design tokens.
- Reworked the dashboard header and navigation surface.
- Made the joystick/control area vertical and phone-width friendly.
- Moved experimental visual analytics and the reconstructed voxel view behind an optional disclosure.
- Rewrote the README around current verified status.
- Archived superseded transport, dashboard and gameplay phase plans without discarding their historical content.

Remaining:
- Split the large dashboard activity into maintainable screen/component classes.
- Audit runtime and TypeScript engine overlap before consolidating.
- Audit every workflow, test, dataset, vendor file and documentation link before further deletion.
- Re-run engine, SDK and Android ARM64 build/test workflows after each meaningful phase.
- Verify joystick movement on a real friend-hosted world before declaring movement complete.

## Movement reliability closure — 2026-11-26

- [x] Remove the false seven-second manual movement timeout that required a positive acknowledgement Bedrock does not promise.
- [x] Reconcile normal position changes and corrections separately from rotation-only and teleport/reset packets.
- [x] Keep collision preflight centered on predicted position and retry missing subchunks with per-column throttling.
- [x] Surface queued-versus-executed command state and unknown collision coordinates in Android diagnostics.
- [x] Add bounded-autonomy fallback to locally predicted progress only after a correction grace period, with a hard stop when neither server nor physics reports progress.
- [x] Restore an interrupted user-started friend-world session when Android performs a sticky foreground-service restart and the saved Xbox account remains available.
- [ ] Complete the on-device acceptance checklist in [Movement reliability validation](MOVEMENT-RELIABILITY-VALIDATION.md) against Bedrock 1.26.66.1 before marking joystick/background behavior release-verified.
