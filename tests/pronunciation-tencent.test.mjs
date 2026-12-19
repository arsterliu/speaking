import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { loadTencentConfig, assertTencentConfig, tencentIdentity, tencentSignedUrl, projectTencentResult, tencentResultDetails, createTencentAssessor } from '../server/pronunciation-tencent.mjs';
import { loadAssessmentConfig, assessmentReservation, createAssessor } from '../server/pronunciation-provider.mjs';
import { validateAssessmentResult } from '../server/pronunciation-assessment.mjs';

const config = loadTencentConfig({ TENCENT_SOE_APP_ID: '1234567890', TENCENT_SOE_SECRET_ID: 'private-id', TENCENT_SOE_SECRET_KEY: 'private-key', TENCENT_SOE_UNIT_PRICE: '0.005' });
const raw = { PronAccuracy: 80, PronFluency: 0.9, PronCompletion: -1, Words: [
  { Word: 'Hello', MatchTag: 0, PronAccuracy: 75, MemBeginTime: -1, MemEndTime: -1, PhoneInfos: [] },
] };

test('无效评测保留具体字段原因，诊断不包含原话且不能由返回对象伪造',()=>{
  const cases=[
    [{...raw,PronAccuracy:101},'sentence-score','PronAccuracy',101],
    [{...raw,PronFluency:90},'sentence-fluency','PronFluency',90],
    [{...raw,SentenceId:3},'sentence-id','SentenceId',3],
    [{...raw,Words:[{...raw.Words[0],PronAccuracy:101}]},'word-score','PronAccuracy',101],
    [{...raw,Words:[{...raw.Words[0],MemBeginTime:0,MemEndTime:3001}]},'word-timing-range','MemEndTime',3001],
    [{...raw,Words:[{...raw.Words[0],Word:'private-transcript',MatchTag:99}]},'word-match-tag','MatchTag',99],
  ];
  for(const [response,code,field,value] of cases){
    const result=projectTencentResult(response,3,{mode:'sentence'}),diagnostic=tencentResultDetails(result);
    assert.equal(result.status,'unassessable');assert.equal(diagnostic.validationCode,code);
    assert.equal(diagnostic.field,field);assert.equal(diagnostic.observedValue,value);
    assert.equal(diagnostic.audioDurationMs,3000);assert.equal(diagnostic.wordCount,1);
    assert.equal(JSON.stringify(diagnostic).includes('private-transcript'),false);
    assert.equal(JSON.stringify(result).includes('validationCode'),false);
    diagnostic.field='private';assert.equal(tencentResultDetails(result).field,field);
    assert.equal(tencentResultDetails({...result,diagnostic}),null);
  }
  assert.equal(tencentResultDetails(projectTencentResult(raw,3)),null);
});

function socketFixture({ response = raw, acknowledge = true, handshake = { code: 0, voice_id: 'test', result: null }, behavior, failConstruct = false } = {}) {
  const state = { frames: [], timestamps: [], closed: 0, connections: 0, end: 0 };
  class FakeSocket extends EventTarget {
    constructor(url) {
      super();
      state.connections++;
      state.url = url;
      if (failConstruct) throw new Error('private-key signature');
      state.socket = this;
      this.readyState = 1;
      this.bufferedAmount = 0;
      queueMicrotask(() => { if (acknowledge) this.message(handshake); });
    }
    message(value) {
      const event = new Event('message');
      event.data = typeof value === 'string' ? value : JSON.stringify(value);
      this.dispatchEvent(event);
    }
    send(value) {
      if (typeof value === 'string') {
        assert.deepEqual(JSON.parse(value), { type: 'end' });
        state.end++;
        if (behavior) behavior(this, state, 'end');
        else this.message({ code: 0, final: 1, result: response });
      } else {
        state.frames.push(Buffer.from(value));
        state.timestamps.push(performance.now());
        behavior?.(this, state, 'frame');
      }
    }
    close() { state.closed++; this.readyState = 3; this.dispatchEvent(new Event('close')); }
  }
  return { WebSocketClass: FakeSocket, state };
}

