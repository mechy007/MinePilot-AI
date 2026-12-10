# MinePilot Visual Intelligence Engine

## Scope

The visual channel is a local perception input for the existing Android Bedrock session. It does not create another Minecraft/Xbox client, send movement packets, automatically store screenshots, or upload image data. The Bedrock protocol and terrain cache remain authoritative for entity identity, coordinates, inventory, block state, reach, collision and action postconditions.

## Data path

1. Android MediaProjection captures the visible Minecraft app/window after user consent.
2. ScreenVisionProcessor submits frames to MediaPipe Object Detector in LIVE_STREAM mode.
3. An optional ScreenSceneSegmenter samples one of every five captured frames and runs a separate MediaPipe Image Segmenter task.
4. Only bounded detection metadata and a compact 32×18 scene-category grid are sent through separate calls to the existing private session ContentProvider.
5. The Node Bedrock bridge validates both channels independently, consumes monotonic sequences and rejects stale or malformed observations.
6. VisualPerception maintains short-lived detection tracks and the latest labelled segmentation grid with per-class coverage and top/middle/bottom region summaries.
7. Fresh server entities are correlated by entity class and, when available, camera bearing. A visual observation never invents an authoritative world coordinate.
8. The segmentation grid is environmental context only. It is not currently allowed to initiate movement, retreat, combat, placement, mining or collection.
9. Fast visual safety policy uses only its existing validated detection path. It may request stopping autonomous movement for a fresh, high-confidence hostile observation; it cannot choose an unverified movement direction or claim success.
10. Nemotron receives only a bounded structured summary through the existing rate-limited strategic planner. Raw screenshots and pixels are never sent. They are not stored unless the separate explicit visual-dataset opt-in is enabled.

## Object-detection model contract

The application looks for an imported local LiteRT/TFLite object-detection model at:

\`files/vision-models/minecraft-object-detector.tflite\`

The model must be:
- LiteRT/TFLite compatible with MediaPipe Object Detector;
- packaged with valid model metadata and object labels;
- compatible with MediaPipe's Object Detector output tensor contract;
- trained or evaluated on Minecraft Bedrock screenshots;
- licensed for its intended distribution and use.

Import is explicit through Android's document picker. The model stays in app-private storage. Import/task initialisation is not proof of Minecraft accuracy. Unsupported or corrupt models leave detection unavailable; no generic COCO, cloud or provider fallback is enabled.

## Semantic-segmentation model contract

The optional scene model is stored at:

\`files/vision-models/minecraft-scene-segmentation.tflite\`

The Android Image Segmenter runs in LIVE_STREAM mode with a CPU delegate, category-mask output, one in-flight frame and one sample every five screen frames. At the current capture rate this is approximately one segmentation attempt every 2.5 seconds before dropped-frame effects. The model must include 2–32 unique category labels in MediaPipe model metadata. The runtime emits only a 32×18 category-index grid, category names, input dimensions, sequence and capture time.

Suggested classes include air, walkable_ground, solid_wall, water, lava, fire, foliage, wood, ore and unknown. Labels are model-defined and must be evaluated; these suggested names do not imply that a model is included.

The private Android session provider checks schema, timestamps, dimensions, label syntax, grid dimensions, category count and all 576 category indices before atomically writing the batch. The Node perception engine checks sequence, age, labels and grid values again. Old grids expire after 4.5 seconds.

A segmentation task initialising successfully does not prove that the model is Minecraft-trained or accurate. Generic person/background segmentation models must not be used as Minecraft terrain models. The segmentation grid is informational until the acceptance tests below pass.

## Fast-path safety

The immediate safety path is synchronous and transport-independent. It evaluates fresh cached detections and returns a structured safety recommendation. The bridge may stop current autonomous movement for a fresh, high-confidence hostile detection. Manual input is not preempted. The segmenter does not enter the safety decision path. Any further movement or combat still needs verified Bedrock observations, existing action gates and server postconditions.

## Performance and bounds

- Screen capture remains capped at 2 FPS.
- Android thermal monitoring reduces capture/inference submissions at severe thermal states; Bedrock control cadence is not changed.
- Object detector and segmenter each permit one in-flight frame. If busy, new frames are dropped before bitmap copies are queued.
- At most 32 object detections per frame and 96 short-lived tracks are retained.
- Detection batches older than two seconds are rejected; segmentation batches older than 4.5 seconds are rejected.
- Segmentation input is sampled every five capture frames and compressed to 576 category indices.
- No screenshot or video bytes enter the Node process; only bounded JSON metadata does. The separate optional archive retains sparse JPEGs locally on Android and never routes them through Node.
- Capture, model load and inference errors are isolated from the Bedrock control loop.

## Experience recording

The Bedrock runtime can persist allow-listed visual detections, segmentation grids, Bedrock world observations, action commands/outcomes and system events to the app-private experience directory. Pixels are not stored by default. The opt-in visual sample archive lives under `visual-dataset/` and exports with the ZIP. See [Experience Intelligence](EXPERIENCE_INTELLIGENCE.md) and [Bedrock Dataset Pipeline](MINECRAFT_BEDROCK_DATASET_PIPELINE.md).

## Known limitations

No Minecraft-trained detector or segmentation model is bundled. The runtime and import contracts exist, but semantic quality is unavailable until a suitable model is trained or imported and evaluated on Bedrock mobile screenshots. Instance segmentation and monocular depth inference are not yet integrated. Visual-to-world mapping remains limited to existing Bedrock entity correlation; it is not a full 3D scene reconstruction. No actual Android device or Minecraft PE world validation has yet been completed for this work.
