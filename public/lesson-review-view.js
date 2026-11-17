const labels={independent:'独立开口完成',assisted:'提示后开口完成',typed:'打字完成',unverified:'已完成 · 口语证据不足',legacy:'已完成 · 独立性未记录',incomplete:'还没完成',skipped:'已跳过 · 未完成'};
const countLabels={independent:'独立开口',assisted:'提示后开口',typed:'打字完成',unverified:'口语待验证',legacy:'历史未分类',incomplete:'还没完成',skipped:'已跳过'};

// Student and teacher use the same server projection. This component never scores.
export function createLessonReview(ui,{view,state={},teacher=false,onRehearse,onReplay,canReplay=()=>false,actions=[]}={}){
  const {el,p,button}=ui,data=view.learningReview;
  const root=el('section',{class:'practice-outcome lesson-review','aria-label':'这次练习回顾'});
  if(!data)return el('section',{class:'lesson-review'},p('这份历史记录没有完整评价依据，请查看原有对话与反馈。'));
  state.tab??='summary';state.open??=new Set();state.expanded??=new Set();state.filter??='all';
  const action=(label,work,key,style='secondary')=>{const b=button(label,work,style);b.dataset.focus=`lesson-${key}`;return b;};
  const note=s=>p(s,'form-note');
  function remember(detail,key){detail.open=state.expanded.has(key);detail.querySelector('summary').dataset.focus=`lesson-fold-${key}`;detail.addEventListener('toggle',()=>{if(detail.open)state.expanded.add(key);else state.expanded.delete(key);});return detail;}
  function navigate(tab,id){state.tab=tab;if(id){state.filter='all';state.open.add(id);}draw();const target=id?root.querySelector(`[data-attempt-index="${data.sentences.findIndex(s=>s.id===id)}"] summary`):root.querySelector(`[data-focus=lesson-tab-${tab}]`);target?.focus({preventScroll:true});if(id)target?.scrollIntoView({block:'nearest'});}
  const statement=sentence=>sentence.communication==='confirmed'?`这轮表达已有沟通证据：${sentence.achievedGoals.map(g=>g.title).join('、')}。`:
    sentence.communication==='not_confirmed'?`本轮尚未确认完成「${sentence.targetTitle}」。这不等于句子有语法或发音错误，可结合目标和原话核对。`:
    sentence.communication==='unavailable'?'这轮遇到识别或处理问题，无法据此评价表达能力。':'这份记录没有保留可靠的逐句目标判断，不补推结论。';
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
      const words=el('details',{class:'lesson-words'},el('summary',{},'查看词语参考'),el('ul',{},...f.words.map(w=>el('li',{},`${w.word} · ${w.accuracy===null?'未评分':w.accuracy.toFixed(1)}${w.review?' · 建议再练':''}`))),note('词语分数不能判断具体哪个音读错，可请老师结合实际发音判断。'));
      body.append(remember(words,`words-${sentence.id}`));
    }else body.append(note({pending:'发音反馈正在准备，当前没有分数。',unavailable:'这段录音没有取得可用发音结果，不记为零分。',not_requested:'这段录音未送评，不能据此判断发音是否有问题。',not_applicable:'这轮使用了打字，没有录音，不评价发音和流畅度。',technical_failure:'这轮处理未成功，没有可靠发音评价。',unrecorded:'历史记录缺少可靠的发音关联，不按文字猜测对应分数。'}[f.status]??'没有可用的发音评价。'));
    if(canReplay(sentence))body.append(action('回听这段录音',onReplay,`replay-${sentence.id}`));
    const saved=view.feedback?.find(f=>f.attemptId===sentence.id&&f.canRehearse);
    if(onRehearse&&saved)body.append(action('再练这一句',()=>onRehearse(saved),`rehearse-${sentence.id}`));
    return body;
  }
  function sentenceCard(sentence,index){
    const card=el('details',{class:'lesson-sentence','data-attempt-index':index},el('summary',{},el('span',{class:'lesson-sentence-label'},`${sentence.inputMode==='audio'?'语音':sentence.inputMode==='text'?'打字':'历史'} · ${sentence.targetTitle??'本次表达'}`),el('span',{class:'lesson-quote',lang:'en'},sentence.text||'本轮未获得可用转写'),el('span',{class:'lesson-sentence-status'},sentence.pronunciation.status==='pending'?'发音反馈整理中':sentence.communication==='confirmed'?'查看整句反馈':'查看本轮记录')),
      el('div',{class:'lesson-sentence-body'},sentence.inputMode==='audio'?note('原话来自语音转写，自动识别可能有误。'):null,
        el('section',{class:'lesson-dimension'},el('h4',{},'意思表达清楚了吗？'),p(statement(sentence))),language(sentence),pronunciation(sentence)));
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
    const goalPanel=el('section',{class:'lesson-card'},el('div',{class:'lesson-card-heading'},el('h3',{},teacher?'沟通目标与完成依据':'这次，我做到了什么'),note(data.total?`${data.completed} / ${data.total} 个目标已完成`:'目标证据未记录')),
      el('div',{class:'lesson-counts'},...Object.entries(countLabels).filter(([key])=>data.counts[key]||['independent','assisted','typed','incomplete'].includes(key)).map(([key,label])=>el('div',{},el('strong',{},String(data.counts[key])),p(label)))));
    for(const g of data.goals){
      const evidence=g.evidence.find(e=>e.attemptId===g.basisAttemptId)??g.evidence.at(-1),sentence=data.sentences.find(s=>s.id===evidence?.attemptId)??data.sentences.find(s=>s.targetId===g.id);
      goalPanel.append(el('article',{class:'lesson-goal'},el('div',{class:'lesson-goal-heading'},el('h4',{},g.title),el('span',{class:`lesson-badge ${g.category}`},labels[g.category])),
        evidence?el('blockquote',{lang:'en'},evidence.text):note(g.completed?'已保存完成状态，但没有可核对的原话。':'当前没有已确认的完成证据。'),
        g.category==='typed'?note('这次通过打字完成，口头表达仍待观察。'):g.category==='legacy'?note('旧记录没有保留可靠的独立性分类，不按提示次数补推。'):g.category==='assisted'?note('根据完成这一步时记录的对应目标提示证据判断。'):null,
        sentence?action('查看对应表达',()=>navigate('sentences',sentence.id),`goal-${g.id}`,'lesson-text-action'):null));
    }
    const priorities=[...data.goals.filter(g=>!g.completed),...data.goals.filter(g=>g.completed&&['assisted','typed'].includes(g.category))].slice(0,2);
    const next=el('section',{class:'lesson-card lesson-next'},el('h3',{},'下一步，先练什么'));
    for(const g of priorities)next.append(el('article',{},el('h4',{},g.title),p(!g.completed?'结合目标再试一次，补齐尚未表达清楚的信息。':g.category==='assisted'?'下次试着不用提示，用自己的话表达。':'下次试着把这句话说出来。')));
    if(!priorities.length)next.append(note(data.total?'可以结合本次原话和已有反馈，和老师一起选择接下来要练的内容。':'当前目标依据不足，可先回看原话，不推断掌握情况。'));
    const suggestions=data.sentences.flatMap(s=>s.suggestions.map(item=>({sentence:s,item}))).slice(0,3);
    if(suggestions.length)next.append(el('h4',{},'值得回顾的表达'),...suggestions.map(({sentence,item})=>el('article',{},p(item.explanationZh),action('查看这句话',()=>navigate('sentences',sentence.id),`suggestion-${sentence.id}`,'lesson-text-action'))));
    return el('div',{class:'lesson-columns'},goalPanel,el('aside',{},next,coverage()));
  }
  function draw(){
    const tabs=el('nav',{class:'lesson-tabs','aria-label':'回顾内容'},...[[ 'summary','课时回顾'],['sentences',`逐句反馈 · ${data.sentences.length}`]].map(([id,label])=>{const b=action(label,()=>navigate(id),`tab-${id}`);b.setAttribute('aria-pressed',String(state.tab===id));return b;}));
    const content=state.tab==='summary'?overview():el('section',{class:'lesson-card'},el('h3',{},'每一次表达，分别查看'),note('沟通结果、语言建议和发音参考分别说明，不合成一个分数。'),
      el('div',{class:'lesson-filters'},...[[ 'all','全部'],['audio','语音'],['text','打字']].map(([key,label])=>{const b=action(label,()=>{state.filter=key;draw();root.querySelector(`[data-focus=lesson-filter-${key}]`)?.focus({preventScroll:true});},`filter-${key}`);b.setAttribute('aria-pressed',String(state.filter===key));return b;})),
      ...data.sentences.map((s,i)=>({s,i})).filter(({s})=>state.filter==='all'||s.inputMode===state.filter).map(({s,i})=>sentenceCard(s,i)),
      !data.sentences.some(s=>state.filter==='all'||s.inputMode===state.filter)?note('没有这一类可查看的表达。'):null);
    root.replaceChildren(el('header',{class:'lesson-review-heading'},p(data.scope==='sentence'?'单句练习回顾':'本次课时回顾','eyebrow'),el('h2',{},view.status==='active'?'本次练习仍在进行':view.status==='completed'&&view.taskComplete!==false?'回顾这次的表达':'这次先练到这里'),
      p(view.activityTitle??view.courseTitle??view.title??''),note(data.scope==='sentence'?'这里只回顾本次单句练习，原课时成果不计入本次。':'目标完成与口语表现分别记录，以本次实际表达为依据。')),...(actions.length?[el('div',{class:'lesson-review-actions'},...actions)]:[]),tabs,content);
  }
  draw();return root;
}
