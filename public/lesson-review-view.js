import {goalPracticePlan} from './learning-review.js';
const labels={independent:'独立开口完成',assisted:'提示后开口完成',typed:'打字完成',unverified:'已完成 · 口语证据不足',legacy:'已完成 · 独立性未记录',incomplete:'还没完成',skipped:'已跳过 · 未完成'};
const countLabels={independent:'独立开口',assisted:'提示后开口',typed:'打字完成',unverified:'口语待验证',legacy:'历史未分类',incomplete:'还没完成',skipped:'已跳过'};

// Student and teacher use the same server projection. This component never scores.
export function createLessonReview(ui,{view,state={},teacher=false,onRehearse,onGoalPractice,reviewHref,onReplay,canReplay=()=>false,actions=[]}={}){
  const {el,p,button}=ui,data=view.learningReview;
  const root=el('section',{class:'practice-outcome lesson-review','aria-label':'这次练习回顾'});
  if(!data)return el('section',{class:'lesson-review'},p('这份历史记录没有完整评价依据，请查看原有对话与反馈。'));
  state.tab??='summary';state.open??=new Set();state.expanded??=new Set();state.filter??='all';
  const action=(label,work,key,style='secondary')=>{const b=button(label,work,style);b.dataset.focus=`lesson-${key}`;return b;};
  const note=s=>p(s,'form-note');
  const plan=teacher?[]:goalPracticePlan(view),focused=data.scope==='goal',variant=view.rehearsal?.variant;
  const attempted=new Set(data.sentences.filter(s=>!s.technicalFailure&&['audio','text'].includes(s.inputMode)).map(s=>s.targetId));
  const helped=new Set((view.completionEvidence??[]).filter(g=>g.help>0).map(g=>g.id));
  const supplements=new Set(data.goals.flatMap(g=>g.evidence.filter(e=>e.priorAttemptId).map(e=>e.attemptId)));
  const paired=g=>g?.evidence?.some(e=>e.priorAttemptId);
  const goalLabel=g=>g.category==='assisted'&&paired(g)?'追问后补充完成':labels[g.category];
  const expressions=new Map();
  for(const goal of data.goals){
    const detail=goal.expression;
    if(!detail)continue;
    if(detail.firstAttemptId)expressions.set(detail.firstAttemptId,{detail,part:'first'});
    if(detail.replyAttemptId)expressions.set(detail.replyAttemptId,{detail,part:'reply'});
    if(!detail.firstAttemptId){
      const id=goal.basisAttemptId??goal.evidence.at(-1)?.attemptId;
      if(id)expressions.set(id,{detail,part:'whole'});
    }
  }
  const pick=plan.find(item=>item.priority<3);
  function progressPanel(item){
    const steps=item?.progress;
    if(!steps?.length)return null;
    const first=steps[0],last=steps.at(-1);
    const independent=steps.filter(s=>s.result==='independent');
    const both=independent.some(s=>s.stage==='variant')&&independent.some(s=>s.stage!=='variant');
    let title='这个目标的练习记录';
    if(last.result==='independent'&&!view.delayedReview){
      if(both)title='原情境和新情境，你都独立说出来了';
      else if(last.stage==='variant')title='换了情境，你独立说出来了';
      else if(first.followUp)title='原来分两次说，复练时独立说完整了';
      else if(first.result!=='independent')title='再练时，你独立说出来了';
    }
    const rows=steps.map((step,index)=>{
      const latest=index===steps.length-1;
      const name=step.stage==='lesson'?'原课时':step.stage==='repeat'?'原情境复练':'新情境';
      const stage=latest?(focused?'本次 · ':'最近 · ')+name:name;
      const context=step.stage==='variant'?item.variant?.titleZh:null;
      const result=step.followUp?'追问后补充完成':labels[step.result];
      const link=reviewHref&&step.sessionId!==view.id;
      const text=[stage,context?el('small',{},context):null];
      return el('li',{'data-result':step.result},
        link?el('a',{href:reviewHref(step.sessionId),'aria-label':`查看${stage}${context??''}回顾，${result}`},...text):el('span',{},...text),
        el('strong',{},result));
    });
    return el('section',{class:'lesson-growth','aria-label':'这个目标的练习变化'},
      el(focused?'h3':'h5',{},title),el('ol',{},...rows));
  }
  // A later result may have a saved follow-up of its own. Never attribute
  // the original partner question or wording to a different attempt.
  function nextTip(goal,item){
    const current=item?.current??goal.category;
    if(!view.rehearsal&&item?.progress?.at(-1)?.followUp)return '最近一次是在追问后补充完成的。试着把两部分连起来说。';
    if(!view.rehearsal&&item?.latest)return current==='assisted'?
      '最近一次在引导下完成了。再试一次，看看能不能自己说完整。':'再听一次伙伴的话，试着独立回应。';
    const detail=goal.expression;
    if(detail?.focus){
      if(current==='typed'||current==='unverified')return `试着开口把「${detail.points.join('、')}」和「${detail.focus}」连起来说。`;
      return detail.replyAttemptId?`下次试着主动补上「${detail.focus}」，不用等伙伴再问。`:
        `你已经做到了「${detail.points.join('、')}」。再试时，记得加上「${detail.focus}」。`;
    }
    if(detail?.question&&!detail.replyAttemptId)return `下次试着回答伙伴的问题“${detail.question}”`;
    if(current==='skipped')return '上次跳过了这一步，这次试着自己说。';
    if(current==='incomplete')return '再听一次伙伴的话，试着用自己的话回应。';
    if(paired(goal))return '上次分两次说完了。这次试着把两部分一起说出来。';
    if(detail?.points.length)return (current==='assisted'?'先不看提示，试着自己表达':'这次试着开口表达')+`「${detail.points.join('、')}」。`;
    return current==='assisted'?'上次用了提示。这次先自己说，需要时再问老师。':'这次试着开口说，用自己的话表达。';
  }
  const retryVariant=item=>!variant&&item?.variant&&item.progress?.at(-1)?.stage==='variant'&&item.current!=='independent';
  function goalButton(item,change=false,primary=false){
    const label=variant?(change?'再练这个情境':'回到原情境练习'):
      change?retryVariant(item)?'再练这个情境':'换个情境试试':primary?'只练这个目标':'再练这个目标';
    const key=change?'change':'repeat';
    const button=action(label,()=>onGoalPractice(item.goalId,change?item.variant.id:undefined),
      `${primary?'next-':''}${key}-${item.goalId}`,primary?'':'secondary small');
    if(!variant||change)button.setAttribute('aria-label',`${label} · ${change?item.variant.titleZh:item.title}`);
    return button;
  }
  function recommendation(){
    if(!onGoalPractice||!pick)return null;
    const tip=pick.challenge&&!variant?pick.variant.contextZh:nextTip(data.goals.find(g=>g.id===pick.goalId),pick);
    const change=pick.challenge||retryVariant(pick);
    return el('section',{class:'goal-recommendation'},el('div',{},p(variant||retryVariant(pick)?'再试一次':pick.challenge?'试试新情境':'建议先练','eyebrow'),
      el('h3',{},change?pick.variant.titleZh:pick.title),p(tip)),goalButton(pick,change,true));
  }
  function remember(detail,key){detail.open=state.expanded.has(key);detail.querySelector('summary').dataset.focus=`lesson-fold-${key}`;detail.addEventListener('toggle',()=>{if(detail.open)state.expanded.add(key);else state.expanded.delete(key);});return detail;}
  function navigate(tab,id,words=false){
    state.tab=tab;
    if(id){state.filter='all';state.open.add(id);if(words)state.expanded.add(`words-${id}`);}
    draw();
    const index=data.sentences.findIndex(s=>s.id===id);
    const target=id?root.querySelector(`[data-attempt-index="${index}"] ${words?'.lesson-words ':''}summary`):root.querySelector(`[data-focus=lesson-tab-${tab}]`);
    target?.focus({preventScroll:true});
    if(id)target?.scrollIntoView({block:words?'center':'nearest'});
  }
  function wordLinks(){
    const words=new Map();
    for(const sentence of data.sentences){
      if(!sentence.id||sentence.pronunciation.status!=='succeeded')continue;
      for(const item of sentence.pronunciation.words){
        if(item.review&&item.word)words.set(item.word,sentence.id);
      }
    }
    if(!words.size)return null;
    return el('div',{class:'lesson-word-links'},p('点词查看发音反馈','form-note'),...[...words].slice(0,8).map(([word,id],i)=>{
      const link=action(word,()=>navigate('sentences',id,true),`word-${i}`,'secondary small');
      link.setAttribute('aria-label',`查看 ${word} 的发音反馈`);return link;
    }));
  }
  function statement(sentence){
    const {detail,part}=expressions.get(sentence.id)??{};
    if(part==='whole')return `这次表达说清了「${detail.points.join('、')}」。`;
    if(detail?.focus){
      if(part==='reply')return `这句补充了「${detail.focus}」，和上一次表达合起来完成了目标。`;
      return `这句已经表达了「${detail.points.join('、')}」。伙伴接着问到了「${detail.focus}」。`;
    }
    return sentence.communication==='partial'?'这句话表达了部分意思。伙伴追问后，你又补充了余下的内容。':
    supplements.has(sentence.id)?'这句补充和上一次表达合起来完成了沟通目标。':
    sentence.communication==='confirmed'?`这轮表达已有沟通证据：${sentence.achievedGoals.map(g=>g.title).join('、')}。`:
    sentence.communication==='not_confirmed'?`本轮尚未确认完成「${sentence.targetTitle}」。这不等于句子有语法或发音错误，可结合目标和原话核对。`:
    sentence.communication==='unavailable'?'这轮遇到识别或处理问题，无法据此评价表达能力。':'这份记录没有保留可靠的逐句目标判断，不补推结论。';
  }
  const questionLine=detail=>el('div',{class:'lesson-partner-question'},el('span',{},'伙伴追问'),el('span',{lang:'en'},detail.question));
  function expressionLabel(title,points,entry){
    return el('div',{class:'lesson-expression-label'},el('span',{},title),
      points.length?el('strong',{},points.join('、')):null,
      entry&&['audio','text'].includes(entry.inputMode)?el('span',{},entry.inputMode==='audio'?'语音':'打字'):null);
  }
  function language(sentence){
    const body=el('section',{class:'lesson-dimension'},el('h4',{},'表达可以怎么调整？'));
    if(sentence.technicalFailure){body.append(note('本轮处理未成功，暂不评价语言表达。'));return body;}
    if(sentence.suggestions.length)for(const item of sentence.suggestions)body.append(el('article',{},p(item.kind==='correction'?'表达建议':'自然表达建议','eyebrow'),p(item.original,'lesson-original'),el('blockquote',{lang:'en',class:'lesson-better'},item.better),p(item.explanationZh),note('建议根据文字整理，不改变沟通成果；自动识别有误的内容请忽略。')));
    else body.append(note(data.language.status==='pending'?'表达建议正在整理，稍后可查看。':data.language.status==='unavailable'?'表达建议暂不可用，不影响已完成的沟通成果。':data.language.status==='ready'?'本句没有已保存的表达建议，不代表已经确认表达完全正确。':'本次尚未生成语言表达建议，不据此判断语法或用词是否正确。'));
    if(data.language.partial)body.append(note('本次语言回顾只覆盖部分表达。'));
    return body;
  }
  function pronunciation(sentence){
    const f=sentence.pronunciation,body=el('section',{class:'lesson-dimension'},el('h4',{},'发音与流畅度'));
    if(f.status==='succeeded'){
      body.append(el('div',{class:'lesson-scores'},...[[f.accuracy,'整段发音参考'],[f.fluency,'整段流畅参考']].map(([value,label])=>el('div',{},el('strong',{},value.toFixed(1)),el('span',{},' / 100'),p(label)))),note('只针对这一轮录音，不是语法分数或课时总分；不同评测版本的分数不直接比较。'));
      if(f.referenceText&&f.referenceText!==sentence.text)body.append(note(`本次评测参考文本：${f.referenceText}。与原话存在差异，请结合实际表达判断。`));
      const words=el('details',{class:'lesson-words'},el('summary',{},'查看词语参考'),el('ul',{},...f.words.map(w=>el('li',{class:w.review?'word-to-review':undefined},`${w.word} · ${w.accuracy===null?'未评分':w.accuracy.toFixed(1)}${w.review?' · 建议再练':''}`))),note('词语分数不能判断具体哪个音读错，可请老师结合实际发音判断。'));
      body.append(remember(words,`words-${sentence.id}`));
    }else body.append(note({pending:'发音反馈正在准备，当前没有分数。',unavailable:'这段录音没有取得可用发音结果，不记为零分。',not_requested:'这段录音未送评，不能据此判断发音是否有问题。',not_applicable:'这轮使用了打字，没有录音，不评价发音和流畅度。',technical_failure:'这轮处理未成功，没有可靠发音评价。',unrecorded:'历史记录缺少可靠的发音关联，不按文字猜测对应分数。'}[f.status]??'没有可用的发音评价。'));
    if(canReplay(sentence))body.append(action('回听这段录音',onReplay,`replay-${sentence.id}`));
    const saved=view.feedback?.find(f=>f.attemptId===sentence.id&&f.canRehearse);
    if(onRehearse&&saved)body.append(action('再练这一句',()=>onRehearse(saved),`rehearse-${sentence.id}`));
    return body;
  }
  function sentenceCard(sentence,index){
    const status=sentence.communication==='partial'?'首次表达':supplements.has(sentence.id)?'追问后补充':
      sentence.communication==='confirmed'?'查看整句反馈':'查看本轮记录';
    const card=el('details',{class:'lesson-sentence','data-attempt-index':index},el('summary',{},el('span',{class:'lesson-sentence-label'},`${sentence.inputMode==='audio'?'语音':sentence.inputMode==='text'?'打字':'历史'} · ${sentence.targetTitle??'本次表达'}`),el('span',{class:'lesson-quote',lang:'en'},sentence.text||'本轮未获得可用转写'),el('span',{class:'lesson-sentence-status'},sentence.pronunciation.status==='pending'?'发音反馈整理中':status)),
      el('div',{class:'lesson-sentence-body'},sentence.inputMode==='audio'?note('原话来自语音转写，自动识别可能有误。'):null,
        el('section',{class:'lesson-dimension'},el('h4',{},'意思表达清楚了吗？'),p(statement(sentence)),
          expressions.get(sentence.id)?.part==='first'?questionLine(expressions.get(sentence.id).detail):null),language(sentence),pronunciation(sentence)));
    card.dataset.attemptIndex=String(index);card.open=state.open.has(sentence.id);card.addEventListener('toggle',()=>{if(card.open)state.open.add(sentence.id);else state.open.delete(sentence.id);});
    card.querySelector('summary').dataset.focus=`lesson-sentence-${sentence.id}`;return card;
  }
  function coverage(){const c=data.coverage;return el('section',{class:'lesson-card lesson-coverage'},el('h3',{},'这次评价依据了什么'),
    p(`语音表达 ${c.spoken??'未记录'} 次 · 打字表达 ${c.written??'未记录'} 次`),p(c.spoken===null?`获得发音反馈 ${c.obtained} 次，语音总次数未记录`:`获得发音反馈 ${c.obtained} / ${c.spoken} 次语音`),
    c.pending?el('p',{role:'status',class:'form-note'},`${c.pending} 次发音反馈正在准备，${teacher?'重新打开班级报告可查看最新结果':'结果回来后会更新'}。`):null,
    note(c.obtained?'发音参考只覆盖已取得结果的回答，不代表整节课的口语水平。':'本次暂无可用发音反馈，不评价发音和流畅度。'),
    remember(el('details',{},el('summary',{},'查看缺失情况与评价说明'),note(`未取得结果 ${c.unavailable} 次 · 未送评 ${c.notSent} 次 · 关联未记录 ${c.unrecorded??'数量未知'} 次`),
      c.technicalFailures?note(`另有 ${c.technicalFailures} 次表达处理未成功，不计入有效表达，也不记为能力不足。`):null,
      note('打字不算开口；没有分数不等于零分，也不等于没有问题。一次练习不足以证明已经掌握。'),data.evidenceLimited?note('部分历史记录缺少完整目标或回答证据，当前只展示可核对的内容。'):null),'coverage'));}
  function overview(){
    const pairLabel=key=>key==='assisted'&&supplements.size?'引导后开口':countLabels[key];
    const sample=!teacher&&!data.total&&data.sentences.find(s=>s.id&&s.inputMode==='audio'&&!s.technicalFailure&&s.text);
    const summary=el('div',{class:'lesson-summary'},el('div',{class:'lesson-card-heading'},el('h3',{},teacher?'沟通目标与完成依据':data.total?'这次，我做到了什么':'这次的表达'),data.total?note(`${data.completed} / ${data.total} 个目标已完成`):null),
      sample?el('div',{class:'lesson-sample'},note('你说过 · 自动识别，可能有误'),el('blockquote',{lang:'en'},sample.text),
        action('查看这句反馈',()=>navigate('sentences',sample.id),'sample','lesson-text-action')):null,
      data.total?el('div',{class:'lesson-counts'},...Object.keys(countLabels).filter(key=>data.counts[key]||['independent','assisted','typed','incomplete'].includes(key)).map(key=>el('div',{},el('strong',{},String(data.counts[key])),p(pairLabel(key))))):
        note('本次没有可核对的目标记录，无法判断目标完成情况。'));
    const goalPanel=el('section',{class:'lesson-card'},summary);
    for(const g of data.goals){
      const item=plan.find(t=>t.goalId===g.id);
      const detail=g.expression;
      const evidence=g.evidence.find(e=>e.attemptId===g.basisAttemptId)??g.evidence.at(-1);
      const sentence=data.sentences.find(s=>s.id===(evidence?.attemptId??detail?.firstAttemptId))??data.sentences.find(s=>s.targetId===g.id);
      const prior=evidence?.priorAttemptId&&g.evidence.find(e=>e.attemptId===evidence.priorAttemptId);
      const label=g.category==='incomplete'&&!attempted.has(g.id)&&!data.evidenceLimited?
        helped.has(g.id)?'已看提示 · 尚未完成':sentence?.technicalFailure?'处理未成功 · 暂不评价':'尚未尝试':goalLabel(g);
      goalPanel.append(el('article',{class:'lesson-goal'},el('div',{class:'lesson-goal-heading'},el('h4',{},g.title),el('span',{class:`lesson-badge ${g.category}`},label)),
        detail||prior?expressionLabel(detail?.points.length?'已表达':'首次表达',detail?.points??[],prior??sentence):null,
        prior?el('blockquote',{lang:'en'},prior.text):!evidence&&detail?.firstAttemptId&&sentence?el('blockquote',{lang:'en'},sentence.text):null,
        detail?.question?questionLine(detail):null,
        prior||detail?.focus?expressionLabel(prior?'追问后补充':'还可以补充',detail?.focus?[detail.focus]:[],evidence):null,
        evidence?el('blockquote',{lang:'en'},evidence.text):detail?.firstAttemptId?null:note(g.completed?'已保存完成状态，但没有可核对的原话。':'当前没有已确认的完成证据。'),
        prior?note(g.category==='assisted'?'两次表达合起来完成了目标，计入引导后开口。':'两次表达合起来完成了目标，尚未确认完整的口语表达。'):
          g.category==='typed'?note('这次通过打字完成，口头表达仍待观察。'):g.category==='legacy'?note('旧记录没有保留可靠的独立性分类，不按提示次数补推。'):g.category==='assisted'?note('根据完成这一步时记录的对应目标提示证据判断。'):null,
        !focused&&item?.progress?progressPanel(item):!focused&&item?.latest?p(`后来再练 · ${item.latest==='assisted'?'引导后开口完成':labels[item.latest]}${item.variantIndependent?' · 已独立完成新情境':''}`,'goal-followup'):null,
        el('div',{class:'goal-options'},sentence?action(prior?'查看两次表达':'查看对应表达',()=>{
          if(prior)state.open.add(sentence.id);
          navigate('sentences',prior?.attemptId??sentence.id);
        },`goal-${g.id}`,'lesson-text-action'):null,
          item&&onGoalPractice?goalButton(item):null,item?.variant&&onGoalPractice?goalButton(item,true):null)));
    }
    const priorities=!teacher&&view.goalPractice?plan.filter(t=>t.priority<2).slice(0,2).map(t=>({...data.goals.find(g=>g.id===t.goalId),category:t.current})):
      [...data.goals.filter(g=>!g.completed&&(g.category==='skipped'||attempted.has(g.id)||helped.has(g.id))),
        ...data.goals.filter(g=>g.completed&&['assisted','typed'].includes(g.category))].slice(0,2);
    const next=el('section',{class:'lesson-card lesson-next'},el('h3',{},'下一步，先练什么'));
    for(const g of priorities){
      const item=plan.find(t=>t.goalId===g.id);
      const combine=g.expression?.focus&&(!item?.latest||focused)&&g.category==='assisted';
      next.append(el('article',{},el('h4',{},retryVariant(item)?item.variant.titleZh:g.title),p(combine?
        `试着把「${g.expression.points.join('、')}」和「${g.expression.focus}」连起来说。`:nextTip(g,item))));
    }
    if(focused&&plan[0]?.progress&&plan[0].current==='independent'){
      const points=data.goals[0].expression?.points;
      next.append(note(pick?.challenge?`换到「${pick.variant.titleZh}」，听听伙伴怎么说，再试着自己回应。`:
        points?.length?`下次换个说法，试着用自己的话表达「${points.join('、')}」。`:'下次听到类似的问题，试试用另一种说法回应。'));
    }else if(!priorities.length)next.append(note(!teacher&&view.goalPractice&&!plan.length?
      (focused?'本次没有可评价的表达，可以回到原课时回顾。':'本次没有需要单独复习的目标，整课进度见任务页。'):
      data.total?'可以结合本次原话和已有反馈，和老师一起选择接下来要练的内容。':
        sample?'回看自己说过的话，试试不看原句再说一次。':data.coverage.written?'选一句打过的英文，试着大声说出来。':'下次练习时，先听清小伙伴的问题，再试着回应。'));
    const suggestions=data.sentences.flatMap(s=>s.suggestions.map(item=>({sentence:s,item}))).slice(0,3);
    if(suggestions.length)next.append(el('h4',{},'值得回顾的表达'),...suggestions.map(({sentence,item})=>el('article',{},p(item.explanationZh),action('查看这句话',()=>navigate('sentences',sentence.id),`suggestion-${sentence.id}`,'lesson-text-action'))));
    // A playable recommendation already appears beside the lesson actions.
    // Otherwise put the next step before the (potentially long) evidence list.
    if(!teacher&&!(onGoalPractice&&pick)){
      summary.classList.add('lesson-card');
      summary.remove();
      if(data.goals.length)goalPanel.prepend(el('h3',{},'逐项目标与表达'));
      return el('div',{class:'lesson-highlights'},summary,next,data.goals.length?goalPanel:null,coverage());
    }
    return el('div',{class:'lesson-columns'},goalPanel,el('aside',{},next,coverage()));
  }
  function draw(){
    const tabs=el('nav',{class:'lesson-tabs','aria-label':'回顾内容'},...[[ 'summary','课时回顾'],['sentences',`逐句反馈 · ${data.sentences.length}`]].map(([id,label])=>{const b=action(label,()=>navigate(id),`tab-${id}`);b.setAttribute('aria-pressed',String(state.tab===id));return b;}));
    const content=state.tab==='summary'?overview():el('section',{class:'lesson-card'},el('h3',{},'每一次表达，分别查看'),note('沟通结果、语言建议和发音参考分别说明，不合成一个分数。'),
      el('div',{class:'lesson-filters'},...[[ 'all','全部'],['audio','语音'],['text','打字']].map(([key,label])=>{const b=action(label,()=>{state.filter=key;draw();root.querySelector(`[data-focus=lesson-filter-${key}]`)?.focus({preventScroll:true});},`filter-${key}`);b.setAttribute('aria-pressed',String(state.filter===key));return b;})),
      ...data.sentences.map((s,i)=>({s,i})).filter(({s})=>state.filter==='all'||s.inputMode===state.filter).map(({s,i})=>sentenceCard(s,i)),
      !data.sentences.some(s=>state.filter==='all'||s.inputMode===state.filter)?note('没有这一类可查看的表达。'):null);
    const kind=focused?variant?'换情境练习回顾':'目标练习回顾':data.scope==='sentence'?'单句练习回顾':'本次课时回顾';
    const delayed=focused&&!teacher&&view.status!=='active'?view.delayedReview:null;
    const delayedTitle=delayed&&({
      independent:'这次你独立说出来了',
      retried:'再试之后，你独立说出来了',
      assisted:paired(data.goals[0])?'这次在追问后补充完成':'这次借助提示说出来了',
      incomplete:'这次还没完成这个目标'
    })[delayed.result];
    const title=delayedTitle??(view.status==='active'?'本次练习仍在进行':focused&&data.goals[0]?.completed?goalLabel(data.goals[0]):
      view.status==='completed'&&view.taskComplete!==false?'回顾这次的表达':'这次先练到这里');
    const credited=focused&&!teacher?view.assignmentCredited:undefined;
    const focusNote=credited===true?'老师布置的目标已完成，原课时进度不变。':
      credited===false?'这次没有计入老师布置的练习。需要用语音完成这个目标。':'只记录本次目标，原课时进度不变。';
    const advice=focused?focusNote:data.scope==='sentence'?'这里只回顾本次单句练习，原课时成果不计入本次。':'目标完成与口语表现分别记录，以本次实际表达为依据。';
    const suggested=recommendation();
    const {spoken,written}=data.coverage;
    const facts=[data.total&&`完成 ${data.completed} / ${data.total} 个目标`,data.counts.independent&&`独立开口 ${data.counts.independent} 项`,spoken&&`语音 ${spoken} 次`,written&&`打字 ${written} 次`].filter(Boolean);
    root.replaceChildren(el('header',{class:'lesson-review-heading'},p(delayedTitle?`隔了 ${delayed.days} 天再练 · ${kind}`:kind,'eyebrow'),el('h2',{},title),
      p(focused?variant?.titleZh??data.goals[0]?.title:view.activityTitle??view.courseTitle??view.title??''),
      focused&&state.tab==='summary'?progressPanel(plan[0]):null,
      !teacher&&!focused&&data.scope==='session'&&facts.length?p(facts.join(' · '),'lesson-result-facts'):note(advice),
      !teacher&&state.tab==='summary'?wordLinks():null),
      ...(suggested?[suggested]:[]),...(actions.length?[el('div',{class:'lesson-review-actions'},...actions)]:[]),tabs,content);
  }
  draw();return root;
}