test('腾讯配置和公开标识不包含凭证，拒绝域名注入、未知单价和错配', () => {
  assert.equal(loadAssessmentConfig({}).provider, 'tencent');
  assert.doesNotThrow(() => assertTencentConfig(config));
  const identity = tencentIdentity(config);
  assert.equal(identity.endpoint, 'wss://soe.cloud.tencent.com/soe/api/1234567890');
  assert.equal(JSON.stringify(identity).includes('private'), false);
  for (const changes of [{ appId: '../evil' }, { endpoint: 'wss://evil.example' }, { cloud: 'global' }, { currency: 'USD' },
    { unitPrice: null }, { reservedUnits: 0 }, { reservedUnits: 1.1 }, { secretId: 'secret&ref_text=wrong' }, { scoreCoeff: 0 }, { scoreCoeff: 5 }]) {
    assert.throws(() => assertTencentConfig({ ...config, ...changes }));
  }
  assert.throws(() => assertTencentConfig(loadTencentConfig({})), /配置/);
});

test('新版签名按官方协议排序与 HMAC-SHA1，无标准文本，不打印签名', () => {
  const url = new URL(tencentSignedUrl(config, { timestamp: 1000, nonce: 1234, voiceId: 'test-voice' }));
  assert.equal(url.searchParams.get('ref_text'), '');
  assert.equal(url.searchParams.get('eval_mode'), '3');
  assert.equal(url.searchParams.get('voice_format'), '0');
  assert.equal(url.searchParams.get('server_engine_type'), '16k_en');
  assert.equal(url.searchParams.get('score_coeff'), '4.000000');
  assert.equal(url.searchParams.get('expired'), '1300');
  const original = 'soe.cloud.tencent.com/soe/api/1234567890?eval_mode=3&expired=1300&keyword=&nonce=1234&rec_mode=0&ref_text=&score_coeff=4.000000&secretid=private-id&sentence_info_enabled=0&server_engine_type=16k_en&text_mode=0&timestamp=1000&voice_format=0&voice_id=test-voice';
  assert.equal(url.searchParams.get('signature'), createHmac('sha1', 'private-key').update(original).digest('base64'));
  assert.ok(url.href.includes(encodeURIComponent(url.searchParams.get('signature'))));
  assert.equal(url.href.includes('private-key'), false);
});

test('确认文本选择句子模式，签名使用未编码原文且不接受命令块或超限文本', async () => {
  const referenceText = "Yes, I like apples. But I like bananas also.";
  const options = { timestamp: 1000, nonce: 1234, voiceId: 'sentence-voice', referenceText };
  const url = new URL(tencentSignedUrl(config, options));
  assert.equal(url.searchParams.get('eval_mode'), '1');
  assert.equal(url.searchParams.get('ref_text'), referenceText);
  const keys = [...url.searchParams.keys()].filter(key => key !== 'signature').sort();
  const original = `soe.cloud.tencent.com/soe/api/${config.appId}?${keys.map(key => `${key}=${url.searchParams.get(key)}`).join('&')}`;
  assert.equal(url.searchParams.get('signature'), createHmac('sha1', config.secretKey).update(original).digest('base64'));
  for (const invalid of ['', null, 42, '苹果', '{::cmd{F_PUNC=true}}hello', 'hello & signature=private', Array(31).fill('word').join(' ')]) {
    assert.throws(() => tencentSignedUrl(config, { ...options, referenceText: invalid }), /参考文本/u);
    const fixture = socketFixture();
    await assert.rejects((await createTencentAssessor(config, fixture)).assess(Buffer.alloc(128), { durationSeconds: 0.004, referenceText: invalid }), /参考文本/u);
    assert.equal(fixture.state.connections, 0);
  }
});

test('句子结果允许最终句序号0和原生缺词标记，-1分数保持未评分', async () => {
  const sentence = { ...raw, SentenceId: 0, Words: [raw.Words[0], { ...raw.Words[0], Word: 'apples', MatchTag: 2, PronAccuracy: -1 }] };
  assert.equal(projectTencentResult(sentence, 3).status, 'unassessable');
  const projected = projectTencentResult(sentence, 3, { mode: 'sentence' });
  assert.equal(projected.status, 'assessed');
  assert.equal(projected.segments[0].words[1].accuracy, null);
  assert.equal(projected.segments[0].words[1].errorType, 'Omission');
  const fixture = socketFixture({ response: sentence });
  const result = await (await createTencentAssessor(config, fixture)).assess(Buffer.alloc(128), { durationSeconds: 0.004, referenceText: 'Hello apples.' });
  assert.equal(result.status, 'assessed');
  assert.equal(new URL(fixture.state.url).searchParams.get('eval_mode'), '1');
  assert.equal(new URL(fixture.state.url).searchParams.get('ref_text'), 'Hello apples.');
});

