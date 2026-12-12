import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {accountFixture} from './helpers/accounts.mjs';
import {createFixtureModels as createAuthoringModels} from './helpers/model-certification.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {createCourseArt} from '../server/course-art.mjs';

const settings=(capability='text')=>({name:`Codex ${capability}`,protocol:'codex',capability,model:capability==='image'?'image_gen':'default',vision:false});
const sample=()=>sharp({create:{width:128,height:128,channels:3,background:'#123456'}}).png().toBuffer();
async function waitImage(models,actor,id){let result;const until=Date.now()+5000;do{result=await models.imageTestStatus(actor,id);if(result.passed!==null)return result;await new Promise(resolve=>setTimeout(resolve,5));}while(Date.now()<until);throw Error('image test timed out');}
test('Codex 作为服务无需密钥，复用测试、绑定和历史配置；文字与图片不能混用',async t=>{
  const f=await accountFixture(t);let calls=0;
  const models=createAuthoringModels(f.database,{env:{},invoke:async()=>{calls++;return{data:{},tokens:{input:10,output:5}};}});t.after(()=>models.close());
  const text=await models.save(f.platform.id,settings()),image=await models.save(f.platform.id,settings('image'));
  assert.equal(text.credentialSource,'codex');assert.equal(image.capability,'image');
  await assert.rejects(models.save(f.owner.id,settings()),{code:'AUTHORING_FORBIDDEN'});
  await assert.rejects(models.save(f.platform.id,{...settings(),apiKey:'unneeded-secret'}),{code:'AUTHORING_INVALID'});
  await assert.rejects(models.save(f.platform.id,{...settings('image'),model:'text-model'}),{code:'AUTHORING_INVALID'});
  await assert.rejects(models.activate(f.platform.id,image.id,'understand'),{code:'AUTHORING_CAPABILITY'});
  await assert.rejects(models.activate(f.platform.id,text.id,'image'),{code:'AUTHORING_CAPABILITY'});
  await assert.rejects(models.validateWorkflow(f.platform.id,image.id,{confirmed:true,requestId:randomUUID()},{input:{}}),{code:'AUTHORING_CAPABILITY'});
  for(const use of ['understand','generate','review']){await models.certifyFixture(f.platform.id,text.id,use,{confirmed:true,requestId:randomUUID()},{input:{}},()=>{});await models.activate(f.platform.id,text.id,use);}
  assert.equal(calls,3);assert.deepEqual(await models.snapshot(),{understand:text.id,generate:text.id,review:text.id});
  const edited=await models.edit(f.platform.id,text.id,{...settings(),model:'another-model'});assert.equal(edited.previousId,text.id);assert.equal((await models.connection(text.id)).model,'default');
  await assert.rejects(models.edit(f.platform.id,edited.id,{name:'gateway',protocol:'openai-compatible',model:'test',baseURL:'https://example.invalid',vision:false,keepCredential:true}),{code:'AUTHORING_KEY_REQUIRED'});
  const list=await models.list(f.platform.id);assert.doesNotMatch(JSON.stringify(list),/unneeded-secret/);
});
test('图片接入测试幂等；单独启用服务；图片任务固定服务，停用后不静默回退',async t=>{
  const f=await accountFixture(t);let generated=0,release;
  const models=createAuthoringModels(f.database,{env:{},generateImage:async()=>{generated++;if(generated===1)await new Promise(resolve=>{release=resolve;});return sample();}});t.after(()=>models.close());
  assert.equal(await models.imageConnection(),null);
  const first=await models.save(f.platform.id,settings('image')),second=await models.save(f.platform.id,{...settings('image'),name:'第二图片服务'});
  const request={confirmed:true,requestId:randomUUID()};await models.validateImage(f.platform.id,first.id,request);
  await new Promise(resolve=>setImmediate(resolve));await models.validateImage(f.platform.id,first.id,request);assert.equal(generated,1);
  release();assert.equal((await waitImage(models,f.platform.id,request.requestId)).passed,true);
  await models.activate(f.platform.id,first.id,'image');assert.deepEqual(await models.snapshot(),{});
  assert.equal((await models.imageConnection()).id,first.id);
  const h=await publicationFixture(f,{scene:true});t.after(()=>h.close());
  const c=await h.make();const stored=new Map(),art=createCourseArt(f.database,{publication:h.publication,models,autoRun:false,store:{put:async bytes=>{const key=randomUUID();stored.set(key,bytes);return key;},read:async key=>stored.get(key),remove:async key=>stored.delete(key)}});t.after(()=>art.close());
  const view=await art.get(c.actor.id,c.tenant,c.draft.id),slot=view.slots[0],jobId=randomUUID();
  await art.action(c.actor.id,c.tenant,c.draft.id,{action:'generate',revision:1,slotKey:slot.key,requestId:jobId});
  const next={confirmed:true,requestId:randomUUID()};await models.validateImage(f.platform.id,second.id,next);await waitImage(models,f.platform.id,next.requestId);await models.activate(f.platform.id,second.id,'image');
  const job=(await f.database.query('SELECT connection_id FROM speaking.course_art_jobs WHERE id=$1',[jobId])).rows[0];assert.equal(job.connection_id,first.id);
  await art.tick();assert.equal((await f.database.query('SELECT status FROM speaking.course_art_jobs WHERE id=$1',[jobId])).rows[0].status,'ready');assert.equal(generated,3);
  await models.revoke(f.platform.id,second.id);await assert.rejects(models.imageConnection(),{code:'AUTHORING_MODEL_UNAVAILABLE'});
  await assert.rejects(art.action(c.actor.id,c.tenant,c.draft.id,{action:'generate',revision:1,slotKey:slot.key,requestId:randomUUID()}),{code:'AUTHORING_MODEL_UNAVAILABLE'});assert.equal(generated,3);
});

test('图片测试中断保留未知，重开与同编号请求不重发，不能启用未知结果',async t=>{
  const f=await accountFixture(t);let calls=0;
  const models=createAuthoringModels(f.database,{env:{},generateImage:async(slot,{signal})=>{calls++;await new Promise((resolve,reject)=>{if(signal.aborted)reject(Error('aborted'));else signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true});});}});t.after(()=>models.close());
  const c=await models.save(f.platform.id,settings('image')),request={confirmed:true,requestId:randomUUID()};
  await models.validateImage(f.platform.id,c.id,request);while(!calls)await new Promise(resolve=>setImmediate(resolve));await models.close();
  const restarted=createAuthoringModels(f.database,{env:{},generateImage:async()=>{throw Error('must not retry');}});t.after(()=>restarted.close());
  assert.equal((await restarted.imageTestStatus(f.platform.id,request.requestId)).status,'unknown');await restarted.validateImage(f.platform.id,c.id,request);assert.equal(calls,1);
  await assert.rejects(restarted.activate(f.platform.id,c.id,'image'),{code:'AUTHORING_VALIDATION_REQUIRED'});
  await assert.rejects(restarted.imageTestStatus(f.owner.id,request.requestId),{code:'AUTHORING_FORBIDDEN'});
});
