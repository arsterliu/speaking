import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createOralCourse} from '../server/oral-course.mjs';
import {inputAudioHash} from '../server/audio.mjs';
import {waveFromPcm} from '../server/pronunciation-assessment.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {offlineOptions} from '../scripts/practice-offline-providers.mjs';
import {accountFixture} from './helpers/accounts.mjs';
import {seedLearning,seedHistoricalCourse} from './helpers/learning.mjs';
import {arrivalPractice} from './helpers/arrival-practice.mjs';

const full='Thank you! Your home looks lovely.';
const draft='Thank you!';
const chunks=[Buffer.alloc(3200,1),Buffer.alloc(3200,2)];
const interrupted={code:'REALTIME_INTERRUPTED'};

test('家访课堂实时录音从分片到提交，核对授权、学习证据和调用账本',async t=>{
  const f=await accountFixture(t),streams=[];
  let batchCalls=0,duringAppend,duringUnderstanding;
  const offline=offlineOptions(()=>{batchCalls++;return {text:'Unexpected second recognition.'};});
  const l=await seedLearning(f,{...offline,preview:false,realtime:true,
    providerFactory(options){
      const provider=offline.providerFactory(options);
      return {...provider,async understandOralTask(...args){
        const understood=await provider.understandOralTask(...args);
        await duringUnderstanding?.();
        return understood;
      }};
    },
    realtimeFactory({signal,onPartial,onFailure}) {
      const stream={signal,onFailure,received:[],finishes:0,closed:false,
        async append(bytes){this.received.push(bytes);await duringAppend?.();onPartial(draft);},
        async finish(){this.finishes++;return full;},
        close(){this.closed=true;}
      };
      streams.push(stream);
      return stream;
    }
  });
  const {learning,principal:p}=l;
  const scene=visitingScene();
  scene.turns.find(turn=>turn.id==='arrival-2').goal.practice=arrivalPractice();
  const version=await seedHistoricalCourse(f,createOralCourse(scene));
  await l.catalog.grant(f.platform.id,f.alpha.id,{versionId:version.id,status:'active'});
  const task=await l.catalog.assign(f.teacher.id,f.alpha.id,{classId:l.group.id,versionId:version.id,
    title:'家访 · 实时录音测试',studentIds:null,dueAt:null});
  const start=()=>learning.start(p,{taskId:task.id,requestId:randomUUID(),roleId:'guest'});
  const ledger=async id=>(await f.database.query(
    'SELECT stage,model,status,metrics,estimated_cny,price_basis FROM speaking.provider_usage WHERE session_id=$1 ORDER BY created_at,id',[id])).rows;
  const snapshot=async id=>(await f.database.query(
    "SELECT revision,lease_id,state->'attempts' AS attempts,public_view->'pendingTranscript' AS draft FROM speaking.learning_sessions WHERE id=$1",[id])).rows[0];
  function turn({id,revision}) {
    const request={requestId:randomUUID(),revision};
    const receive=(body,principal=p)=>learning.realtime(principal,id,{...request,...body});
    return {
      append:(sequence=0,patch={},principal=p)=>receive({action:'append',consent:'realtime-v1',sequence,
        pcm:(chunks[sequence]??chunks[0]).toString('base64'),...patch},principal),
      finish:(sequence=1,patch={})=>receive({action:'finish',sequence,...patch}),
      cancel:()=>receive({action:'cancel'}),
      submit:(patch={})=>learning.action(p,id,'submit',{...request,realtime:true,...patch})
    };
  }
  try {
    await t.test('只有服务端定稿和原始分片能生成口语证据，重放不再识别或测评',async()=>{
      const view=await start(),r=turn(view);
      assert.equal(view.realtimeAvailable,true);
      assert.deepEqual(await r.append(),{partial:draft});
      await r.append(1);
      const stream=streams.at(-1);
      assert.deepEqual(stream.received,chunks);
      assert.deepEqual(await r.finish(2),{text:full});
      const pending=await snapshot(view.id);
      assert.equal(pending.revision,view.revision);
      assert.deepEqual(pending.attempts,[]);
      assert.equal(pending.draft,null);
      await assert.rejects(r.submit({text:full}),{code:'INVALID_INPUT'});
      await assert.rejects(r.submit({audio:{mimeType:'audio/wav',base64:'AAAA'}}),{code:'INVALID_INPUT'});
      await assert.rejects(r.submit({transcript:full}),{code:'INVALID_INPUT'});
      const submitted=await r.submit();
      assert.equal(submitted.latestRecording.text,full);
      assert.equal(submitted.revision,view.revision+1);
      assert.equal(submitted.completionEvidence.find(g=>g.id==='arrival-2').completed,true);
      await learning.drainFeedback();
      const replay=await r.submit();
      assert.equal(replay.revision,submitted.revision);
      assert.deepEqual(replay.latestRecording,submitted.latestRecording);
      assert.deepEqual(replay.feedback.map(item=>item.status),['succeeded']);
      assert.equal(stream.finishes,1);
      assert.equal(stream.closed,true);
      const saved=await snapshot(view.id);
      assert.equal(saved.attempts.length,1);
      const [attempt]=saved.attempts;
      assert.equal(attempt.inputMode,'audio');
      assert.equal(attempt.transcript,full);
      assert.equal(attempt.oralEvidence,true);
      assert.equal(attempt.inputAudioHash,inputAudioHash({mimeType:'audio/wav',
        base64:waveFromPcm(Buffer.concat(chunks)).toString('base64')}));
      const usage=await ledger(view.id);
      assert.deepEqual(usage.filter(u=>u.stage!=='tts').map(u=>u.stage),['asr','understand','pronunciation']);
      const asr=usage.find(u=>u.stage==='asr');
      assert.equal(asr.model,'qwen3-asr-flash-realtime');
      assert.equal(asr.metrics.inputSeconds,0.2);
      assert.equal(Number(asr.estimated_cny),0.000066);
      assert.equal(asr.price_basis,'configured-catalog:2026-12-13');
      assert.ok(usage.every(u=>u.status==='responded'));
      assert.equal(batchCalls,0);
      await learning.stop(p,view.id);
    });

    const view=await start();
    const unchanged=async()=>{
      assert.deepEqual(await snapshot(view.id),{revision:view.revision,lease_id:null,attempts:[],draft:null});
      assert.ok((await ledger(view.id)).every(u=>['asr','tts'].includes(u.stage)));
    };
    await t.test('共享设备和旧版录音授权不能启动实时上传，普通练习仍可进入',async()=>{
      const r=turn(view),before=await ledger(view.id);
      await assert.rejects(r.append(0,{}, {...p,stationToken:'test-only'}),{code:'REALTIME_OFF'});
      await f.database.query("UPDATE speaking.recording_authorizations SET notice_version='speech-practice-v1' WHERE student_membership_id=$1 AND status='active'",[f.studentMember.id]);
      try{
        const ordinary=await learning.get(p,view.id);
        assert.equal(ordinary.status,'active');
        assert.equal(ordinary.realtimeAvailable,undefined);
        await assert.rejects(r.append(),interrupted);
        assert.deepEqual(await ledger(view.id),before);
        await unchanged();
      }finally{await l.grant();}
      assert.equal((await learning.get(p,view.id)).realtimeAvailable,true);
    });
    await t.test('伪造定稿、缺少单次同意、越序首包或无流直接提交不能扣费',async()=>{
      const before=await ledger(view.id);
      const r=turn(view);
      await assert.rejects(r.append(0,{text:full}),interrupted);
      await assert.rejects(r.append(0,{consent:''}),interrupted);
      await assert.rejects(r.append(0,{pcm:'AA=='}),interrupted);
      await assert.rejects(r.append(1),interrupted);
      await assert.rejects(r.finish(1,{text:full}),interrupted);
      await assert.rejects(r.submit(),interrupted);
      assert.deepEqual(await ledger(view.id),before);
      await unchanged();
    });
    await t.test('会话冒用、丢包和用户取消不得生成学习结果或重用请求',async()=>{
      const r=turn(view);
      await r.append();
      const stream=streams.at(-1);
      await assert.rejects(r.append(1,{}, {...p,sessionId:randomUUID()}),interrupted);
      assert.equal(stream.received.length,1);
      await assert.rejects(r.append(2),interrupted);
      assert.equal(stream.signal.aborted,true);
      assert.equal(stream.closed,true);
      await assert.rejects(r.append(),interrupted);
      await assert.rejects(r.submit(),{code:'REQUEST_UNCERTAIN'});
      const cancelled=turn(view);
      await cancelled.append();
      await cancelled.cancel();
      await cancelled.cancel();
      await assert.rejects(cancelled.finish(),interrupted);
      await assert.rejects(cancelled.submit(),{code:'REQUEST_UNCERTAIN'});
      assert.deepEqual((await ledger(view.id)).filter(u=>u.stage==='asr').map(u=>u.status),['unknown','unknown']);
      assert.ok((await ledger(view.id)).filter(u=>u.stage==='asr').every(u=>u.estimated_cny===null));
      await unchanged();
    });
    await t.test('识别已定稿但取消提交，保留已发生用量且不进入教学判断',async()=>{
      const r=turn(view);
      await r.append();
      await r.finish();
      await r.cancel();
      await assert.rejects(r.submit(),{code:'REQUEST_UNCERTAIN'});
      assert.equal((await ledger(view.id)).at(-1).status,'responded');
      await unchanged();
    });
    await t.test('供应商在两个分片之间断流，迟到回调不能重复计费或污染后续请求',async()=>{
      const before=(await ledger(view.id)).length;
      const r=turn(view);
      await r.append();
      const stream=streams.at(-1);
      stream.onFailure(new Error('synthetic disconnect'));
      assert.equal(stream.closed,true);
      await assert.rejects(r.finish(),interrupted);
      await assert.rejects(r.submit(),{code:'REQUEST_UNCERTAIN'});
      const next=turn(view);
      await next.append();
      stream.onFailure(new Error('late event'));
      await next.append(1);
      await next.cancel();
      const newCalls=(await ledger(view.id)).slice(before);
      assert.deepEqual(newCalls.map(u=>u.status),['unknown','unknown']);
      await unchanged();
    });
    await t.test('流中撤销授权，停止接收音频，重新授权也不能复用旧请求',async()=>{
      const r=turn(view);
      await r.append();
      const stream=streams.at(-1);
      await l.teaching.revokeAuthorization(f.owner.id,f.alpha.id,f.studentMember.id,'learner_request');
      await assert.rejects(r.append(1),interrupted);
      assert.equal(stream.received.length,1);
      assert.equal(stream.signal.aborted,true);
      assert.equal(stream.closed,true);
      await unchanged();
      await l.grant();
      await assert.rejects(r.submit(),{code:'REQUEST_UNCERTAIN'});
      await assert.rejects(r.append(),interrupted);
      assert.equal(batchCalls,0);
      await unchanged();
    });
    await t.test('定稿之后先撤销再重新授权，新授权不能追认旧录音',async()=>{
      const r=turn(view);
      await r.append();
      await r.finish();
      await l.teaching.revokeAuthorization(f.owner.id,f.alpha.id,f.studentMember.id,'learner_request');
      await l.grant();
      await assert.rejects(r.submit(),e=>['REALTIME_INTERRUPTED','REQUEST_UNCERTAIN'].includes(e.code));
      await r.cancel();
      await unchanged();
    });
    await t.test('首包仍在申请租约时立即取消，不得在取消确认后新建识别连接',async()=>{
      const r=turn(view),before=streams.length;
      // Dispatch cancellation before the first transaction has settled.
      const pending=r.append().then(()=>null,error=>error.code);
      try {
        assert.deepEqual(await r.cancel(),{cancelled:true});
        assert.equal(await pending,'REALTIME_INTERRUPTED');
        assert.equal(streams.length,before);
        await assert.rejects(r.finish(),interrupted);
        await unchanged();
      } finally {
        await r.cancel();
      }
    });
    await t.test('等待首包识别时撤销授权，迟到的草稿不能返回学生页面',async()=>{
      const r=turn(view);
      duringAppend=()=>l.teaching.revokeAuthorization(f.owner.id,f.alpha.id,f.studentMember.id,'learner_request');
      try {
        await assert.rejects(r.append(),interrupted);
        assert.equal(streams.at(-1).signal.aborted,true);
        await unchanged();
      } finally {
        duringAppend=undefined;
        await r.cancel();
        await l.grant();
      }
    });
    await t.test('已提交但语义判断还在等待时换授权，不能用新授权保存旧录音结果或发起测评',async()=>{
      const r=turn(view),before=(await ledger(view.id)).length;
      await r.append();
      await r.finish();
      let renewed=false;
      duringUnderstanding=async()=>{
        await l.teaching.revokeAuthorization(f.owner.id,f.alpha.id,f.studentMember.id,'learner_request');
        await l.grant();
        renewed=true;
      };
      try {
        await assert.rejects(r.submit(),{code:'LEARNING_INTERRUPTED'});
        assert.equal(renewed,true);
      } finally {
        duringUnderstanding=undefined;
        await learning.drainFeedback();
      }
      assert.deepEqual(await snapshot(view.id),{revision:view.revision,lease_id:null,attempts:[],draft:null});
      await assert.rejects(r.submit(),{code:'REQUEST_UNCERTAIN'});
      const newCalls=(await ledger(view.id)).slice(before);
      assert.deepEqual(newCalls.map(call=>call.stage),['asr','understand']);
    });
  } finally {
    await learning.close();
  }
});