test('自由说缺失词级时间、音素和错误类型保持缺失；流利度仅做刻度转换', () => {
  const result = projectTencentResult(raw, 3);
  assert.equal(result.status, 'assessed');
  assert.equal(result.segments[0].fluency, 90);
  assert.equal(result.segments[0].duration, 30000000);
  assert.deepEqual(result.segments[0].words[0], { word: 'Hello', offset: null, duration: null, accuracy: 75, errorType: null, phonemes: [] });
  assert.equal(Object.hasOwn(result.segments[0], 'completeness'), false);
  assert.doesNotThrow(() => validateAssessmentResult(result));
  const positioned = projectTencentResult({ ...raw, Words: [{ ...raw.Words[0], MemBeginTime: 100, MemEndTime: 500 }] }, 3);
  assert.equal(positioned.segments[0].words[0].offset, 1000000);
  assert.equal(positioned.segments[0].words[0].duration, 4000000);
});

test('句子评测的官方未识别新增语音占位符不丢弃其余有效评分，不伪造成已识别词',()=>{
  const insertion={Word:'*',MatchTag:1,PronAccuracy:-1,MemBeginTime:0,MemEndTime:100};
  const result=projectTencentResult({...raw,SentenceId:0,Words:[insertion,...raw.Words]},3,{mode:'sentence'});
  assert.equal(result.status,'assessed');assert.equal(result.segments[0].accuracy,80);
  assert.deepEqual(result.segments[0].words.map(w=>w.word),['Hello']);
  assert.equal(projectTencentResult({...raw,Words:[insertion]},3,{mode:'sentence'}).status,'unassessable');
  assert.equal(projectTencentResult({...raw,Words:[{...insertion,MatchTag:0},...raw.Words]},3,{mode:'sentence'}).status,'unassessable');
  assert.equal(projectTencentResult({...raw,Words:[insertion,...raw.Words]},3).status,'unassessable');
});

test('静音、异常分数、部分时间和标点不生成虚假零分', () => {
  assert.equal(projectTencentResult(null, 3).status, 'unassessable');
  assert.equal(projectTencentResult({ ...raw, Words: [] }, 3).status, 'unassessable');
  for (const changes of [{ PronAccuracy: -1 }, { PronAccuracy: '90' }, { PronFluency: 1.1 }, { SentenceId: 0 },
    { Words: [{ ...raw.Words[0], PronAccuracy: null }] }, { Words: [{ ...raw.Words[0], MemBeginTime: 0 }] },
    { Words: [{ ...raw.Words[0], Word: '*' }] },
    { Words: [{ ...raw.Words[0], MemBeginTime: 0, MemEndTime: 3001 }] }]) {
    const result = projectTencentResult({ ...raw, ...changes }, 3);
    assert.equal(result.status, 'unassessable');
    assert.deepEqual(result.segments, []);
  }
  const result = projectTencentResult({ ...raw, Words: [...raw.Words, { Word: '.', MatchTag: 5, PronAccuracy: -1 }] }, 3);
  assert.equal(result.segments[0].text, 'Hello');
  const word = { word: 'Hello', offset: null, duration: 0, accuracy: 90, phonemes: [] };
  assert.throws(() => validateAssessmentResult({ status: 'assessed', issues: [], segments: [{ text: 'Hello', offset: 0, duration: 1, accuracy: 90, fluency: 90, words: [word] }] }));
});

