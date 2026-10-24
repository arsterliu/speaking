import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAudio } from '../server/audio.mjs';

function wave(seconds) {
  const frames = Math.floor(seconds * 16000);
  const bytes = Buffer.alloc(44 + frames * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(frames * 2, 40);
  return { mimeType: 'audio/wav', base64: bytes.toString('base64') };
}

test('真实解码将录音规范成单声道WAV并测出时长', async () => {
  const audio = await normalizeAudio(wave(0.25));
  assert.equal(audio.mimeType, 'audio/wav');
  assert.ok(Math.abs(audio.durationSeconds - 0.25) < 0.02);
  assert.equal(Buffer.from(audio.base64, 'base64').toString('ascii', 0, 4), 'RIFF');
});
test('畸形及超过录音上限的数据在送往供应商前拒绝', async () => {
  await assert.rejects(normalizeAudio({ mimeType: 'audio/wav', base64: 'YWJjZA==' }), { code: 'INVALID_AUDIO' });
  await assert.rejects(normalizeAudio(wave(61)), { code: 'AUDIO_TOO_LONG' });
});

test('已取消的录音不再启动解码', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(normalizeAudio(null, controller.signal), { code: 'AUDIO_CANCELLED' });
});
