# Minecraft Bedrock Visual Dataset Pipeline

## Goal

Train and evaluate MinePilot visual models using screenshots and gameplay evidence from the actual Android Bedrock target. Synthetic Java screenshots and public Minecraft datasets may be useful research material, but they are not proof of performance on Bedrock mobile rendering.

## Data sources

1. Opt-in MinePilot Bedrock sessions: sparse screenshots captured with Android MediaProjection (one per five seconds, maximum 300 images/96 MiB), accompanied by a SHA-256 sidecar manifest. Screenshot sampling is OFF by default.
2. Human-labelled scenes: bounding boxes for entities/objects and pixel masks for terrain classes.
3. Public datasets: use only after reviewing the dataset, model checkpoint, annotations, source code, and redistribution licences independently.
4. Synthetic scenes: use as supplementary data, never as the only held-out evaluation set.

## Recommended labels

### Object detection and instance labels

- Hostile mobs and variants.
- Passive and neutral mobs.
- Dropped items and resources.
- Blocks and interactable objects.
- Doors, ladders, chests, crafting tables, furnaces and workstations.
- Environmental hazards such as lava, fire, cactus, powder snow and dangerous edges.

### Semantic terrain masks

- Air/sky, solid ground, walkable surface, wall, opening, water, lava, fire, foliage, wood, ore, vegetation and unknown.
- Keep labels mutually understandable and document class priority for transparent, partial and overlapping pixels.
- Store unknown/ambiguous regions rather than forcing an incorrect class.

## Paired evidence

For each retained image sample, capture:

- Frame ID, game version, Android device profile and capture settings.
- Capture timestamp and camera orientation when available.
- Bedrock position, dimension, nearby entity metadata and relevant block information where available.
- Model predictions and confidence.
- Human-reviewed bounding boxes, instance IDs or masks.
- Annotation version and label provenance.
- Any privacy redaction applied.

Bedrock data can supply useful entity and block facts, but it does not directly reveal the exact pixel mask for every visible object. Perspective, occlusion, transparency and HUD overlays must be handled by human annotation or a validated projection method.

## Data partitioning

- Split by world/seed and recording session, not random adjacent frames.
- Keep near-duplicate video frames in one split.
- Maintain train, validation and final test partitions.
- Reserve unseen biomes, textures, weather, lighting and camera configurations for the final test.
- Do not tune thresholds using the final test set.

## Evaluation gates

### Object detection
Report per-class precision, recall, AP/mAP, confusion matrix and especially false negatives for hazards and hostile mobs.

### Segmentation
Report per-class IoU, mean IoU, boundary quality where relevant, and hazard-specific false-negative rate. Inspect thin lava edges, water, leaves, transparent blocks, shadows and UI overlays separately.

### Depth and spatial estimation
Report scale ambiguity, relative-depth rank accuracy, error on known Bedrock distances, uncertainty and calibration drift. Monocular depth is not an authoritative block coordinate source.

### Runtime
Measure p50/p95 latency, peak resident memory, model load time, dropped frames, thermal throttling, battery impact and sustained behaviour on the actual target phone.

## Licensing and provenance

Record the source URL, author, version, licence, model/checkpoint hash, training-data lineage and permitted uses. Review data, pretrained weights, model architecture, training code and conversion scripts separately. Non-commercial licences must not be treated as compatible with unrestricted distribution or commercial use.

## Privacy and consent

Do not retain screenshots by default. The implemented opt-in frame sampler warns that Minecraft UI may show player names, chat or coordinates, uses a 300-sample/96 MiB cap, saves locally and includes images only in a user-triggered ZIP export. A dataset deletion control and image redaction pipeline remain future work; users can clear the app's private dataset through Android app storage controls. A structured experience log is not a substitute for a labelled visual dataset.

## Human annotation and training-format preparation

The app's visual sample recorder creates JPEGs and `visual-dataset/samples.jsonl`. The JPEGs are unlabelled. After downloading and extracting an experience ZIP, create `visual-dataset/annotations.jsonl` with one human-reviewed row per annotated image.

Example:

```json
{
  "schema": "minepilot.annotation.v1",
  "samplePath": "visual-dataset/samples/frame-000001-123.jpg",
  "reviewed": true,
  "annotator": "human",
  "groupId": "world-seed-or-session-group",
  "objects": [
    {
      "class": "zombie",
      "bbox": [0.10, 0.20, 0.45, 0.90],
      "polygon": [0.10, 0.20, 0.45, 0.20, 0.45, 0.90, 0.10, 0.90]
    }
  ]
}
```

Bounding boxes use normalized `[xMin,yMin,xMax,yMax]` coordinates. Optional polygon points are a flat sequence of normalized `[x,y]` pairs. The `groupId` must be the same for samples from the same world/seed or recording group so related frames stay in the same split and cannot leak across train/validation/test.

Run the local preparation tool:

```sh
npm run vision:prepare-dataset -- /path/to/extracted-experience
```

Or provide explicit annotation and output paths:

```sh
npm run vision:prepare-dataset -- /path/to/extracted-experience /path/to/annotations.jsonl /path/to/output
```

The tool verifies source-image SHA-256 values and paths, accepts only `reviewed: true` and `annotator: "human"`, and writes COCO JSON (including polygon masks where supplied), YOLO bounding-box labels, `dataset.yaml`, class names and a dataset manifest. Group hashing assigns 80/10/10 train/validation/test partitions. Small collections can have empty splits; gather independent worlds/sessions before training. The tool prepares data only; it does not train or deploy models.
