import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { validateAssessmentResult } from './pronunciation-assessment.mjs';
import { safeAssessmentDiagnostic } from './assessment-diagnostics.mjs';

// Only locally constructed messages and numeric diagnostics may reach the UI.
// Never persist the provider's message, signed URL, or native WebSocket error.
const failures = new WeakMap();
const resultDiagnostics = new WeakMap();
export function tencentResultDetails(result) {
  const details=result && resultDiagnostics.get(result);
  return details ? structuredClone(details) : null;
}
export function tencentFailureDetails(error) {
  const details = error && failures.get(error);
  return details ? structuredClone(details) : null;
}

function serviceFailure(response) {
  const code = Number.isSafeInteger(response.code) && response.code > 0 && response.code <= 9999 ? response.code : null;
  const unauthorized = code === 4002 && typeof response.message === 'string'
    && /请求未授权|UnauthorizedOperation/u.test(response.message);
  const reasons = {
    4001: '请求参数不合法。',
    4002: unauthorized ? '子用户未获口语评测权限，请联系主账号管理员授权。' : '鉴权失败，请核对主账号 AppID、密钥、子用户权限和系统时间。',
    4003: '此 AppID 尚未开通口语评测服务，请在腾讯控制台开通。',
    4004: '口语评测资源包已耗尽，请检查资源包或后付费设置。',
    4005: '腾讯账户欠费，口语评测已停止服务。',
    4006: '腾讯账号的评测并发已到上限。',
    4007: '腾讯无法解码音频，请检查录音格式。',
    4014: '音频超过腾讯评测时长限制。',
    4109: '腾讯暂不支持本次评测功能。',
  };
  const description = reasons[code] ?? '评测服务拒绝请求。';
  return { providerCode: code, reason: unauthorized ? 'unauthorized' : 'service-rejected',
    message: `腾讯口语评测${code == null ? '' : `（${code}）`}：${description}费用状态未知。` };
}

export function loadTencentConfig(env = process.env) {
  return {
    provider: 'tencent', cloud: 'china', currency: 'CNY', region: 'china', locale: 'en-US', sdkVersion: 'native-ws-1',
    appId: env.TENCENT_SOE_APP_ID?.trim() || '',
    secretId: env.TENCENT_SOE_SECRET_ID?.trim() || '',
    secretKey: env.TENCENT_SOE_SECRET_KEY?.trim() || '',
    unitPrice: env.TENCENT_SOE_UNIT_PRICE?.trim() ? Number(env.TENCENT_SOE_UNIT_PRICE) : null,
    reservedUnits: env.TENCENT_SOE_RESERVED_UNITS?.trim() ? Number(env.TENCENT_SOE_RESERVED_UNITS) : 15,
    scoreCoeff: env.TENCENT_SOE_SCORE_COEFF?.trim() ? Number(env.TENCENT_SOE_SCORE_COEFF) : 4,
  };
}

export function tencentIdentity(config) {
  if (config.provider !== 'tencent' || config.cloud !== 'china' || config.currency !== 'CNY' || config.region !== 'china'
    || config.locale !== 'en-US' || config.sdkVersion !== 'native-ws-1' || typeof config.appId !== 'string'
    || (config.appId && !/^[1-9]\d{0,19}$/u.test(config.appId))
    || !Number.isFinite(config.scoreCoeff) || config.scoreCoeff < 1 || config.scoreCoeff > 4) throw new Error('评测腾讯配置的公开标识无效。');
  const endpoint = config.appId ? `wss://soe.cloud.tencent.com/soe/api/${config.appId}` : null;
  if (config.endpoint != null && config.endpoint !== endpoint) throw new Error('评测腾讯配置不接受自定义端点。');
  return { provider: 'tencent', cloud: 'china', region: 'china', endpoint, appId: config.appId,
    currency: 'CNY', locale: 'en-US', sdkVersion: 'native-ws-1', mode: 'unscripted', prosody: false, scoreCoeff: config.scoreCoeff };
}

