import test from 'node:test';
import assert from 'node:assert/strict';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {validateScenePackage} from '../server/scene-course.mjs';
import {createEngine} from '../server/engine.mjs';
import {createStore} from '../server/store.mjs';
import {createProvider} from '../server/providers.mjs';
import {capturePracticeContext} from '../server/learning-rehearsal.mjs';

test('离线情境按完整示例识别先回应后提问的台词，不能只说前半句',async()=>{
  const scene=visitingScene(),turn=scene.turns.find(t=>t.id==='tour-2');
  turn.text='Great! May I have a look at this book?';
  turn.goal.expectedIntent='question';
  scene.outputVocabulary.push('great may i have a look at this book');
  const role=createOralCourse(scene).forRole('guest');
  const context=role.context({...role.initialState(),step:turn.id});
  const provider=createProvider({mode:'demo'});
  for(const [text,expected] of [[turn.text,[turn.id]],['Great!',[]],['Great! May I go?',[]]]){
    assert.deepEqual((await provider.understandOralTask({text,context})).goalIds,expected);
  }
});

test('完整情境提供多个可练角色，开始前必须显式选择，背景人物不能冒充可选角色',async()=>{
  const scene=visitingScene(),adapter=createOralCourse(scene),engine=createEngine({store:createStore(),courses:{get:()=>adapter},providerFactory:()=>createProvider({mode:'demo'})});
  assert.deepEqual(adapter.availableRoles.map(r=>r.id),['host','guest','mum']);
  await assert.rejects(engine.createSession('owner',{courseId:scene.id}),{code:'SCENE_ROLE_REQUIRED'});
  await assert.rejects(engine.createSession('owner',{courseId:scene.id,roleId:'unknown'}),{code:'SCENE_ROLE_REQUIRED'});
  for(const r of adapter.availableRoles)assert.ok(r.goals.length>=4);
});

for(const roleId of ['host','guest','mum'])test(`${roleId}：同一完整情境按所选人物运行，AI连续话轮不需要学生代说，也不计完成证据`,async()=>{
  const scene=visitingScene(),adapter=createOralCourse(scene),store=createStore(),courses={get:()=>adapter},engine=createEngine({store,courses,providerFactory:()=>createProvider({mode:'demo'})});
  let view=await engine.createSession('owner',{courseId:scene.id,roleId});const selected=adapter.forRole(roleId),turns=scene.turns.filter(t=>t.speakerRoleId===roleId);
  assert.equal(view.learnerRoleId,roleId);assert.equal(view.progress.total,turns.length);assert.equal(view.progress.current,0);
  const roleName=scene.roles.find(r=>r.id===roleId).nameZh;assert.equal(view.taskView.learnerRoleZh,roleName);
  const restored=createEngine({store,courses,providerFactory:()=>createProvider({mode:'demo'})});
  assert.equal(restored.get('owner',view.id).learnerRoleId,roleId);
  for(const turn of turns){
    assert.equal(view.step,turn.id);assert.equal(selected.helpText('example',store.get(view.id)),turn.text);
    view=await engine.submit('owner',view.id,{revision:view.revision,requestId:crypto.randomUUID(),text:turn.text});
  }
  assert.equal(view.status,'completed');assert.equal(view.progress.current,turns.length);assert.equal(view.attempts.length,turns.length);
  assert.deepEqual(view.conversation.filter(m=>m.role==='user').map(m=>m.dialogue.speakerRoleId),turns.map(()=>roleId));
  const story=view.conversation.filter(m=>m.role==='user'||m.role==='assistant'&&m.dialogue?.speakerRoleId!=='platform');
  assert.deepEqual(story.map(m=>[m.dialogue.speakerRoleId,m.text]),scene.turns.map(t=>[t.speakerRoleId,t.text]));
  const next=await engine.createSession('owner',{courseId:scene.id,roleId});assert.equal(next.progress.current,0);assert.notEqual(next.id,view.id);
});

test('无效来源、无效人物、太短的角色路径和倒退阶段均被拒绝，不能靠显示预计时长凑成完整课程',()=>{
  for(const change of [s=>s.turns[0].speakerRoleId='missing',s=>s.turns[0].sourceIds=['missing'],s=>s.roles.push({...s.roles[0]}),s=>s.turns[0].stageId='farewell',s=>s.turns=s.turns.filter(t=>t.speakerRoleId!=='mum'||t.id==='family-2'),s=>s.roles[0]=null,s=>s.stages[0]=null,s=>s.turns[0]=null,s=>s.sources=null,s=>s.facts=[null]]){
    const scene=visitingScene();change(scene);assert.ok(validateScenePackage(scene).length);assert.throws(()=>createOralCourse(scene));
  }
});

test('示范、偏题和其他人物的台词不能推进所选角色目标，跳过保留未完成证据',async()=>{
  const scene=visitingScene(),adapter=createOralCourse(scene),store=createStore(),engine=createEngine({store,courses:{get:()=>adapter},providerFactory:()=>createProvider({mode:'demo'})});
  let view=await engine.createSession('owner',{courseId:scene.id,roleId:'guest'});
  view=await engine.help('owner',view.id,{revision:view.revision,requestId:crypto.randomUUID(),kind:'example'});
  assert.equal(view.progress.current,0);assert.deepEqual(view.completedGoals,[]);
  for(const text of ['Welcome! Come on in, please.','I want to play football.']){
    view=await engine.submit('owner',view.id,{revision:view.revision,requestId:crypto.randomUUID(),text});assert.equal(view.progress.current,0);
  }
  view=await engine.skip('owner',view.id,{revision:view.revision,requestId:crypto.randomUUID()});
  const state=store.get(view.id);assert.deepEqual(state.completedGoals,[]);assert.equal(state.skipped.length,1);assert.ok(view.response.dialogueTurns.every(t=>t.dialogue.speakerRoleId!=='guest'));
});

test('选定角色的单句再练沿用原句进度和多人提示，不被重新选角重置到开场',async()=>{
  const scene=visitingScene(),selected=createOralCourse(scene).forRole('guest'),store=createStore(),courses={get:()=>selected},engine=createEngine({store,courses,providerFactory:()=>createProvider({mode:'demo'})});
  let view=await engine.createSession('owner',{courseId:scene.id,roleId:'guest'});
  for(const t of scene.turns.filter(t=>t.speakerRoleId==='guest').slice(0,4))view=await engine.submit('owner',view.id,{revision:view.revision,requestId:crypto.randomUUID(),text:t.text});
  const context=capturePracticeContext(store.get(view.id),selected),repeat={...selected,start:context.prompt,initialDialogue:context.dialogue,initialDialogueTurns:context.dialogueTurns,initialState:()=>({...context.state,attempts:[],helpHistory:[]})};
  const nextEngine=createEngine({store:createStore(),courses:{get:()=>repeat},providerFactory:()=>createProvider({mode:'demo'})}),next=await nextEngine.createSession('owner',{courseId:scene.id,roleId:'guest'});
  assert.equal(next.step,view.step);assert.notEqual(next.step,selected.course.steps[0]);assert.equal(next.learnerRoleId,'guest');assert.deepEqual(next.response.dialogueTurns,view.response.dialogueTurns);assert.deepEqual(next.completedGoals,view.completedGoals);
});
