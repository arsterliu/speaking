import { createAudioCapture } from './audio-capture.js';
import { createDesignHelpers } from './workspace-design.js';
import { teachingBlock } from './workspace-guidance.js';
import { messageLabel } from './dialogue-label.js';

export function createLearningViews(ui) {
  const {el,p,button,field,form,empty,section,heading,api,current,render,notice,dateText}=ui;
  const {disclosure,icon,searchableList,confirmAction}=createDesignHelpers({el,p});
  const query=new URLSearchParams(location.search);
  const states={active:'练习中',starting:'准备中',completed:'已完成',ended:'本次已结束',stopped:'已结束',failed:'未开始',withdrawn:'已收回'};
  let dispose=()=>{},generation=0;
  const clear=()=>{generation++;dispose();dispose=()=>{};};
  function assignmentRequest(){let fingerprint,id;return body=>{const next=JSON.stringify(body);if(next!==fingerprint){fingerprint=next;id=crypto.randomUUID();}return{...body,requestId:id};};}
  const outcome=o=>o?p(`开口 ${o.spoken??0} 次 · 打字 ${o.written??0} 次 · 使用提示 ${o.help??0} 次 · 跳过 ${o.skipped??0} 步`):p('还没有开始练习。');
  function transcript(result) {
    return el('details',{class:'conversation'},el('summary',{},'查看对话记录'),...(result?.conversation??[]).map(m=>el('div',{class:`message ${m.role}`},p(m.dialogue?messageLabel(m):m.role==='user'?'学生':m.role==='assistant'?'小伙伴':'练习提示','eyebrow'),p(m.text,'message-text'))));
  }
  function feedbackCard(feedback,{canReplay=false,rehearse=null}={}) {
    const card=el('article',{class:'feedback-card'},p('发音反馈','eyebrow'),p(feedback.referenceText,'feedback-reference'));
    if(feedback.status==='succeeded') {
      card.append(p(`发音参考 ${feedback.accuracy.toFixed(1)} / 100 · 流畅参考 ${feedback.fluency.toFixed(1)} / 100`));
      const review=feedback.words.filter(w=>w.review);
      card.append(p(review.length?`这些词可以和老师一起再练练：${review.map(w=>w.word).join('、')}`:'可以再说一遍，也可以请老师听听。','feedback-suggestion'),
        el('details',{},el('summary',{},'查看词语反馈'),el('ul',{class:'word-feedback'},...feedback.words.map(w=>el('li',{},`${w.word} · ${w.accuracy===null?'暂未评分':w.accuracy.toFixed(1)}`,w.review?canReplay?' · 建议回听':' · 建议再练':'')))));
    }
    if(rehearse)card.append(button('再练这一句',rehearse));
    card.append(p(feedback.message,'form-note'));return card;
  }
  function reportCard(report,rows) {
    const card=el('section',{class:'class-report'},el('h3',{},'班级任务报告'));
    const feedback=rows.flatMap(row=>row.feedback??[]),pending=feedback.filter(f=>f.status==='pending').length;
    card.append(el('div',{class:'stats'},...[[report.assigned,'已布置'],[report.completed,'已完成'],[report.spoken,'已开口']].map(([n,label])=>el('div',{class:'stat'},el('strong',{},String(n)),el('span',{},label)))),
      p(`已开始 ${report.started} 位 · 已生成反馈 ${report.assessed} 段 · 整理中 ${pending} 段 · 暂无可用反馈 ${feedback.filter(f=>!['pending','succeeded'].includes(f.status)).length} 段`));
    if(report.coverage)card.append(p(`共 ${report.coverage.spoken} 次语音表达，其中 ${report.coverage.obtained} 次已获得发音参考；${report.coverage.notSent} 次未送评。未正常推进的表达不会送评，缺少分数不影响已完成成果。`,'form-note'));
    const follow=report.students.filter(s=>!s.completed||!s.spoken||s.help||s.skipped||s.review);
    if(follow.length)card.append(el('h4',{},'下次练习建议'),...follow.map(s=>p(`${s.name}：${[!s.started?'还未开始':!s.completed?'继续完成任务':null,!s.spoken&&s.started?'试着开口说':null,s.help?'再练练用过提示的句子':null,s.skipped?'补练跳过的步骤':null,s.review?'一起再练练重点词语':null].filter(Boolean).join('；')}`)));
    for(const [index,group] of report.groups.entries())if(group.words.length)card.append(p(`建议再练的词${report.groups.length>1?`（反馈版本 ${index+1}）`:''}：${group.words.map(w=>`${w.word}（${w.students} 位）`).join('、')}`));
    card.append(disclosure('统计与反馈说明',p('根据任务名单和当前保留的练习记录统计。同一学生多次练习只计一人，打字不计入开口次数。'),p('词语分数帮助选择练习重点，不能判断具体哪个音读错了。不同反馈版本分别展示。历史录音不保留，可以请学生再读一次。','form-note')));return card;
  }
  function followUpEditor(task,report,group,courses,base) {
    const request=assignmentRequest();
    const course=courses.find(c=>c.id===(task.publicationId??task.versionId)),eligible=new Set(group.students.filter(s=>s.eligible).map(s=>s.id));
    const candidates=report.students.filter(s=>eligible.has(s.id));
    const blocked=teachingBlock({access:current(),group,hasCourse:Boolean(course),hasStudents:candidates.length>0});
    if(blocked)return el('div',{},p(blocked.text),blocked.href?el('a',{href:blocked.href},blocked.label):null);
    const words=[...new Set(report.groups.flatMap(g=>g.words.map(w=>w.word)))].slice(0,3);
    const picker=el('fieldset',{class:'student-picker'},el('legend',{},'选择学生'),...candidates.map(s=>el('label',{class:'check-field'},el('input',{type:'checkbox',name:'student',value:s.id,checked:!s.completed||!s.spoken||s.help||s.skipped||s.review?'':undefined}),s.name)));
    const activities=course.activities?el('fieldset',{class:'student-picker'},el('legend',{},'再次练习的活动'),...course.activities.filter(a=>task.activities.some(t=>t.id===a.id)).map(a=>el('label',{class:'check-field'},el('input',{type:'checkbox',name:'activity',value:a.id,checked:''}),a.title))):null;
    return disclosure('安排再次练习',p(`再次练习「${course.title}」。可以调整学生${activities?'和活动':''}，原任务记录保留；必要前置须一起选入。`),words.length?p(`建议重点练习：${words.join('、')}。请结合学生实际发音判断。`):p('可以先带还没开口的学生说一说，再练练用过提示或跳过的句子。'),
      form('确认布置',[
        field('练习名称','title',{maxlength:'120',value:`${task.title} · 再练一次${words.length?'（'+words.join('、')+'）':''}`.slice(0,120)}),picker,...(activities?[activities]:[]),
        field('截止时间（可选）','dueAt',{type:'datetime-local',required:undefined})
      ],async(data,node)=>{
        const studentIds=[...node.querySelectorAll('input[name=student]:checked')].map(n=>n.value);
        if(!studentIds.length)throw new Error('请至少选择一位学生。');
        await api(`${base}/assignments`,{method:'POST',body:request({classId:group.id,...(course.publicationId?{publicationId:course.id,activityIds:[...node.querySelectorAll('input[name=activity]:checked')].map(n=>n.value),suitableConfirmed:true}:{versionId:task.versionId}),sourceTaskId:task.id,title:data.title,dueAt:data.dueAt?new Date(data.dueAt).toISOString():null,studentIds})});
        await render();notice('练习已布置，所选学生可以在“我的练习”中看到。');
      }));
  }
  async function platform(main) {
    const [versions,tenants]=await Promise.all([api('/api/platform/courses/versions'),api('/api/platform/tenants')]);
    document.title='课程审核与发布 · 开口小伙伴';
    const view=['versions','availability'].includes(query.get('courseView'))?query.get('courseView'):'versions';
    main.append(heading('平台课程','既有课程与机构开放','查看既有发布版本及机构开放范围。新课程通过课程制作和内容审核发布。'),
      el('nav',{class:'segmented-nav','aria-label':'既有课程导航'},...[['versions','历史发布版本'],['availability','机构开放范围']].map(([value,label])=>el('a',{href:`/admin?view=legacy&courseView=${value}`,'aria-current':view===value?'page':undefined},label))));
    if(view==='versions') {
      const published=section('已发布版本',p('历史练习始终保留原版本依据。发布新内容后，需要向机构开放新版本。'));
      for(const version of versions) published.append(el('article',{class:'member'},el('h3',{},version.title),p(`发布于 ${dateText(version.publishedAt)} · ${version.steps} 步`),p(version.description),disclosure('查看审核说明',p(version.reviewNote)),el('a',{href:'/admin?view=legacy&courseView=availability'},'管理机构开放')));
      if(!versions.length)published.append(empty('没有既有发布版本','新课程请通过课程制作、内容审核和发布课程管理。'),el('a',{href:'/admin?view=published'},'查看课程正式版'));
      main.append(published);return;
    }
    if(view==='availability') {
      if(!tenants.length){main.append(empty('先开通一家机构','负责人接受邀请后，即可在这里开放课程。'),el('a',{href:'/admin'},'前往机构管理'));return;}
      const tenant=tenants.find(t=>t.id===query.get('tenant'))??tenants[0];
      const selector=field('选择机构','tenant',{choices:tenants.map(t=>[t.id,t.name])});selector.querySelector('select').value=tenant.id;
      selector.querySelector('select').addEventListener('change',event=>location.assign(`/admin?view=legacy&courseView=availability&tenant=${event.target.value}`));
      main.append(selector);
      const grants=await api(`/api/platform/tenants/${tenant.id}/courses`),card=section(`${tenant.name} · 课程开放`,p('开放后，机构和任教教师可以布置该版本。收回会停止新的练习，历史记录保留。'));
      const allowed=versions.filter(v=>!v.ownerTenantId||v.ownerTenantId===tenant.id);
      for(const version of allowed) {
        const active=grants.some(g=>g.versionId===version.id&&g.status==='active');
        card.append(el('div',{class:'roster-row course-access-row'},el('div',{},el('h3',{},version.title),p(dateText(version.publishedAt))),el('span',{class:'badge'},active?'已开放':'未开放'),button(active?'收回此版本':'开放此版本',async()=>{
          if(active&&!await confirmAction(`从 ${tenant.name} 收回课程？`,`「${version.title}」将不能用于新的练习，历史记录保留。`,'确认收回'))return;
          await api(`/api/platform/tenants/${tenant.id}/courses`,{method:'PUT',body:{versionId:version.id,status:active?'withdrawn':'active'}});await render();notice(active?'已停止该版本的新练习，历史保留。':'已向机构开放。');
        },'secondary small')));
      }
      if(!allowed.length)card.append(empty('没有可开放的既有版本','新流程发布的公共课程会直接进入机构可用范围，不在此重复开放。'),el('a',{href:'/admin?view=published'},'查看课程正式版'));
      main.append(card);return;
    }
    main.append(section('课程制作与审核',p('课程由模型根据选定材料和教学要求制作。请在课程审核中按目标核对对话范本、三级帮助和预演记录。'),
      el('div',{class:'actions'},el('a',{class:'button-link',href:'/admin?view=review'},'打开课程审核'),el('a',{class:'button-link secondary',href:'/admin?view=authoring'},'制作新课程')),
      p('内置开发样例已退出新课程发布入口。已有发布版本和历史记录仍可查看。','form-note')));
  }
  async function assignments(main,group,area='teach') {
    const base=`/api/${area}/${current().tenant.id}`;
    const [courses,tasks]=await Promise.all([api(`${base}/courses`),api(`${base}/assignments?classId=${group.id}`)]);
    const blocked=teachingBlock({access:current(),group,hasCourse:courses.length>0,hasStudents:group.students.some(student=>student.eligible)});
    const editor=section('布置口语练习',p('选择全班时，任务会布置给当前班级的所有学生。新加入的学生需要另行布置。'));
    if(!blocked) {
      const request=assignmentRequest();
      const courseField=field('选择课程','versionId',{choices:courses.map((c,i)=>[c.id,`${c.title}${courses.filter(other=>other.title===c.title).length>1?`（版本 ${i+1}）`:''}`])});
      const preview=el('details'),select=courseField.querySelector('select');
      const activityPicker=el('div'),selectionSummary=el('div',{class:'step-note'});
      const chosen=()=>[...activityPicker.querySelectorAll('input[name=activity]:checked')].map(n=>n.value);
      const selection=()=>{const course=courses.find(c=>c.id===select.value),selected=(course.activities??[]).filter(a=>chosen().includes(a.id)),missing=[...new Set(selected.flatMap(a=>a.prerequisites).filter(id=>!chosen().includes(id)))];
        selectionSummary.replaceChildren(...[p(course.activities?`已选 ${selected.length} 个活动，预计 ${selected.reduce((n,a)=>n+a.minutes,0)} 分钟。`:`完整任务 · ${course.steps} 步练习`),
          missing.length?p(`需要同时选入：${missing.map(id=>course.activities.find(a=>a.id===id).title).join('、')}`):null,
          missing.length?button('同时选入前置活动',()=>{const required=new Set(chosen());let previous=-1;while(previous!==required.size){previous=required.size;for(const a of course.activities)if(required.has(a.id))a.prerequisites.forEach(id=>required.add(id));}for(const n of activityPicker.querySelectorAll('input'))n.checked=required.has(n.value);selection();},'secondary small'):null].filter(Boolean));};
      const showPreview=()=>{const course=courses.find(c=>c.id===select.value);preview.replaceChildren(...[el('summary',{},'预览课程目标'),p(course.description),course.learnerNotes?p(`适用提示：${course.learnerNotes}`):null,...(course.preview??[]).map(step=>el('div',{class:'course-step'},p(step.instruction),step.opening?p(step.opening):null)),course.publicationId?el('a',{href:`${location.pathname}?view=published&publication=${course.id}`},'查看发布版本并反馈课程问题'):null].filter(Boolean));
        activityPicker.replaceChildren(...(course.activities?[disclosure('选择部分活动（默认整课）',el('fieldset',{class:'student-picker'},el('legend',{},'选择本次必做活动'),...course.activities.map(a=>el('label',{class:'check-field'},el('input',{type:'checkbox',name:'activity',value:a.id,checked:''}),`${a.title} · ${a.minutes} 分钟`))))]:[]));
        activityPicker.querySelectorAll('input').forEach(n=>n.addEventListener('change',selection));selection();};
      select.addEventListener('change',showPreview);showPreview();
      const picker=el('fieldset',{class:'student-picker',hidden:'',disabled:''},el('legend',{},'选择学生'),...group.students.filter(s=>s.eligible).map(s=>el('label',{class:'check-field'},el('input',{type:'checkbox',name:'student',value:s.id}),s.displayName)));
      const audience=field('布置范围','audience',{choices:[['class','当前全班'],['selected','指定学生']]});
      audience.querySelector('select').addEventListener('change',event=>{picker.hidden=event.target.value==='class';picker.disabled=picker.hidden;});
      editor.append(form('布置练习',[
        courseField,preview,activityPicker,selectionSummary,
        field('任务名称','title',{maxlength:'120',placeholder:'例如：本周的水果野餐'}),
        audience,picker,
        field('截止时间（可选）','dueAt',{type:'datetime-local',required:undefined}),
        p('请核对学生名单和录音授权；未授权的学生需先由机构登记。未标注等级的课程，请按课堂实际判断。','form-note'),
        el('label',{class:'check-field'},el('input',{type:'checkbox',name:'suitableConfirmed',required:'',value:'yes'}),'已核对以上活动、学生和截止时间，适合本班练习。')
      ],async(data,node)=>{
        const course=courses.find(c=>c.id===data.versionId);
        await api(`${base}/assignments`,{method:'POST',body:request({classId:group.id,...(course.publicationId?{publicationId:course.id,activityIds:chosen(),suitableConfirmed:data.suitableConfirmed==='yes'}:{versionId:course.id}),title:data.title,dueAt:data.dueAt?new Date(data.dueAt).toISOString():null,studentIds:data.audience==='class'?null:[...node.querySelectorAll('input[name=student]:checked')].map(n=>n.value)})});await render();notice('练习已布置。');
      }));
    } else editor.append(...[p(blocked.text),blocked.href?el('a',{href:blocked.href},blocked.label):null].filter(Boolean));
    const create=disclosure('布置新练习',editor);create.classList.add('assignment-create');
    if(!tasks.length)create.open=true;
    main.append(create);
    const list=section('已布置的练习');
    for(const task of tasks) {
      const result=el('div');
      list.append(el('article',{class:'member'},el('h3',{},task.title),p(`${task.courseTitle} · ${task.recipients} 位学生 · ${task.status==='active'?'已布置':'已收回'}`),p(task.dueAt?`截止：${dateText(task.dueAt)}`:'没有截止时间'),
        task.publicationId?p(`本次活动：${task.activities.map(a=>a.title).join('、')}`):null,task.availability?.reason?p(task.availability.reason,'step-note'):null,
        task.contentUpdate?el('div',{class:'step-note'},p(task.contentUpdate.message),el('a',{href:`${location.pathname}?view=published&publication=${task.contentUpdate.publicationId}`},'查看关联修订版')):null,
        task.status==='active'&&current().serviceAvailable&&group.status==='active'?disclosure('调整截止时间',form('保存截止时间',[field('新的截止时间（可选）','dueAt',{type:'datetime-local',required:undefined})],async data=>{await api(`${base}/assignments/${task.id}`,{method:'PATCH',body:{dueAt:data.dueAt?new Date(data.dueAt).toISOString():null}});await render();notice('截止时间已更新，学生任务页会显示新的时间。');})):null,
        el('div',{class:'actions'},button('查看班级报告',async()=>{
          const [rows,report]=await Promise.all([api(`${base}/assignments/${task.id}/results`),api(`${base}/assignments/${task.id}/report`)]);
          const students=el('div',{class:'report-students'}),studentRows=report.students.map(student=>{
            const records=rows.filter(row=>row.studentId===student.id&&row.result);
            const node=disclosure(`${student.name} · ${student.completed?'已完成':student.started?'已开始':'未开始'} · ${student.spoken?'已开口':'未开口'}`,
              records.length?p(`目前可查看 ${records.length} 次练习记录`):p('还没有练习记录。'),
              ...(student.activities??[]).map(a=>p(`${a.title}：${a.completed?'已完成':'未完成'}${a.firstCompletedAt?' · 首次完成 '+dateText(a.firstCompletedAt):''}${a.latest?' · 最近一次 '+states[a.latest.status]+(a.latest.mode==='text'?'（文字）':a.latest.mode==='mixed'?'（语音和文字）':a.latest.mode==='audio'?'（语音）':''):''}`)),
              ...records.map(row=>el('div',{class:'result-row'},el('h4',{},`${row.activityTitle??''} · ${row.result.rehearsal?'单句练习 · ':''}${row.result.taskComplete===false&&row.status==='completed'?'本次结束，目标未全部完成':states[row.status]} · ${dateText(row.startedAt)}`),outcome(row.result.outcome),...(row.result.completionEvidence??[]).map(g=>disclosure(`${g.title} · ${g.completed?'已达成':'未达成'}`,...g.evidence.map(e=>p(`${e.inputMode==='audio'?'说':'打字'}：${e.text}`)),g.help?p(`用过 ${g.help} 次提示`):null)),...(row.feedback??[]).map(f=>feedbackCard(f)),transcript(row.result))));
            return {node,text:student.name,tags:[student.completed?'completed':'incomplete',student.spoken?'spoken':'unspoken']};
          });
          searchableList(students,{label:'查找学生',rows:studentRows,filters:[['all','全部学生'],['incomplete','未完成'],['unspoken','尚未开口'],['completed','已完成']]});
          result.replaceChildren(...[reportCard(report,rows),followUpEditor(task,report,group,courses,base),students,task.publicationId&&ui.issues?ui.issues.reportForm({publicationId:task.publicationId,activities:task.activities,recipient:task.courseVisibility==='platform_shared'?'platform':'institution'}):null].filter(Boolean));
        }),task.status==='active'?button('收回任务',async()=>{if(!await confirmAction('收回这项练习？','学生将不能继续这项任务，已保存的练习记录保留。'))return;await api(`${base}/assignments/${task.id}`,{method:'DELETE'});await render();notice('任务已收回。');},'secondary'):null),result));
    }
    if(!tasks.length)list.append(empty('还没有练习任务',blocked?'请先完成班级和课程准备，再布置新的练习。':'选择一份课程，布置给全班或几位学生。'));main.insertBefore(list,create);
  }
  async function learner(main,station=null) {
    clear();const base=station?'/api/station/learning':`/api/learning/${current().tenant.id}`;
    const request=(suffix,options={})=>api(`${base}/${suffix}`,{...options,...(station?{anonymous:true,csrfToken:station.csrf}:{} )});
    const data=await request('tasks'),sessionId=query.get('session');
    if(data.preview) main.append(p('流程预览 · 合成账号与模拟反馈，麦克风关闭','preview-note'));
    if(sessionId) return practice(main,request,sessionId,data.preview,station);
    main.append(el('div',{class:'section-header'},el('h2',{},'我的练习'),el('a',{href:`/device-check?returnTo=${station?'/station':'/learn'}`},'检查麦克风与声音')));
    const cards=el('div',{class:'workspace-grid'});
    for(const task of data.tasks) {
      const history=data.records.filter(r=>r.taskId===task.id),active=history.find(r=>r.status==='active'),completed=task.progress.completed;
      const available=data.enabled&&task.status==='active'&&task.courseStatus==='active'&&task.classStatus==='active'&&task.enrollmentStatus==='active'&&(!task.dueAt||Date.parse(task.dueAt)>Date.now());
      cards.append(el('article',{class:'workspace-card'},p(task.className,'eyebrow'),el('h2',{},task.title),el('span',{class:'badge'},completed?'任务已完成':active?'正在练习':'还没开始'),task.progress.activities.length===1&&task.progress.activities[0].title===task.courseTitle?null:p(task.courseTitle),task.dueAt?p(`请在 ${dateText(task.dueAt)} 前完成练习`):null,
        p(`完成 ${task.progress.completedActivities} / ${task.progress.totalActivities} 个活动`),task.availability.reason?p(task.availability.reason,'step-note'):null,
        task.notice?p(task.notice.message,'form-note'):null,
        ...task.progress.activities.map(activity=>el('div',{class:'activity-row'},el('h3',{},activity.title),p(activity.completed?'已完成':activity.activeSessionId?'正在练习':activity.blockedBy.length?`先完成：${activity.blockedBy.map(id=>task.progress.activities.find(a=>a.id===id).title).join('、')}`:available&&activity.ready&&task.availability.canStart?'可以开始':'暂不可开始'),
          available&&activity.ready&&(activity.activeSessionId?task.availability.canContinue:task.availability.canStart)?button(activity.activeSessionId?'继续这个活动':activity.completed?'再练这个活动':task.progress.nextActivityId===activity.id&&task.progress.completedActivities>0?'开始下一个活动':'开始活动',async()=>{const session=activity.activeSessionId?{id:activity.activeSessionId}:await request('sessions',{method:'POST',body:{taskId:task.id,activityId:activity.id,requestId:crypto.randomUUID()}});location.assign(`${location.pathname}?session=${session.id}`);},task.progress.nextActivityId===activity.id?'':'secondary'):null)),
        !available?p('暂时不能开始这项练习，可以查看之前的记录。'):null,
        history.length?disclosure(`练习记录 · ${history.length} 次`,...history.map(r=>el('a',{class:'history-link',href:`${location.pathname}?session=${r.id}`},`${r.rehearsal?'单句练习 · ':''}${states[r.status]} · ${dateText(r.startedAt)}`))):null));
    }
    main.append(cards.children.length?cards:empty('等待老师安排练习','老师布置好后，练习会出现在这里。','✦'));
    if(!data.enabled)main.append(p('练习服务正在准备，请听老师的安排。','step-note'));
    if(station) {
      const timer=setInterval(()=>api('/api/station/context',{anonymous:true}).catch(error=>{clear();main.replaceChildren(el('h1',{},'请把设备交还老师'),p(error.message),el('a',{href:'/login'},'返回登录'));}),10000);
      dispose=()=>clearInterval(timer);
    }
  }
  async function practice(main,request,id,preview,station,options={}) {
    const mark=generation;
    let view=await request(`sessions/${id}`);if(mark!==generation)return;
    let pollTimer,audio,objectUrl,locked=false,disposed=false,clip=null;
    const controller=new AbortController(),panel=el('section',{class:'practice-panel default-scene'});
    let textDraft='',focusKey=null,pendingFocus=false,captureError='',actionError='',renderedView=null;
    let pollInFlight=false,pollRetryAt=0,pollFailures=0,pollNotice='';
    const openDetails=new Set();
    main.classList.add('is-practicing');main.append(panel);
    const capture=createAudioCapture({validate:async()=>{if(disposed||locked)throw new Error('当前暂不可录音。');await check();},
      onState:()=>{if(!disposed)draw();},onError:message=>{if(!disposed){captureError=message;draw();}},
      onClip:async(blob,info)=>{
        const base64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('录音未能发送，请重新录制。'));reader.readAsDataURL(blob);});
        if(!disposed&&info.isCurrent())await act('submit',{audio:{mimeType:blob.type,base64}});
      }});
    function stopRecording(cancel=true) {if(cancel)capture.cancel();else capture.finish();}
    function stopPlayback(){audio?.pause();if(objectUrl)URL.revokeObjectURL(objectUrl);audio=null;objectUrl=null;}
    async function replayClip(){if(!clip||disposed)return;stopPlayback();const bytes=Uint8Array.from(atob(clip.audio.base64),c=>c.charCodeAt(0));objectUrl=URL.createObjectURL(new Blob([bytes],{type:clip.audio.mimeType}));audio=new Audio(objectUrl);await audio.play();}
    const hide=()=>{if(document.hidden){stopRecording();stopPlayback();}};
    if(options.simulation)document.addEventListener('visibilitychange',hide);
    dispose=()=>{document.removeEventListener('visibilitychange',hide);disposed=true;clip=null;clearInterval(pollTimer);stopRecording();stopPlayback();controller.abort();};
    async function check(){await request(`sessions/${id}/access`,{signal:controller.signal});}
    async function act(operation,body={}) {
      if(locked||disposed)return;const previous=view.latestRecording?.attemptId;
      if(['submit','skip','decide'].includes(operation))clip=null;
      actionError='';locked=true;stopPlayback();draw();
      try {view=await request(`sessions/${id}/${operation}`,{method:'POST',body:{revision:view.revision,requestId:crypto.randomUUID(),...body},signal:controller.signal});
        if(operation==='submit'&&body.text)textDraft='';
        if(body.audio&&view.latestRecording?.attemptId!==previous&&view.latestRecording){clip={audio:body.audio,attemptId:view.latestRecording.attemptId};}
      }
      catch(error){if(!disposed){actionError=error.message;try{const updated=await request(`sessions/${id}`,{signal:controller.signal});if(!disposed)view=updated;}catch{pollNotice='暂时无法读取最新进度，请稍等。';}}}
      finally{locked=false;if(!disposed)draw();}
    }
    async function record() {
      if(capture.state==='recording'){stopRecording(false);return;}
      if(capture.state!=='idle'||locked||disposed)return;
      captureError='';stopPlayback();await capture.start();
    }
    async function rehearse(feedback) {
      if(locked||disposed)return;
      locked=true;stopRecording();stopPlayback();
      try {
        const next=await request('sessions',{method:'POST',body:{taskId:view.taskId,activityId:view.activityId,requestId:crypto.randomUUID(),retry:{sessionId:id,attemptId:feedback.attemptId}},signal:controller.signal});
        location.assign(`${location.pathname}?session=${next.id}`);
      } finally {locked=false;}
    }
    function draw() {
      options.onView?.(view);
      const active=view.status==='active',recording=capture.state!=='idle';
      const previouslyFocused=panel.contains(document.activeElement)?document.activeElement:null;
      if(previouslyFocused?.dataset.focus)focusKey=previouslyFocused.dataset.focus;
      for(const detail of panel.querySelectorAll('details[data-key]')){if(detail.open)openDetails.add(detail.dataset.key);else openDetails.delete(detail.dataset.key);}
      const control=(label,action,style='secondary',key=label)=>{const node=button(label,action,style);node.dataset.focus=key;node.addEventListener('click',()=>{focusKey=key;pendingFocus=true;},{capture:true});return node;};
      const fold=(key,label,...contents)=>{const node=disclosure(label,...contents);node.dataset.key=key;node.open=openDetails.has(key);node.querySelector('summary').dataset.focus=key;return node;};
      const progress=view.progress??{current:1,total:1};
      const currentStepNumber=view.currentStep??progress.current;
      const rail=el('aside',{class:'practice-rail','aria-label':'任务进度'},p('口语练习','eyebrow'),el('h1',{},view.title??'这次练习'),p(view.activityTitle??view.courseTitle,'course-subtitle'));
      if(view.taskProgress?.totalActivities>1)rail.append(p(`已完成 ${view.taskProgress.completedActivities} / ${view.taskProgress.totalActivities} 个活动`,'form-note'));
      if(view.notice)rail.append(p(view.notice.message,'form-note'));
      const steps=el('ol',{class:'practice-steps'});
      for(let index=1;index<=progress.total;index++){
        const currentStep=active&&index===currentStepNumber;
        const label=view.stepLabels?.[index-1]??`第 ${index} 步`;
        steps.append(el('li',{'aria-current':currentStep?'step':undefined,class:currentStep?'current-step':''},el('span',{class:'step-number'},String(index)),el('div',{},el('strong',{},label),currentStep?p(view.instruction,'practice-instruction'):null)));
      }
      rail.append(p(active?`第 ${currentStepNumber} / ${progress.total} 步`:'本次练习已结束','mobile-progress'),steps);
      if(view.taskView?.contextZh)rail.append(fold('context','看看练习场景',p(view.taskView.contextZh)));
      if(view.taskView?.partnerRoleId){
        rail.append(p(`你是${view.taskView.learnerRoleZh}，现在和${view.taskView.partnerRoleZh}说话。`,'form-note'));
        if(view.taskView.roleTransitionZh)rail.append(p(view.taskView.roleTransitionZh,'form-note'));
      }
      let stage=el('div',{class:'practice-stage'});const partner=el('div',{class:'partner-message'},p(view.response.text,'partner-text'));
      if(view.rehearsal&&active)stage.append(el('section',{class:'practice-focus'},p('再练这一句','eyebrow'),p('上次练的句子'),p(view.rehearsal.referenceText,'feedback-reference'),p(view.rehearsal.words.length?`这次多留意 ${view.rehearsal.words.join('、')}，再和小伙伴说一遍。`:'再和小伙伴说一遍吧。'),p('这次会新增一条练习记录，上次的记录不变。','form-note')));
      const replayPartner=view.response.audioUrl?control(el('span',{class:'icon-label'},icon('play'),'再听一次'),async()=>{stopPlayback();const blob=await request(view.response.audioUrl,{binary:true,signal:controller.signal});if(disposed)return;objectUrl=URL.createObjectURL(blob);audio=new Audio(objectUrl);audio.playbackRate=1;await audio.play();},'secondary replay-partner','replay-partner'):null;
      const portrait=el('img',{class:'partner-portrait',src:'/assets/learning/default-partner.png',alt:'',width:'1254',height:'1254',decoding:'async','aria-hidden':'true'});
      const partnerCopy=el('div',{class:'partner-copy'},p(view.response.speaker==='system'?'练习提示':view.response.dialogue?messageLabel({role:'assistant',dialogue:view.response.dialogue}):view.taskView?.partnerRoleZh?`小伙伴 · ${view.taskView.partnerRoleZh}`:'小伙伴','partner-label'),partner);
      stage.append(el('div',{class:'partner-scene'},portrait,partnerCopy));
      if(!active&&replayPartner)partnerCopy.append(replayPartner);
      panel.dataset.state=active?'active':'ended';
      // Capture state changes only rebuild controls. Keep the scene in place so
      // opening or denying the microphone does not detach the image and rail.
      if(renderedView===view){
        stage=panel.querySelector('.practice-stage');
        for(const child of [...stage.children])if(!child.classList.contains('partner-scene')&&!child.classList.contains('practice-focus'))child.remove();
      }else{panel.replaceChildren(rail,stage);renderedView=view;}
      if(actionError)stage.append(el('div',{class:'recording-error practice-action-error',role:'alert'},p(actionError),p('本次操作没有自动重发，请先核对当前对话。','form-note')));
      if(pollNotice)stage.append(el('div',{class:'practice-connection',role:'status'},p(pollNotice),p('正在重新检查连接，当前对话不会被清空。','form-note')));
      if(active) {
        const controls=el('fieldset',{class:'practice-controls',...(locked||view.busy||capture.state==='stopping'?{disabled:''}:{})},el('legend',{class:'sr-only'},'练习操作'));
        const title=locked||view.busy||capture.state==='stopping'?'小伙伴正在准备回复…':capture.state==='requesting'?'打开麦克风，就可以说啦':capture.state==='recording'?'我在听，慢慢说':captureError?'录音还没开始':view.step==='choose'?'你们都喜欢哪种水果？':'轮到你啦';
        const cue=el('div',{class:'speaking-cue'},el('h2',{role:'status','aria-live':'polite'},title),p(capture.state==='recording'?'说完后点击发送，最多 30 秒。':capture.state==='requesting'?'请允许使用麦克风，也可以取消。':locked||view.busy?'正在处理，请稍等。':captureError?'请先检查下方提示，再试一次。':view.step==='choose'?'选出你和小伙伴共同喜欢的水果，也可以开口告诉我。':'点击下面的按钮，开始说话吧！'));
        const recordButton=control(el('span',{class:'icon-label'},icon('microphone'),capture.state==='requesting'?'等待麦克风许可…':capture.state==='recording'?'说完了，发送':'点击开始说话'),record,'record-primary','record');recordButton.disabled=preview||capture.state==='requesting';
        controls.append(cue,recordButton);
        if(captureError)controls.append(el('div',{class:'recording-error',role:'alert'},p(captureError),
          p(captureError.includes('未获允许')?'请在地址栏的网站设置中允许麦克风，再点击开始说话。':'检查设备连接与系统麦克风设置后，可以重新录制。','form-note'),
          el('a',{href:'/device-check',target:'_blank',rel:'noopener'},'检查麦克风与声音')));
        if(['requesting','recording'].includes(capture.state))controls.append(control('取消录音',()=>stopRecording(),'secondary','cancel-record'));
        if(!recording){
          if(view.step==='choose'&&!view.rehearsal)controls.append(el('div',{class:'actions choice-actions'},...['apples','bananas','none'].map(choice=>control({apples:'Apples',bananas:'Bananas',none:'No shared fruit'}[choice],()=>act('decide',{choice})))));
          const help=el('div',{class:'actions'},...[[ 'instruction','讲讲任务'],['keyword','给个关键词'],['starter','帮我开头'],['example','给个示范']].map(([kind,label])=>control(label,()=>act('help',{kind}), 'secondary small',`help-${kind}`)));
          const helpFold=fold('help',el('span',{class:'icon-label'},icon('lightbulb'),'需要提示'),help);helpFold.classList.add('help-fold');controls.append(el('div',{class:'practice-assistance'},replayPartner,helpFold));
          const textField=field('我想说','text',{maxlength:'2000',autocomplete:'off',value:textDraft});
          const input=textField.querySelector('input');input.dataset.focus='text';input.addEventListener('input',()=>{textDraft=input.value;});
          const textForm=form('发送文字',[textField],async data=>{await act('submit',{text:data.text});});textForm.querySelector('button').dataset.focus='send-text';textForm.addEventListener('submit',()=>{focusKey='text';pendingFocus=true;},{capture:true});
          controls.append(fold('other','打字、跳过或结束',p('也可以先打字练习。打字不计入开口次数。'),textForm,control('先跳过这一步',()=>act('skip'),'secondary small'),transcript(view),control('结束本次练习',async()=>{if(!await confirmAction('结束这次练习？','刚才的对话会保存在练习记录里。'))return;stopRecording();stopPlayback();const labels=view.stepLabels;view=await request(`sessions/${id}/stop`,{method:'POST',body:{}});view.stepLabels=labels;draw();},'quiet-button')));
        }
        stage.append(controls);
      } else {
        const recommended=(view.feedback??[]).find(f=>f.canRehearse&&f.words?.some(w=>w.review))??(view.feedback??[]).find(f=>f.canRehearse);
        const result=el('div',{class:'practice-outcome'},el('h2',{},'这次练习回顾'),
          p(view.status==='completed'&&view.taskComplete!==false?view.rehearsal?'这一句练完了，上次的任务记录也还在。':`你完成了「${view.activityTitle??view.courseTitle}」这个活动。`:'这次先练到这里，可以在下面查看已有的对话和反馈。'),
          p(view.outcome.spoken>0?`这次你开口说了 ${view.outcome.spoken} 次。`:view.outcome.written>0?'这次你用打字完成了表达，下次试着说出来吧。':'这次还没开口，下次可以和老师一起试试。'),
          recommended?el('section',{class:'practice-next'},el('h3',{},'这一句，再试试'),p(recommended.referenceText,'feedback-reference'),recommended.words.some(w=>w.review)?p(`可以重点练练：${recommended.words.filter(w=>w.review).map(w=>w.word).slice(0,3).join('、')}`):p('再和小伙伴说一遍吧。'),control('再练这一句',()=>rehearse(recommended),'','rehearse-primary')):p(options.simulation?'返回课程后，可以重新仿真或提出修改意见。':'回到“我的练习”，还可以再练一次。'),
          fold('outcome','查看练习次数',outcome(view.outcome)),options.onReturn?control('返回课程确认',options.onReturn,'secondary','finish'):el('a',{class:'button-link secondary-link',href:location.pathname,'data-focus':'finish'},'回到我的练习'));
        const next=view.taskProgress?.activities.find(a=>a.id===view.taskProgress.nextActivityId);
        if(!view.rehearsal&&next&&view.availability?.canStart)result.append(control(`继续：${next.title}`,async()=>{const session=next.activeSessionId?{id:next.activeSessionId}:await request('sessions',{method:'POST',body:{taskId:view.taskId,activityId:next.id,requestId:crypto.randomUUID()}});location.assign(`${location.pathname}?session=${session.id}`);},'','next-activity'));
        if(view.completionEvidence?.length)result.append(fold('goals','查看沟通成果',...view.completionEvidence.map(g=>el('div',{},p(`${g.title} · ${g.completed?'已达成':'还需再练'}`),...g.evidence.map(e=>p(`${e.inputMode==='audio'?'说':'打字'}：${e.text}`)),g.help?p(`用过 ${g.help} 次提示`):null))));
        if(view.feedbackCoverage?.spoken)result.append(p(`共 ${view.feedbackCoverage.spoken} 次语音表达，其中 ${view.feedbackCoverage.obtained} 次已获得发音参考；反馈还在准备或暂不可用，也可以继续练习。`,'form-note'));
        stage.append(result);
      }
      const feedbackList=el('div',{class:'practice-feedback'});
      for(const feedback of view.feedback??[]) {
        const canReplay=clip?.attemptId===feedback.attemptId&&!recording&&!locked;
        const card=feedbackCard(feedback,{canReplay,rehearse:!active&&feedback.canRehearse?()=>rehearse(feedback):null});if(canReplay)card.append(control('回听这段录音',replayClip));feedbackList.append(card);
      }
      if(feedbackList.children.length)stage.append(fold('feedback',`看看发音反馈 · ${feedbackList.children.length} 段`,feedbackList,!clip?p('之前的录音没有保存。想再听听自己的发音，可以重新录一句。','form-note'):null));
      if(clip&&!recording&&!locked&&!(view.feedback??[]).some(f=>f.attemptId===clip.attemptId))stage.append(control('回听刚才的录音',replayClip,'secondary'));
      if(!active){const history=transcript(view);history.dataset.key='conversation';history.open=openDetails.has('conversation');history.querySelector('summary').dataset.focus='conversation';stage.append(history);}
      if((previouslyFocused||pendingFocus)&&focusKey){const target=[...panel.querySelectorAll('[data-focus]')].find(n=>n.dataset.focus===(!active&&pendingFocus?'finish':focusKey));if(target&&!target.matches(':disabled')){target.focus({preventScroll:true});pendingFocus=false;}}
    }
    draw();
    pollTimer=setInterval(async()=>{if(disposed||locked||pollInFlight||Date.now()<pollRetryAt)return;pollInFlight=true;const pollRevision=view.revision,pollStatus=view.status;try{
      if(station)await api('/api/station/context',{anonymous:true,signal:controller.signal});
      const pending=view.feedback?.some(f=>f.status==='pending');
      if(view.status!=='active'&&!pending){if(!station)clearInterval(pollTimer);return;}
      if(view.status==='active')await check();
      if((view.busy||pending)&&!locked&&capture.state==='idle'){
        const revision=view.revision,updated=await request(`sessions/${id}`,{signal:controller.signal});
        if(!disposed&&!locked&&capture.state==='idle'&&view.revision===revision&&updated.revision>=revision){view=updated;draw();}
      }
      pollFailures=0;pollRetryAt=0;
      if(pollNotice&&!disposed){pollNotice='';draw();}
    }catch(error){
      // A check started while active may return after the final answer. Do not
      // replace a newer completed view with that stale access failure.
      if(disposed||locked||view.revision!==pollRevision||view.status!==pollStatus)return;
      if(error.status===429||error.status>=500||!error.status&&!error.code){
        pollFailures++;pollRetryAt=Date.now()+Math.min(60000,2000*2**Math.min(pollFailures,5));
        pollNotice=error.status===429?'状态检查暂时较频繁，稍后会自动恢复。':'连接暂时不稳定，请稍等。';draw();return;
      }
      clear();panel.classList.add('practice-unavailable');panel.replaceChildren(el('div',{class:'practice-recovery'},el('h2',{},'练习已暂停'),p(error.message),options.onReturn?button('返回课程确认',options.onReturn):el('a',{href:location.pathname},'返回我的练习')));
    }finally{pollInFlight=false;}},2000);
  }
  async function station() {
    clear();const main=el('main',{id:'main',class:'learning-main'}),header=el('header',{class:'learning-header'});document.querySelector('#app').replaceChildren(el('div',{class:'learning-shell'},header,main));
    try {
      const data=await api('/api/station/context',{anonymous:true});
      header.append(el('a',{class:'brand',href:'/station'},'开口小伙伴'),el('div',{class:'actions'},p(`当前学生 · ${data.student.displayName}`),button('交还老师',async()=>{clear();await api('/api/station/exit',{method:'POST',body:{},anonymous:true});location.assign('/login');},'secondary')));
      if(!query.has('session'))main.append(heading(data.organization,`你好，${data.student.displayName}`,data.className));
      await learner(main,data);
      const privacy=disclosure('共享设备与录音说明',p(`本次使用至 ${dateText(data.expiresAt)}。换人前，请先交还老师。`),p('录音用于本次练习的转写与发音反馈，离开页面将取消未发送的录音。需要停止授权时，请交还老师处理。'));privacy.classList.add('learning-privacy');main.append(privacy);
    } catch(error){main.append(el('h1',{},'请把设备交还老师'),p(error.message),el('a',{href:'/login'},'返回登录'));}
  }
  window.addEventListener('pagehide',clear);
  document.addEventListener('visibilitychange',()=>{if(!['/learn','/station'].includes(location.pathname))return;if(document.hidden)clear();else location.reload();});
  return {platform,assignments,learner,station,practice,clear};
}