export function assertTencentConfig(config) {
  if (!tencentIdentity(config).endpoint || typeof config.secretId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(config.secretId)
    || typeof config.secretKey !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(config.secretKey)
    || !Number.isFinite(config.unitPrice) || config.unitPrice <= 0 || config.unitPrice > 1
    || !Number.isSafeInteger(config.reservedUnits) || config.reservedUnits < 1 || config.reservedUnits > 100) {
    throw new Error('评测腾讯配置不完整：请设置账号 AppID、SecretId、SecretKey、人民币计费单价及预留次数。');
  }
}

export function inspectTencentReference(value) {
  if (typeof value !== 'string' || value.length > 1000) return {issue:'length'};
  const text = value.replace(/[’‘]/gu, "'").replace(/[“”]/gu, '"').trim().replace(/\s+/gu, ' ');
  const words = text.match(/[A-Za-z]+(?:['-][A-Za-z]+)*/gu) ?? [];
  if (words.length > 30) return {issue:'long',count:words.length};
  if (/\d/u.test(text)) return {issue:'digits'};
  if (!/^[A-Za-z .,!?;:'"()-]+$/u.test(text) || !words.length) return {issue:'characters'};
  return {text};
}

export function normalizeTencentReference(value) {
  const {text,issue}=inspectTencentReference(value);
  if (issue==='length') throw new Error('请核对参考文本：仅支持 1～30 个英文单词。');
  if (issue) throw new Error('请核对参考文本：仅支持 1～30 个英文单词，不支持评测指令或音素标注。');
  return text;
}

export function tencentSignedUrl(config, { timestamp = Math.floor(Date.now() / 1000), nonce = randomInt(1, 1000000000), voiceId = randomUUID(), referenceText, recorded = false } = {}) {
  assertTencentConfig(config);
  if (typeof recorded !== 'boolean' || (recorded && referenceText === undefined)) throw new Error('录音评测需要句子参考文本。');
  const reference = referenceText === undefined ? '' : normalizeTencentReference(referenceText);
  const parameters = {
    eval_mode: referenceText === undefined ? 3 : 1, expired: timestamp + 300, keyword: '', nonce, rec_mode: recorded ? 1 : 0, ref_text: reference,
    score_coeff: config.scoreCoeff.toFixed(6), secretid: config.secretId, sentence_info_enabled: 0,
    server_engine_type: '16k_en', text_mode: 0, timestamp, voice_format: 0, voice_id: voiceId,
  };
  const keys = Object.keys(parameters).sort();
  const location = `soe.cloud.tencent.com/soe/api/${config.appId}`;
  const original = `${location}?${keys.map(key => `${key}=${parameters[key]}`).join('&')}`;
  const signature = createHmac('sha1', config.secretKey).update(original).digest('base64');
  return `wss://${location}?${keys.map(key => `${key}=${encodeURIComponent(parameters[key])}`).join('&')}&signature=${encodeURIComponent(signature)}`;
}

export function projectTencentResult(raw, durationSeconds, { mode = 'unscripted' } = {}) {
  const empty = issue => ({ status: 'unassessable', segments: [], issues: [issue], endReason: 'session-stopped' });
  if (raw == null || (Array.isArray(raw.Words) && !raw.Words.length)) return empty('no-match');
  let detail={validationCode:'normalized-result'};
  const check=(condition,validationCode,field,value,wordIndex)=>{
    if(condition)return;
    detail={validationCode,field,valueType:value===null?'null':Array.isArray(value)?'array':typeof value,
      ...(typeof value==='number'?{observedValue:value}:{}),...(wordIndex===undefined?{}:{wordIndex})};
    throw new Error('评测结果未通过校验。');
  };
  const score=(value,max,code,field,index)=>{
    check(Number.isFinite(value)&&value>=0&&value<=max,code,field,value,index);return value;
  };
  const timing=(word,index)=>{
    if(word.MemBeginTime===-1&&word.MemEndTime===-1)return {offset:null,duration:null};
    for(const field of ['MemBeginTime','MemEndTime'])check(Number.isSafeInteger(word[field])&&word[field]>=0,'word-timing',field,word[field],index);
    check(word.MemEndTime>=word.MemBeginTime,'word-timing-order','MemEndTime',word.MemEndTime,index);
    check(word.MemEndTime<=Math.ceil(durationSeconds*1000),'word-timing-range','MemEndTime',word.MemEndTime,index);
    return {offset:word.MemBeginTime*10000,duration:(word.MemEndTime-word.MemBeginTime)*10000};
  };
  try {
    check(Number.isFinite(durationSeconds)&&durationSeconds>0&&durationSeconds<=30,'audio-duration','durationSeconds',durationSeconds);
    check(raw.SentenceId==null||raw.SentenceId===-1||mode==='sentence'&&raw.SentenceId===0,'sentence-id','SentenceId',raw.SentenceId);
    check(Array.isArray(raw.Words)&&raw.Words.length<=500,'words-shape','Words',raw.Words);
    const words=raw.Words.flatMap((word,index)=>{
      if(word?.MatchTag===5)return [];
      check(typeof word?.Word==='string'&&word.Word.trim().length>0&&word.Word.length<=100,'word-text','Word',word?.Word,index);
      check((mode==='sentence'?[0,1,2,3,4]:[0,4]).includes(word.MatchTag),'word-match-tag','MatchTag',word.MatchTag,index);
      // Tencent documents '*' + MatchTag=1 as unrecognized extra speech, not
      // a recognized word. Keep the provider's valid aggregate score without
      // fabricating a word or a zero score for this placeholder.
      if(mode==='sentence'&&word.Word==='*'&&word.MatchTag===1)return [];
      check(word.Word!=='*','word-placeholder','Word',word.Word,index);
      return [{word:word.Word,...timing(word,index),
        accuracy:mode==='sentence'&&word.PronAccuracy===-1?null:score(word.PronAccuracy,100,'word-score','PronAccuracy',index),
        errorType:mode==='sentence'?({1:'Insertion',2:'Omission',3:'Mispronunciation'}[word.MatchTag]??null):null,phonemes:[]}];
    });
    if(!words.length)return empty('no-match');
    return validateAssessmentResult({status:'assessed',issues:[],segments:[{
      text:words.map(word=>word.word).join(' '),offset:0,duration:Math.round(durationSeconds*10000000),
      accuracy:score(raw.PronAccuracy,100,'sentence-score','PronAccuracy'),
      fluency:score(raw.PronFluency,1,'sentence-fluency','PronFluency')*100,words,
    }]});
  } catch {
    const result=empty('invalid-assessment');
    resultDiagnostics.set(result,safeAssessmentDiagnostic({version:1,outcome:'unassessable',stage:'validation',reason:'invalid-assessment',...detail,
      audioDurationMs:Math.round(durationSeconds*1000),...(Array.isArray(raw.Words)?{wordCount:raw.Words.length}:{})}));
    return result;
  }
}

export async function createTencentAssessor(config, { WebSocketClass = globalThis.WebSocket } = {}) {
  assertTencentConfig(config);
  if (typeof WebSocketClass !== 'function') throw new Error('评测需要支持 WebSocket 的 Node.js 环境。');
  return {
    async assess(pcm, { durationSeconds, signal, timeoutMs = 60000, referenceText, recorded = false } = {}) {
      if (!Buffer.isBuffer(pcm) || !pcm.length || pcm.length % 2 || !Number.isFinite(durationSeconds)
        || durationSeconds <= 0 || durationSeconds > 30 || Math.abs(pcm.length / 32000 - durationSeconds) > 0.01
        || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120000) throw new Error('评测音频或时限无效。');
      if (signal?.aborted) throw new Error('评测已取消，未建立连接。');
      if (referenceText !== undefined) referenceText = normalizeTencentReference(referenceText);
      return new Promise((resolve, reject) => {
        let socket;
        let settled = false;
        let started = false;
        let endSent = false;
        let finalResult = null;
        let offset = 0;
        let frameTimer;
        let timeoutTimer;
        const finish = (error, result) => {
          if (settled) return;
          settled = true;
          clearTimeout(frameTimer);
          clearTimeout(timeoutTimer);
          signal?.removeEventListener('abort', onAbort);
          try { socket?.close(); } catch {}
          if (error) reject(error); else resolve(result);
        };
        const fail = (message, providerCode = null, reason = 'request-failed') => {
          const error = new Error(message);
          error.diagnostic = Object.freeze({ providerCode, reason, stage: started ? 'streaming' : 'handshake', audioBytesSent: offset });
          failures.set(error, { message, diagnostic: error.diagnostic });
          finish(error);
        };
        const onAbort = () => fail('评测已取消，费用状态未知。', null, 'canceled');
        const pump = () => {
          if (settled) return;
          try {
            if (socket.readyState !== 1) return fail('评测连接拥塞或中断，费用状态未知。', null, 'connection-closed');
            if (socket.bufferedAmount > 128000) return fail('评测连接拥塞或中断，费用状态未知。', null, 'backpressure');
            // Tencent rec_mode=1 accepts exactly one binary message. Send
            // the end marker in the same turn, even if the full clip is
            // larger than the live stream's backpressure threshold.
            if (recorded) {
              socket.send(pcm);
              offset = pcm.length;
              if (settled) return;
            }
            if (offset === pcm.length) {
              endSent = true;
              socket.send(JSON.stringify({ type: 'end' }));
              return;
            }
            const frame = pcm.subarray(offset, offset + 1280);
            socket.send(frame);
            offset += frame.length;
            if (!settled) frameTimer = setTimeout(pump, frame.length / 32);
          } catch { fail('评测音频发送失败，费用状态未知。', null, 'send-failed'); }
        };
        const onMessage = event => {
          if (settled) return;
          try {
            if (typeof event.data !== 'string' || event.data.length > 524288) return fail('评测响应格式无效，费用状态未知。', null, 'invalid-response');
            const response = JSON.parse(event.data);
            if ([4105, 4108].includes(response.code)) return finish(null, { status: 'unassessable', segments: [], issues: ['no-match'], endReason: 'session-stopped' });
            if (response.code !== 0) {
              const failure = serviceFailure(response);
              return fail(failure.message, failure.providerCode, failure.reason);
            }
            const result = typeof response.result === 'string' ? JSON.parse(response.result) : response.result;
            if (endSent && (result?.SentenceId === -1 || referenceText !== undefined && result?.SentenceId === 0)) finalResult = result;
            if (response.final === 1) {
              if (!endSent) return finish(null, { status: 'unassessable', segments: [], issues: ['incomplete-stream'], endReason: 'session-stopped' });
              return finish(null, projectTencentResult(result ?? finalResult, durationSeconds, { mode: referenceText === undefined ? 'unscripted' : 'sentence' }));
            }
            if (!started) { started = true; pump(); }
          } catch { fail('评测响应格式无效，费用状态未知。', null, 'invalid-response'); }
        };
        try {
          socket = new WebSocketClass(tencentSignedUrl(config, { referenceText, recorded }));
          socket.addEventListener('message', onMessage);
          socket.addEventListener('error', () => fail('评测连接失败，费用状态未知。', null, 'connection-failed'));
          socket.addEventListener('close', () => { if (!settled) fail('评测未返回完整结果，费用状态未知。', null, 'connection-closed'); });
          signal?.addEventListener('abort', onAbort, { once: true });
          timeoutTimer = setTimeout(() => fail('评测超时，费用状态未知。', null, 'timeout'), timeoutMs);
          if (signal?.aborted) onAbort();
        } catch { fail('评测连接初始化失败，未自动重试。', null, 'connection-init-failed'); }
      });
    },
  };
}
