# MinePilot Visual Intelligence Engine

## Scope

The visual channel is a local perception input for the existing Android Bedrock session. It does not create another Minecraft/Xbox client, send movement packets, store screenshots, or upload image data. The Bedrock protocol and terrain cache remain authoritative for entity identity, coordinates, inventory, block state, reach, collision and action postconditions.

## Data path

1. Android MediaProjection captures the visible Minecraft app/window after user consent.
2. ScreenVisionProcessor submits the newest frame to MediaPipe Object Detector in LIVE_STREAM mode.
3. Only bounded detection metadata (label, score and normalised bounding box) is sent through the existing private session ContentProvider.
4. The Node Bedrock bridge reads one atomically replaced observation file in its private session directory.
5. VisualPerception validates schema, monotonic frame sequence, timestamps, bounds, detection limits and confidence values; associates detections across frames and expires stale tracks.
6. Fresh server entities are correlated by entity class and, when available, camera bearing. A visual observation never invents an authoritative world coordinate.
7. Fast visual safety policy runs locally from cached observations. It may request stopping autonomous movement for a fresh, high-confidence, large hostile detection or a large central/lower-screen terrain hazard (such as lava or fire). It cannot choose a direction, attack, place, mine, collect, teleport, or claim success.
8. Nemotron receives only a bounded structured summary through the existing rate-limited strategic planner. Raw screenshots and pixels are never sent.

## Local model contract

No generic COCO model is enabled for Minecraft. The application looks for an imported local LiteRT/TFLite object-detection model at:

`files/vision-models/minecraft-object-detector.tflite`

The model must:
- be LiteRT/TFLite compatible with MediaPipe Object Detector;
- include valid model metadata and object labels;
- emit the Object Detector tensors described by Google's task contract;
- be trained or evaluated on Minecraft Bedrock screenshots;
- use labels that identify Minecraft classes, especially hostile entities;
- have a licence permitting distribution and intended use.

Model import is explicit through Android's document picker. The selected model stays in app-private storage. An unsupported, corrupt or incompatible model leaves semantic detection disabled; there is no fallback to a generic model, cloud service, or another AI provider.

## Fast-path safety

The decision engine is synchronous and transport-independent. It evaluates fresh cached detections and returns a structured safety recommendation. The bridge can stop current autonomous motion when a high-confidence hostile occupies a large portion of a fresh frame. Manual input is not preempted. This is a conservative stop, not an attack or retreat planner. Any further movement or combat still needs verified Bedrock observations, existing action gates and server postconditions.

## Performance and bounds

- Screen capture remains capped at the current 2 FPS baseline until device benchmarks justify a change.
- Android thermal monitoring reduces capture/inference submissions to 1 FPS at severe thermal status and 0.5 FPS at critical or worse; this never changes Bedrock control cadence.
- The inference worker permits only one in-flight frame; newer frames are dropped while busy.
- At most 32 detections per frame and 96 short-lived object tracks are retained.
- Frame batches older than two seconds are rejected; safety decisions require a frame no older than 500 ms.
- No screenshot or video bytes enter the Node process; only a small JSON detection batch does.
- Capture and inference errors are isolated from the Bedrock control loop.

## Known limitations

A compatible Minecraft-trained model file is not included in the repository. The integration therefore provides the MediaPipe runtime, import/validation path, bounded metadata IPC, visual tracking, server fusion and fast safety logic, but real semantic recognition requires importing a suitably licensed model and validating it on Bedrock screenshots. CI tests do not substitute for an Android device and live-world test.
