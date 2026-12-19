import {waveFromPcm} from '../server/pronunciation-assessment.mjs';
import {syntheticResult} from '../tests/helpers/feedback.mjs';
import {previewRuntimeOptions} from '../tests/helpers/preview-runtime.mjs';

const complete = 'Thank you! Your home looks lovely.';

// A short audible marker lets the player exercise real WAV playback without
// needing a speech service. The preview fixture itself returns silence.
function playbackMarker() {
  const samples = 3200;
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const envelope = Math.sin(Math.PI * i / samples);
    pcm.writeInt16LE(Math.round(3000 * envelope * Math.sin(2 * Math.PI * 440 * i / 16000)), i * 2);
  }
  return waveFromPcm(pcm);
}

async function assess(pcm, {referenceText}) {
  if (!pcm.length || referenceText !== complete) throw new Error('离线发音测评收到非预期的录音或参考句。');
  const result = syntheticResult();
  const [segment] = result.segments;
  segment.text = referenceText;
  segment.words = referenceText.match(/[A-Za-z]+/gu).map(word => ({...segment.words[0], word}));
  return result;
}

export function offlineOptions(current) {
  // Only ASR reads the active sample. Both judgments use the submitted text
  // and the lesson goal, never the expected pass/fail flag.
  const runtime = previewRuntimeOptions({
    pronunciation:true, asrText:() => current().text, goalExamples:{'arrival-2':complete},
  });
  return {
    config:runtime.config,
    providerFactory:({usageHooks, config}) => {
      const provider = runtime.providerFactory({mode:'live', usageHooks, config});
      return {
        ...provider,
        async synthesize(...args) {
          const audio = await provider.synthesize(...args);
          return {...audio, bytes:playbackMarker()};
        },
      };
    },
    pronunciation:{config:runtime.assessmentConfig, assessorFactory:async () => ({assess})},
  };
}
