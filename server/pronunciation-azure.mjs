const sdkVersion = '1.52.0';

export function loadAzureConfig(env = process.env) {
  const cloud = env.AZURE_SPEECH_CLOUD?.trim() || 'china';
  return {
    provider: 'azure', cloud, currency: cloud === 'china' ? 'CNY' : 'USD',
    key: env.AZURE_SPEECH_KEY?.trim() || '',
    region: env.AZURE_SPEECH_REGION?.trim() || '',
    hourlyPrice: env.AZURE_SPEECH_HOURLY_PRICE?.trim() ? Number(env.AZURE_SPEECH_HOURLY_PRICE) : null,
    locale: 'en-US', sdkVersion,
  };
}

export function azureEndpoint(config) {
  if (!['china', 'global'].includes(config.cloud) || typeof config.region !== 'string' || !/^[a-z][a-z0-9]{1,39}$/u.test(config.region)
    || (config.cloud === 'china' && !['chinaeast2', 'chinanorth2', 'chinanorth3'].includes(config.region))
    || (config.cloud === 'global' && config.region.startsWith('china'))) throw new Error('Azure 配置的云环境与区域不匹配。');
  const suffix = config.cloud === 'china' ? 'azure.cn' : 'microsoft.com';
  const endpoint = `wss://${config.region}.stt.speech.${suffix}/speech/recognition/conversation/cognitiveservices/v1`;
  if (config.endpoint != null && config.endpoint !== endpoint) throw new Error('Azure 配置不接受自定义端点。');
  return endpoint;
}

export function assertAzureConfig(config) {
  azureEndpoint(config);
  if (typeof config.key !== 'string' || !config.key.trim() || typeof config.region !== 'string'
    || config.provider !== 'azure' || config.locale !== 'en-US' || config.currency !== (config.cloud === 'china' ? 'CNY' : 'USD')
    || !Number.isFinite(config.hourlyPrice) || config.hourlyPrice <= 0 || config.hourlyPrice > 100) {
    throw new Error('Azure 配置不完整或无效：请设置国内／全球云、对应密钥、资源区域与同币种小时单价。');
  }
}

function score(value) {
  if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error('评测结果缺少可靠分数。');
  return value;
}

function timing(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('评测结果缺少可靠时间位置。');
  return value;
}

export function projectAzureSegment(raw) {
  const best = raw?.NBest?.[0];
  if (raw?.RecognitionStatus !== 'Success' || typeof best?.Display !== 'string' || !best.Display.trim()
    || best.Display.length > 4000 || !Array.isArray(best.Words) || best.Words.length > 500) throw new Error('评测结果不可评估。');
  return {
    text: best.Display, offset: timing(raw.Offset), duration: timing(raw.Duration),
    accuracy: score(best.PronunciationAssessment?.AccuracyScore), fluency: score(best.PronunciationAssessment?.FluencyScore),
    words: best.Words.map(word => {
      if (typeof word.Word !== 'string' || word.Word.length > 100 || (word.Phonemes?.length ?? 0) > 100) throw new Error('评测词级结果无效。');
      return {
        word: word.Word, offset: timing(word.Offset), duration: timing(word.Duration), accuracy: score(word.PronunciationAssessment?.AccuracyScore),
        errorType: ['None', 'Mispronunciation', 'Omission', 'Insertion'].includes(word.PronunciationAssessment?.ErrorType) ? word.PronunciationAssessment.ErrorType : null,
        phonemes: (word.Phonemes ?? []).map(phoneme => {
          if (typeof phoneme.Phoneme !== 'string' || phoneme.Phoneme.length > 50) throw new Error('音素结果无效。');
          return { phoneme: phoneme.Phoneme, accuracy: score(phoneme.PronunciationAssessment?.AccuracyScore) };
        }),
      };
    }),
  };
}

