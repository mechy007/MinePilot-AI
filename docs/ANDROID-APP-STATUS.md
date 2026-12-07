# Android account sign-in and friend-world test

## Current integration status — 2026-12-07

The current `main` branch includes the shared Android-native Bedrock gameplay executor, per-cell terrain freshness, inventory validation, exception-safe native skill readiness, server-position feedback, manual movement diagnostics and held-touch cancellation (PRs #145, #147–#152 and #154–#156). The daily ODYSSEY audit (PR #146) is active for 03:00 Asia/Kolkata.

The latest Node-enabled ARM64 debug artifact was produced by [Android Node Runtime Probe run #47779121835](https://github.com/mechy007/MinePilot-AI/actions/runs/47779121835), from the PR #156 head after the full SDK contract suite, APK build, APK-content checks and 16 KB alignment verification passed. Download the `minepilot-android-arm64-friend-world-debug` artifact from that run. This is a debug APK, not a signed production release.

PR #154, #155 and #156 were each merged after all five PR workflows passed. Fresh post-merge Engine CI, Bedrock SDK Smoke and Android Shell APK checks on `main` commit `8ba17cec` were triggered; inspect the Actions page for their final results.

No live Android Minecraft PE single-player/friend-world acceptance test has been performed as part of these CI runs. In particular, builds have not yet proven real joystick movement, camera independence, simultaneous movement and action-button input, STOP with a still-held joystick finger, tab/app lifecycle cancellation, authoritative position feedback, recovery/respawn, sustained-session stability or the three-second basic-action target. Do not interpret connection dry-run, packet tests or APK verification as live gameplay success.

The Android dashboard now distinguishes an IPC command queued for the runtime from runtime controller observations and authoritative server-position evidence. Manual touch cancellation now clears held pointers and queues a final neutral stop on STOP and lifecycle interruption, but its multi-touch behavior still needs the acceptance test in [Movement reliability validation](MOVEMENT-RELIABILITY-VALIDATION.md).

The runtime-enabled ARM64 debug APK opens MinePilot’s dashboard. The Xbox tab provides Microsoft sign-in, account switching, a friend gamertag or XUID field, and a join action. On a new account, MinePilot opens the Microsoft approval page with the code filled in, displays the code, and polls for approval. When a user starts a join before signing in, the same flow continues into world discovery and connection after Microsoft approval.


## Install and try the connection

1. Download the minepilot-android-arm64-friend-world-debug artifact from a successful [Android Node Runtime Probe run](https://github.com/mechy007/MinePilot-AI/actions/workflows/android-node-smoke.yml), extract the APK, and install it on the Vivo V2544.
2. Open **MinePilot → Xbox**. Sign in with a separate Microsoft/Xbox account for the bot, or enter your friend’s gamertag/XUID and tap **Join friend’s world** to combine sign-in and joining.
3. Approve MinePilot on Microsoft’s page. Leave MinePilot open while authentication and the join attempt continue.
4. Have the host open a Bedrock world with multiplayer enabled and permit the bot account to join.
5. If the app reports **Bedrock spawn received**, ask the host to confirm the bot appears in the player list. Keep the session open for at least 10 minutes on the Vivo V2544, with the host using another device. Record duration, received chunk count and disconnect behavior, including when MinePilot is backgrounded or the phone is locked.
6. Tap **Stop connection** and confirm the player leaves the host’s player list. Report the status and workflow commit without sharing codes, passwords or tokens.

## What has been tested

**Phase 0 (Android and networking) has been confirmed complete by the project owner.** Keep the steps above as regression coverage when authentication, friend discovery, transport or the Android runtime changes. The Node engine suite and packaged SDK checks remain useful automated safeguards, but they do not establish that the new Phase 1 gameplay movement system works.

Friend discovery requires Xbox to expose the host’s joinable activity to the signed-in account. Presence, multiplayer permissions and title-service behavior affect visibility. The current build attempts one connection and reports its failing stage. A production background service, automatic reconnection and invitation support remain future work.

## Phase 1 movement integration

The active movement branch adds a Bedrock physics controller with a pinned
collision dataset, server-tick PlayerAuthInput, terrain preflight and
server-correction reconciliation. The Android joystick is now analog and
supports turning, vertical look, jump, sprint and sneak. The former
experimental movement toggle and fixed-step input writer are removed from the
active runtime path. Automated tests and a real friend-world movement session
must pass before Phase 1 is called complete.

## Identity and dependencies

MinePilot holds the authenticated Xbox session in the isolated Android runtime. It encrypts the refresh token and gamertag with Android Keystore-backed storage. Runtime status reports contain the login stage and account identity. A private pipe carries the refreshed token directly to Android Keystore-backed encryption without writing it to a status file. The app suppresses screenshots while displaying a sign-in code, auto-opens only an allowlisted Microsoft HTTPS page, and offers a code-copy option. Ending the activity clears the authentication status. The next launch sweeps temporary runtime files.

The build packages bedrock-protocol 3.61.0, Prismarine authentication and Xbox services, and the pure JavaScript Werift WebRTC backend. It uses the 1.26.60 codec for protocol 2225, which Mojang also lists for [Bedrock 1.26.66](https://mojang.github.io/bedrock-protocol-docs/changelog/#12666). The new physics movement controller and collision dataset still require validation on the exact 1.26.66.1 device build. See [ARM64 runtime packaging](ANDROID-RUNTIME-PACKAGING.md) for license notices and the runtime build.
