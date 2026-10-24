import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { course, fixed, fixedResponse, helpText } from './course.mjs';

export function collectFixedTexts(curriculum = course) {
  if (curriculum.id !== course.id) return curriculum.fixedTexts.map(entry => ({ ...entry, spokenText: entry.spokenText ?? spokenFixedText(entry.text) }));
  const entries = new Map();
  const add = (text, source) => {
    if (typeof text === 'string' && text.trim() && !entries.has(text)) entries.set(text, { text, source });
  };
  for (const text of Object.values(fixed)) add(text, 'fixed');
  for (const text of Object.values(course.instructions)) add(text, 'course-instruction');
  for (const step of new Set([...course.steps, ...Object.keys(course.instructions)])) {
    for (const kind of ['instruction', 'keyword', 'starter', 'example']) add(helpText(kind, { step }), 'help');
  }
  for (const type of ['ask_preference', 'invite_question', 'uncertain', 'out_of_scope', 'stop', 'safety', 'help']) {
    add(fixedResponse({ type }), 'fixed-response');
  }
  for (const [fruit, polarity] of Object.entries(course.robot)) {
    for (const remaining of [[], Object.keys(course.robot).filter(candidate => candidate !== fruit)]) {
      add(fixedResponse({ type: 'answer_robot', fruit, polarity, remaining }), 'fixed-response');
    }
  }
  add('Apples are nice! Do you like bananas too?', 'demo-synthetic');
  add('Okay! Do you like bananas too?', 'demo-synthetic');
  return [...entries.values()].map(entry => ({ ...entry, spokenText: spokenFixedText(entry.text) }));
}

export function spokenFixedText(text) {
  return text.replace(/[\s.。…]*\/\s*/gu, '. ');
}

export function fixedMediaHash(value) {
  return createHash('sha256').update(value).digest('hex');
}

function checkedPath(directory, file) {
  if (typeof file !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(file)) throw new Error('Invalid fixed media file path.');
  const root = realpathSync(directory);
  const target = realpathSync(join(root, file));
  const local = relative(root, target);
  if (!local || local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local)) throw new Error('Fixed media path is outside its directory.');
  if (!statSync(target).isFile()) throw new Error('Fixed media path is not a file.');
  return target;
}

export function readFixedManifest(directory, { allowStaleVersion = false, curriculum = course } = {}) {
  let manifest;
  try { manifest = JSON.parse(readFileSync(checkedPath(directory, 'manifest.json'), 'utf8')); }
  catch (error) { throw new Error('Cannot read fixed media manifest.', { cause: error }); }
  if (manifest?.schemaVersion !== 1 || !Array.isArray(manifest.items)
    || !['windows', 'live'].includes(manifest.provider) || manifest.reviewStatus !== 'development-unreviewed'
    || typeof manifest.courseVersion !== 'string' || !manifest.courseVersion
    || (manifest.courseId || course.id) !== curriculum.id
    || (!allowStaleVersion && manifest.courseVersion !== curriculum.version)) {
    throw new Error('Invalid fixed media manifest or course version.');
  }
  const hashes = new Set();
  for (const item of manifest.items) {
    if (!item || typeof item.text !== 'string' || !/^[a-f0-9]{64}$/.test(item.textHash)
      || item.textHash !== fixedMediaHash(item.text) || hashes.has(item.textHash)) {
      throw new Error('Invalid or duplicate fixed media text hash.');
    }
    hashes.add(item.textHash);
  }
  return manifest;
}

export function validateFixedAudio(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length <= 44 || bytes.toString('ascii', 0, 4) !== 'RIFF'
    || bytes.toString('ascii', 8, 12) !== 'WAVE' || bytes.readUInt32LE(4) + 8 !== bytes.length) {
    throw new Error('Invalid fixed audio: expected a complete WAV file.');
  }
  return bytes;
}

export function readFixedMediaItem(directory, item, curriculum = course) {
  const expected = collectFixedTexts(curriculum).find(entry => entry.text === item?.text);
  if (!expected || item.textHash !== fixedMediaHash(item.text)) throw new Error('Invalid fixed media text hash.');
  if (item.courseVersion !== curriculum.version || (item.courseId || course.id) !== curriculum.id) throw new Error('Fixed media course version mismatch.');
  if (item.source !== expected.source) throw new Error('Fixed media source mismatch.');
  if ((item.spokenText ?? item.text) !== expected.spokenText) throw new Error('Fixed media spoken text mismatch.');
  if (item.reviewStatus !== 'unreviewed') throw new Error('Invalid fixed media review status.');
  if (typeof item.file !== 'string' || !item.file.endsWith('.wav')) throw new Error('Invalid fixed media file.');
  const bytes = readFileSync(checkedPath(directory, item.file));
  if (item.audioHash !== fixedMediaHash(bytes)) throw new Error('Fixed media audio hash mismatch.');
  validateFixedAudio(bytes);
  return { bytes, mimeType: 'audio/wav', reviewStatus: item.reviewStatus, source: item.source };
}

export function loadFixedMedia(directory, { curriculum = course } = {}) {
  try {
    if (!statSync(directory).isDirectory()) throw new Error('Fixed media directory is not a directory.');
  } catch (error) {
    if (error.code === 'ENOENT') return new Map();
    throw error;
  }
  const manifest = readFixedManifest(directory, {curriculum});
  return new Map(manifest.items.map(item => [item.text, readFixedMediaItem(directory, item, curriculum)]));
}
