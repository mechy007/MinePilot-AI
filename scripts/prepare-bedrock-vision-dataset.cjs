'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_BYTES = 128 * 1024 * 1024;
const MAX_SAMPLES = 300;
const MAX_OBJECTS = 100;

function readJsonl(file) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('Input JSONL exceeds size limit.');
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((line, index) => {
    try { return JSON.parse(line); }
    catch { throw new Error('Invalid JSONL at line ' + (index + 1)); }
  });
}
function digest(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function safeFile(root, relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) ||
      relative.includes('\0') || relative.split(/[\\/]/).includes('..')) throw new Error('Unsafe sample path.');
  const resolved = path.resolve(root, relative);
  if (!resolved.startsWith(path.resolve(root) + path.sep) || !fs.existsSync(resolved) ||
      !fs.statSync(resolved).isFile() || fs.lstatSync(resolved).isSymbolicLink()) throw new Error('Sample is missing or outside the dataset.');
  const rootReal = fs.realpathSync(root);
  const fileReal = fs.realpathSync(resolved);
  if (!fileReal.startsWith(rootReal + path.sep)) throw new Error('Sample resolves outside the experience directory.');
  return resolved;
}
function labelName(value) {
  return typeof value === 'string' ? value.trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64) : '';
}
function validateObject(object) {
  const label = labelName(object?.class);
  const bbox = object?.bbox;
  if (!label || !Array.isArray(bbox) || bbox.length !== 4 ||
      !bbox.every(x => Number.isFinite(x) && x >= 0 && x <= 1) ||
      bbox[2] <= bbox[0] || bbox[3] <= bbox[1]) {
    throw new Error('Object needs class and normalized [xMin,yMin,xMax,yMax] bbox.');
  }
  let polygon = null;
  if (object.polygon != null) {
    if (!Array.isArray(object.polygon) || object.polygon.length < 6 ||
        object.polygon.length % 2 || object.polygon.length > 512 ||
        !object.polygon.every(x => Number.isFinite(x) && x >= 0 && x <= 1)) {
      throw new Error('Polygon must have 3–256 normalized coordinate pairs.');
    }
    polygon = object.polygon.slice();
  }
  return { label, bbox: bbox.slice(), polygon };
}
function splitForGroup(groupId) {
  const hash = crypto.createHash('sha256').update(groupId).digest();
  const bucket = hash.readUInt32BE(0) % 100;
  return bucket < 80 ? 'train' : bucket < 90 ? 'val' : 'test';
}
function polygonArea(points, width, height) {
  if (!points) return 0;
  let area = 0, count = points.length / 2;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    area += points[i * 2] * width * points[j * 2 + 1] * height -
      points[j * 2] * height * points[i * 2 + 1] * width;
  }
  return Math.abs(area) / 2;
}
function prepareDataset(rootArg, annotationArg, outputArg) {
  const root = path.resolve(rootArg);
  const samplesPath = path.join(root, 'visual-dataset', 'samples.jsonl');
  const annotationsPath = path.resolve(annotationArg || path.join(root, 'visual-dataset', 'annotations.jsonl'));
  const output = path.resolve(outputArg || path.join(root, 'prepared-bedrock-dataset'));
  if (!fs.existsSync(samplesPath) || !fs.existsSync(annotationsPath)) {
    throw new Error('Expected visual-dataset/samples.jsonl and human-reviewed annotations.jsonl.');
  }
  const samples = readJsonl(samplesPath), annotations = readJsonl(annotationsPath);
  if (samples.length > MAX_SAMPLES || annotations.length > MAX_SAMPLES) throw new Error('Maximum 300 samples supported.');
  const byPath = new Map();
  for (const sample of samples) {
    if (sample?.schema !== 'minepilot.visual-sample.v1' || typeof sample.path !== 'string' ||
        !Number.isInteger(sample.width) || sample.width < 1 ||
        !Number.isInteger(sample.height) || sample.height < 1 ||
        !/^[a-f0-9]{64}$/.test(sample.sha256 || '') ||
        !Number.isFinite(sample.capturedAtMs) || !/\.(?:jpg|jpeg)$/i.test(sample.path)) continue;
    if (byPath.has(sample.path)) throw new Error('Duplicate sample metadata path.');
    const file = safeFile(root, sample.path);
    if (digest(file) !== sample.sha256) throw new Error('Sample checksum mismatch: ' + sample.path);
    byPath.set(sample.path, { ...sample, file });
  }
  const prepared = [], seen = new Set(), labels = new Set();
  for (const row of annotations) {
    if (row?.schema !== 'minepilot.annotation.v1' || row.reviewed !== true || row.annotator !== 'human') {
      throw new Error('Only human-reviewed minepilot.annotation.v1 annotations are accepted.');
    }
    const sample = byPath.get(row.samplePath);
    if (!sample) throw new Error('Annotation references an unknown or unverified image.');
    if (seen.has(row.samplePath)) throw new Error('Duplicate annotation for a sample.');
    seen.add(row.samplePath);
    if (typeof row.groupId !== 'string' || !/^[a-zA-Z0-9._:-]{1,96}$/.test(row.groupId)) {
      throw new Error('Each annotation needs a stable world/session groupId.');
    }
    if (!Array.isArray(row.objects) || row.objects.length > MAX_OBJECTS) throw new Error('Maximum 100 objects per image.');
    const objects = row.objects.map(validateObject);
    objects.forEach(item => labels.add(item.label));
    prepared.push({ sample, groupId: row.groupId, split: splitForGroup(row.groupId), objects });
  }
  if (!prepared.length || !labels.size) throw new Error('No reviewed objects available for training.');
  const classes = [...labels].sort(), classIds = new Map(classes.map((name, index) => [name, index]));
  fs.mkdirSync(output, { recursive: true });
  for (const split of ['train', 'val', 'test']) {
    fs.mkdirSync(path.join(output, 'images', split), { recursive: true });
    fs.mkdirSync(path.join(output, 'labels', split), { recursive: true });
  }
  const coco = {
    info: { description: 'Human-reviewed MinePilot Minecraft Bedrock dataset', version: '1.0' },
    licenses: [],
    categories: classes.map((name, i) => ({ id: i + 1, name, supercategory: 'minecraft' })),
    images: [], annotations: []
  };
  const imageRecords = [];
  let imageId = 1, annotationId = 1;
  for (const entry of prepared) {
    const fileHash = entry.sample.sha256, stem = fileHash.slice(0, 24);
    const imageName = stem + '.jpg';
    const imageRelative = path.join('images', entry.split, imageName).split(path.sep).join('/');
    const labelRelative = path.join('labels', entry.split, stem + '.txt');
    fs.copyFileSync(entry.sample.file, path.join(output, imageRelative));
    const yoloRows = [];
    coco.images.push({
      id: imageId, file_name: imageRelative, width: entry.sample.width,
      height: entry.sample.height,
      date_captured: new Date(entry.sample.capturedAtMs).toISOString()
    });
    for (const obj of entry.objects) {
      const [x1, y1, x2, y2] = obj.bbox, w = x2 - x1, h = y2 - y1;
      const id = classIds.get(obj.label);
      yoloRows.push([id, (x1 + x2) / 2, (y1 + y2) / 2, w, h]
        .map(n => Number(n.toFixed(6))).join(' '));
      const segmentation = obj.polygon ? [obj.polygon.map((n, i) =>
        n * (i % 2 === 0 ? entry.sample.width : entry.sample.height))] : [];
      const bbox = [x1 * entry.sample.width, y1 * entry.sample.height,
        w * entry.sample.width, h * entry.sample.height];
      coco.annotations.push({
        id: annotationId++, image_id: imageId, category_id: id + 1,
        bbox, area: obj.polygon ? polygonArea(obj.polygon, entry.sample.width, entry.sample.height) : bbox[2] * bbox[3], iscrowd: 0, segmentation,
        ...(obj.polygon ? { polygon_area: polygonArea(obj.polygon, entry.sample.width, entry.sample.height) } : {})
      });
    }
    fs.writeFileSync(path.join(output, labelRelative), yoloRows.join('\n') + (yoloRows.length ? '\n' : ''));
    imageRecords.push({
      source: entry.sample.path, sha256: fileHash, output: imageRelative,
      labelFile: labelRelative, groupId: entry.groupId, split: entry.split, objects: entry.objects.length
    });
    imageId++;
  }
  fs.writeFileSync(path.join(output, 'coco.json'), JSON.stringify(coco, null, 2) + '\n');
  fs.writeFileSync(path.join(output, 'classes.txt'), classes.join('\n') + '\n');
  fs.writeFileSync(path.join(output, 'dataset.yaml'), [
    'path: .', 'train: images/train', 'val: images/val', 'test: images/test', 'names:',
    ...classes.map((name, index) => '  ' + index + ': ' + name)
  ].join('\n') + '\n');
  const report = {
    schema: 'minepilot.prepared-dataset.v1',
    createdAt: new Date().toISOString(),
    source: 'human_reviewed_annotations_only',
    splitPolicy: 'stable_group_hash_80_10_10',
    images: imageRecords.length,
    objects: coco.annotations.length,
    classes,
    splitCounts: Object.fromEntries(['train', 'val', 'test'].map(split =>
      [split, imageRecords.filter(item => item.split === split).length])),
    files: imageRecords,
    warning: 'Small datasets may have empty validation/test splits; collect independent world/session groups before training.'
  };
  fs.writeFileSync(path.join(output, 'dataset-manifest.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}
if (require.main === module) {
  const [root, annotations, output] = process.argv.slice(2);
  if (!root) {
    process.stderr.write('Usage: node scripts/prepare-bedrock-vision-dataset.cjs <experience-folder> [annotations.jsonl] [output-folder]\n');
    process.exitCode = 2;
  } else {
    try {
      const report = prepareDataset(root, annotations, output);
      process.stdout.write(JSON.stringify({ status: 'prepared', images: report.images,
        objects: report.objects, classes: report.classes, splitCounts: report.splitCounts }, null, 2) + '\n');
    } catch (error) {
      process.stderr.write('Dataset preparation failed: ' + (error?.message || 'unknown_error') + '\n');
      process.exitCode = 1;
    }
  }
}
module.exports = { prepareDataset, validateObject, splitForGroup, safeFile, MAX_BYTES, MAX_SAMPLES, MAX_OBJECTS };