export async function createAzureAssessor(config, { sdk } = {}) {
  assertAzureConfig(config);
  if (!sdk) {
    try { sdk = await import('microsoft-cognitiveservices-speech-sdk'); }
    catch { throw new Error('缺少 Azure Speech SDK，请先安装验证工具的可选依赖。'); }
  }
  return {
    sdkVersion,
    async assess(pcm, { durationSeconds, signal, timeoutMs = 45000 } = {}) {
      if (signal?.aborted) throw new Error('评测已取消。');
      if (!Buffer.isBuffer(pcm) || !pcm.length || pcm.length % 2 || !Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 30) throw new Error('评测音频无效。');
      let speechConfig;
      let stream;
      let audioConfig;
      let recognizer;
      try {
        speechConfig = sdk.SpeechConfig.fromEndpoint(new URL(azureEndpoint(config)), config.key);
        speechConfig.speechRecognitionLanguage = config.locale;
        speechConfig.outputFormat = sdk.OutputFormat?.Detailed;
        stream = sdk.AudioInputStream.createPushStream(sdk.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1));
        audioConfig = sdk.AudioConfig.fromStreamInput(stream);
        recognizer = new sdk.SpeechRecognizer(speechConfig, audioConfig);
        const assessment = new sdk.PronunciationAssessmentConfig('', sdk.PronunciationAssessmentGradingSystem.HundredMark, sdk.PronunciationAssessmentGranularity.Phoneme, false);
        assessment.applyTo(recognizer);
        const segments = [];
        const issues = [];
        return await new Promise((resolve, reject) => {
          let finished = false;
          let endOfStream = false;
          const finish = error => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', cancel);
            if (error) reject(error);
            else resolve({ status: segments.length && !issues.length ? 'assessed' : 'unassessable', segments, issues, endReason: 'session-stopped' });
          };
          const cancel = () => finish(new Error('评测已取消；本次费用状态需核对账单。'));
          const timer = setTimeout(() => finish(new Error('评测超时；本次费用状态需核对账单。')), timeoutMs);
          signal?.addEventListener('abort', cancel, { once: true });
          recognizer.recognized = (sender, event) => {
            if (finished) return;
            if (event.result.reason === sdk.ResultReason.NoMatch) { issues.push('no-match'); return; }
            if (event.result.reason !== sdk.ResultReason.RecognizedSpeech) { issues.push('unexpected-result'); return; }
            try {
              const projected = projectAzureSegment(JSON.parse(event.result.properties.getProperty(sdk.PropertyId.SpeechServiceResponse_JsonResult)));
              if (projected.offset + projected.duration > (durationSeconds + 0.5) * 10000000 || segments.length >= 100) throw new Error('时间或分段无效');
              segments.push(projected);
            } catch { issues.push('invalid-assessment'); }
          };
          recognizer.sessionStopped = () => {
            if (!endOfStream) issues.push('incomplete-stream');
            finish();
          };
          recognizer.canceled = (sender, event) => {
            if (event.reason === sdk.CancellationReason?.EndOfStream && event.errorCode === sdk.CancellationErrorCode?.NoError) { endOfStream = true; return; }
            finish(new Error('Azure 评测中止；请检查资源状态，本次费用未知。'));
          };
          if (signal?.aborted) { cancel(); return; }
          recognizer.startContinuousRecognitionAsync(() => {
            if (finished) return;
            try { stream.write(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength)); stream.close(); }
            catch { finish(new Error('音频发送失败；本次费用未知。')); }
          }, () => finish(new Error('Azure 评测启动失败；本次费用未知。')));
        });
      } finally {
        if (recognizer) await new Promise(resolve => {
          const timer = setTimeout(resolve, 1000);
          const done = () => { clearTimeout(timer); resolve(); };
          try { recognizer.stopContinuousRecognitionAsync(done, done); } catch { done(); }
        });
        for (const resource of [recognizer, audioConfig, stream, speechConfig]) { try { resource?.close?.(); } catch {} }
      }
    },
  };
}
