# Minecraft Bedrock visual-model acceptance

MinePilot does not ship generic COCO or unreviewed third-party checkpoints. Models remain inactive until users import Minecraft-specific, appropriately licensed LiteRT/TFLite artifacts.

## Object detector contract

Stored at \`files/vision-models/minecraft-object-detector.tflite\`, up to 32 MiB. MediaPipe Object Detector must initialise the model in LIVE_STREAM mode. Import success only means the task can initialise; it is not evidence of Minecraft accuracy.

Required:
- LiteRT/TFLite model accepted by MediaPipe Tasks Vision Object Detector.
- Model metadata and label map included.
- Tensor contract compatible with MediaPipe Object Detector.
- Stable Minecraft identifiers, including hostile mobs and useful blocks/items.
- Bedrock mobile screenshots represented in train and held-out evaluation.
- Licence, source, model SHA-256, training data and export pipeline documented.

## Semantic segmentation contract

Stored at \`files/vision-models/minecraft-scene-segmentation.tflite\`, up to 32 MiB. MediaPipe Image Segmenter must initialise in LIVE_STREAM mode and expose 2–32 unique category labels in model metadata. Runtime category indices are converted to a 32×18 grid. A successful import does not establish class accuracy.

Suggested categories: air/sky, walkable_ground, solid_wall, water, lava, fire, foliage, wood, ore and unknown. Class priority, transparent-block handling, occlusion and ambiguous-pixel policy must be documented.

## Dataset annotation groups

1. Hostile mobs and variants.
2. Passive and neutral mobs.
3. Resources, dropped items, crops and containers.
4. Terrain/hazards: water, lava, fire, cliffs, holes, cactus, magma and powder snow.
5. Structures/interactables: crafting table, furnace, chest, door, bed, ladder, workstation and portal.
6. Navigable surfaces: walkable ground, walls, gaps, openings and step-up surfaces.

See [Bedrock Dataset Pipeline](MINECRAFT_BEDROCK_DATASET_PIPELINE.md) for data partitioning, provenance and labelling requirements.

## Opt-in visual dataset collection

The Android UI provides a default-OFF visual dataset switch. When enabled, the app records at most one JPEG every five seconds, with a hard cap of 300 images and 96 MiB. A warning explains that images may contain chat, player names, coordinates or other Minecraft UI. Images remain in app-private storage and are included only in a user-triggered ZIP export. Sidecar rows contain timestamps, dimensions, relative path, SHA-256 and `unlabelled_needs_annotation`. There is no automatic pixel-label generation or cloud upload.

## Evaluation gates before gameplay use

- Dataset, code, model and checkpoint licences reviewed independently.
- Train/validation/test partitions separated by world/seed/session to avoid near-duplicate leakage.
- Object detection: per-class precision, recall, AP/mAP and confusion matrix.
- Segmentation: per-class IoU, mean IoU, boundary quality and hazard false-negative rate.
- Special scrutiny of lava/fire/water edges, dark caves, foliage and low-contrast hostile mobs.
- Model tested on unseen Bedrock mobile screenshots, not only synthetic Java scenes.
- Inference benchmarked on the target ARM64 device using the exact packaged runtime.
- p50/p95 latency, peak memory, model load time, dropped frames, thermal behaviour and battery cost measured over sustained sessions.
- Visual-to-Bedrock correlation evaluated separately from raw model quality.
- Visual observations never invent world coordinates, authorise combat or block actions, or mark gameplay successful.
- Model version, SHA-256, licence, class labels, training dataset version and metrics included in release metadata.

## Runtime without a model

Without compatible local models, the screen preview and Bedrock packet perception system continue to work. The UI reports missing semantic models. There is no silent generic model, cloud vision service, local LLM or alternate AI-provider fallback.