test('课堂录音模式签名包含录音标记，握手后整段发送 30 秒原声，结束控制消息不受流式背压限制', async () => {
  const pcm=Buffer.alloc(30*32000,5);
  const fixture=socketFixture({acknowledge:false,behavior(socket,state,stage){
    if(stage==='frame'){
      socket.bufferedAmount=pcm.length;
      socket.message({code:0,result:{...raw,SentenceId:0,PronAccuracy:12}});
    }else socket.message({code:0,final:1,result:{...raw,SentenceId:0}});
  }});
  const assessor=await createTencentAssessor(config,fixture);
  const pending=assessor.assess(pcm,{durationSeconds:30,referenceText:'Hello!',recorded:true,timeoutMs:1000});
  const {state}=fixture;
  assert.deepEqual(state.frames,[]);
  const url=new URL(state.url);
  assert.equal(url.searchParams.get('rec_mode'),'1');
  assert.equal(url.searchParams.get('eval_mode'),'1');
  assert.equal(url.searchParams.get('ref_text'),'Hello!');
  const query=[...url.searchParams.keys()].filter(key=>key!=='signature').sort().map(key=>key+'='+url.searchParams.get(key)).join('&');
  assert.equal(url.searchParams.get('signature'),createHmac('sha1',config.secretKey).update(url.host+url.pathname+'?'+query).digest('base64'));
  state.socket.message({code:0});
  assert.equal((await pending).segments[0].accuracy,80);
  assert.deepEqual(state.frames,[pcm]);
  assert.equal(state.end,1);
  assert.equal(state.closed,1);
  assert.equal(state.connections,1);
});

test('课堂整段录音遇到拒绝、取消或断线，不会切换到流式重新发送',async()=>{
  const options={durationSeconds:4,referenceText:'Hello!',recorded:true,timeoutMs:1000};
  const pcm=Buffer.alloc(4*32000);
  for(const kind of ['denied','cancel','disconnect']){
    const controller=new AbortController();
    const fixture=socketFixture(kind==='denied'?{handshake:{code:4002}}:{behavior(socket,state,stage){
      if(stage==='frame'&&kind==='cancel')controller.abort();
      if(stage==='end')socket.dispatchEvent(new Event('close'));
    }});
    const assessor=await createTencentAssessor(config,fixture);
    await assert.rejects(assessor.assess(pcm,{...options,signal:controller.signal}));
    assert.equal(fixture.state.connections,1);
    assert.equal(fixture.state.frames.length,kind==='denied'?0:1);
    assert.equal(fixture.state.end,kind==='disconnect'?1:0);
    assert.equal(fixture.state.closed,1);
  }
});

test('等待握手，实时率传输 40ms PCM 分片，只使用完整最终结果', async () => {
  const fixture = socketFixture();
  const assessor = await createAssessor(config, fixture);
  const pcm = Buffer.alloc(2720, 1);
  const result = await assessor.assess(pcm, { durationSeconds: 0.085 });
  assert.equal(result.status, 'assessed');
  assert.deepEqual(fixture.state.frames.map(frame => frame.length), [1280, 1280, 160]);
  assert.deepEqual(Buffer.concat(fixture.state.frames), pcm);
  assert.ok(fixture.state.timestamps[1] - fixture.state.timestamps[0] >= 30);
  assert.equal(fixture.state.end, 1);
  assert.equal(fixture.state.closed, 1);
  assert.equal(fixture.state.connections, 1);
});

test('中间结果不重复累加，最终结果缺失不冒充中间评分', async () => {
  const fixture = socketFixture({ behavior(socket, state, stage) {
    if (stage === 'frame') socket.message({ code: 0, result: raw });
    if (stage === 'end') socket.message({ code: 0, final: 1, result: null });
  } });
  const assessor = await createTencentAssessor(config, fixture);
  const result = await assessor.assess(Buffer.alloc(128), { durationSeconds: 0.004 });
  assert.equal(result.status, 'unassessable');
  assert.deepEqual(result.segments, []);
  assert.equal(fixture.state.end, 1);
});

test('过早 final 不算完整评测，并停止后续录音帧', async () => {
  const fixture = socketFixture({ behavior(socket) { socket.message({ code: 0, final: 1, result: raw }); } });
  const assessor = await createTencentAssessor(config, fixture);
  const result = await assessor.assess(Buffer.alloc(2560), { durationSeconds: 0.08 });
  assert.equal(result.status, 'unassessable');
  assert.deepEqual(result.issues, ['incomplete-stream']);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(fixture.state.frames.length, 1);
  assert.equal(fixture.state.end, 0);
});

