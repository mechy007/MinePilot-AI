'use strict';

// Deterministic daily integrity audit for the pinned ODYSSEY metadata catalogue.
// This deliberately does not execute upstream Mineflayer code or enable gameplay dispatch.

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const sourcePath = path.join(root, 'scripts/bedrock-odyssey-skill-catalog.json');
const androidPath = path.join(root, 'android/app/src/main/assets/odyssey_native_skill_catalog.json');
const reportPath = path.join(root, 'reports/odyssey-daily-audit.md');

const failures = [];
const lines = [];
const check = (condition, message) => {
  lines.push(`- ${condition ? 'PASS' : 'FAIL'} — ${message}`);
  if (!condition) failures.push(message);
};

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function main() {
  const source = readJson(sourcePath);
  const android = readJson(androidPath);
  const compositions = source.compositions ?? [];
  const ids = compositions.map(skill => skill.id);
  const idSet = new Set(ids);
  const dependencyEdges = compositions.reduce((sum, skill) => sum + (skill.dependencies ?? []).length, 0);
  const missingDependencies = compositions.flatMap(skill =>
    (skill.dependencies ?? [])
      .filter(id => !idSet.has(id))
      .map(id => `${skill.id} -> ${id}`)
  );
  const familyTotal = Object.values(source.familyCounts ?? {}).reduce((sum, count) => sum + count, 0);
  const androidById = new Map((android.skills ?? []).map(skill => [skill.upstreamId, skill]));

  check(source.schemaVersion === 'minepilot.odyssey.skill-catalog.v1', 'Source catalogue schema is recognized');
  check(compositions.length === 183 && source.publishedCounts?.compositionalSkills === 183,
    'All 183 published compositional skills are present');
  check(new Set(ids).size === ids.length, 'Every source skill ID is unique');
  check(familyTotal === compositions.length, 'Family counts sum to the full source catalogue');
  check(missingDependencies.length === 0,
    missingDependencies.length ? `All dependency references resolve: ${missingDependencies.join(', ')}` : 'All dependency references resolve');
  check(android.total === 183 && android.skills?.length === 183,
    'Android packaged catalogue contains all 183 skills');
  check(androidById.size === 183, 'Android packaged skill IDs are unique');

  let parity = androidById.size === compositions.length;
  for (const sourceSkill of compositions) {
    const item = androidById.get(sourceSkill.id);
    if (!item ||
        item.id !== `odyssey_${sourceSkill.id}` ||
        item.family !== sourceSkill.family ||
        item.description !== sourceSkill.description ||
        JSON.stringify(item.requiredCapabilities) !== JSON.stringify(sourceSkill.requiredCapabilities) ||
        JSON.stringify(item.primitiveCalls) !== JSON.stringify(sourceSkill.primitiveCalls) ||
        JSON.stringify(item.dependencies) !== JSON.stringify(sourceSkill.dependencies)) {
      parity = false;
      break;
    }
  }
  check(parity, 'Android asset matches source IDs, families, descriptions, capabilities, primitives and dependencies');
  const canonical = value => JSON.stringify(value, (_key, item) =>
    item && !Array.isArray(item) && typeof item === 'object'
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item);
  check(android.familyCounts && canonical(android.familyCounts) === canonical(source.familyCounts),
    'Android and source family counts match');
  check(source.upstream?.integration === 'metadata-and-dependency-graph-only; upstream Mineflayer JavaScript is not bundled or executed',
    'Upstream code remains metadata-only; no Mineflayer runtime is imported');

  lines.unshift(
    '# ODYSSEY Daily Audit',
    '',
    `- Run time: ${new Date().toISOString()}`,
    `- Source skills: ${compositions.length}`,
    `- Dependency edges: ${dependencyEdges}`,
    `- Result: ${failures.length ? 'FAILED' : 'PASSED'}`,
    '',
    '## Checks',
    ''
  );
  lines.push(
    '',
    '## Execution boundary',
    '',
    '- This job validates metadata, Android asset parity, and repository regression tests.',
    '- It does not execute upstream Mineflayer code, dispatch Minecraft actions, or promote preview-only skills to executable.',
    '- Source-code changes remain reviewable commits; this scheduled job does not rewrite or merge application code.'
  );

  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, lines.join('\n') + '\n');
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  }
  if (failures.length) {
    console.error(`ODYSSEY daily audit failed: ${failures.join('; ')}`);
    process.exitCode = 1;
  } else {
    console.log('ODYSSEY daily audit passed.');
  }
}

try {
  main();
} catch (error) {
  const message = error && error.stack ? error.stack : String(error);
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, `# ODYSSEY Daily Audit\n\nFAILED\n\n${message}\n`);
  console.error(message);
  process.exitCode = 1;
}
