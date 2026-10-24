function score(value) {
  if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error('评测结果缺少可靠分数。');
  return value;
}

function timing(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('评测结果缺少可靠时间位置。');
  return value;
}

function optionalWordTiming(word) {
  if (word.offset === null && word.duration === null) return { offset: null, duration: null };
  return { offset: timing(word.offset), duration: timing(word.duration) };
}

export function pcmFromWave(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw new Error('规范化 WAV 无效。');
  let validFormat = false;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4);
    const kind = bytes.toString('ascii', offset, offset + 4);
    if (kind === 'fmt ' && size >= 16 && offset + 24 <= bytes.length) {
      validFormat = bytes.readUInt16LE(offset + 8) === 1 && bytes.readUInt16LE(offset + 10) === 1
        && bytes.readUInt32LE(offset + 12) === 16000 && bytes.readUInt16LE(offset + 22) === 16;
    }
    if (kind === 'data' && validFormat) {
      const pcm = bytes.subarray(offset + 8, size === 0xffffffff ? undefined : offset + 8 + size);
      if (!pcm.length || pcm.length % 2 || (size !== 0xffffffff && offset + 8 + size > bytes.length)) throw new Error('音频数据无效。');
      return pcm;
    }
    offset += 8 + size + size % 2;
  }
  throw new Error('音频缺少 16 kHz 单声道 PCM 数据。');
}

// Add only a playback container; the samples are unchanged from the assessor input.
export function waveFromPcm(pcm) {
  const wave = Buffer.alloc(44 + pcm.length);
  wave.write('RIFF'); wave.writeUInt32LE(wave.length - 8, 4); wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(16000, 24); wave.writeUInt32LE(32000, 28);
  wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34);
  wave.write('data', 36); wave.writeUInt32LE(pcm.length, 40); pcm.copy(wave, 44);
  return wave;
}

export function validateAssessmentResult(result) {
  if (!result || !['assessed', 'unassessable'].includes(result.status) || !Array.isArray(result.segments) || result.segments.length > 100
    || !Array.isArray(result.issues) || result.issues.length > 200 || result.issues.some(issue => !['no-match', 'unexpected-result', 'invalid-assessment', 'incomplete-stream'].includes(issue))
    || (result.status === 'assessed' && (!result.segments.length || result.issues.length))) throw new Error('评测结果格式无效。');
  const segments = result.segments.map(segment => {
    if (typeof segment.text !== 'string' || !segment.text.trim() || segment.text.length > 4000
      || !Array.isArray(segment.words) || segment.words.length > 500) throw new Error('评测结果格式无效。');
    return {
      text: segment.text, offset: timing(segment.offset), duration: timing(segment.duration),
      accuracy: score(segment.accuracy), fluency: score(segment.fluency),
      words: segment.words.map(word => {
        if (typeof word.word !== 'string' || word.word.length > 100 || !Array.isArray(word.phonemes) || word.phonemes.length > 100) throw new Error('评测词级结果无效。');
        return {
          word: word.word, ...optionalWordTiming(word), accuracy: word.accuracy === null ? null : score(word.accuracy),
          errorType: ['None', 'Mispronunciation', 'Omission', 'Insertion'].includes(word.errorType) ? word.errorType : null,
          phonemes: word.phonemes.map(phoneme => {
            if (typeof phoneme.phoneme !== 'string' || phoneme.phoneme.length > 50) throw new Error('音素结果无效。');
            return { phoneme: phoneme.phoneme, accuracy: score(phoneme.accuracy) };
          }),
        };
      }),
    };
  });
  return { status: result.status, segments, issues: [...result.issues], endReason: 'session-stopped' };
}
