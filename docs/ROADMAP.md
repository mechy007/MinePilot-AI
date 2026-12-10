# MinePilot development roadmap

# MinePilot development roadmap

## Integration checkpoint — 2026-12-10

The current `main` branch includes the Bedrock gameplay foundation plus the following merged integrations:

- PR #158 — server-verified crafting-table setup and inventory/hotbar workflow.
- PR #160 — normal and interrupted joystick release handling with Android JVM regression tests.
- PR #163 — Bedrock mission ownership, Guardian escort/retreat boundaries, Survival/Explore orchestration, limited Builder preview and Nemotron strategic-planning integration.
- PR #164 — fail-closed terrain adapter exception handling.
- PR #165 — Android MediaProjection capture foundation.
- PR #166 — local visual-intelligence runtime, bounded object detection/model import, tracking, Bedrock correlation and stop-only safety decisions.
- PR #167 — persistent experience recorder, verified-outcome learning, optional local visual samples, downloadable archives, semantic-segmentation integration and reviewed dataset preparation.
- PR #161 — allowlisted Bedrock add-on behaviour adapter, guarded automatic survival mode, server-confirmed resource gathering/tool selection and manual-control priority.
- PR #162 was closed as superseded; its unique interrupted-touch safeguards were consolidated into #160.

PR #161 (Bedrock add-on behavior compatibility) is merged after its combined bridge, compatibility modules, staged SDK contract tests, Android APK and ARM64 packaging checks passed.

**The merged code foundations are not proof of a fully autonomous Minecraft player.** No Minecraft-specific detector or segmenter weights are included. Metric depth, complete 3D reconstruction, runtime instance segmentation, automated model training/deployment and fully autonomous combat are not complete. The experience learner generates reviewable patterns and code proposals; it does not rewrite or deploy its own code. The NVIDIA endpoint is not configured or called in this validation, and no local AI planner fallback is enabled.

All merged PR workflows and ARM64 build/packaging checks passed. Connection validation is synthetic/dry-run. No live Android device and Minecraft PE world acceptance test has yet verified the combined visual, movement and gameplay pipeline. Keep the real-device test as a release blocker.

## Project state

Target remains Android Minecraft Bedrock single-player/friend-world operation using the existing authenticated Android session, embedded Node runtime and single Bedrock player. No Java-only runtime, extra Minecraft server, second Xbox client or paid cloud-vision dependency is introduced.

| Area | Current status | What remains |
| --- | --- | --- |
| Android and networking | Owner-confirmed foundation | Regression-test sign-in, discovery, join, spawn and session lifecycle on the target device. |
| Movement and controls | Automated foundations merged | Live-world joystick, camera, simultaneous action, STOP, terrain collision, recovery and server-acknowledgement acceptance. |
| Bedrock gameplay | Dependency workflows and crafting-table setup merged | Expand skills only with real executors, explicit confirmation and server-verified postconditions. |
| Nemotron strategy | Mission coordinator and guarded integration merged | Configure an authorised NVIDIA key only if the account's terms/cost are acceptable; test real endpoint behavior. |
| Visual intelligence | Capture, detector runtime and segmentation framework merged | Supply licensed Bedrock-trained weights; test detection/segmentation accuracy, latency, thermal and memory usage; add depth and instance segmentation only after benchmarks. |
| Experience intelligence | Recorder, export, outcome analysis and dataset preparation merged | Run real gameplay sessions, annotate representative scenes, replay failures, validate skill discovery and build a human-reviewed codegen workflow. |
| Android experience | Dashboard, capture and experience-export controls integrated | Physical-device UI, permission, lifecycle, privacy and accessibility acceptance. |
| Stability and optimization | Bounded queues, input checks and CI protections | Long-duration phone profiling: memory, storage, battery, heat, cleanup, network loss and reconnect. |
| Testing and release | Engine, SDK and Android ARM64 CI | Complete live-device and live-world acceptance before declaring gameplay ready or signing a release APK. |

## Required release acceptance

- Verify actual server-confirmed movement and interactions, not just local command queue receipts.
- Validate the three-second target separately for local execution and server acknowledgement under normal network conditions.
- Confirm manual joystick ownership always overrides autonomy and emergency STOP cancels every held input.
- Test stale terrain, unknown chunks, registry mismatches, world/dimension changes, death/respawn, disconnects and malformed IPC.
- Benchmark visual models on the target Android device; discard stale frames and never block immediate deterministic safety reactions.
- Confirm screenshot collection is opt-in and screenshots are excluded from exports by default.
- Treat exported experience records and annotations as untrusted input; require checksums, path validation, image bounds, human labels, replay tests and code review.
- Keep generated code on a feature branch and require owner approval before merging.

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
