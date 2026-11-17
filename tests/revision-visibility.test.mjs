import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {syntheticProposal} from './helpers/authoring-fixture.mjs';
import {proposalDiff} from '../server/authoring-contract.mjs';
import {describeRevisionScope,revisionChangeGroups,revisionChangeSections,changedText} from '../public/course-revision.js';
import {createRevisionView} from '../public/workspace-revision.js';
import {createAuthoringProgress} from '../public/workspace-authoring-progress.js';
import {ViewNode} from './helpers/view-dom.mjs';
import {accountFixture} from './helpers/accounts.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';

const el=(...a)=>new ViewNode(...a),ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{work,class:c},s)};
function proposals(){const before=syntheticProposal();before.activities[0].package=visitingScene();const after=structuredClone(before),pkg=after.activities[0].package;
  pkg.stages[1].contextZh='主人介绍饮料，客人礼貌选择茶。';pkg.turns.find(t=>t.stageId===pkg.stages[1].id).text='Would you like some tea?';return {before,after};}

test('实际差异细分到活动和台词字段，未改动活动不出现在改动清单',()=>{
  const {before,after}=proposals(),groups=revisionChangeGroups(proposalDiff(before,after)),stage=before.activities[0].package.stages[1];
  assert.equal(groups.length,1);assert.equal(groups[0].stageId,stage.id);assert.equal(groups[0].title,`教学活动 · ${stage.titleZh}`);
  assert.deepEqual(groups[0].items.map(i=>i.label).sort(),['情境说明','主人 · 台词'].sort());
  assert.equal(groups[0].items.find(i=>i.label.includes('台词')).before,'Would you like a drink?');
  assert.equal(groups[0].items.find(i=>i.label.includes('台词')).after,'Would you like some tea?');
  const diff=proposalDiff(before,after),pkg=diff[0].before.package;pkg.facts=pkg.facts.map(f=>Object.fromEntries(Object.entries(f).reverse()));
  assert.equal(revisionChangeGroups(diff)[0].items.length,2,'属性次序不是内容变化');
});

test('新增、移除与整课跨活动修改分别标记，样例和词表归入同步资料',()=>{
  const {before,after}=proposals(),pkg=after.activities[0].package,old=pkg.turns.find(t=>t.stageId===pkg.stages[0].id);
  pkg.turns=pkg.turns.filter(t=>t.id!==old.id);pkg.turns.push({...old,id:'added-line',stageId:pkg.stages[2].id,text:'Hello again!'});
  pkg.outputVocabulary.push('again');after.samples[0].inputs[0]='Updated example.';
  const groups=revisionChangeGroups(proposalDiff(before,after));assert.equal(groups.filter(g=>g.stageId).length,3);
  assert.ok(groups.flatMap(g=>g.items).some(i=>i.kind==='added'&&i.after.includes('Hello again!')));
  assert.ok(groups.flatMap(g=>g.items).some(i=>i.kind==='removed'&&i.before.includes(old.text)));
  assert.equal(groups.filter(g=>g.supporting).length,1);assert.equal(groups.find(g=>g.supporting).items.length,2);
  assert.equal(describeRevisionScope(before,null,null).kind,'lesson');
  assert.deepEqual(changedText('你🙂旧内容','你🙂新内容'),{prefix:'你🙂',before:'旧',after:'新',suffix:'内容'});
});

test('修改结果默认展示逐项前后对照，完整课时是关闭的可选查看；没有变化不伪造差异',()=>{
  const {before,after}=proposals(),stage=before.activities[0].package.stages[1];
  const view=createRevisionView(ui,{operation:'revise',status:'reviewable',targetActivity:'first',targetStage:stage.id,revisionScope:describeRevisionScope(before,'first',stage.id),candidate:after,diff:proposalDiff(before,after)},{activityCard:a=>el('article',{class:'full-lesson'},a.title)});
  assert.match(view.root.textContent,/招待饮料/);assert.equal(view.root.querySelectorAll('.revision-change').length,2);assert.equal(view.root.querySelector('.revision-change-copy.is-after').textContent.replace(/\s/gu,''),'Wouldyoulikesometea?');
  assert.match(view.root.querySelector('.is-other').textContent,/主人\s*介绍饮料，客人礼貌选择茶\s*。/);
  const full=view.root.querySelector('.full-lesson').closest('details');assert.equal(full.open,false);assert.match(full.querySelector('summary').textContent,/查看完整课时/);
  const none=createRevisionView(ui,{candidate:before,diff:[],status:'reviewable'});assert.match(none.root.textContent,/没有内容变化/);assert.equal(none.root.querySelectorAll('.revision-change').length,0);
});

test('一句台词变化优先展示，同句目标与其他额外改动分开且无遗漏',()=>{
  const {before,after}=proposals(),pkg=after.activities[0].package,stage=pkg.stages[1];
  const changed=pkg.turns.find(t=>t.stageId===stage.id),untouched=pkg.turns.find(t=>t.stageId===stage.id&&t.id!==changed.id);
  changed.goal.meaningZh='询问客人是否需要茶。';untouched.goal.help.keyword='tea';untouched.goal.expectedIntent=untouched.goal.expectedIntent==='answer'?'question':'answer';
  const group=revisionChangeGroups(proposalDiff(before,after)).find(g=>g.stageId===stage.id),sections=revisionChangeSections(group);
  assert.deepEqual(sections.map(s=>[s.key,s.items.length]),[['dialogue',1],['related',1],['other',3]]);
  assert.deepEqual(sections.flatMap(s=>s.items).map(i=>i.path).sort(),group.items.map(i=>i.path).sort());
  const view=createRevisionView(ui,{candidate:after,diff:proposalDiff(before,after),requirements:{feedback:'只修改最后一句。'},status:'reviewable'});
  assert.match(view.root.textContent,/本次修改要求\s+只修改最后一句/);
  assert.match(view.root.querySelector('.is-other').textContent,/可能影响学生回答的通过判定/);
  assert.equal(view.root.querySelectorAll('.revision-change').length,5);
  const noDialogue=revisionChangeSections({...group,items:group.items.filter(i=>!i.path.endsWith('.text'))});
  assert.deepEqual(noDialogue.map(s=>s.key),['other'],'仅目标变化不能冒充台词关联调整');
});

