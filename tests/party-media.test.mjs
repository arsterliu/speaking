import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { prepareAudio } from '../scripts/prepare-audio.mjs';
import { loadFixedMedia } from '../server/fixed-media.mjs';

const curriculum={id:'surprise-party-draft',version:'party-test-v1',fixedTexts:[{text:'What is Dad doing?',source:'textbook-fixed'}]};
function directory(context) {
  const root=resolve('data','party-media-tests');
  mkdirSync(root,{recursive:true});
  const target=mkdtempSync(join(root,'test-'));
  context.after(()=>{assert.equal(dirname(target),root);rmSync(target,{recursive:true,force:true});});
  return target;
}
function wave() {
  const bytes=Buffer.alloc(46);
  bytes.write('RIFF');bytes.writeUInt32LE(38,4);bytes.write('WAVE',8);
  return bytes;
}

test('关键词显示保留斜杠，合成改用停顿且仅重建朗读发生变化的缓存', async context => {
  const target = directory(context);
  const lesson = { ...curriculum, fixedTexts: [{ text: 'invite / friends / home', source: 'textbook-fixed' }, ...curriculum.fixedTexts] };
  const spoken = [];
  const providerFactory = () => ({ usage: [], synthesize: async ({ text }) => { spoken.push(text); return { mimeType: 'audio/wav', bytes: wave() }; } });
  const options = { directory: target, curriculum: lesson, provider: 'live', env: { DASHSCOPE_API_KEY: 'test' }, providerFactory };
  await prepareAudio(options);
  assert.ok(spoken.includes('invite. friends. home'));
  assert.equal(spoken.some(text => text.includes('/')), false);
  const manifestFile = join(target, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  assert.equal(manifest.items[0].text, 'invite / friends / home');
  assert.equal(manifest.items[0].spokenText, 'invite. friends. home');
  delete manifest.items[0].spokenText;
  writeFileSync(manifestFile, JSON.stringify(manifest));
  assert.throws(() => loadFixedMedia(target, { curriculum: lesson }), /spoken|speech|朗读/iu);
  const again = await prepareAudio(options);
  assert.equal(again.generated, 1);
  assert.equal(again.reused, 1);
  assert.equal(spoken.length, 3);
});

test('教材预览仅计算本课程文本，无付费请求',async context=>{
  let called=0;
  const result=await prepareAudio({directory:directory(context),curriculum,provider:'live',dryRun:true,env:{},providerFactory:()=>{called++;}});
  assert.equal(result.total,1);
  assert.equal(result.pendingCharacters,18);
  assert.equal(called,0);
});
test('教材字符上限在请求前拒绝',async context=>{
  let called=0;
  await assert.rejects(prepareAudio({directory:directory(context),curriculum,provider:'live',maxCharacters:1,env:{DASHSCOPE_API_KEY:'test'},providerFactory:()=>{called++;}}),/字符上限/);
  assert.equal(called,0);
});
test('教材媒体按课程校验，复用不新增合成费，制作用量独立保存',async context=>{
  const target=directory(context);
  const usage=[];
  let calls=0;
  const providerFactory=()=>({usage,synthesize:async({text})=>{
    calls++;
    usage.push({stage:'tts',model:'qwen3-tts-flash',ok:true,inputCharacters:[...text].length,usage:{characters:[...text].length}});
    return {mimeType:'audio/wav',bytes:wave()};
  }});
  const options={directory:target,curriculum,provider:'live',env:{DASHSCOPE_API_KEY:'test'},providerFactory,maxCharacters:1000};
  await prepareAudio(options);
  assert.ok(loadFixedMedia(target,{curriculum}).has(curriculum.fixedTexts[0].text));
  assert.throws(()=>loadFixedMedia(target));
  const again=await prepareAudio(options);
  assert.equal(again.generated,0);
  assert.equal(calls,1);
  const report=JSON.parse(readFileSync(join(target,'production.json'),'utf8'));
  assert.equal(report.reports.length,1);
  assert.equal(report.reports[0].costs.scope,'fixed-audio-production');
  assert.equal(report.reports[0].costs.actualBilledCny,null);
});
test('合成失败不自动重试，已经请求的用量保留',async context=>{
  const target=directory(context);
  const usage=[];
  let calls=0;
  await assert.rejects(prepareAudio({directory:target,curriculum,provider:'live',env:{DASHSCOPE_API_KEY:'test'},providerFactory:()=>({usage,synthesize:async()=>{
    calls++;usage.push({stage:'tts',model:'qwen3-tts-flash',ok:false,inputCharacters:18});throw new Error('test failure');
  }})}),/test failure/);
  assert.equal(calls,1);
  const report=JSON.parse(readFileSync(join(target,'production.json'),'utf8'));
  assert.equal(report.reports[0].ok,false);
  assert.equal(report.reports[0].usage.length,1);
});

test('含中文的合成预算用加权字符和预留检查，不按输入字数放行',async context=>{
  let calls=0;
  const chinese={...curriculum,fixedTexts:[{text:'你好。',source:'textbook-fixed'}]};
  await assert.rejects(prepareAudio({directory:directory(context),curriculum:chinese,provider:'live',maxCharacters:3,env:{DASHSCOPE_API_KEY:'test'},
    providerFactory:()=>{calls++;}}),/字符上限/);
  assert.equal(calls,0);
});
test('朗读分隔符合并已有句号与省略号，不产生连续句号', async () => {
  const { spokenFixedText } = await import('../server/fixed-media.mjs');
  assert.equal(spokenFixedText("I like apples. / I don't like apples."), "I like apples. I don't like apples.");
  assert.equal(spokenFixedText('I like… / I don’t like…'), 'I like. I don’t like…');
});
