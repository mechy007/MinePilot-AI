'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { prepareDataset } = require('../../../prepare-bedrock-vision-dataset.cjs');

function readGrayPng(file) {
  const bytes = require('node:fs').readFileSync(file);
  assert.deepEqual([...bytes.subarray(0, 8)], [137,80,78,71,13,10,26,10]);
  let offset = 8, width = 0, height = 0;
  const idat = [];
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset); offset += 4;
    const type = bytes.toString('ascii', offset, offset + 4); offset += 4;
    const data = bytes.subarray(offset, offset + length); offset += length + 4;
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); }
    if (type === 'IDAT') idat.push(data);
    if (type === 'IEND') break;
  }
  const decoded = zlib.inflateSync(Buffer.concat(idat));
  const pixel = (x, y) => {
    const row = y * (width + 1);
    assert.equal(decoded[row], 0, 'test PNG uses the None row filter');
    return decoded[row + 1 + x];
  };
  return { width, height, pixel };
}

async function makeFixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minepilot-annotation-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const samples = path.join(root, 'visual-dataset', 'samples');
  await fs.mkdir(samples, { recursive: true });
  const image = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const samplePath = 'visual-dataset/samples/frame-000001.jpg';
  await fs.writeFile(path.join(root, samplePath), image);
  const metadata = {
    schema: 'minepilot.visual-sample.v1',
    sequence: 1, capturedAtMs: 1000, recordedAtMs: 1001,
    width: 960, height: 540, path: samplePath,
    sha256: crypto.createHash('sha256').update(image).digest('hex'),
    labels: 'unlabelled_needs_annotation'
  };
  await fs.writeFile(path.join(root, 'visual-dataset', 'samples.jsonl'), JSON.stringify(metadata) + '\n');
  return { root, samplePath };
}

test('prepares only human-reviewed Bedrock annotations to COCO and YOLO formats', async t => {
  const { root, samplePath } = await makeFixture(t);
  const annotations = path.join(root, 'visual-dataset', 'annotations.jsonl');
  await fs.writeFile(annotations, JSON.stringify({
    schema: 'minepilot.annotation.v1', samplePath,
    reviewed: true, annotator: 'human', groupId: 'world-seed-001',
    objects: [{
      class: 'Zombie', bbox: [0.1, 0.1, 0.5, 0.8],
      polygon: [0.1, 0.1, 0.5, 0.1, 0.5, 0.8, 0.1, 0.8]
    }]
  }) + '\n');
  const output = path.join(root, 'prepared');
  const report = prepareDataset(root, annotations, output);
  assert.equal(report.images, 1);
  assert.equal(report.objects, 1);
  assert.deepEqual(report.classes, ['zombie']);
  const coco = JSON.parse(await fs.readFile(path.join(output, 'coco.json'), 'utf8'));
  assert.equal(coco.images.length, 1);
  assert.equal(coco.annotations[0].category_id, 1);
  assert.equal(coco.annotations[0].segmentation[0].length, 8);
  const split = report.files[0].split;
  const label = await fs.readFile(path.join(output, 'labels', split,
    path.basename(report.files[0].labelFile)), 'utf8');
  assert.equal(label.trim(), '0 0.3 0.45 0.4 0.7');
  assert.ok(await fs.stat(path.join(output, 'images', split, path.basename(report.files[0].output))));
  assert.equal(report.semanticMasks, 1);
  const maskRecord = report.masks[0];
  const mask = readGrayPng(path.join(output, maskRecord.output));
  assert.equal(mask.width, 960);
  assert.equal(mask.height, 540);
  assert.equal(maskRecord.ignoreIndex, 255);
  assert.equal(mask.pixel(200, 200), 1, 'polygon interior maps to class index 1');
  assert.equal(mask.pixel(700, 400), 255, 'unreviewed background remains ignore-index');

  const reviewedOutput = path.join(root, 'prepared-background-reviewed');
  await fs.writeFile(annotations, JSON.stringify({
    schema: 'minepilot.annotation.v1', samplePath,
    reviewed: true, annotator: 'human', groupId: 'world-seed-001',
    backgroundReviewed: true,
    objects: [{
      class: 'Zombie', bbox: [0.1, 0.1, 0.5, 0.8],
      polygon: [0.1, 0.1, 0.5, 0.1, 0.5, 0.8, 0.1, 0.8]
    }]
  }) + '\n');
  const reviewed = prepareDataset(root, annotations, reviewedOutput);
  const reviewedMask = readGrayPng(path.join(reviewedOutput, reviewed.masks[0].output));
  assert.equal(reviewed.masks[0].backgroundReviewed, true);
  assert.equal(reviewedMask.pixel(700, 400), 0, 'explicitly reviewed background maps to index 0');
});

test('rejects bot predictions that are not explicitly human reviewed', async t => {
  const { root, samplePath } = await makeFixture(t);
  const annotations = path.join(root, 'visual-dataset', 'annotations.jsonl');
  await fs.writeFile(annotations, JSON.stringify({
    schema: 'minepilot.annotation.v1', samplePath,
    reviewed: false, annotator: 'model', groupId: 'world-1',
    objects: [{ class: 'zombie', bbox: [0.1, 0.1, 0.5, 0.8] }]
  }) + '\n');
  assert.throws(() => prepareDataset(root, annotations, path.join(root, 'out')),
    /human-reviewed/);
});

test('rejects tampered image bytes and unsafe paths', async t => {
  const { root, samplePath } = await makeFixture(t);
  await fs.appendFile(path.join(root, samplePath), Buffer.from([0x00]));
  const annotations = path.join(root, 'visual-dataset', 'annotations.jsonl');
  await fs.writeFile(annotations, JSON.stringify({
    schema: 'minepilot.annotation.v1', samplePath,
    reviewed: true, annotator: 'human', groupId: 'world-1',
    objects: [{ class: 'zombie', bbox: [0.1, 0.1, 0.5, 0.8] }]
  }) + '\n');
  assert.throws(() => prepareDataset(root, annotations, path.join(root, 'out')),
    /checksum mismatch/);
});
test('rejects forged image dimensions before allocating or exporting dataset labels', async t => {
  const { root } = await makeFixture(t);
  const samplesPath = path.join(root, 'visual-dataset', 'samples.jsonl');
  const sample = JSON.parse(await fs.readFile(samplesPath, 'utf8'));
  sample.width = 9000;
  await fs.writeFile(samplesPath, JSON.stringify(sample) + '\\n');
  const annotations = path.join(root, 'visual-dataset', 'annotations.jsonl');
  await fs.writeFile(annotations, '');
  assert.throws(() => prepareDataset(root, annotations, path.join(root, 'out')),
    /Sample dimensions exceed supported image limits/);
});
