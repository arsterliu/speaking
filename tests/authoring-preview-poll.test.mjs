import test from 'node:test';
import assert from 'node:assert/strict';
import {authoringHttp} from '../server/authoring-http.mjs';

test('预演状态和访问查询不消耗制作写额度，写入耗尽后仍能读取，实际操作仍限流',async()=>{
  const counts=new Map(),calls=[],rates=[];
  const dispatch=async(input,path='/api/platform/authoring/drafts/draft/preview')=>{
    let response;
    await authoringHttp({req:{method:'POST'},res:{},path,login:{actorId:'author'},
      service:{preview:async(...args)=>{calls.push(args);return{ok:true};},create:async()=>{throw Error('unexpected create');}},
      bodyOf:async()=>input,json:(_,value)=>{response=value;},
      rate:async(_,purpose,max,actor)=>{assert.equal(actor,'author');rates.push(purpose);const count=(counts.get(purpose)??0)+1;counts.set(purpose,count);if(count>max)throw Object.assign(Error('limited'),{status:429});}
    });return response;
  };
  for(let i=0;i<40;i++)await dispatch({previewId:'preview',action:'help'});
  await assert.rejects(dispatch({previewId:'preview',action:'submit',text:'Hello'}),{status:429});
  const before=calls.length;
  for(let i=0;i<80;i++)assert.deepEqual(await dispatch({previewId:'preview',...(i%2?{action:'access'}:i%4?{action:'get'}:{})}),{ok:true});
  assert.equal(counts.get('authoring-write'),41);assert.equal(calls.length,before+80);
  assert.ok(rates.slice(-80).every(p=>p==='authoring-preview-read'));
  assert.deepEqual(calls.at(-1).slice(0,3),['author',null,'draft']);
  // No preview id means start, even if a caller supplies a read-like action.
  await assert.rejects(dispatch({action:'access'}),{status:429});
  await assert.rejects(dispatch({previewId:'preview',action:'stop'}),{status:429});
  // Status reads have their own finite budget rather than bypassing rate limits.
  await assert.rejects((async()=>{for(let i=0;i<200;i++)await dispatch({previewId:'preview',action:'access'});})(),{status:429});
});
