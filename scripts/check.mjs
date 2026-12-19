import { readdirSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';

let files = 0;
for (const directory of ['server', 'scripts', 'tests', 'public', 'deploy']) {
  for (const entry of readdirSync(directory, { withFileTypes: true, recursive: directory!=='deploy' })) {
    if (!entry.isFile() || !/\.(mjs|js)$/.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    const result = spawnSync(process.execPath, ['--check', path], { encoding: 'utf8', windowsHide: true });
    if (result.status !== 0) { process.stderr.write(result.stderr); process.exit(1); }
    files += 1;
  }
}
const prd = readFileSync(resolve('doc/PRD_儿童英语口语训练_MVP_v0.1.md'), 'utf8');
const testPlan = readFileSync(resolve('doc/TEST_PLAN.md'), 'utf8');
for (let index = 1; index <= 42; index += 1) {
  const id = `AC-${String(index).padStart(2, '0')}`;
  if (!prd.includes(`| ${id} |`) || !testPlan.includes(`| ${id} |`)) throw new Error(`Missing requirement mapping: ${id}`);
}
process.stdout.write(`${files} JavaScript files parsed; AC-01—AC-42 mapped. This check does not prove behavior or live service quality.\n`);
