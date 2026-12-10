# Minecraft Bedrock visual-model acceptance

MinePilot does not ship a generic COCO detector or an unreviewed third-party checkpoint. The detector is intentionally inactive until a user imports a Minecraft-specific, appropriately licensed LiteRT/TFLite Object Detector model.

## Import contract

The Android app accepts a user-selected local `.tflite` file up to 32 MiB and stores it in app-private storage at `files/vision-models/minecraft-object-detector.tflite`. MediaPipe Object Detector must initialise the model in LIVE_STREAM mode. Import success means only that the task can initialise; it is not evidence that the model is Minecraft-trained or accurate.

Required model properties:
- LiteRT/TFLite model accepted by MediaPipe Tasks Vision Object Detector.
- Model metadata and label map included in the model.
- Image input tensor and object-detection output tensors compatible with MediaPipe's Object Detector task.
- Labels use stable Minecraft identifiers (for example `creeper`, `zombie`, `skeleton`, `oak_log`, `diamond_ore`, `water`, `lava`).
- Training and held-out validation include Minecraft Bedrock mobile screenshots, with the supported texture packs, UI scale, render settings, day/night, weather, biomes, camera pitch and viewing distances documented.
- Training data, pretrained weights, export code and redistribution rights are documented. Do not bundle models derived from non-commercial-only or incompatible training code without a written licensing review.

## Suggested dataset annotation groups

1. Hostile mobs: creeper, zombie variants, skeleton variants, spider variants, witch, pillager, enderman, phantom, slime/magma cube, blaze, ghast, guardian, warden and other supported entities.
2. Passive / neutral mobs: animals, villagers, iron golem, piglin, bees and aquatic mobs.
3. Resources: logs, ores, crops, dropped items and containers.
4. Terrain / hazards: water, lava, fire, cliffs, holes, cactus, magma, powder snow, fire and dangerous edges.
5. Structures / interactables: crafting table, furnace, chest, door, bed, ladder, workstation and portals.
6. Navigable surfaces: walkable ground, walls, gaps, openings and step-up surfaces.

Prefer separate, well-evaluated models or heads when one object detector cannot maintain accuracy across such different visual scales. Keep a small mobile model as the fast path; expensive scene segmentation/depth models are optional and must not block gameplay.

## Evaluation gates before enabling gameplay use

- Dataset licence and checkpoint provenance reviewed.
- Train/validation/test splits separated by world/seed and screenshot session to prevent leakage.
- Precision, recall, per-class AP and confusion matrix reported, with special focus on dangerous false negatives and false positives.
- Performance tested on unseen Bedrock mobile screenshots, not only synthetic Java screenshots.
- Model runs on the target ARM64 phone using the same MediaPipe dependency shipped in the APK.
- Inference latency, p50/p95, peak memory, thermal behaviour and battery cost measured over a sustained session.
- Visual-to-Bedrock entity matching evaluated separately from raw detector accuracy.
- No visual-only observation can invent world coordinates, authorise combat, place/break blocks, claim inventory changes or mark a gameplay task successful.
- Model version, SHA-256, licence summary, class labels, training dataset version and evaluation results included with release metadata.

## Runtime behaviour without a model

Without a compatible local model, screen preview and the Bedrock packet perception system still work. The UI reports that semantic vision is not installed. There is no silent generic model, local LLM, hosted vision service or alternate AI-provider fallback.
