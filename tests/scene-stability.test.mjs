import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createProvider,loadConfig} from '../server/providers.mjs';
import {checkSceneStability} from '../scripts/check-scene-stability.mjs';

const full='Thank you! Your home looks lovely.',goal='arrival-2';
const secret='do-not-log-this';
const positive={intent:'answer',targetExpression:true,goalIds:[goal],meaningUnderstood:true,clarifyGoalId:null};
const negative={...positive,goalIds:[],targetExpression:false};
function review(accept,words=full){
  return {intent:'answer',meaningUnderstood:true,clarifyGoalId:null,goalEvidence:accept?[{
    id:goal,form:true,quote:words,act:'description',meaningComplete:true,rolesConsistent:true
  }]:[]};
}
function mock(respond){
  const inputs=[];
  const provider=createProvider({mode:'live',config:loadConfig({DASHSCOPE_API_KEY:secret,SPEAKING_MAX_CALLS:'14'}),
    fetchImpl:async(_,options)=>{
      const input=JSON.parse(JSON.parse(options.body).messages.at(-1).content);
      inputs.push(input);
      const fallback=input.learnerText!==undefined?review(input.learnerText===full):
        input.text===full?positive:negative;
      const value=respond?.(input,inputs.length)??fallback;
      return Response.json({request_id:secret,usage:{prompt_tokens:222,completion_tokens:50,source:secret},
        choices:[{message:{content:JSON.stringify({...value,private:secret})}}]});
    }});
  return {inputs,provider};
}

test('默认只模拟固定样本，两组重复均经过真实课程和判定解析，反例不能获得目标',async t=>{
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  globalThis.fetch=()=>assert.fail('离线检查不能调用网络');
  const report=await checkSceneStability();
  assert.equal(report.valid,true);
  assert.equal(report.calls,12);
  assert.equal(report.limit,14);
  assert.deepEqual(report.points,{sameFlags:true,samePath:true,matched:true});
  assert.deepEqual(report.points,report.legacy);
  assert.deepEqual(report.rows.map(r=>r.completed),[true,true,true,true,false,false,false]);
  for(const [i,row] of report.rows.entries()){
    assert.deepEqual(row.calls.map(call=>call.stage),i<2?['understand']:['understand','check']);
    for(const field of ['understandMs','localMs','totalMs',...(i>=2?['checkMs']:[])])
      assert.ok(Number.isFinite(row.timing[field])&&row.timing[field]>=0);
    for(const call of row.calls)assert.equal(call.inputTokens,null);
    if(i===2||i===3)assert.equal(row.localMiss,'localMissNoPoints');
  }
});

test('有无分项都使用真实伙伴开场及相同整句，报告仅保留判定标志、数值与固定枚举',async()=>{
  const {inputs,provider}=mock();
  const report=await checkSceneStability(provider);
  assert.equal(report.valid,true);
  const initial=inputs.filter(i=>i.text!==undefined);
  assert.equal(initial.length,7);
  assert.deepEqual(initial[0],initial[1]);
  assert.deepEqual(initial[2],initial[3]);
  for(const [i,input] of initial.entries()){
    if(i<4)assert.equal(input.text,full);
    assert.equal(!!input.context.goals[0].requiredPoints,i!==2&&i!==3);
    assert.equal(input.context.learnerDialogue.speakerRoleId,'guest');
    const [partner]=input.context.recentDialogue;
    assert.equal(partner.role,'assistant');
    assert.equal(partner.text,'Welcome! Come on in, please.');
    assert.equal(partner.dialogue.speakerRoleId,'host');
    assert.equal(partner.dialogue.addresseeRoleId,'guest');
    assert.equal(input.expected,undefined);
  }
  for(const row of report.rows)for(const call of row.calls){
    assert.equal(call.inputTokens,222);
    assert.equal(call.outputTokens,50);
  }
  assert.doesNotMatch(JSON.stringify(report),/Thank you|Welcome|arrival-2|do-not-log-this|request_id|prompt_tokens/);
});

test('初判遗漏含义字段或改变句式标记时必须记录具体原因，额外复核通过也不掩盖波动',async()=>{
  const {provider}=mock((input,n)=>{
    if(input.text===full&&input.context.goals[0].requiredPoints)
      return n===1?{...positive,meaningUnderstood:undefined}:{...positive,targetExpression:false};
  });
  const report=await checkSceneStability(provider);
  assert.equal(report.valid,false);
  assert.equal(report.calls,14);
  assert.deepEqual(report.points,{sameFlags:false,samePath:false,matched:false});
  assert.equal(report.rows[0].initial.meaningUnderstood,null);
  assert.deepEqual(report.rows.slice(0,2).map(r=>r.localMiss),['localMissMeaningMissing','localMissForm']);
  assert.ok(report.rows.slice(0,2).every(r=>r.branch==='external'&&r.completed===true));
});

test('无分项仍核对独立引文，错误肯定的漏项、否定和改口不能走本地捷径',async()=>{
  const {provider}=mock(input=>{
    if(input.learnerText===full)return review(true,'I never said this.');
    if(input.text)return positive;
  });
  const report=await checkSceneStability(provider);
  assert.equal(report.valid,false);
  assert.ok(report.rows.slice(2,4).every(r=>r.status==='mismatch'&&!r.completed));
  assert.ok(report.rows.slice(4).every(r=>r.branch==='external'&&!r.completed&&r.localMiss));
});

test('遇到复核异常立即停止，不记录原始响应或重试',async()=>{
  const {provider,inputs}=mock(input=>{if(input.learnerText)throw new Error(secret);});
  const report=await checkSceneStability(provider);
  assert.equal(report.valid,false);
  assert.equal(report.rows.length,3);
  assert.equal(report.rows.at(-1).status,'technical_failure');
  assert.equal(report.rows.at(-1).failedAt,'check');
  assert.equal(report.calls,4);
  assert.equal(inputs.length,4);
  assert.equal(report.legacy,null);
  assert.doesNotMatch(JSON.stringify(report),/do-not-log-this|Thank you/);
});

test('命令行拒收样本和额外参数',()=>{
  const path=fileURLToPath(new URL('../scripts/check-scene-stability.mjs',import.meta.url));
  const child=spawnSync(process.execPath,[path,'--sample',secret],{encoding:'utf8'});
  assert.equal(child.status,2);
  assert.equal(child.stdout,'');
  assert.match(child.stderr,/用法/);
  assert.equal(child.stderr.includes(secret),false);
});
