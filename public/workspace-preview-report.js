import {goalResultLabel,goalResultCounts,goalResultSummary,goalAnswerParts} from './practice-results.js';
import {teachingActivities} from './course-structure.js';
import {messageLabel} from './dialogue-label.js';

export function previewEvidence(view,activity) {
  const pkg=activity?.package,definitions=pkg?.turns?pkg.turns.filter(t=>t.speakerRoleId===view.learnerRoleId).map(t=>({id:t.id,...t.goal,help:{...t.goal.help,example:t.text}})):(pkg?.tasks??[]).flatMap(t=>t.goals),feedback=view.feedback??[];
  const source=view.completionEvidence??definitions.map(g=>({id:g.id,title:g.labelZh,completed:false,evidence:[],help:0}));
  const activities=view.teachingActivities??teachingActivities(pkg,view.learnerRoleId);
  const goals=source.map(g=>{const attempts=new Set((g.evidence??[]).map(e=>e.attemptId).filter(Boolean)),stage=activities.find(a=>a.goals.some(item=>item.id===g.id));return {...g,teachingActivityId:stage?.id,teachingActivityTitle:stage?.title,evidence:g.evidence??[],
    example:definitions.find(d=>d.id===g.id)?.help?.example??null,feedback:feedback.filter(f=>attempts.has(f.attemptId))};});
  return {goals,activities,feedback,completed:goals.filter(g=>g.completed).length,spoken:view.outcome?.spoken??0,
    pending:feedback.filter(f=>f.status==='pending').length,obtained:feedback.filter(f=>f.status==='succeeded').length,
    notRequested:feedback.filter(f=>f.status==='not_requested').length,unavailable:feedback.filter(f=>!['succeeded','pending','not_requested'].includes(f.status)).length};
}

