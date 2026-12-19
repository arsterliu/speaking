import test from 'node:test';
import assert from 'node:assert/strict';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {createCourseReviewContent} from '../public/course-review-content.js';
import {createRevisionView} from '../public/workspace-revision.js';
import {reviewPresentation} from '../public/workspace-review-actions.js';
import {ViewNode} from './helpers/view-dom.mjs';

const el=(...args)=>new ViewNode(...args);
const ui={el,p:(text,style)=>el('p',{class:style},text)};
const card=activity=>createCourseReviewContent(ui).activity(activity);
function draft() {
  const pkg=visitingScene(),activity={id:'home',title:'到朋友家做客',minutes:10,package:pkg};
  const goal=pkg.turns[1].goal;
  const thanks={id:'thanks',labelZh:'感谢主人',terms:['thank you','thanks'],hintZh:'想想该如何回应对方的欢迎。'};
  const praise={id:'praise',labelZh:'称赞对方的家',terms:['lovely','beautiful'],hintZh:'再说说你觉得这里怎么样。'};
  goal.practice={
    points:[thanks,praise],alternatives:['Thanks. What a beautiful home!'],
    variation:{id:'garden',titleZh:'参观花园',contextZh:'主人带客人来到花园。',
      prompt:'Welcome to our garden!',meaningZh:'感谢主人的招待并称赞花园。',example:'Thank you. Your garden is lovely!',
      help:{keyword:'garden; lovely',starter:'Your garden'},alternatives:['Thanks. What a beautiful garden!'],
      points:structuredClone([thanks,{...praise,labelZh:'称赞花园',hintZh:'别忘了说说你对花园的感受。'}])}
  };
  return activity;
}

test('制作和审核在当前角色的折叠区核对两种情境的要点、说法和按需提示',()=>{
  const activity=draft(),source=structuredClone(activity),view=card(activity);
  const [other,turn]=view.querySelectorAll('.scene-dialogue-turn');
  assert.doesNotMatch(other.textContent,/参观花园|换情境练习/);
  const details=turn.querySelector('details'),summary=details.querySelector('summary');
  assert.equal(details.open,false);
  assert.match(summary.textContent,/2 个表达要点 · 换情境练习/);
  assert.doesNotMatch(summary.textContent,/Welcome|Thank you|lovely/);
  summary.click();
  assert.equal(details.open,true);
  const [base,variant]=details.querySelectorAll('.scene-practice-details');
  assert.match(base.textContent,/感谢主人.*thank you \/ thanks.*想想该如何回应对方的欢迎/);
  assert.match(base.textContent,/称赞对方的家.*What a beautiful home!/);
  assert.doesNotMatch(base.textContent,/花园/);
  assert.match(variant.textContent,/称赞花园.*对花园的感受.*What a beautiful garden!/);
  const section=details.querySelector('.scene-practice-variation');
  assert.match(section.textContent,/参观花园.*主人带客人来到花园/);
  assert.match(section.textContent,/伙伴开场 · 主人.*Welcome to our garden!.*学生任务 · 客人.*称赞花园。.*完整示范.*Your garden is lovely!/);
  assert.match(section.textContent,/关键词.*garden; lovely.*句子开头.*Your garden/);
  assert.deepEqual(activity,source);
});

test('无变式和旧课稿保留原任务与求助内容，不展示虚构的练习',()=>{
  const activity=draft(),goal=activity.package.turns[1].goal;
  delete goal.practice.variation;
  const view=card(activity);
  assert.equal(view.querySelectorAll('.scene-practice-details').length,1);
  assert.equal(view.querySelector('.scene-practice-variation'),null);
  goal.practice.points.pop();
  const single=card(activity).querySelector('.scene-practice-details');
  assert.match(single.textContent,/单一要点仅使用常规帮助/);
  assert.doesNotMatch(single.textContent,/漏说时可查看/);
  delete goal.practice;
  const old=card(activity).querySelectorAll('.scene-dialogue-turn')[1].querySelector('details');
  assert.equal(old.querySelector('summary').textContent,'这个角色的目标与帮助');
  assert.match(old.textContent,/回应欢迎并称赞.*关键词.*Thank you!.*句子开头/);
  assert.equal(old.querySelector('.scene-practice-details'),null);
});

function compare(before,after) {
  return createRevisionView(ui,{status:'reviewable',candidate:{activities:[after]},diff:[{field:'activity:home',before,after}]});
}

test('同句的要点判定、帮助和变式可分开复核，提示改写不误报判定变化',()=>{
  const before=draft(),after=structuredClone(before),plan=after.package.turns[1].goal.practice;
  plan.points[0].terms.push('many thanks');
  plan.points[1].hintZh='说说你喜欢对方家里的什么。';
  plan.variation.alternatives.push('Thank you. I love this beautiful garden!');
  plan.variation.help.keyword='flowers';
  const result=compare(before,after),items=result.root.querySelectorAll('.revision-change');
  assert.equal(result.total,4);
  assert.deepEqual(result.groups.map(g=>g.stageId),['arrival']);
  assert.deepEqual(items.filter(node=>node.querySelector('.revision-judgment-note')).map(node=>node.querySelector('h4').textContent),[
    '客人 · 目标与帮助 · 目标练习 · 表达要点 1 · 感谢主人 · 参考表达',
    '客人 · 目标与帮助 · 目标练习 · 换情境练习 · 其他完整说法'
  ]);
  assert.match(items.find(node=>node.textContent.includes('按需提示')).textContent,/再说说你觉得这里怎么样.*说说你喜欢对方家里的什么/);
  assert.doesNotMatch(result.root.textContent,/其他设置|hintZh|practice|variation/);
});

test('整组新增、移除和机器复核都可定位练习字段，英文引用保持原样',()=>{
  const after=draft(),before=structuredClone(after);
  delete before.package.turns[1].goal.practice;
  for(const result of [compare(before,after),compare(after,before)]){
    assert.equal(result.total,1);
    assert.match(result.root.textContent,/表达要点.*要点名称.*按需提示.*其他完整说法.*换情境练习.*情境名称.*伙伴开场.*学生任务/su);
    assert.ok(result.root.querySelector('.revision-judgment-note'));
  }
  const quote='We got two points. Let’s practice.';
  const finding={problem:'goal.practice.variation.points.1.hintZh 与任务不符',quote};
  const [display]=reviewPresentation({confirmed:[finding]}).confirmed;
  assert.equal(display.quote,quote);
  assert.equal(display.problem,'目标练习 · 换情境练习 · 表达要点 · 2 · 按需提示 与任务不符');
  const source='activities.0.package.turns.1.goal.practice.variation.points.0.labelZh';
  assert.equal(reviewPresentation({issues:[source]}).issues[0],'情境 1 · 第 2 句 · 目标练习 · 换情境练习 · 表达要点 · 1 · 要点名称');
});
