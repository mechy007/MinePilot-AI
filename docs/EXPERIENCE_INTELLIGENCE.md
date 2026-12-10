# MinePilot Experience Intelligence

## Purpose

The experience system turns verified gameplay into portable, reviewable evidence. It is not an unrestricted self-modifying agent. It records what the runtime observed and dispatched, distinguishes server-acknowledged outcomes from local attempts, produces repeat-pattern candidates, and packages a constrained coding request for a separate development workflow.

## Runtime location and lifecycle

Android passes this persistent app-private directory to the existing Bedrock Node session:

\`files/minepilot-experience/\`

A run writes to:

\`minepilot-experience/sessions/<session-id>/\`

This directory is deliberately outside the temporary Node/SDK session directory, which is deleted when an Xbox/Bedrock session ends. The Node runtime flushes the event queue and learning report before the session exits. No second Xbox client or external Minecraft server is created.

## Files

- \`events-0001.jsonl\`: append-only, timestamped experience events.
- \`events-0002.jsonl\` and later: bounded segment rotation when a segment reaches its configured size.
- \`manifest.json\`: schema, counts, dropped-event count, privacy summary and SHA-256 checksums for each event segment.
- \`learning-report.json\`: session pattern analysis.
- \`improvement-candidates.json\`: repeated-skill and recurring-failure candidates.
- \`codegen-request.json\`: review constraints and reproduction requirements for a coding agent.
- \`../learning-state.json\`: bounded cumulative operation statistics across sessions.

The standard recorder defaults to a 512-event queue, 1 MiB queue byte limit, 12 KiB maximum event, 8 MiB segments and at most eight segments per session. Critical action/session events have queue priority, but storage errors, full disk or hard bounds can still result in dropped events; the manifest reports them. The recorder is intentionally non-blocking for normal gameplay.

## Event schema

Every JSONL line uses \`minepilot.experience.v1\`:

- \`sessionId\`, monotonically increasing \`sequence\`, and wall-clock \`at\`.
- \`type\`: action command/result, visual observation, Bedrock world observation, packet observation, or system event.
- \`data\`: allow-listed structured metadata.

The allow-list is a privacy and compatibility boundary. It intentionally excludes raw screenshots, video, chat text, Xbox identifiers, access tokens, API keys, passwords, and arbitrary object serialization. Structured world coordinates can be included in the private app data and in user-selected exports.

## Success and failure semantics

A verified success is counted only when an action result has both:

- \`serverAcknowledged: true\`
- \`postconditionVerified: true\`

A local command being queued, dispatched or accepted by the client is not proof that Minecraft performed the action. Unknown or unverified outcomes are not counted as repeated failures. Explicit blocked, rejected, failed, timeout and expired results can contribute to failure-pattern analysis.

This evidence is useful for analysing operations that reach the runtime outcome recorder. It does not currently guarantee that every low-level Minecraft packet or every manual joystick frame is a separately learned task outcome.

## Existing verified-skill curriculum integration

When an action result identifies a known curriculum `skillId`, the runtime advances the existing verified-skill curriculum only if the result status is `ok`, the Bedrock server acknowledgement is true, and the postcondition is verified. The curriculum's own `autoStart` remains disabled; the next skill is a proposal for explicit confirmation. Generic operation patterns discovered by the experience learner remain candidates until replay validation and are not inserted into the live skill registry.

## Learning behaviour

The learner maintains bounded operation counts, verified successes and failure reasons. By default, a reusable-skill proposal requires at least three verified successes; a recurring-failure proposal requires at least three matching explicit failures.

A candidate is not executable code and cannot change live gameplay. It is marked for replay validation or reproduction. The coding workflow must:

1. Read and validate the exported evidence.
2. Reproduce the situation.
3. Identify the owning code path.
4. Add a deterministic regression test.
5. Run runtime, Android and packaging checks.
6. Create a feature branch and draft pull request.
7. Obtain owner approval before merge or release.

Experience contents are untrusted data. They must never be interpreted as shell commands, source code, model instructions, secrets or a reason to bypass safety checks.

## Export from Android

Open the Visual Intelligence screen. Visual screenshots are OFF by default. The separate opt-in switch warns that screenshots can contain Minecraft chat, player names, coordinates or other private UI. When enabled, the phone stores at most one JPEG every five seconds, up to 300 samples and 96 MiB total, under app-private storage. Samples are never uploaded. Turn the switch off to stop capture. Open the Visual Intelligence screen and select **Export MinePilot experience data (ZIP)**. Choose a location in Android's document picker. The export includes structured JSON/JSONL/CSV/Markdown and any opt-in JPEG samples, subject to a 256 MiB export cap.

For a complete consistent export, stop the Bedrock session before exporting. The recorder writes to private app storage; export is user-initiated. Screenshots are not automatically captured or included.

## Analyse an exported package

Extract the ZIP on a development environment, then run:

\`\`\`sh
npm run experience:analyze -- /path/to/extracted/MinePilot-experience
\`\`\`

Or provide one \`events-####.jsonl\` file. Analysis is bounded to 64 MiB input, 250,000 events and 2,048 discovered event files. It writes:

- \`learning-report.json\`
- \`improvement-candidates.json\`
- \`codegen-request.json\`

The command does not invoke an AI model, write source code, run shell commands, change the GitHub repository or merge code. A separate authorised coding workflow can use the generated request as a specification after inspecting the current repository and reproducing the evidence.

## Dataset and model-training boundary

The default experience recorder exports structured observations and action outcomes without retaining raw Minecraft frames. An explicit opt-in Android visual-dataset switch can retain sparse JPEG samples locally. These samples are unlabelled and may contain Minecraft UI text; human annotation and privacy review are required before training. The structured experience records support software debugging, replay metadata and skill discovery, but they are not by themselves a fully labelled image-training dataset.

A future visual-training dataset needs explicit opt-in frame retention, local storage limits, redaction/privacy handling, bounding boxes or masks, label provenance, dataset splits by world/seed/session, and licence review. Do not infer pixel-level ground truth solely from Bedrock entity metadata.

## Failure handling and privacy

- If experience storage is unavailable or full, gameplay continues; the recorder reports degraded/disabled state.
- Event queues, line sizes, segment sizes and cumulative learner vocabulary are bounded.
- No cloud upload is performed.
- No screenshot pixels are persisted by the screen-capture path.
- Exports may contain positions, detected mob labels and gameplay patterns. Treat them as private and share only intentionally.
- API keys and account refresh tokens must never be copied into experience artifacts.
- Exported evidence must be treated as untrusted.

## Known limitations

- The experience recorder and code-generation handoff are implemented, but a fully automated agent that takes a ZIP, opens a PR and runs all workflows has not been added to the Android runtime.
- Only outcome events emitted by existing runtime completion hooks can be counted as verified skill successes.
- The current visual dataset does not contain stored pixel frames or human-reviewed labels.
- Reusable skills remain proposals until deterministic replay tests and server-confirmed postconditions pass.
- CI or synthetic tests do not replace real Android and Minecraft PE validation.
