import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fault, requireValue } from './errors.mjs';

export const inputAudioHash = audio => createHash('sha256').update(`${audio.mimeType}:${audio.base64}`).digest('hex');

function pcmDuration(bytes) {
  requireValue(bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE', 'INVALID_AUDIO', '无法读取录音。');
  let offset = 12;
  let byteRate = 0;
  while (offset + 8 <= bytes.length) {
    const kind = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    if (kind === 'fmt ' && size >= 16) byteRate = bytes.readUInt32LE(offset + 16);
    if (kind === 'data') {
      requireValue(byteRate > 0, 'INVALID_AUDIO', '录音缺少有效采样信息。');
      return (bytes.length - offset - 8) / byteRate;
    }
    offset += 8 + size + size % 2;
  }
  throw fault('INVALID_AUDIO', '录音没有音频数据。');
}

export async function normalizeAudio(audio, signal) {
  if (signal?.aborted) throw fault('AUDIO_CANCELLED', '录音处理已取消。', 409);
  const bytes = Buffer.from(audio.base64, 'base64');
  requireValue(bytes.length > 0 && bytes.length <= 8 * 1024 * 1024, 'INVALID_AUDIO', '录音为空或超过 8 MB。');
  const format = audio.mimeType.startsWith('audio/webm') ? 'matroska' : audio.mimeType.startsWith('audio/mp4') ? 'mov' : audio.mimeType.startsWith('audio/ogg') ? 'ogg' : 'wav';
  const output = await new Promise((resolve, reject) => {
    let finished = false;
    let length = 0;
    const chunks = [];
    const process = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'pipe', '-f', format, '-i', 'pipe:0', '-map', '0:a:0', '-vn', '-t', '61', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const finish = (error, result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (error) { process.kill(); reject(error); } else resolve(result);
    };
    const abort = () => finish(fault('AUDIO_CANCELLED', '录音处理已取消。', 409));
    const timer = setTimeout(() => finish(fault('AUDIO_TIMEOUT', '录音解码超时。', 408)), 5000);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    process.on('error', error => finish(fault(error.code === 'ENOENT' ? 'AUDIO_DECODER_MISSING' : 'INVALID_AUDIO', error.code === 'ENOENT' ? '本机需要 FFmpeg 才能处理录音。' : '无法处理录音。', 503)));
    process.stdout.on('data', chunk => {
      length += chunk.length;
      if (length > 2 * 1024 * 1024) return finish(fault('AUDIO_TOO_LONG', '录音超过时长限制。'));
      chunks.push(chunk);
    });
    process.stderr.resume();
    process.stdin.on('error', () => {});
    process.on('close', code => finish(code === 0 ? null : fault('INVALID_AUDIO', '录音损坏或格式不支持。'), Buffer.concat(chunks)));
    process.stdin.end(bytes);
  });
  const durationSeconds = pcmDuration(output);
  requireValue(durationSeconds > 0 && durationSeconds <= 60.25, 'AUDIO_TOO_LONG', '录音不能超过 60 秒。');
  return { mimeType: 'audio/wav', base64: output.toString('base64'), durationSeconds };
}
