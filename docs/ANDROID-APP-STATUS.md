# Android account sign-in and friend-world test

# Android account sign-in and friend-world test

## Current integration status — 2026-12-10

The current `main` branch includes the merged Android Bedrock gameplay foundation and the following integration work:

- PR #158: server-confirmed crafting-table setup workflow, including inventory transfer, hotbar selection, placement and container-open postconditions.
- PR #160: joystick release handling for normal finger-up and interrupted touch cancellation; pure Android JVM regression tests are included in the APK workflow.
- PR #163: shared Bedrock mission coordinator and Nemotron strategic-planning integration, with manual-control priority, one mission owner, confirmation gates and Android Keystore-backed NVIDIA key handling.
- PR #164: fail-closed terrain observation handling when adapters throw or data is stale.
- PR #165: Android MediaProjection capture foundation with explicit consent, bounded in-memory frames and foreground-service lifecycle.
- PR #166: local MediaPipe object-detection pipeline, model-import path, bounded tracking, visual-to-Bedrock association and conservative stop-only hazard response.
- PR #167: persistent experience recording, verified-outcome learning, optional local screenshots, export with a separate screenshot opt-in, semantic-segmentation integration and human-reviewed dataset preparation.
- PR #161: allowlisted Bedrock add-on behaviour adaptation, bounded automatic mode, fresh-target resource gathering, server-confirmed pickaxe selection/resume, and manual-control priority over autonomous tasks.
- PR #162 was closed as superseded; its ACTION_CANCEL handling and JVM tests were incorporated into PR #160.

PR #161 (Bedrock add-on behavior compatibility) is merged after the combined bridge, add-on adapters, fresh-state checks, SDK contract suite, Android APK and ARM64 alignment validations passed.

## Important capability limits

The visual framework is integrated, but no Minecraft Bedrock-specific detector or segmentation weights are bundled. Importing a model only proves task-format compatibility; it does not prove recognition accuracy. Metric depth estimation, full 3D reconstruction and runtime instance segmentation are not complete. Bedrock packet data remains authoritative for position, inventory, entities and blocks.

The experience learner records and analyses verified outcomes and creates review-only improvement/code-generation proposals. It is not unrestricted online reinforcement learning or an autonomous source-code deployment system. Screenshot recording is off by default, stored locally, bounded, and screenshots are excluded from ZIP exports unless a second explicit export option is enabled.

Nemotron architecture is integrated, but the NVIDIA endpoint has not been configured or called in this validation. No local AI-planner fallback is enabled.

## Validation and remaining device acceptance

PR CI and APK packaging validate code contracts, SDK staging, tests, ARM64 packaging and alignment. Bedrock Connection Validation is a dry-run/synthetic responder; it is not a live-world test. No physical Android device or live Minecraft PE world acceptance test has been performed for these merged integrations in this validation cycle.

Real-device testing must still verify MediaProjection behavior on the target Android build, imported-model accuracy and latency, visual segmentation, actual joystick movement, movement plus action-button input, STOP while a pointer is held, tab/app lifecycle cancellation, server-confirmed position feedback, recovery/respawn, sustained-session stability and the three-second basic-action target. Do not interpret CI or APK verification as live gameplay success.

## Install and try the connection

1. Download the `minepilot-android-arm64-friend-world-debug` artifact from a successful [Android Node Runtime Probe run](https://github.com/mechy007/MinePilot-AI/actions/workflows/android-node-smoke.yml), extract the APK and install it on a compatible ARM64 Android device.
2. Open **MinePilot → Xbox**. Sign in with a separate Microsoft/Xbox account for the bot, or enter your friend's gamertag/XUID and tap **Join friend's world** to combine sign-in and joining.
3. Approve MinePilot on Microsoft's page. Leave MinePilot open while authentication and the join attempt continue.
4. Have the host open a Bedrock world with multiplayer enabled and permit the bot account to join.
5. Confirm the bot appears in the host's player list. Record session duration, received chunk count and disconnect behavior, including when MinePilot is backgrounded or the phone is locked.
6. Tap **Stop connection** and confirm the player leaves the host's player list. Report the status and workflow commit without sharing codes, passwords or tokens.

## What has been tested

**Phase 0 (Android and networking) is owner-confirmed complete.** Keep the steps above as regression coverage when authentication, friend discovery, transport or the Android runtime changes. The Node engine suite and packaged SDK checks remain automated safeguards, but they do not establish that the current movement, visual or autonomous gameplay systems work in a live world.

Friend discovery requires Xbox to expose the host's joinable activity to the signed-in account. Presence, multiplayer permissions and title-service behavior affect visibility. The app reports the failing connection stage. A production background service, automatic reconnection and invitation support remain separate work.

## Phase 1 movement integration

The movement runtime uses the Bedrock physics controller, server-tick PlayerAuthInput, loaded-terrain checks and server-correction reconciliation. The Android joystick supports analog movement and turning, vertical look, jump, sprint and sneak. Automated tests and an actual friend-world session must pass before Phase 1 is called complete.

## Identity and dependencies

MinePilot holds the authenticated Xbox session in the isolated Android runtime. It encrypts the refresh token and gamertag with Android Keystore-backed storage. Runtime status reports contain the login stage and account identity, not credentials. A private pipe carries refreshed credentials directly to Keystore-backed encryption without writing them to a status file. The app suppresses screenshots while displaying a sign-in code, auto-opens only an allowlisted Microsoft HTTPS page, and offers a code-copy option.

The build packages the Bedrock protocol and Android runtime dependencies listed by the repository's current SDK manifest. The exact protocol version and collision data must be validated against the connected Bedrock game version; a passing SDK build is not a substitute for that compatibility test. See [ARM64 runtime packaging](ANDROID-RUNTIME-PACKAGING.md) for license notices and the runtime build.
