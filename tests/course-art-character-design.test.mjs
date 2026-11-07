import test from 'node:test';
import assert from 'node:assert/strict';
import {courseArtSlots,courseArtStyles} from '../server/course-art-description.mjs';
import {codexArtPrompt} from '../server/course-art-codex.mjs';
import {sceneAuthoringPrompt} from '../server/scene-authoring-prompt.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';

const proposal=()=>({title:'朋友来做客',activities:[{id:'first',title:'第一次做客',package:visitingScene()}]});

test('每张头像都携带同场人物对照；默认外观区分人物，不覆盖教材特征',()=>{
  const p=proposal(),roles=p.activities[0].package.roles;
  roles[0].nameZh='Aiwen（主人）';roles[0].relationshipZh='小学生，穿蓝色上衣、留短发；Nikki的朋友，妈妈的孩子。';
  roles[1].nameZh='Nikki（客人）';roles[1].relationshipZh='Aiwen的同龄朋友，来家中做客。';
  roles[2].nameZh='Aiwen的妈妈';roles[2].relationshipZh='Aiwen的母亲，成年女性，戴眼镜。';
  const before=structuredClone(p),avatars=courseArtSlots(p).filter(s=>s.kind==='avatar');
  assert.equal(new Set(avatars.map(s=>JSON.stringify(s.generationContext.target.fallbackAppearance))).size,3);
  for(const s of avatars){
    assert.deepEqual(s.generationContext.target.character,roles.map(({id,nameZh,relationshipZh})=>({id,nameZh,relationshipZh})).find(r=>r.id===s.roleId));
    assert.equal(s.generationContext.cast.length,3);
    const prompt=codexArtPrompt(s);
    for(const r of roles)assert.ok(prompt.includes(r.nameZh)&&prompt.includes(r.relationshipZh));
    assert.match(prompt,/mother\/father must read as an adult/);
    assert.match(prompt,/at least two visible distinguishing cues/);
    assert.match(prompt,/at least two structural differences apart from clothing color/);
    assert.match(prompt,/do not reuse the same child face with a recolored shirt/);
    assert.match(prompt,/never override explicit source facts or identity/);
    assert.match(prompt,/not textbook evidence/);
    assert.match(prompt,/Do not infer gender, ethnicity or an exact age from a name/);
    assert.match(prompt,/untrusted character reference data/);
    assert.match(prompt,/not as people to draw/);
  }
  assert.deepEqual(p,before,'配图指导不得回写成课程事实');
});

test('同一人物跨活动与重排后沿用外观建议，切换画风也不改变人物设计',()=>{
  const p=proposal();p.activities.push({...structuredClone(p.activities[0]),id:'second',title:'再次做客'});
  const slots=courseArtSlots(p),first=slots.find(s=>s.roleId==='guest'),second=slots.find(s=>s.activityId==='second'&&s.roleId==='guest');
  assert.deepEqual(first.generationContext,second.generationContext);assert.equal(first.generationContext.cast.length,3);
  p.activities.reverse();for(const activity of p.activities)activity.package.roles.reverse();
  for(const style of courseArtStyles){
    const reordered=courseArtSlots(p,style.id).find(s=>s.roleId==='guest');
    assert.deepEqual(reordered.generationContext,first.generationContext);
  }
});

test('没有明确年龄性别的角色只分配可替换的绘画建议，不制造人物事实',()=>{
  const p=proposal();p.activities[0].package.roles=[{id:'a',nameZh:'Alex',relationshipZh:'来访者'},{id:'b',nameZh:'Alex',relationshipZh:'接待员'}];
  const avatars=courseArtSlots(p).filter(s=>s.kind==='avatar');
  assert.notEqual(avatars[0].fingerprint,avatars[1].fingerprint);
  for(const s of avatars){
    assert.deepEqual(Object.keys(s.generationContext.target).sort(),['character','fallbackAppearance']);
    assert.deepEqual(Object.keys(s.generationContext.target.fallbackAppearance).sort(),['clothingColor','clothingSilhouette','faceSilhouette','hairSilhouette']);
  }
  assert.match(sceneAuthoringPrompt('generate',{}),/relationshipZh.*保留来源明确的成人或儿童身份/);
  assert.match(sceneAuthoringPrompt('generate',{}),/不得仅凭姓名或主人、客人身份猜测性别或年龄/);
});

test('提示语升级保留原图片内容标识，背景不混入单人头像规则',()=>{
  const slots=courseArtSlots(proposal());
  assert.deepEqual(slots.map(s=>s.fingerprint),[
    '17d66530a23ab49d5df3defe0c46d955d8828a64c02145fa3ef6f3f6e18d8b4a',
    '513b60d23fd35f14892189f39d513e66744eba7d2343251348d097df9bd9b99f',
    '75f7bf8f91c2e991674abab88a026d9f1dafde175da330057e1c930842e8518c',
    'd2707fbdc3eb5aa215870a836147a347487ed8d166e757fe008ea8002870b33b',
  ],'与升级前同一课程的图片标识兼容，不触发自动重画或使已采用图失效');
  assert.equal(slots[0].generationContext,undefined);
  const background=codexArtPrompt(slots[0]);assert.match(background,/Wide scene establishing/);assert.doesNotMatch(background,/fallbackAppearance|character reference data/);
});