test('新增或移除整句话及重排保持可见，不跨活动同名话轮关联',()=>{
  const group={items:[
    {path:'activity:a.turns.same',kind:'added'},
    {path:'activity:b.turns.same.goal.meaningZh',kind:'changed'},
    {path:'activity:a.turnOrder.arrival',kind:'changed'}
  ]};
  const sections=revisionChangeSections(group);assert.equal(sections[0].items.length,2);assert.equal(sections[1].key,'other');
});

test('单活动与整课修改的排队、检查、断线和完成进度始终显示保存的范围',()=>{
  const {before}=proposals(),stage=before.activities[0].package.stages[1],scope=describeRevisionScope(before,'first',stage.id);
  const job={operation:'revise',status:'running',stage:'generate',revisionScope:scope};const progress=createAuthoringProgress(ui,job);
  assert.match(progress.root.textContent,/正在修改教学活动「招待饮料」/);assert.doesNotMatch(progress.root.textContent,/正在生成课程/);
  progress.update({...job,stage:'review',candidate:before});assert.match(progress.root.textContent,/正在检查修改内容/);assert.match(progress.root.textContent,/只更新所选教学活动/);
  progress.disconnected();assert.match(progress.root.textContent,/最近确认的进度/);assert.match(progress.root.textContent,/招待饮料/);
  progress.update({...job,status:'reviewable',candidate:before});assert.match(progress.root.textContent,/修改候选已准备好/);
  progress.update({...job,revisionScope:describeRevisionScope(before,null,null)});assert.match(progress.root.textContent,/本课时全部内容/);assert.doesNotMatch(progress.root.textContent,/只更新所选教学活动/);
});

test('修改前即返回真实范围，采用后保留实际活动更新标记；读取不新增模型调用',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f,{scene:true,revise:(data,input)=>{
    const pkg=data.activities[0].package;pkg.stages.find(s=>s.id===input.targetStage).contextZh='主人介绍饮料，客人礼貌选择茶。';pkg.turns.find(t=>t.stageId===input.targetStage).text='Would you like some tea?';return data;
  }});t.after(()=>h.close());const c=await h.make(),d=c.draft,stage=d.proposal.activities[0].package.stages[1];
  const j=await h.authoring.create(c.actor.id,c.tenant,{requestId:randomUUID(),selectionId:c.selection.id,draftId:d.id,revision:d.revision,targetActivity:'first',targetStage:stage.id,feedback:'饮料活动改成提供茶。'});
  assert.equal(j.candidate,null);assert.equal(j.revisionScope.title,stage.titleZh);
  await h.authoring.runNext();await h.authoring.runNext();const ready=await h.authoring.get(c.actor.id,c.tenant,j.id),groups=revisionChangeGroups(ready.diff);
  assert.equal(ready.status,'reviewable');assert.equal(groups.filter(g=>g.stageId).length,1);assert.equal(groups.find(g=>g.stageId).stageId,stage.id);
  await h.authoring.adopt(c.actor.id,c.tenant,j.id,{revision:d.revision});
  const updated=await h.authoring.getDraft(c.actor.id,c.tenant,d.id);assert.equal(updated.lastModification.jobId,j.id);assert.equal(updated.lastModification.revision,2);
  assert.deepEqual(updated.lastModification.groups.filter(g=>g.stageId).map(g=>g.stageId),[stage.id]);
  const calls=Number((await f.database.query('SELECT count(*)::int n FROM speaking.authoring_calls')).rows[0].n);
  await h.authoring.get(c.actor.id,c.tenant,j.id);await h.authoring.getDraft(c.actor.id,c.tenant,d.id);
  assert.equal((await f.database.query('SELECT count(*)::int n FROM speaking.authoring_calls')).rows[0].n,calls);
});

test('没有变化的候选可结束修改而不产生空修订；有实际改动的待采用候选不能借此结束',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f,{scene:true});t.after(()=>h.close());const c=await h.make(),d=c.draft;
  const j=await h.authoring.create(c.actor.id,c.tenant,{requestId:randomUUID(),selectionId:c.selection.id,draftId:d.id,revision:d.revision,targetActivity:'first',targetStage:d.proposal.activities[0].package.stages[1].id,feedback:'保持当前内容'});
  await h.authoring.runNext();await h.authoring.runNext();await h.authoring.cancel(c.actor.id,c.tenant,j.id);
  assert.equal((await h.authoring.get(c.actor.id,c.tenant,j.id)).status,'canceled');assert.equal((await h.authoring.getDraft(c.actor.id,c.tenant,d.id)).revision,1);
  const changed=await h.authoring.create(c.actor.id,c.tenant,{requestId:randomUUID(),selectionId:c.selection.id,draftId:d.id,revision:d.revision,feedback:'调整课时名称'});
  await h.authoring.runNext();await h.authoring.runNext();await assert.rejects(h.authoring.cancel(c.actor.id,c.tenant,changed.id),{code:'AUTHORING_CHANGED'});
});
