'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const MAX_BYTES = 128 * 1024 * 1024;
const MAX_SAMPLES = 300;
const MAX_OBJECTS = 100;
const MAX_MASK_PIXELS = 1024 * 1024;
const MAX_IMAGE_DIMENSION = 8192;
const MAX_IMAGE_PIXELS = 16 * 1024 * 1024;
const MAX_CLASSES = 254;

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
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let value = n;
    for (let k = 0; k < 8; k++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[n] = value >>> 0;
  }
  return table;
})();
function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, checksum]);
}
function encodeGrayscalePng(width, height, pixels) {
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      width < 1 || height < 1 || width * height > MAX_MASK_PIXELS ||
      !Buffer.isBuffer(pixels) || pixels.length !== width * height) {
    throw new Error('Invalid semantic mask dimensions or pixel buffer.');
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 0; // grayscale, one byte per class index
  const scanlines = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    const destination = y * (width + 1);
    scanlines[destination] = 0; // PNG filter: None
    pixels.copy(scanlines, destination + 1, y * width, (y + 1) * width);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(scanlines)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}
function pointInPolygon(x, y, polygon) {
  let inside = false;
  const count = polygon.length / 2;
  for (let i = 0, j = count - 1; i < count; j = i++) {
    const xi = polygon[i * 2], yi = polygon[i * 2 + 1];
    const xj = polygon[j * 2], yj = polygon[j * 2 + 1];
    const intersects = ((yi > y) !== (yj > y)) &&
      (x < (xj - xi) * (y - yi) / ((yj - yi) || Number.EPSILON) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
}
function rasterizeSemanticMask(width, height, objects, classIds, backgroundReviewed = false) {
  if (width * height > MAX_MASK_PIXELS) throw new Error('Semantic mask exceeds the 1 megapixel limit.');
  const pixels = Buffer.alloc(width * height, backgroundReviewed ? 0 : 255);
  let polygonCount = 0;
  for (const object of objects) {
    if (!object.polygon) continue;
    polygonCount++;
    const xs = object.polygon.filter((_, index) => index % 2 === 0);
    const ys = object.polygon.filter((_, index) => index % 2 === 1);
    const left = Math.max(0, Math.floor(Math.min(...xs) * width));
    const right = Math.min(width - 1, Math.ceil(Math.max(...xs) * width));
    const top = Math.max(0, Math.floor(Math.min(...ys) * height));
    const bottom = Math.min(height - 1, Math.ceil(Math.max(...ys) * height));
    const classIndex = classIds.get(object.label);
    if (!Number.isInteger(classIndex) || classIndex < 0 || classIndex >= MAX_CLASSES)
      throw new Error('Semantic mask class index is outside supported range.');
    const value = classIndex + 1;
    for (let y = top; y <= bottom; y++) {
      const normalizedY = (y + 0.5) / height;
      for (let x = left; x <= right; x++) {
        if (pointInPolygon((x + 0.5) / width, normalizedY, object.polygon))
          pixels[y * width + x] = value;
      }
    }
  }
  return { pixels, polygonCount };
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
        !/^[a-f0-9]{64}$/.test(sample.sha256 || '') ||
        !Number.isFinite(sample.capturedAtMs) || !/\.(?:jpg|jpeg)$/i.test(sample.path)) continue;
    if (!Number.isInteger(sample.width) || !Number.isInteger(sample.height) ||
        sample.width < 1 || sample.height < 1 ||
        sample.width > MAX_IMAGE_DIMENSION || sample.height > MAX_IMAGE_DIMENSION ||
        sample.width * sample.height > MAX_IMAGE_PIXELS) {
      throw new Error('Sample dimensions exceed supported image limits.');
    }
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
    prepared.push({ sample, groupId: row.groupId, split: splitForGroup(row.groupId),
      backgroundReviewed: row.backgroundReviewed === true, objects });
  }
  if (!prepared.length || !labels.size) throw new Error('No reviewed objects available for training.');
  const classes = [...labels].sort();
  if (classes.length > MAX_CLASSES) throw new Error('Semantic mask supports at most 254 foreground classes.');
  const classIds = new Map(classes.map((name, index) => [name, index]));
  fs.mkdirSync(output, { recursive: true });
  for (const split of ['train', 'val', 'test']) {
    fs.mkdirSync(path.join(output, 'images', split), { recursive: true });
    fs.mkdirSync(path.join(output, 'labels', split), { recursive: true });
    fs.mkdirSync(path.join(output, 'masks', split), { recursive: true });
  }
  const coco = {
    info: { description: 'Human-reviewed MinePilot Minecraft Bedrock dataset', version: '1.0' },
    licenses: [],
    categories: classes.map((name, i) => ({ id: i + 1, name, supercategory: 'minecraft' })),
    images: [], annotations: []
  };
  const imageRecords = [];
  const maskRecords = [];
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
    if (entry.objects.some(object => object.polygon)) {
      const raster = rasterizeSemanticMask(
        entry.sample.width, entry.sample.height, entry.objects, classIds,
        entry.backgroundReviewed === true
      );
      const maskRelative = path.join('masks', entry.split, stem + '.png');
      fs.writeFileSync(path.join(output, maskRelative),
        encodeGrayscalePng(entry.sample.width, entry.sample.height, raster.pixels));
      maskRecords.push({
        source: entry.sample.path, output: maskRelative, width: entry.sample.width,
        height: entry.sample.height, groupId: entry.groupId, split: entry.split,
        polygons: raster.polygonCount,
        backgroundReviewed: entry.backgroundReviewed === true,
        ignoreIndex: entry.backgroundReviewed === true ? null : 255
      });
    }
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
    semanticMasks: maskRecords.length,
    masks: maskRecords,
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
module.exports = { prepareDataset, validateObject, splitForGroup, safeFile, rasterizeSemanticMask, encodeGrayscalePng, MAX_BYTES, MAX_SAMPLES, MAX_OBJECTS, MAX_MASK_PIXELS };