test('最终汇总与 final 确认分开发送时，只接受结束音频后的全局汇总', async () => {
  const fixture = socketFixture({ behavior(socket, state, stage) {
    if (stage === 'frame') socket.message({ code: 0, result: { ...raw, SentenceId: 0, PronAccuracy: 10 } });
    if (stage === 'end') {
      socket.message({ code: 0, result: JSON.stringify({ ...raw, SentenceId: -1 }) });
      socket.message({ code: 0, final: 1 });
    }
  } });
  const result = await (await createTencentAssessor(config, fixture)).assess(Buffer.alloc(128), { durationSeconds: 0.004 });
  assert.equal(result.status, 'assessed');
  assert.equal(result.segments.length, 1);
  assert.equal(result.segments[0].accuracy, 80);
});

test('明确无人声的错误返回不可评估，不给零分或伪造发音问题', async () => {
  const fixture = socketFixture({ behavior(socket) { socket.message({ code: 4105, message: 'private' }); } });
  const result = await (await createTencentAssessor(config, fixture)).assess(Buffer.alloc(128), { durationSeconds: 0.004 });
  assert.equal(result.status, 'unassessable');
  assert.deepEqual(result.issues, ['no-match']);
});

test('握手未授权保留安全诊断，不发送录音、不暴露供应商原文、不自动重试', async () => {
  const fixture = socketFixture({ handshake: { code: 4002, message: '请求未授权。请联系主账号授权 private-key signature=https://private.example' } });
  const assessor = await createTencentAssessor(config, fixture);
  await assert.rejects(assessor.assess(Buffer.alloc(8000), { durationSeconds: 0.25 }), error => {
    assert.deepEqual(error.diagnostic, { providerCode: 4002, reason: 'unauthorized', stage: 'handshake', audioBytesSent: 0 });
    assert.match(error.message, /子用户.*权限/u);
    assert.doesNotMatch(JSON.stringify(error), /private|signature/u);
    return true;
  });
  assert.equal(fixture.state.connections, 1);
  assert.equal(fixture.state.frames.length, 0);
  assert.equal(fixture.state.end, 0);
  assert.equal(fixture.state.closed, 1);
});

test('取消、超时、网络错误、服务拒绝及异常响应都释放连接且不泄露凭证或重试', async () => {
  const canceled = new AbortController(); canceled.abort();
  const before = socketFixture();
  await assert.rejects((await createTencentAssessor(config, before)).assess(Buffer.alloc(128), { durationSeconds: 0.004, signal: canceled.signal }), /取消/);
  assert.equal(before.state.connections, 0);
  const hanging = socketFixture({ acknowledge: false });
  await assert.rejects((await createTencentAssessor(config, hanging)).assess(Buffer.alloc(128), { durationSeconds: 0.004, timeoutMs: 10 }), /超时/);
  assert.equal(hanging.state.frames.length, 0);
  assert.equal(hanging.state.closed, 1);
  for (const behavior of [socket => socket.message({ code: 1001, message: 'private-key' }), socket => socket.message('invalid private-key'),
    socket => socket.dispatchEvent(new Event('error')), socket => socket.close(), socket => socket.message('x'.repeat(524289))]) {
    const fixture = socketFixture({ behavior });
    await assert.rejects((await createTencentAssessor(config, fixture)).assess(Buffer.alloc(128), { durationSeconds: 0.004 }), error => !/private|signature/u.test(error.message));
    assert.equal(fixture.state.connections, 1);
    assert.ok(fixture.state.closed >= 1);
  }
  const controller = new AbortController();
  const during = socketFixture({ behavior() { controller.abort(); } });
  await assert.rejects((await createTencentAssessor(config, during)).assess(Buffer.alloc(2560), { durationSeconds: 0.08, signal: controller.signal }), /取消/);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(during.state.frames.length, 1);
  const failed = socketFixture({ failConstruct: true });
  await assert.rejects((await createTencentAssessor(config, failed)).assess(Buffer.alloc(128), { durationSeconds: 0.004 }), /初始化失败/);
});

test('不同供应商按各自计费单位预留，不把腾讯次数换算成小时', () => {
  assert.deepEqual(assessmentReservation(config, { durationSeconds: 3 }), { model: 'reserved-credits', unitPrice: 0.005, units: 15, amount: 0.075 });
  assert.equal(assessmentReservation(config, { durationSeconds: 30 }).amount, 0.075);
  const azure = { provider: 'azure', hourlyPrice: 3 };
  assert.equal(assessmentReservation(azure, { durationSeconds: 3 }).amount, 0.0025);
});