// The report reads the same saved session as student practice; changing sections
// never submits a turn, calls a model, or marks a verification complete.
export function createPreviewReport(ui,{view,activity,revision,status,state={},onFeedback,onShowContent,onReplay,canReplay,onReplayPartner,onRequestReview,reviewBusy=false,reviewNotice=''}={}) {
  const {el,p,button}=ui,data=previewEvidence(view,activity),root=el('section',{class:'preview-report','aria-label':'整课预演报告'});
  const sections=[['overview','验证总览'],['expression','表达建议'],['goals','目标证据'],['speech','语音反馈'],['dialogue','完整对话']];
  state.section??='overview';
  const action=(text,work,style='secondary small')=>button(text,work,style);
  const navigate=(section,extra={},focus=true)=>{
    Object.assign(state,{section},extra);draw();
    const target=focus?root.querySelector('.is-highlighted')??root.querySelector('.report-section-title'):root.querySelector(`[data-focus=report-${section}]`);
    if(target){if(focus)target.setAttribute('tabindex','-1');target.focus({preventScroll:true});if(focus&&target.classList.contains('is-highlighted'))target.scrollIntoView({block:'nearest'});}
  };
  const goalLink=g=>action(`核对目标：${g.title}`,()=>navigate('goals',{goalId:g.id}),'report-text-action');
  const findGoal=()=>data.goals.find(g=>g.id===state.goalId)??data.goals[0];
  const labelStatus=goalResultLabel;
  function heading(title,description){const h=el('h3',{class:'report-section-title',tabindex:'-1'},title);h.dataset.focus=`report-heading-${title}`;return el('header',{class:'report-section-header'},h,description?p(description,'form-note'):null);}
  function speechLink(f){return action('查看这次表达的发音反馈',()=>navigate('speech',{attemptId:f.attemptId}),'report-text-action');}
  function overview(){
    const successful=data.goals.filter(g=>g.completed),needs=data.goals.filter(g=>!g.completed),low=data.feedback.find(f=>f.status==='succeeded'&&f.words?.some(w=>w.review)),helped=data.goals.find(g=>g.help>0);
    const positives=el('section',{class:'report-card report-positive'},el('h3',{},'已观察到的表现'),
      view.resultVersion===1?p(goalResultSummary(goalResultCounts(data.goals))):null,
      p(successful.length?`${successful.length} 个沟通目标已有完成证据。`:data.spoken||view.outcome?.written?'本次表达已保留，可逐项核对目标是否达成。':'本次没有提交表达，暂不评价学习表现。'));
    for(const g of successful.slice(0,2))positives.append(el('article',{class:'report-finding'},el('strong',{},g.title),
      ...goalAnswerParts(g).flatMap((e,i)=>[p((i?'追问后补充 · ':'')+(e.inputMode==='audio'?'语音识别文本 · 自动识别，可能有误':'本次文字表达'),'eyebrow'),
        p(e.text,'report-quote')]),goalLink(g)));
    if(data.spoken)positives.append(p(`进行了 ${data.spoken} 次语音表达；已获得 ${data.obtained} 段发音参考。`,'form-note'));
    const attention=el('section',{class:'report-card report-attention'},el('h3',{},'制作与审核关注点'));
    if(needs.length)attention.append(el('article',{class:'report-finding'},p(`还有 ${needs.length} 个目标缺少完成证据。请先核对任务引导和本次表达。`),goalLink(needs[0])));
    if(low){const words=low.words.filter(w=>w.review).slice(0,3).map(w=>w.word);attention.append(el('article',{class:'report-finding'},p(`建议重点再练：${words.join('、')}。核对对应完整句子和词语反馈后，再决定是否调整课程帮助。`),speechLink(low)));}
    if(helped)attention.append(el('article',{class:'report-finding'},p(`「${helped.title}」使用过提示，可检查帮助是否足够清晰，并再尝试独立表达。`),goalLink(helped)));
    if(!data.spoken)attention.append(el('article',{class:'report-finding'},p('本次未提交语音表达；文字成果保留，语音识别和发音反馈仍需录音验证。'),action('查看语音验证情况',()=>navigate('speech'),'report-text-action')));
    if(data.pending||data.feedback.some(f=>!['succeeded','pending'].includes(f.status)))attention.append(el('article',{class:'report-finding'},p('部分发音反馈仍在处理或未完成。缺少反馈不代表发音有问题。'),action('核对反馈状态',()=>navigate('speech'),'report-text-action')));
    if(!attention.querySelector('article'))attention.append(p('暂未发现额外的练习关注点。请结合课程目标、人物关系和完整对话完成教学审核。'),action('核对完整对话',()=>navigate('dialogue'),'report-text-action'));
    return el('div',{},heading('先看结果，再核对证据','整课一份总结；具体目标和表达关联到对应的教学活动。'),
      data.activities.length?el('section',{class:'report-card report-activity-overview'},el('h3',{},'课内活动回顾'),...data.activities.map((a,i)=>{
        const goals=data.goals.filter(g=>g.teachingActivityId===a.id);
        return el('article',{class:'report-activity-row'},el('strong',{},`活动 ${i+1} · ${a.title}`),p(goals.length?`${goals.filter(g=>g.completed).length} / ${goals.length} 个目标已达成`:'本角色没有回复目标'),goals[0]?action('查看活动目标',()=>navigate('goals',{goalId:goals.find(g=>!g.completed)?.id??goals[0].id}),'report-text-action'):null);
      })):null,
      el('div',{class:'report-overview-grid'},positives,attention),
      el('section',{class:'report-card report-expression-summary'},el('h3',{},'这次回复可以怎样更好'),
        p(reviewBusy?'正在结合扮演角色和实际回复准备表达建议。':view.languageReview?.status==='ready'?view.languageReview.items.length?`有 ${view.languageReview.items.length} 条重点表达建议，可对照原话查看推荐表达和原因。`:view.languageReview.reviewedAttempts===0?'本次没有可用的英文回复供分析。':'本次没有发现需要明确修改的表达，不为凑数替换正确说法。':view.languageReview?.status==='unavailable'?'本次表达建议未能完成，原回复与完成证据保留。':'本次尚未生成表达建议。'),action('查看表达建议',()=>navigate('expression'),'report-text-action')),
      !status.passed?el('section',{class:'report-card report-missing'},el('h3',{},'待补验证'),...status.missing.map(text=>p(text))):null,
      el('p',{class:'report-boundary'},'本报告记录本次完整情境预演；课程是否适合教学，仍需结合材料和全部课内活动判断。'));
  }
  function expression(){
    const review=view.languageReview,content=el('div',{},heading('角色回复的表达建议','结合当前角色、交流对象与本次原话，给出最多三条重点建议；推荐说法不代表唯一正确答案。'));
    const incomplete=[...new Map((view.expressionAttempts??[]).filter(a=>!a.completed).map(a=>[a.target,a])).values()].slice(-3);
    for(const attempt of incomplete){const goal=data.goals.find(g=>g.id===attempt.target);if(!goal?.example)continue;
      content.append(el('article',{class:'report-card report-content-advice'},goal.teachingActivityTitle?p(`教学活动 · ${goal.teachingActivityTitle}`,'eyebrow'):null,el('h4',{},`如何回应「${goal.title}」`),attempt.dialogue?p(messageLabel({role:'user',dialogue:attempt.dialogue,inputMode:attempt.inputMode}),'eyebrow'):null,
        p(attempt.inputMode==='audio'?'当时的识别回复 · 可能有误':'当时的文字回复','eyebrow'),p(attempt.text,'report-quote'),
        p(goal.completed?'这次回复当时未达成目标；后续回复已经完成了该目标。':'这次回复尚未达成当时的目标，建议先回应任务要求，再补充其他内容。'),p('按这个角色完整回应，可参考','eyebrow'),p(goal.example,'report-recommended-expression'),
        p('来自课程中当前角色的示范句，可使用其他合适表达；参考句不是你当时的原话，也不会补写完成证据。','form-note'),goalLink(goal)));
    }
    if(reviewNotice)content.append(el('p',{class:'recording-error',role:'alert'},reviewNotice));
    if(reviewBusy){content.append(el('p',{role:'status'},'正在分析本次回复并检查建议，请稍等。'));return content;}
    if(!review){content.append(el('section',{class:'report-card'},p('历史预演不会自动调用模型。生成后，可以查看原话、推荐表达和修改理由。'),
      onRequestReview?action('生成本次表达建议',onRequestReview):p(view.languageReviewUnavailableReason??'本次还没有表达建议，可在新的预演结束后查看。'),onRequestReview?p('生成会使用模型额度；不会修改原回复、目标完成状态或课程内容。','form-note'):null));return content;}
    if(review.status!=='ready'){content.append(el('section',{class:'report-card'},p('本次建议未能完成或未通过检查。对话与完成证据已保留，不据此判断表达好坏。')));return content;}
    if(review.partial)content.append(p('本次建议仅覆盖可用记录中的部分回复。','form-note'));
    if(!review.items?.length)content.append(el('section',{class:'report-card'},p(review.reviewedAttempts===0?'本次没有可用的英文原话，暂时不能给出表达建议。':'本次没有发现需要明确修改的措辞。可以保留符合角色和目标的原说法。')));
    for(const item of review.items??[]){const goal=data.goals.find(g=>g.id===item.target||g.evidence.some(e=>e.attemptId===item.attemptId));
      content.append(el('article',{class:'report-card report-expression-card'},el('header',{class:'report-speech-heading'},el('h4',{},goal?.title??'本次回复'),el('span',{class:'report-feedback-status'},item.kind==='correction'?'表达修正':'更自然的说法')),
        goal?.teachingActivityTitle?p(`教学活动 · ${goal.teachingActivityTitle}`,'eyebrow'):null,item.dialogue?p(messageLabel({role:'user',dialogue:item.dialogue,inputMode:item.inputMode}),'eyebrow'):null,
        p(item.inputMode==='audio'?'本次识别原话片段 · 识别可能有误':'本次文字回复片段','eyebrow'),p(item.original,'report-quote'),p('推荐表达','eyebrow'),p(item.better,'report-recommended-expression'),
        p('为什么这样更合适','eyebrow'),p(item.explanationZh),item.messageId?action('在完整对话中查看这次回复',()=>navigate('dialogue',{messageId:item.messageId}),'report-text-action'):null));
    }
    content.append(p('建议不计入完成证据；识别人名或原意有误时，应先核对录音，不能把识别误差当成学生错误。','form-note'));return content;
  }
  function goals(){
    const g=findGoal();if(!g)return el('div',{},heading('目标证据'),p('这次记录没有可核对的目标。可以在课程内容中查看目标设计。'),onShowContent?action('查看课程内容',onShowContent):null);
    const selector=el('nav',{class:'report-goal-list','aria-label':'选择核对目标'},...data.goals.map(item=>{
      const node=action(el('span',{},item.teachingActivityTitle?el('small',{},item.teachingActivityTitle):null,el('strong',{},item.title),el('span',{class:item.completed?'report-goal-status is-complete':'report-goal-status'},`${labelStatus(item)} · ${item.evidence.length} 次完成证据`)),()=>navigate('goals',{goalId:item.id}),'report-goal-button');node.setAttribute('aria-pressed',String(item.id===g.id));return node;
    }));
    const detail=el('section',{class:'report-card report-goal-detail'},g.teachingActivityTitle?p(`教学活动 · ${g.teachingActivityTitle}`,'eyebrow'):null,heading(g.title,`${labelStatus(g)} · 用过 ${g.help??0} 次提示`),
      el('div',{class:'report-example'},p('学生示范句','eyebrow'),p(g.example??'这次记录未包含对应的课程示范句。','report-example-text'),p('来自当前活动的课程设计，可接受符合目标的其他表达。','form-note')),
      el('h4',{},'本次表达'));
    if(!g.evidence.length)detail.append(p('本次尚无达成这个目标的表达证据。请在完整对话中检查尝试和引导。','form-note'),action('查看完整对话',()=>navigate('dialogue'),'report-text-action'));
    for(const e of g.evidence){const score=g.feedback.find(f=>f.attemptId===e.attemptId);detail.append(el('article',{class:'report-evidence'},
      p(e.inputMode==='audio'?'语音识别文本 · 自动识别，可能有误':'文字表达 · 不计入开口次数','eyebrow'),p(e.text,'report-quote'),
      el('div',{class:'report-inline-actions'},score?speechLink(score):e.inputMode==='audio'?p('这次表达暂未关联可用的发音反馈。','form-note'):null,
        e.messageId?action('在完整对话中查看',()=>navigate('dialogue',{messageId:e.messageId}),'report-text-action'):null)));
    }
    if(onFeedback)detail.append(action('针对此目标提出修改',()=>onFeedback(`请核对${g.teachingActivityTitle?'教学活动「'+g.teachingActivityTitle+'」':'情境「'+(activity?.title??view.activityTitle??'')+'」'}的目标「${g.title}」。\n课程示范句：${g.example??'请查看课程内容'}\n本次表达：${g.evidence.map(e=>e.text).join('；')||'本次没有完成证据'}\n希望调整：`,g.teachingActivityId),'secondary small'));
    return el('div',{},heading('逐项目标核对','把课程设计、本次表达与完成证据放在一起，避免把示范句当成学生原话。'),el('div',{class:'report-goal-layout'},selector,detail));
  }
  function speech(){
    const content=el('div',{},heading('语音与发音反馈',data.spoken?`${data.spoken} 次语音表达 · ${data.obtained} 段反馈已返回${data.pending?` · ${data.pending} 段处理中`:''}${data.unavailable?` · ${data.unavailable} 段不可用`:''}${data.notRequested?` · ${data.notRequested} 段未送评测`:''}`:'本次没有语音表达，尚未验证语音输入。'));
    if(!data.feedback.length)content.append(el('section',{class:'report-card'},p(data.spoken?'尚未收到可展示的发音反馈。可重新录一句目标表达进行验证。':'本次没有语音表达。纯文字结果不能说明语音识别和发音效果。')));
    const list=el('div',{class:'report-speech-list'});
    for(const f of data.feedback){const related=data.goals.filter(g=>g.feedback.includes(f)),words=f.words??[];
      const card=el('article',{class:`report-card report-speech-card${state.attemptId===f.attemptId?' is-highlighted':''}`,'data-attempt-id':f.attemptId},
        el('header',{class:'report-speech-heading'},el('h4',{},related.length?related.map(g=>g.title).join('、'):'未关联目标的表达'),el('span',{class:'report-feedback-status'},f.status==='succeeded'?'反馈已返回':f.status==='pending'?'正在处理':f.status==='not_requested'?'未送评测':f.status==='unassessable'?'无法评测':'评测未完成')),
        p('评测参考文本 · 来自本次识别，不是课程示范句','eyebrow'),p(f.referenceText,'report-quote'));
      if(f.status==='succeeded'){
        card.append(p(`发音参考 ${Number.isFinite(f.accuracy)?f.accuracy.toFixed(1):'—'} / 100 · 流畅参考 ${Number.isFinite(f.fluency)?f.fluency.toFixed(1):'—'} / 100`),
          el('ul',{class:'report-word-list','aria-label':'词语发音参考'},...words.map(w=>el('li',{class:w.review?'needs-practice':''},el('strong',{},w.word),el('span',{},Number.isFinite(w.accuracy)?w.accuracy.toFixed(1):'暂无评分'),w.review?el('small',{},'建议再练'):null))));
      }else card.append(p(f.status==='pending'?'结果返回后会自动更新，正在处理不表示发音有问题。':f.status==='not_requested'?'这次表达未发起评测，没有评分。':'这次没有可用评分，不据此判断发音好坏。'));
      card.append(p(f.message??'发音参考用于选择练习重点，不代表语言掌握程度。','form-note'),el('div',{class:'report-inline-actions'},...related.map(goalLink),canReplay?.(f)?action('回听这段录音',onReplay):null));list.append(card);
    }
    content.append(list,p('历史录音不保留。只有当前页面仍保存的录音可以回听；核对历史记录时请结合识别文本和反馈。','form-note'));return content;
  }
  function dialogue(){
    const rows=view.conversation??[],content=el('div',{},heading('完整对话','按发生顺序核对人物、学生表达、伙伴回应及帮助记录。'));
    if(!rows.length)content.append(el('section',{class:'report-card'},p('本次没有对话记录。')));
    const timeline=el('div',{class:'report-dialogue'});
    rows.forEach((m,i)=>timeline.append(el('article',{class:`report-dialogue-turn ${m.role}${state.messageId===m.id?' is-highlighted':''}`,'data-message-id':m.id},
      el('div',{class:'report-dialogue-label'},el('span',{},String(i+1).padStart(2,'0')),p(messageLabel(m))),p(m.text,'message-text'))));
    content.append(timeline);
    if(onReplayPartner)content.append(action('重听当前伙伴语音',onReplayPartner));return content;
  }
  function draw(){
    root.replaceChildren(el('header',{class:'report-title'},el('div',{},p(`课程制作与审核${revision?` · 修订 ${revision}`:''}`,'eyebrow'),el('h2',{},'整课预演报告')),el('span',{class:`report-result ${status.passed?'is-passed':''}`},status.passed?`本次验证已通过${data.pending||data.notRequested||data.unavailable?' · 发音反馈有缺项':''}`:'本次验证未完成')),
      el('div',{class:'report-metrics'},...[[`${data.completed} / ${data.goals.length}`,'沟通目标'],[String(data.spoken),'语音表达'],[String(view.outcome?.written??0),'文字表达'],[String(view.outcome?.help??0),'使用提示'],[String(view.outcome?.skipped??0),'跳过目标']].map(([value,label])=>el('div',{},el('strong',{},value),p(label)))),
      el('nav',{class:'report-nav','aria-label':'预演报告内容'},...sections.map(([key,label])=>{const node=action(label,()=>navigate(key,{},false),'report-nav-button');node.dataset.focus=`report-${key}`;node.setAttribute('aria-pressed',String(state.section===key));return node;})),
      el('div',{class:'report-content'},({overview,expression,goals,speech,dialogue}[state.section]??overview)()));
  }
  draw();return root;
}
