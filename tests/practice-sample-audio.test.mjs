import test from 'node:test';
import assert from 'node:assert/strict';
import {practiceSampleAudio} from '../scripts/practice-sample-audio.mjs';
import {normalizeAudio} from '../server/audio.mjs';
import {pcmFromWave} from '../server/pronunciation-assessment.mjs';

test('离线合成仅接受英文短句，不执行命令或解析标记',async()=>{
  for(const invalid of [null,{},'   ','谢谢','a'.repeat(181),'Hi\nBye','Hi; exit','$(Get-Date)','<speak>Hi</speak>']){
    await assert.rejects(practiceSampleAudio(invalid),/英文短句/);
  }
});

test('Windows 离线英语样例可按课堂录音解码并读取测评 PCM',{skip:process.platform!=='win32'},async t=>{
  for(const text of ['Thank you! Your home looks lovely.','Thank you!','I am fine, thank you.','Water, thanks.']){
    const clip=await practiceSampleAudio(text);
    assert.equal(clip.mimeType,'audio/webm;codecs=opus');
    assert.equal(Buffer.from(clip.base64,'base64').readUInt32BE(0),0x1a45dfa3);
    const audio=await normalizeAudio(clip),pcm=pcmFromWave(Buffer.from(audio.base64,'base64'));
    assert.equal(audio.durationSeconds,pcm.length/32000);
    assert.ok(audio.durationSeconds>0.25&&audio.durationSeconds<8);
    assert.ok(pcm.some((_,i)=>i%2===0&&Math.abs(pcm.readInt16LE(i))>256));
    t.diagnostic(`${text}  ${audio.durationSeconds.toFixed(2)} 秒`);
  }
});
