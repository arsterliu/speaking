import {workspacePage,replaceWorkspace} from './workspace-routes.js';
import {goalResultSummary} from './practice-results.js';
import { createDesignHelpers } from './workspace-design.js';
import {studentRecordingPlayer} from './student-recording.js';

const practiceKinds={task:'整课练习',sentence:'单句练习',goal:'目标复练',variant:'换情境练习'};

// Count only the first completion visible in retained history, never a retry.
function completedInPeriod(period,task){
  const start=Date.parse(period.from),end=Date.parse(period.to);
  return (task?.progress?.activities??[]).filter(activity=>{
    if(!activity.completed||!activity.firstCompletedAt)return false;
    const at=new Date(activity.firstCompletedAt).getTime();
    return at>=start&&at<=end;
  });
}

export function createFamilyViews(ui) {
  const {el,p,button,field,form,empty,section,heading,api,render,notice,dateText}=ui;
  const {disclosure,confirmAction}=createDesignHelpers({el,p});
  const scopeNames={learning_summary:'任务与练习情况',recording_authorization:'录音授权管理'};
  const statusNames={pending:'待家长确认',active:'已关联',revoked:'已解除',expired:'邀请已过期'};
  const consentNames={active:'已授权',not_recorded:'尚未授权',expired:'授权已到期',revoked:'已停止授权',superseded:'已更新',outdated:'需要重新确认告知'};
  const check=(name,text,required=false)=>el('label',{class:'check-field'},el('input',{type:'checkbox',name,value:'yes',required:required?'':undefined}),el('span',{},text));
  let joinGeneration=0,timer;
  function clear(){clearInterval(timer);timer=null;}
  async function manage(main,pupil) {
    const base=`/api/org/${ui.current().tenant.id}/students/${pupil.id}/guardians`,panel=disclosure('家长关联（可选）',p('学生可以独立学习。机构核验关系后，将邀请私下交给指定家长；关联不会自动开启录音授权。'));
    main.append(panel);let loaded=false;
    panel.addEventListener('toggle',async()=>{
      if(!panel.open||loaded)return;loaded=true;
      const body=panel.querySelector('.disclosure-body'),list=el('div'),output=el('div');body.append(list);
      const refresh=async()=>{
        const items=await api(base);list.replaceChildren(...items.map(item=>el('article',{class:'member'},el('div',{class:'member-head'},el('h3',{},item.username),el('span',{class:'badge'},statusNames[item.status])),
          p(item.scopes.map(s=>scopeNames[s]).join('、')),p(item.status==='pending'?`邀请截止 ${dateText(item.expiresAt)}`:`${item.acceptedAt?'确认于 '+dateText(item.acceptedAt):'邀请未接受'}`,'form-note'),
          ['pending','active'].includes(item.status)?button(item.status==='pending'?'撤销邀请':'解除关联',async()=>{
            if(!await confirmAction('解除这项关联或邀请？','家长将无法再通过此关联访问孩子，已有录音授权单独管理。','确认解除',true))return;
            await api(`${base}/${item.id}`,{method:'DELETE'});output.replaceChildren();await refresh();notice('关联或邀请已解除。');
          },'secondary small'):null)));
        if(!items.length)list.append(empty('尚未关联家长','需要家庭使用时，再邀请家长即可。'));
      };
      try {await refresh();}catch(error){list.append(p(error.message));loaded=false;return;}
      if(pupil.eligible&&ui.current().serviceAvailable)body.append(disclosure('邀请家长',form('生成家长邀请',[
        field('指定家长账号','username',{pattern:'[a-zA-Z][a-zA-Z0-9_]{3,31}',maxlength:'32',autocomplete:'off',hint:'已有账号请使用原账号；尚无账号可通过邀请设置密码。'}),
        field('关系核验材料编号','verificationReference',{maxlength:'160',hint:'填写机构内部留存编号，不填写证件号码。'}),
        el('fieldset',{},el('legend',{},'允许访问的内容'),check('summary','任务与学习摘要'),check('authorization','录音授权管理')),
        check('confirmed','我已核验家长与该学生的关系及允许访问的范围。',true)
      ],async(data,node)=>{
        const scopes=[data.summary==='yes'&&'learning_summary',data.authorization==='yes'&&'recording_authorization'].filter(Boolean);
        if(!scopes.length)throw new Error('请至少选择一项访问范围。');
        const invitation=await api(base,{method:'POST',body:{username:data.username,verificationReference:data.verificationReference,scopes,confirmed:data.confirmed==='yes'}});
        node.reset();await refresh();const url=`${location.origin}/family-join#token=${invitation.token}`,input=el('input',{readonly:'',value:url,'aria-label':'家长邀请链接'});
        output.replaceChildren(el('div',{class:'invite-result',role:'status'},el('h3',{},'家长邀请已生成'),p(`指定账号：${invitation.username}；有效期至 ${dateText(invitation.expiresAt)}`),input,
          button('复制家长邀请',async()=>{try{await navigator.clipboard.writeText(url);notice('链接已复制，请私下交给指定家长。');}catch{input.select();notice('请复制已选中的链接。');}},'secondary'),p('完整链接仅显示这一次；遗失时请撤销后重新邀请。','form-note')));
      }),output));
    });
  }
  async function join(token) {
    const generation=++joinGeneration,layout=ui.authLayout;
    if(!token)return layout('请重新打开家长邀请','请使用机构提供的完整邀请链接。',el('a',{href:'/login'},'已有账号，去登录'));
    layout('正在核对家长邀请','请稍等。');
    let target,context;
    try{target=await api('/api/guardian-invitations/target',{method:'POST',body:{token},anonymous:true});}
    catch(error){if(generation===joinGeneration)layout('家长邀请暂不可用',error.message,el('a',{href:'/login'},'返回登录'));return;}
    try{context=await api('/api/workspace/context',{anonymous:true});}catch{context=null;}
    if(generation!==joinGeneration)return;ui.setContext(context);
    const note=el('div',{class:'step-note'},p(`指定账号：${target.username}`),p(`有效期至 ${dateText(target.expiresAt)}`));
    if(context&&context.username!==target.username)return layout('请切换到受邀账号',`当前账号是 ${context.username}。请使用指定账号确认。`,note,
      button('退出当前账号',async()=>{await api('/api/account/logout',{method:'POST',body:{}});if(generation===joinGeneration)await join(token);},'secondary'));
    if(context) {
      let invitation;
      try{invitation=await api('/api/guardian-invitations/preview',{method:'POST',body:{token}});}catch(error){if(generation===joinGeneration)layout('家长邀请暂不可用',error.message,el('a',{href:'/workspaces'},'返回工作台'));return;}
      if(generation!==joinGeneration)return;
      return layout('确认关联孩子','请核对机构、孩子和访问范围。',section(invitation.studentName,p(invitation.organization),p(invitation.scopes.map(s=>scopeNames[s]).join('、'))),
        p('关联后可以查看获授权的内容。录音授权需要另行阅读告知并确认。'),
        form('确认关联',[check('confirmed','以上是我要关联的孩子，且我有权使用这些功能。',true)],async data=>{
          if(generation!==joinGeneration)return;
          await api('/api/guardian-invitations/accept',{method:'POST',body:{token,confirmed:data.confirmed==='yes'}});
          if(generation!==joinGeneration)return;
          layout('已关联孩子','现在可以进入孩子的学习。',el('a',{href:'/learn?view=children',class:'button-link'},'查看孩子的学习'));
        }));
    }
    const fields=[field('密码','password',{type:'password',autocomplete:target.existingAccount?'current-password':'new-password',minlength:target.existingAccount?'1':'12',maxlength:'128',hint:target.existingAccount?'使用这个账号原有的密码。':'设置 12—128 位密码。'})];
    if(!target.existingAccount)fields.push(field('再次输入密码','confirmation',{type:'password',autocomplete:'new-password',minlength:'12',maxlength:'128'}));
    layout(target.existingAccount?'登录后关联孩子':'设置家长账号','登录成功后，再核对孩子和访问范围。',note,form(target.existingAccount?'登录并继续':'创建账号并继续',fields,async data=>{
      if(generation!==joinGeneration)return;
      if(!target.existingAccount){
        if(data.password!==data.confirmation)throw new Error('两次输入的密码不一致。');
        await api('/api/guardian-invitations/register',{method:'POST',body:{token,password:data.password},anonymous:true});
        if(generation!==joinGeneration)return;target.existingAccount=true;
      }
      await api('/api/account/login',{method:'POST',body:{username:target.username,password:data.password},anonymous:true});
      if(generation===joinGeneration)await join(token);
    }));
  }
  async function learner(main) {
    main.classList.add('family-main');
    clear();const links=await api('/api/family/links'),query=new URLSearchParams(workspacePage().query),link=links.find(x=>x.id===query.get('child')&&x.tenantId===query.get('institution'));
    document.title='孩子的学习 · 开口小伙伴';
    main.append(heading('家庭学习',link?`${link.studentName}的学习`:'孩子的学习',link?link.organization:'看看老师布置了什么，孩子练得怎么样。'));
    if(ui.getContext().memberships.some(x=>x.membership.roles.includes('student')))main.append(el('a',{href:'/workspaces'},'切换到我的学习'));
    if(!link) {
      if(query.has('child'))main.append(p('这项关联已失效或暂不可访问，请重新选择。','step-note'));
      const cards=el('div',{class:'workspace-grid'},...links.map(item=>el('article',{class:'workspace-card family-child-card'},p(item.organization,'eyebrow'),el('div',{class:'family-child-name'},el('span',{class:'learning-role-initial','aria-hidden':'true'},item.studentName.slice(0,1)),el('h2',{},item.studentName)),p(item.scopes.map(s=>scopeNames[s]).join('、')),!item.available?p('当前只能管理已有授权或解除关联。'):null,
        el('a',{class:'button-link secondary',href:`/learn?view=children&institution=${item.tenantId}&child=${item.id}`},item.available?'查看练习情况 →':'管理关联 →'))));
      main.append(links.length?cards:empty('还没有关联孩子','请向机构申请家长邀请。学生可以继续使用自己的账号学习。'));return;
    }
    const base=`/api/family/${link.tenantId}/links/${link.id}`;
    main.append(el('a',{href:'/learn?view=children'},'← 返回孩子列表'));
    let recordingPanel;
    if(link.available) {
      const recordingsBase=`/api/recordings/${link.tenantId}/family/${link.id}`;
      const list=el('div'),card=disclosure('作业录音',list);
      let loading=false;
      card.addEventListener('toggle',async()=>{
        if(!card.open||loading)return;
        loading=true;list.replaceChildren(p('正在读取录音…','form-note'));
        try {
          const recordings=await api(recordingsBase);
          list.replaceChildren(...(recordings.length?recordings.map(recording=>
            studentRecordingPlayer(ui,recording,`${recordingsBase}/${recording.id}`,recording.title)):
            [p('暂无保留期内的作业录音。','form-note')]));
        } catch { list.replaceChildren(p('录音暂时无法读取，请重新展开后重试。','form-note')); }
        finally { loading=false; }
      });
      recordingPanel=card;
    }
    if(link.available&&link.scopes.includes('learning_summary')) {
      const summary=await api(`${base}/summary`),list=section('任务与练习情况',p(`这里显示最近 ${summary.retentionDays} 天内保存的练习情况。`,'form-note'));
      const taskById=new Map(summary.tasks.map(task=>[task.id,task])),details=new Map();
      const tasks=disclosure('查看全部任务与最近一次记录',list);
      tasks.open=!summary.periods?.length;
      const showTask=id=>{
        tasks.open=true;
        const target=details.get(id)??tasks;
        target.open=true;
        target.querySelector('summary').focus({preventScroll:true});
        target.scrollIntoView({block:'start'});
      };
      for(const task of summary.tasks){
        const state=task.completed?'任务已完成':!task.available?'暂不可练习':task.latest?'任务尚未完成':'尚未开始';
        const card=disclosure(el('span',{class:'family-task-label'},el('strong',{},task.title),el('span',{class:'badge'},state)),
        p(`${task.className}${task.dueAt?' · 截止 '+dateText(task.dueAt):''}`),!task.available?p('这项任务暂时不能练习，之前的记录仍可查看。'):null,
        task.learningGoal?p(`练习目标：${task.learningGoal}`):null,
        task.progress?p(`已完成 ${task.progress.completedActivities} / ${task.progress.totalActivities} 个完整情境`):null,
        ...(task.progress?.activities??[]).map(a=>p(`${a.title}：${a.completed?'已完成':'未完成'}${a.latest?.mode==='text'?' · 文字练习':a.latest?.mode==='mixed'?' · 语音和文字练习':''}`)),
        task.availability?.reason?p(task.availability.reason,'step-note'):null,
        task.notice?p(task.notice.message,'form-note'):null,
        task.latest?p(`最近一次${practiceKinds[task.latest.kind]??'练习'} · ${{completed:'已完成',active:'进行中',starting:'准备中',stopped:'已结束',failed:'未开始'}[task.latest.status]??'已结束'} · ${dateText(task.latest.at)}`):p('暂时没有可查看的练习记录。'),
        task.latest?p(`开口 ${task.latest.spoken} 次 · 打字 ${task.latest.written} 次 · 使用提示 ${task.latest.help} 次 · 跳过 ${task.latest.skipped} 次`):null,
        task.latest?p(task.latest.spoken>0?'可以请孩子用英语说说这次练过的一句话。':task.latest.written>0?'这次孩子用打字练习，还没有开口。可以和老师一起选一句，再试着说出来。':'可以和孩子一起看看老师安排的任务。','family-next-step'):null);
        card.classList.add('family-task');details.set(task.id,card);list.append(card);
      }
      if(summary.periods?.length){
        const period=field('查看时间','familyPeriod',{choices:summary.periods.map(x=>[String(x.days),`最近 ${x.days} 天`])}),report=el('div',{class:'family-period-report','aria-live':'polite'});
        period.hidden=true;
        const periodButtons=summary.periods.map(x=>{const node=button(`最近 ${x.days} 天`,()=>{period.querySelector('select').value=String(x.days);draw();},'secondary');node.dataset.days=String(x.days);return node;});
        const periodControl=el('div',{class:'family-period-controls',role:'group','aria-label':'查看时间'},...periodButtons);
        const draw=()=>{
          const selected=summary.periods.find(x=>String(x.days)===period.querySelector('select').value)??summary.periods[0];
          for(const node of periodButtons)node.setAttribute('aria-pressed',String(node.dataset.days===String(selected.days)));
          const shortDate=value=>Number.isFinite(Date.parse(value))?new Date(value).toLocaleDateString('zh-CN',{month:'long',day:'numeric'}):dateText(value);
          report.replaceChildren(p(`${shortDate(selected.from)} — ${shortDate(selected.to)} · 按期间开始的练习整理`,'form-note family-period-caption'));
          if(!selected.sessions||!selected.tasks.length){
            const next=summary.tasks.find(task=>task.available&&!task.completed);
            report.append(empty('这段时间还没有练习记录',next?'可以一起看看老师布置的情境，选一个方便的时间开始。':'切换时间范围，或稍后再来查看。'));
            if(next)report.append(button(`查看待练任务 · ${next.title}`,()=>showTask(next.id),'secondary'));
            return;
          }
          const milestones=selected.tasks.map(item=>({item,completed:completedInPeriod(selected,taskById.get(item.taskId))}));
          const completed=milestones.reduce((n,m)=>n+m.completed.length,0);
          const independent=selected.tasks.reduce((n,item)=>n+(item.goalResults?.independent??0),0);
          if(completed||independent)report.append(el('div',{class:'family-milestones'},
            completed?p(`本期完成 ${completed} 个完整情境`):null,independent?p(`整课中独立开口完成 ${independent} 个目标`):null));
          const totals=selected.tasks.reduce((sum,item)=>({spoken:sum.spoken+item.spoken,written:sum.written+item.written,help:sum.help+item.help}),{spoken:0,written:0,help:0});
          report.append(el('section',{class:'family-period-totals','aria-label':'期间练习次数'},p(`这段时间共练习 ${selected.sessions} 次`,'form-note'),el('dl',{class:'family-activity-counts'},...[[totals.spoken,'语音表达'],[totals.written,'文字表达'],[totals.help,'使用提示']].map(([value,label])=>el('div',{},el('dt',{},label),el('dd',{},String(value),el('span',{},'次')))))));
          const focus=selected.tasks.find(x=>x.pendingGoals.length)||selected.tasks.find(x=>x.spoken===0&&x.written>0)||selected.tasks.find(x=>x.improvedGoals?.length)||selected.tasks.find(x=>x.help>0)||selected.tasks.find(x=>x.spoken>0)||selected.tasks[0];
          const advice=focus.pendingGoals.length?`请孩子围绕「${focus.pendingGoals[0]}」试着说一句，先听孩子说完，再一起想想还可以怎么说。`:
            focus.spoken===0&&focus.written>0?'请孩子选一句写过的话，试着说出来。':
            focus.improvedGoals?.length?`孩子在复练时已经能独立说出「${focus.improvedGoals[0]}」。可以换个场景，请孩子再试一次。`:
            focus.help>0?'选一句用过提示的话，试着独立说一遍。':
            focus.spoken>0?'请孩子用英语再说一句练过的话，听听孩子想表达什么。':'先一起看看老师安排的任务，选一句想练的话。';
          report.append(el('aside',{class:'family-next-step'},p('在家可以这样陪练','eyebrow'),el('h3',{},focus.title),p(advice)));
          for(const {item,completed} of milestones)report.append(el('article',{class:'family-learning-topic'},el('h3',{},item.title),
            completed.length?p(`本期完成 · ${completed.map(a=>a.title).join('、')}`,'family-achievement'):null,
            item.improvedGoals?.length?p(`整课时在引导下完成，复练时独立说出 · ${item.improvedGoals.join('、')}`,'family-achievement'):null,
            item.completedGoals.length?p(`${item.spoken===0&&item.written>0?'文字练习中达成':'练习记录中达成'}：${item.completedGoals.slice(0,3).join('、')}`):null,
            item.completedGoals.length>3?disclosure(`查看全部 ${item.completedGoals.length} 个已达成目标`,el('ul',{},...item.completedGoals.map(goal=>el('li',{},goal)))):null,
            item.pendingGoals.length?p(`还可以练：${item.pendingGoals.slice(0,3).join('、')}`):null,
            disclosure('查看这项任务的练习次数',p(`语音表达 ${item.spoken} 次 · 文字表达 ${item.written} 次 · 使用提示 ${item.help} 次`),
              item.goalResults&&Object.entries(item.goalResults).some(([k,n])=>k!=='legacy'&&n>0)?p(goalResultSummary(item.goalResults)):null),
            details.has(item.taskId)?button('查看任务进度',()=>showTask(item.taskId),'secondary small'):null));
          report.append(p('情境按保留记录中的首次完成时间统计。目标取各情境本期最近一次整课记录。复练进步单独展示，不改写整课结果。','form-note'));
        };
        period.querySelector('select').addEventListener('change',draw);draw();const overview=section('这段时间练了什么',period,periodControl,report);overview.classList.add('family-period-section');main.append(overview);
      }
      if(!summary.tasks.length)list.append(empty('老师还没有布置任务','老师布置后，可在这里查看完成情况。'));
      tasks.classList.add('family-task-list');
      main.append(tasks);
      if(recordingPanel)main.append(recordingPanel);
      main.append(section('让孩子开始练习',p('先退出你的账号，再让孩子用自己的学生账号登录。进入后请确认姓名和机构。'),button('退出，让孩子登录',async()=>{
        if(!await confirmAction(`把设备交给 ${link.studentName}？`,'将退出当前账号；孩子须使用自己的账号登录。返回家长视图也需要重新登录。','退出并交接'))return;
        await api(`${base}/handoff`,{method:'POST',body:{confirmed:true}});replaceWorkspace('/login?reason=handoff');
      },'secondary')));
    }else if(!link.available)main.append(p('机构或学生身份暂不可用，学习内容已隐藏。仍可停止已有录音授权或解除关联。','step-note'));
    else if(recordingPanel)main.append(recordingPanel);
    if(link.scopes.includes('recording_authorization')) {
      const {notice:policy,authorization}=await api(`${base}/authorization`),panel=section('录音授权',p(consentNames[authorization.status]??'请核对授权状态'),authorization.expiresAt?p(`有效期至 ${dateText(authorization.expiresAt)}`):null);
      panel.append(p(`用途：${policy.purpose}`),p(policy.processing),p(policy.storage),p(policy.withdrawal));
      panel.append(el('a',{href:'/account?view=help#help-recordings'},'查看帮助手册中的录音说明'));
      if(authorization.allowed)panel.append(button('停止录音授权',async()=>{
        if(!await confirmAction(`停止 ${link.studentName} 的录音授权？`,'停止后，孩子将不能继续录音练习。之前的学习记录会保留。','停止授权',true))return;
        await api(`${base}/authorization`,{method:'DELETE'});await render();notice('录音授权已停止。');
      },'danger'));
      if(link.available)panel.append(disclosure(authorization.allowed?'更新授权期限':'确认录音授权',form('确认授权',[
        field('授权有效期至','expiresAt',{type:'date',min:new Date().toISOString().slice(0,10),max:new Date(Date.now()+365*86400000).toISOString().slice(0,10)}),
        check('confirmed',`我已阅读上述用途、处理与保存方式，确认有权为该学生授权（告知版本 ${policy.version}）。`,true)
      ],async data=>{await api(`${base}/authorization`,{method:'POST',body:{confirmed:data.confirmed==='yes',noticeVersion:policy.version,retentionDays:policy.retentionDays,expiresAt:new Date(`${data.expiresAt}T23:59:59`).toISOString()}});await render();notice('录音授权已更新。');})));
      main.append(panel);
    }
    main.append(disclosure('关联设置',p(`解除关联后将不能查看孩子。已有录音授权不会随关联解除而撤回；如需停止录音，${link.scopes.includes('recording_authorization')?'请先在上方停止授权，或联系机构。':'请联系机构。'}`),button('解除与这位孩子的关联',async()=>{
      if(!await confirmAction('解除家长关联？','解除后将无法通过此关联访问孩子。已有录音授权单独管理，之后重新关联需要机构重新邀请。','解除关联',true))return;
      await api(base,{method:'DELETE'});replaceWorkspace('/learn?view=children');
    },'danger')));
    let checking=false;
    timer=setInterval(async()=>{
      if(checking||document.hidden)return;checking=true;
      try{const latest=(await api('/api/family/links')).find(x=>x.id===link.id&&x.tenantId===link.tenantId);if(!latest||latest.available!==link.available||latest.scopes.join()!==link.scopes.join()){clear();await render();}}
      catch{clear();main.replaceChildren(empty('访问状态已变化','请重新打开页面核对当前账号与关联。'),el('a',{href:'/workspaces'},'返回工作台'));}
      finally{checking=false;}
    },10000);
  }
  return {manage,join,learner,clear};
}
