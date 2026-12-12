import {workspacePage,navigateWorkspace} from './workspace-routes.js';
import {goalResultLabel,goalResultCounts,goalResultSummary} from './practice-results.js';
import {practiceError} from './practice-errors.js';
import { createAudioCapture } from './audio-capture.js';
import { createDesignHelpers } from './workspace-design.js';
import {createArtImages} from './course-art-images.js';
import { teachingBlock } from './workspace-guidance.js';
import { messageLabel } from './dialogue-label.js';
import { createPreviewReport } from './workspace-preview-report.js';
import {studentRecordingPlayer} from './student-recording.js';
import {createPracticeConversation} from './practice-conversation.js';
import {createTranscriptPreview} from './transcript-preview.js';
import {teachingGoalLabel} from './course-structure.js';
import {learningHistory} from './workspace-learning-history.js';
import {reviewNextStep} from './learning-review.js';
import {createLessonReview} from './lesson-review-view.js';

// Present recorded evidence only; ending a session does not complete its goals.
export function simulationStatus(view,{previouslyVerified=false}={}) {
  const v=view.simulation??{},goals=view.completionEvidence??[],done=goals.filter(g=>g.completed).length;
  const pending=goals.filter(g=>!g.completed),ended=view.status!=='active',pendingFeedback=view.feedback?.some(f=>f.status==='pending');
  const complete=v.complete===true,interaction=v.interaction===true;
  const feedbackGaps=view.feedback?.some(f=>f.status!=='succeeded'),feedbackCount=view.feedback?.filter(f=>f.status==='succeeded').length??0;
  const checks=[
    {label:'对话目标',text:goals.length?`${done} / ${goals.length} 已达成`:interaction?'已完成':'待验证',done:interaction},
    {label:'语音识别',text:v.speechInput?'已验证':ended?'本次未验证':'待录音验证',done:!!v.speechInput},
    {label:'伙伴语音',text:v.speechOutput?'已生成':'待生成',done:!!v.speechOutput},
    {label:'发音反馈',text:v.pronunciation?`已验证${view.outcome?.spoken?` · ${feedbackCount}/${view.outcome.spoken} 段已返回`:''}`:!v.pronunciationRequired?'未配置':pendingFeedback?'处理中':'本次未验证',done:!!v.pronunciation,optional:!v.pronunciationRequired}
  ];
  const missing=[];
  if(!interaction)missing.push(pending.length?`继续完成：${pending.map(g=>g.title).join('、')}。`:'继续完成全部对话目标。');
  if(!v.speechInput)missing.push('至少录一句话并成功识别；纯文字练习保留对话成果，不计入语音验证。');
  if(!v.speechOutput)missing.push('生成伙伴语音后试听，确认声音正常。');
  if(v.pronunciationRequired&&!v.pronunciation)missing.push(pendingFeedback?'发音反馈正在处理中，结果返回后自动更新。':'用目标句录音，获得一次发音反馈。');
  return {passed:complete,checks,missing,
    title:complete?`本次验证已通过${feedbackGaps?' · 发音反馈有缺项':''}`:interaction?'对话练习已完成 · 语音验证待完成':ended?'本次预演已结束 · 验证未完成':'预演进行中',
    note:complete?'本次记录可用于当前修订的整课情境验证。通过表示对话和语音链路已验证，不代表每次发音评测均成功。':previouslyVerified?'当前修订的本课情境已通过验证，本次重练不会覆盖已有的通过记录。':ended?'结束练习会保存记录；达成全部目标并完成语音验证后，才能用于课程审核。':'完成全部对话目标，并至少录一句话验证语音服务。'};
}

export function practiceIdentity(view) {
  const history=view.conversation??[],last=history.findLast(m=>m.role==='user'&&m.dialogue?.speakerRoleZh),task=view.taskView;
  const learnerRoleZh=view.roleCast?.learner?.nameZh??task?.learnerRoleZh??last?.dialogue.speakerRoleZh;
  if(!learnerRoleZh)return null;
  const encountered=new Map();
  for(const m of history){
    const d=m.dialogue;if(!d)continue;
    const role=m.role==='user'?{id:d.addresseeRoleId,nameZh:d.addresseeRoleZh}:m.role==='assistant'&&d.speakerRoleId!=='platform'?{id:d.speakerRoleId,nameZh:d.speakerRoleZh}:null;
    if(role?.nameZh&&role.nameZh!==learnerRoleZh&&role.nameZh!=='练习提示')encountered.set(role.id??role.nameZh,role);
  }
  const partnerRoleZh=task?.partnerRoleZh??last?.dialogue.addresseeRoleZh,partnerRoleId=task?.partnerRoleId??last?.dialogue.addresseeRoleId;
  const known=new Map((view.roleCast?.partners??[]).map(r=>[r.id??r.nameZh,r]));
  for(const [key,r]of encountered)if(!known.has(key))known.set(key,r);
  if(partnerRoleZh)known.set(partnerRoleId??partnerRoleZh,{id:partnerRoleId??null,nameZh:partnerRoleZh});
  return {learnerRoleZh,partnerRoleZh,partnerRoleId,partners:[...known.values()],encounteredPartners:[...encountered.values()],roleTransitionZh:task?.roleTransitionZh};
}

export function practiceReview(view) {
  const goals=view.completionEvidence??[],done=goals.filter(g=>g.completed),pending=goals.filter(g=>!g.completed),o=view.outcome??{};
  const positives=done.slice(0,2).map(g=>({title:g.title,text:`${goalResultLabel(g)}「${g.title}」这个沟通目标。`,example:g.evidence?.at(-1)?.text??null,inputMode:g.evidence?.at(-1)?.inputMode}));
  if(o.spoken>0)positives.push({title:'主动开口',text:`本次进行了 ${o.spoken} 次语音表达。`});
  else if(o.written>0)positives.push({title:'完成文字表达',text:`本次提交了 ${o.written} 次文字表达，可以接着把句子说出来。`});
  const suggestions=[];
  if(pending.length)suggestions.push(`下一次先练「${pending[0].title}」${pending.length>1?`，再补齐其余 ${pending.length-1} 个目标`:''}，试着用一句话完成这个任务。`);
  if(!o.spoken)suggestions.push('选一句刚才练过的话，试着开口说一遍。');
  const words=[...new Set((view.feedback??[]).filter(f=>f.status==='succeeded').flatMap(f=>(f.words??[]).filter(w=>w.review).map(w=>w.word)))].slice(0,3);
  if(words.length)suggestions.push(`重点再练：${words.join('、')}。对照范本读一遍，再放回完整句子里说。`);
  if(o.help>0||goals.some(g=>g.help>0))suggestions.push('把用过提示的句子再独立说一遍，逐步减少对提示的依赖。');
  if(!suggestions.length)suggestions.push('不看示范再完整演一遍；也可以换一种符合目标的说法，练习自然接话。');
  return {goalResults:goalResultCounts(goals),completed:done.length,total:goals.length,positives,suggestions:suggestions.slice(0,3),empty:positives.length?null:'本次还没有可用于回顾的表达，暂不评价学习表现。'};
}

export function createLearningViews(ui) {
  const {el,p,button,field,form,empty,section,heading,api,current,render,notice,dateText}=ui;
  const {disclosure,icon,searchableList,confirmAction,actionPanel}=createDesignHelpers({el,p});
  const artImages=createArtImages(ui);
  const query=new URLSearchParams(workspacePage().query);
  const states={active:'练习中',starting:'准备中',completed:'已完成',ended:'本次已结束',stopped:'已结束',failed:'未开始',withdrawn:'已收回'};
  const playbackRates=[0.5,0.75,1];
  let dispose=()=>{},pausePlayback=()=>{},generation=0,playbackRate=0.75;
  let resumePending=false,resumeStarted=false;
  const clear=()=>{generation++;dispose();dispose=()=>{};pausePlayback=()=>{};};
  function assignmentRequest(){let fingerprint,id;return body=>{const next=JSON.stringify(body);if(next!==fingerprint){fingerprint=next;id=crypto.randomUUID();}return{...body,requestId:id};};}
  const outcome=o=>o?p(`开口 ${o.spoken??0} 次${o.written?' · 历史文字 '+o.written+' 次':''} · 求助 ${o.help??0} 次 · 跳过 ${o.skipped??0} 步`):p('还没有开始练习。');
  function transcript(result,load) {
    return el('details',{class:'conversation'},el('summary',{},'查看对话记录'),...(result?.conversation??[]).map(m=>el('div',{class:`message ${m.role}`},...(load&&result.art&&m.dialogue?.speakerRoleId&&m.dialogue.speakerRoleId!=='platform'?[artImages.picture(result.art.avatars?.[m.dialogue.speakerRoleId],load,{name:m.dialogue.speakerRoleZh??''})]:[]),p(m.dialogue?messageLabel(m,{student:['/learn','/station'].includes(workspacePage().area)}):m.role==='user'?'学生':m.role==='assistant'?'小伙伴':'练习提示','eyebrow'),p(m.text,'message-text'))));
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
    card.append(disclosure('统计与反馈说明',p('根据任务名单和当前保留的练习记录统计。同一学生多次练习只计一人，打字不计入开口次数。'),p('词语分数帮助选择练习重点，不能判断具体哪个音读错了。不同反馈版本分别展示。','form-note')));return card;
  }
  function followUpEditor(task,report,group,courses,base) {
    const request=assignmentRequest();
    const course=courses.find(c=>c.id===(task.publicationId??task.versionId)),eligible=new Set(group.students.filter(s=>s.eligible).map(s=>s.id));
    const candidates=report.students.filter(s=>eligible.has(s.id));
    const blocked=group.canAssign===false?{text:'由本班任课教师布置和调整练习。'}:teachingBlock({access:current(),group,hasCourse:Boolean(course),hasStudents:candidates.length>0});
    if(blocked)return el('div',{},p(blocked.text),blocked.href?el('a',{href:blocked.href},blocked.label):null);
    const words=[...new Set(report.groups.flatMap(g=>g.words.map(w=>w.word)))].slice(0,3);
    const picker=el('fieldset',{class:'student-picker'},el('legend',{},'选择学生'),...candidates.map(s=>el('label',{class:'check-field'},el('input',{type:'checkbox',name:'student',value:s.id,checked:!s.completed||!s.spoken||s.help||s.skipped||s.review?'':undefined}),s.name)));
    return disclosure('安排再次练习',p(`再次练习「${course.title}」。以整个课时再次布置，可以调整学生和截止时间，原任务记录保留。`),words.length?p(`建议重点练习：${words.join('、')}。请结合学生实际发音判断。`):p('可以先带还没开口的学生说一说，再练练用过提示或跳过的句子。'),
      form('确认布置',[
        field('练习名称','title',{maxlength:'120',value:`${task.title} · 再练一次${words.length?'（'+words.join('、')+'）':''}`.slice(0,120)}),picker,
        field('截止时间（可选）','dueAt',{type:'datetime-local',required:undefined})
      ],async(data,node)=>{
        const studentIds=[...node.querySelectorAll('input[name=student]:checked')].map(n=>n.value);
        if(!studentIds.length)throw new Error('请至少选择一位学生。');
        await api(`${base}/assignments`,{method:'POST',body:request({classId:group.id,...(course.publicationId?{publicationId:course.id,activityIds:course.activities.map(a=>a.id),suitableConfirmed:true}:{versionId:task.versionId}),sourceTaskId:task.id,title:data.title,note:data.note||'',dueAt:data.dueAt?new Date(data.dueAt).toISOString():null,studentIds})});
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
      selector.querySelector('select').addEventListener('change',event=>navigateWorkspace(`/admin?view=legacy&courseView=availability&tenant=${event.target.value}`));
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
    const recordingPolicy=await api('/api/recordings/policy').catch(()=>null);
    const [courses,tasks]=await Promise.all([api(`${base}/courses`),api(`${base}/assignments?classId=${group.id}`)]);
    const blocked=group.canAssign===false?{text:'由本班任课教师布置和调整练习。'}:teachingBlock({access:current(),group,hasCourse:courses.length>0,hasStudents:group.students.some(student=>student.eligible)});
    const editor=section('布置口语练习',p('选择全班时，任务会布置给当前班级的所有学生。新加入的学生需要另行布置。'));
    if(!blocked) {
      const request=assignmentRequest();
      const courseField=field('选择课时','versionId',{choices:courses.map((c,i)=>[c.id,`${c.title}${courses.filter(other=>other.title===c.title).length>1?`（版本 ${i+1}）`:''}`])});
      const preview=el('details'),select=courseField.querySelector('select');
      const activityPicker=el('div'),selectionSummary=el('div',{class:'step-note'});
      const chosen=()=>courses.find(c=>c.id===select.value)?.activities?.map(a=>a.id)??[];
      const showPreview=()=>{const course=courses.find(c=>c.id===select.value);
        preview.replaceChildren(el('summary',{},'预览课时目标'),p(course.description),...(course.preview??[]).map(step=>el('div',{class:'course-step'},p(step.instruction),step.opening?p(step.opening):null)),...(course.publicationId?[el('a',{href:`${workspacePage().area}?view=published&publication=${course.id}`},'查看发布版本并反馈课程问题')]:[]));
        selectionSummary.replaceChildren(p(course.activities?`整课布置 · 预计 ${course.activities.reduce((n,a)=>n+a.minutes,0)} 分钟。课内教学活动按顺序练习。`:`完整课时 · ${course.steps} 步练习`));
      };
      select.addEventListener('change',showPreview);showPreview();
      const picker=el('fieldset',{class:'student-picker',hidden:'',disabled:''},el('legend',{},'选择学生'),...group.students.filter(s=>s.eligible).map(s=>el('label',{class:'check-field'},el('input',{type:'checkbox',name:'student',value:s.id}),s.displayName)));
      const audience=field('布置范围','audience',{choices:[['class','当前全班'],['selected','指定学生']]});
      audience.querySelector('select').addEventListener('change',event=>{picker.hidden=event.target.value==='class';picker.disabled=picker.hidden;});
      editor.append(form('布置练习',[
        courseField,preview,activityPicker,selectionSummary,
        field('任务名称','title',{maxlength:'120',placeholder:'例如：本周的水果野餐'}),
        audience,picker,
        field('截止时间（可选）','dueAt',{type:'datetime-local',required:undefined}),
        field('给学生的话（可选）','note',{required:undefined,maxlength:'300'}),p('学生在自己的设备上完成首次语音确认。未标注等级的课程，请按实际学习情况判断。','form-note'),
        recordingPolicy?.available?el('label',{class:'check-field'},el('input',{type:'checkbox',name:'retainRecordings',value:'yes'}),'留存作业录音供课后回听'):null,
        el('label',{class:'check-field'},el('input',{type:'checkbox',name:'suitableConfirmed',required:'',value:'yes'}),'已核对以上课时、学生和截止时间，适合本班练习。')
      ],async(data,node)=>{
        const course=courses.find(c=>c.id===data.versionId);
        await api(`${base}/assignments`,{method:'POST',body:request({classId:group.id,...(course.publicationId?{publicationId:course.id,activityIds:chosen(),suitableConfirmed:data.suitableConfirmed==='yes'}:{versionId:course.id}),title:data.title,note:data.note||'',...(data.retainRecordings==='yes'?{retainRecordings:true}:{}),dueAt:data.dueAt?new Date(data.dueAt).toISOString():null,studentIds:data.audience==='class'?null:[...node.querySelectorAll('input[name=student]:checked')].map(n=>n.value)})});await render();notice('练习已布置。');
      }));
    } else editor.append(...[p(blocked.text),blocked.href?el('a',{href:blocked.href},blocked.label):null].filter(Boolean));
    const create=disclosure('布置新练习',editor);create.classList.add('assignment-create');
    if(!tasks.length)create.open=true;
    main.append(create);
    const list=section('已布置的练习');
    for(const task of tasks) {
      const result=el('div');
      list.append(el('article',{class:'member'},el('h3',{},task.title),task.note?p(task.note):null,group.canAssign!==false&&task.status==='active'?disclosure('调整参加学生',form('保存名单',group.students.filter(s=>s.eligible).map(s=>el('label',{class:'check-field'},el('input',{type:'checkbox',name:'participant',value:s.id,checked:task.studentIds?.includes(s.id)?'':undefined}),s.displayName)),async(data,node)=>{const studentIds=[...node.querySelectorAll('input[name=participant]:checked')].map(n=>n.value);await api(`${base}/assignments/${task.id}`,{method:'PATCH',body:{studentIds}});await render();notice('参加名单已更新，原学习记录保留。');})):null,p(`${task.courseTitle} · ${task.recipients} 位学生 · ${task.status==='active'?'已布置':'已收回'}`),p(task.dueAt?`截止：${dateText(task.dueAt)}`:'没有截止时间'),
        task.publicationId?p(`本次课时：${task.activities.map(a=>a.title).join('、')}`):null,task.availability?.reason?p(task.availability.reason,'step-note'):null,
        task.contentUpdate?el('div',{class:'step-note'},p(task.contentUpdate.message),el('a',{href:`${workspacePage().area}?view=published&publication=${task.contentUpdate.publicationId}`},'查看关联修订版')):null,
        task.recipientActive!==false&&task.status==='active'&&group.canAssign!==false&&current().serviceAvailable&&group.status==='active'?disclosure('调整截止时间',form('保存截止时间',[field('新的截止时间（可选）','dueAt',{type:'datetime-local',required:undefined})],async data=>{await api(`${base}/assignments/${task.id}`,{method:'PATCH',body:{dueAt:data.dueAt?new Date(data.dueAt).toISOString():null}});await render();notice('截止时间已更新，学生任务页会显示新的时间。');})):null,
        el('div',{class:'actions'},button('查看班级报告',async()=>{
          const [rows,report]=await Promise.all([api(`${base}/assignments/${task.id}/results`),api(`${base}/assignments/${task.id}/report`)]);
          const students=el('div',{class:'report-students'}),studentRows=report.students.map(student=>{
            const records=rows.filter(row=>row.studentId===student.id&&row.result);
            const node=disclosure(`${student.name} · ${student.completed?'已完成':student.started?'已开始':'未开始'} · ${student.spoken?'已开口':'未开口'}`,
              records.length?p(`目前可查看 ${records.length} 次练习记录`):p('还没有练习记录。'),
              ...(student.activities??[]).map(a=>p(`${a.title}：${a.completed?'已完成':'未完成'}${a.firstCompletedAt?' · 首次完成 '+dateText(a.firstCompletedAt):''}${a.latest?' · 最近一次 '+states[a.latest.status]+(a.latest.mode==='text'?'（文字）':a.latest.mode==='mixed'?'（语音和文字）':a.latest.mode==='audio'?'（语音）':''):''}`)),
              ...records.map(row=>el('div',{class:'result-row'},el('h4',{},`${row.activityTitle??''} · ${row.result.rehearsal?'单句练习 · ':''}${row.result.taskComplete===false&&row.status==='completed'?'本次结束，目标未全部完成':states[row.status]} · ${dateText(row.startedAt)}`),
                row.recording?studentRecordingPlayer(ui,row.recording,`/api/recordings/${current().tenant.id}/teach/${row.recording.id}`):null,
                row.result.learningReview?createLessonReview(ui,{view:{...row.result,feedback:row.feedback},teacher:true}):el('div',{},outcome(row.result.outcome),...(row.result.completionEvidence??[]).map(g=>disclosure(`${teachingGoalLabel(row.result,g)} · ${goalResultLabel(g)}`,...g.evidence.map(e=>p(`${e.inputMode==='audio'?'说':'打字'}：${e.text}`)),g.help?p(`用过 ${g.help} 次提示`):null)),...(row.feedback??[]).map(f=>feedbackCard(f))),transcript(row.result))));
            return {node,text:student.name,tags:[student.completed?'completed':'incomplete',student.spoken?'spoken':'unspoken']};
          });
          searchableList(students,{label:'查找学生',rows:studentRows,filters:[['all','全部学生'],['incomplete','未完成'],['unspoken','尚未开口'],['completed','已完成']]});
          result.replaceChildren(...[reportCard(report,rows),followUpEditor(task,report,group,courses,base),students,task.publicationId&&ui.issues?ui.issues.reportForm({publicationId:task.publicationId,activities:task.activities,recipient:task.courseVisibility==='platform_shared'?'platform':'institution'}):null].filter(Boolean));
        }),task.recipientActive!==false&&task.status==='active'&&group.canAssign!==false?button('收回任务',async()=>{if(!await confirmAction('收回这项练习？','学生将不能继续这项任务，已保存的练习记录保留。'))return;await api(`${base}/assignments/${task.id}`,{method:'DELETE'});await render();notice('任务已收回。');},'secondary'):null),result));
    }
    if(!tasks.length)list.append(empty('还没有练习任务',blocked?'请先完成班级和课程准备，再布置新的练习。':'选择一份课程，布置给全班或几位学生。'));main.insertBefore(list,create);
  }
  function activityStart(activity,task,request,label,{roleId:preferredRole,primary=false}={}){
    const selectedRole=activity.roles?.find(r=>r.id===preferredRole);
    const start=button(label??(activity.activeSessionId?'继续练习':activity.completed?(activity.roles?.length?'换角色再练':'再练一次'):task.progress.nextActivityId===activity.id&&task.progress.completedActivities>0?'开始下一个完整情境':'开始练习'),async()=>{
      if(task.recordingAllowed===false){navigateWorkspace('/learn?view=voice');return;}
      const roleId=selectedRole?.id??picker?.querySelector('select').value;
      if(activity.roles?.length&&!activity.activeSessionId&&!roleId)throw Error('请先选择这次想扮演的角色。');
      const session=activity.activeSessionId?{id:activity.activeSessionId}:await request('sessions',{method:'POST',body:{taskId:task.id,activityId:activity.id,requestId:crypto.randomUUID(),...(roleId?{roleId}:{})}});
      navigateWorkspace(`${workspacePage().area}?session=${session.id}`);
    },primary||task.progress.nextActivityId===activity.id?'':'secondary');
    const picker=activity.roles?.length&&!activity.activeSessionId&&!selectedRole?field('这次想扮演谁？','roleId',{choices:[['','请选择角色'],...activity.roles.map(r=>[r.id,r.nameZh])]}):null;
    const brief=p('选好角色，就能看看这次要做什么。','role-task-brief');brief.setAttribute('aria-live','polite');
    const chooseRole=()=>{const role=activity.roles?.find(r=>r.id===picker?.querySelector('select').value);start.disabled=!role;brief.textContent=role?`你扮演${role.nameZh}。${role.goals?.length?`这次试着：${[...new Set(role.goals)].slice(0,3).join('、')}。`:role.relationshipZh??''}`:'选好角色，就能看看这次要做什么。';};
    if(picker){start.disabled=true;picker.querySelector('select').addEventListener('change',chooseRole);}
    const cards=picker?el('div',{class:'art-role-picker learning-role-picker','aria-label':'选择本次角色'},...activity.roles.map(r=>{
      const choose=button(el('span',{class:'art-role-option'},activity.art?artImages.picture(activity.art.avatars?.[r.id],assetId=>request(`tasks/${task.id}/images/${assetId}`,{binary:true}),{name:r.nameZh}):el('span',{class:'learning-role-initial','aria-hidden':'true'},r.nameZh.slice(0,1)),el('span',{},el('strong',{},r.nameZh),r.relationshipZh?el('span',{class:'learning-role-description'},r.relationshipZh):null)),()=>{picker.querySelector('select').value=r.id;chooseRole();for(const b of cards.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b===choose));},'secondary');choose.setAttribute('aria-pressed','false');return choose;
    })):null;
    if(cards)picker.hidden=true;
    start.classList.add('learning-start-action');
    const content=el('div',{class:'scene-role-start'},cards,picker,picker?brief:null,picker?p('小伙伴会扮演其他人物。这次选定后，会一直用这个角色练习。','form-note'):null,selectedRole?p(`继续扮演${selectedRole.nameZh}，重新练习这个情境；上次的记录保留。`,'form-note'):null,start);
    if(!picker)return content;
    const choice=disclosure(activity.completed?'再练一次，选择角色':'选择角色，看看任务',content);choice.classList.add('learning-role-disclosure');return choice;
  }
  async function learner(main,station=null) {
    clear();const base=station?'/api/station/learning':`/api/learning/${current().tenant.id}`;
    const mark=generation;
    const request=(suffix,options={})=>api(`${base}/${suffix}`,{...options,...(station?{anonymous:true,csrfToken:station.csrf}:{} )});
    const data=await request('tasks'),sessionId=query.get('session');
    if(mark!==generation||document.hidden)return;
    if(data.preview) main.append(p('流程预览 · 合成账号与模拟反馈，麦克风关闭','preview-note'));
    if(sessionId){const autoplay=!resumePending;resumePending=false;return practice(main,request,sessionId,data.preview,station,{autoplay});}
    const view=['history','review'].includes(query.get('view'))?query.get('view'):'tasks';
    main.classList.add('learner-home');
    main.append(el('nav',{class:'segmented-nav learning-nav','aria-label':'我的学习'},...[[ 'tasks','我的练习'],['history','练习记录'],['review','待复习']].map(([key,label])=>el('a',{href:key==='tasks'?workspacePage().area:`${workspacePage().area}?view=${key}`,'aria-current':view===key?'page':undefined},label))));
    if(station) {
      const timer=setInterval(()=>api('/api/station/context',{anonymous:true}).catch(error=>{clear();main.replaceChildren(el('h1',{},'请把设备交还老师'),p(error.message),el('a',{href:'/login'},'返回登录'));}),10000);
      dispose=()=>clearInterval(timer);
    }
    if(view!=='tasks'){main.append(learningHistory(ui,data,{reviewOnly:view==='review',pathname:workspacePage().area}));return;}
    const welcome=main.querySelector('.page-heading');
    const deviceLink=el('a',{class:'learning-device-link',href:`/device-check?returnTo=${station?'/station':'/learn'}`},'检查麦克风与声音');
    if(welcome){welcome.classList.add('learner-welcome');welcome.append(deviceLink);}else main.append(deviceLink);
    const groups={resume:el('div',{class:'workspace-grid'}),pending:el('div',{class:'workspace-grid'}),completed:el('div',{class:'workspace-grid'})};
    for(const task of data.tasks) {
      task.recordingAllowed=data.recordingAllowed;
      const history=data.records.filter(r=>r.taskId===task.id),active=history.find(r=>r.status==='active'),completed=task.progress.completed;
      const available=data.enabled&&task.recipientActive!==false&&task.status==='active'&&task.courseStatus==='active'&&task.classStatus==='active'&&task.enrollmentStatus==='active'&&(!task.dueAt||Date.parse(task.dueAt)>Date.now());
      const resumable=available&&task.availability.canContinue&&task.progress.activities.some(a=>a.activeSessionId);
      groups[resumable?'resume':completed?'completed':'pending'].append(el('article',{class:`workspace-card learner-course-card${resumable?' is-resumable':''}`},el('div',{class:'learner-course-meta'},p(task.className,'eyebrow'),el('span',{class:'badge'},resumable?'正在练习':completed?'任务已完成':active?'练习已暂停':history.length?'可以再练':'还没开始')),el('h2',{},task.title),task.note?p(`老师的话：${task.note}`):null,task.progress.activities.length===1&&task.progress.activities[0].title===task.courseTitle?null:p(task.courseTitle),task.dueAt?p(`请在 ${dateText(task.dueAt)} 前完成练习`,'form-note'):null,
        p(`完成 ${task.progress.completedActivities} / ${task.progress.totalActivities} 个完整情境`,'learner-course-progress'),task.availability.reason?p(task.availability.reason,'step-note'):null,
        task.notice?p(task.notice.message,'form-note'):null,
        ...task.progress.activities.map(activity=>el('div',{class:`activity-row learning-path-step${task.progress.activities.length===1?' is-single':''}${activity.activeSessionId||activity.id===task.progress.nextActivityId?' is-current':''}`},activity.title!==task.title?el('h3',{},activity.title):null,p(activity.activeSessionId?'接着上次的进度，角色保持不变':activity.completed?'已完成':activity.blockedBy.length?`先完成：${activity.blockedBy.map(id=>task.progress.activities.find(a=>a.id===id)?.title??'前置情境').join('、')}`:available&&activity.ready&&task.availability.canStart?(activity.roles?.length?'选一个角色，进入情境':'准备好就可以开始'):'暂不可开始','learning-path-status'),
          available&&activity.ready&&(activity.activeSessionId?task.availability.canContinue:task.availability.canStart)?activityStart(activity,task,request):null)),
        !available?p('暂时不能开始这项练习，可以查看之前的记录。'):null,
        history.length?disclosure(`练习记录 · ${history.length} 次`,...history.map(r=>el('a',{class:'history-link',href:`${workspacePage().area}?session=${r.id}`},`${r.rehearsal?'单句练习 · ':''}${states[r.status]} · ${dateText(r.startedAt)}`))):null));
    }
    for(const [key,label]of [['resume','接着上次练'],['pending','接下来练什么'],['completed','已完成的练习']])if(groups[key].children.length){
      const group=key==='completed'?disclosure(`${label} · ${groups[key].children.length}`,groups[key]):el('section',{class:'learner-task-group'},el('h2',{},label),groups[key]);group.dataset.taskGroup=key;main.append(group);
    }
    if(!data.tasks.length)main.append(empty('等待老师安排练习','老师布置好后，练习会出现在这里。','✦'));
    if(!data.enabled)main.append(p('练习服务正在准备，请听老师的安排。','step-note'));
  }
  async function practice(main,request,id,preview,station,options={}) {
    const loadArt=assetId=>request(`sessions/${id}/images/${assetId}`,{binary:true});
    const mark=generation;
    let view;try{view=await request(`sessions/${id}`);}catch(error){throw Object.assign(new Error(practiceError(error,'load')),{code:error.code,status:error.status});}if(mark!==generation)return;
    let pollTimer,audio,objectUrl,locked=false,disposed=false,clip=null;
    const controller=new AbortController(),panel=el('section',{class:`practice-panel default-scene${options.simulation?'':' learner-practice'}`});
    let focusKey=null,pendingFocus=false,captureError='',actionError='',playbackError='',renderedView=null;
    let tutorMode=view.tutoring===true,recordingPurpose='practice';
    const modeScroll={practice:0,tutor:0};let restoreModeScroll=null;
    let playbackGeneration=0,playbackController,partnerAudio=false,autoAudioUrl=null,pendingAutoplay=null;
    let batchKey=null,batchShown=1,batchDone=false,batchPaused=false,renderedBatch='',animateCompleted=false,revealHint=false;
    const batchTurns=()=>view.response.dialogueTurns??[];
    const hasBatch=()=>(view.status==='active'||animateCompleted)&&batchTurns().length>1;
    const listening=()=>hasBatch()&&!batchDone;
    function syncBatch(){const key=`${view.revision}:${view.response.audioUrl??''}`;if(key!==batchKey){batchKey=key;batchShown=1;batchDone=false;batchPaused=false;}}
    function nextLine(){stopPlayback();batchPaused=false;if(batchShown<batchTurns().length)batchShown++;else batchDone=true;draw();}
    async function toggleBatch(){if(!audio)return playPartner();if(audio.paused){try{await audio.play();batchPaused=false;}catch{playbackError='语音暂时未能播放，可以重听或逐句查看。';}}else{audio.pause();batchPaused=true;}draw();}
    let pollInFlight=false,pollRetryAt=0,pollFailures=0,pollNotice='';
    let waitTimer,waitLong=false,progressRefreshing=false;
    let autoplayEnabled=options.autoplay!==false;
    const reportState={},lessonReviewState={};let nextActivityStart;
    let reviewInFlight=false,reviewNotice='',reviewRequestId;
    const conversation=createPracticeConversation(ui,artImages);
    let pendingTranscript=null;
    const transcriptPreview=createTranscriptPreview({read:signal=>request(`sessions/${id}/access`,{signal:AbortSignal.any([controller.signal,signal])}),
      onChange:value=>{pendingTranscript=value;renderedView=null;if(!disposed)draw();}});
    const openDetails=new Set();let followedActivity,activeOption;
    const feedbackBody=el('div',{class:'practice-feedback-content'});
    const feedbackPopup=actionPanel({label:'发音反馈',title:'发音反馈',description:'查看本次录音的发音参考。这里只展示已有结果，不会重新发起评测。',content:feedbackBody,variant:'modal'});
    feedbackPopup.classList.add('practice-feedback-host');
    const feedbackLaunch=feedbackPopup.querySelector('button'),feedbackDialog=feedbackPopup.querySelector('dialog');
    feedbackLaunch.dataset.focus='feedback';feedbackLaunch.classList.add('practice-feedback-launch');feedbackLaunch.remove();
    feedbackDialog.classList.add('practice-feedback-modal');
    feedbackLaunch.addEventListener('click',()=>pausePlayback());
    main.classList.add('is-practicing');main.append(panel,feedbackPopup);
    const capture=createAudioCapture({reuseStream:true,validate:async()=>{if(disposed||locked||view.status!=='active')throw new Error('当前暂不可录音。');await check();},
      onState:()=>{if(!disposed){draw();void flushAutoplay();}},onError:message=>{if(!disposed){captureError=message;draw();}},
      onClip:async(blob,info)=>{
        const base64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('录音未能发送，请重新录制。'));reader.readAsDataURL(blob);});
        if(!disposed&&info.isCurrent())await act(recordingPurpose==='tutor'?'help':'submit',{...(recordingPurpose==='tutor'?{kind:'voice'}:{}),audio:{mimeType:blob.type,base64}});
      }});
    function stopRecording(cancel=true) {if(cancel)capture.cancel();else capture.finish();}
    function stopPlayback(){pendingAutoplay=null;playbackGeneration++;playbackController?.abort();playbackController=null;audio?.pause();if(objectUrl)URL.revokeObjectURL(objectUrl);audio=null;objectUrl=null;partnerAudio=false;if(listening())batchPaused=true;}
    function applyPartnerRate(){if(audio&&partnerAudio){audio.preservesPitch=true;audio.playbackRate=playbackRate;}}
    pausePlayback=()=>{if(disposed||!audio&&!playbackController&&!pendingAutoplay)return;if(audio){audio.pause();if(listening())batchPaused=true;}else stopPlayback();draw();};
    // A recorded turn stays in "stopping" until onClip returns; play its reply
    // only after capture disables microphone input and changes back to idle.
    async function flushAutoplay(){
      if(!pendingAutoplay||disposed||locked||capture.state!=='idle'||document.hidden)return;
      const url=pendingAutoplay;pendingAutoplay=null;
      if(url===view.response.audioUrl)await playPartner();
    }
    async function autoPlayResponse({help=false}={}){
      if(!autoplayEnabled){autoAudioUrl=view.response.audioUrl;return;}
      if(disposed||view.busy||view.tutoring&&!tutorMode)return;
      if(hasBatch()&&!view.responseTiming?.length){playbackError=view.response.audioUrl?'这段旧录音没有逐句定位，可以从头重听或逐句查看。':'本段语音暂不可用，可以逐句查看后继续回应。';draw();return;}
      const url=view.response.audioUrl;
      if(!url){if(help)await playPartner({required:true});return;}
      if(url===autoAudioUrl)return; // Feedback polling must not replay the same response.
      autoAudioUrl=url;pendingAutoplay=url;await flushAutoplay();
    }
    async function playPartner({required=false}={}){
      if(disposed||capture.state!=='idle'||document.hidden)return;
      stopPlayback();playbackError='';
      const url=view.response.audioUrl,turn=playbackGeneration;
      autoAudioUrl=url;
      if(!url){if(required)playbackError='这条提示暂时没有语音，可以先看文字。';draw();return;}
      const pending=new AbortController();playbackController=pending;draw();
      const failed=error=>{if(disposed||turn!==playbackGeneration)return;stopPlayback();playbackError=error?.name==='NotAllowedError'?'浏览器暂未允许自动播放，请点击“再听一次”。':'语音暂时未能播放，请点击“再听一次”重试。';draw();};
      try{
        const blob=await request(url,{binary:true,signal:AbortSignal.any([controller.signal,pending.signal])});
        if(disposed||turn!==playbackGeneration||url!==view.response.audioUrl||capture.state!=='idle')return;
        playbackController=null;
        objectUrl=URL.createObjectURL(blob);audio=new Audio(objectUrl);partnerAudio=true;applyPartnerRate();
        if(hasBatch()){
          batchShown=1;batchDone=false;batchPaused=false;
          audio.ontimeupdate=()=>{if(disposed||turn!==playbackGeneration)return;const timings=view.responseTiming??[];const index=timings.filter(t=>t.start<=audio.currentTime).at(-1)?.index??0;if(index+1!==batchShown){batchShown=index+1;draw();}};
          audio.onended=()=>{if(disposed||turn!==playbackGeneration)return;batchShown=batchTurns().length;batchDone=true;batchPaused=false;draw();};
        }
        audio.onerror=()=>failed();await audio.play();if(!disposed&&turn===playbackGeneration)draw();
      }catch(error){failed(error);}
    }
    async function replayClip(){if(!clip||disposed)return;stopPlayback();const bytes=Uint8Array.from(atob(clip.audio.base64),c=>c.charCodeAt(0));objectUrl=URL.createObjectURL(new Blob([bytes],{type:clip.audio.mimeType}));audio=new Audio(objectUrl);audio.playbackRate=1;await audio.play();}
    const hide=()=>{if(document.hidden){stopRecording();stopPlayback();draw();}};
    if(options.simulation)document.addEventListener('visibilitychange',hide);
    dispose=()=>{document.removeEventListener('visibilitychange',hide);disposed=true;transcriptPreview.stop();clip=null;clearTimeout(waitTimer);clearInterval(pollTimer);stopRecording();stopPlayback();controller.abort();if(feedbackDialog.open)feedbackDialog.close();feedbackPopup.remove();};
    async function check(){await request(`sessions/${id}/access`,{signal:controller.signal});}
    async function updateProgress(){
      if(progressRefreshing||!panel.isConnected)return;
      progressRefreshing=true;
      // Start a fresh read of this session, never replay the interrupted action.
      clear();panel.replaceChildren(p('正在更新进度…','form-note'));
      const mark=generation;
      try{
        if(station)await api('/api/station/context',{anonymous:true});
        if(mark!==generation||document.hidden||!panel.isConnected)return;
        await practice(main,request,id,preview,station,{...options,autoplay:false});
        panel.remove();
      }catch(error){
        if(mark!==generation||document.hidden||!panel.isConnected)return;
        panel.replaceChildren(el('div',{class:'practice-recovery',role:'alert'},p(practiceError(error,'load')),button('更新进度',updateProgress),el('a',{href:workspacePage().area},'返回我的练习')));
      }finally{progressRefreshing=false;}
    }
    async function requestExpressionReview(){
      if(!options.simulation||view.status==='active'||view.canRequestLanguageReview===false||view.languageReview||reviewInFlight||disposed)return;
      reviewInFlight=true;reviewNotice='';reviewRequestId??=crypto.randomUUID();draw();
      try{
        const updated=await request(`sessions/${id}/review`,{method:'POST',body:{revision:view.revision,requestId:reviewRequestId},signal:controller.signal});
        if(!disposed)view=updated;
      }catch(error){if(!disposed)reviewNotice=practiceError(error,'review');}
      finally{reviewInFlight=false;if(!disposed)draw();}
    }
    async function act(operation,body={}) {
      if(locked||disposed)return;const previous=view.latestRecording?.attemptId;let succeeded=false;
      autoplayEnabled=true;
      if(['submit','skip','decide'].includes(operation))clip=null;
      actionError='';playbackError='';locked=true;stopPlayback();draw();
      const requestId=crypto.randomUUID();
      if(operation==='submit'&&body.audio)transcriptPreview.start(requestId,view.revision);
      waitLong=false;waitTimer=setTimeout(()=>{if(!disposed){waitLong=true;draw();}},15000);
      try {view=await request(`sessions/${id}/${operation}`,{method:'POST',body:{revision:view.revision,requestId,...body},signal:controller.signal});
        if(disposed)return;succeeded=true;animateCompleted=view.status==='completed'&&batchTurns().length>1;
        if(operation==='help'){
          tutorMode=true;
          activeOption=null;revealHint=true;
          focusKey='record';pendingFocus=true;
        }
        if(operation==='submit'&&body.audio&&view.latestRecording?.attemptId!==previous&&view.latestRecording){clip={audio:body.audio,attemptId:view.latestRecording.attemptId};}
      }
      catch(error){if(!disposed){actionError=practiceError(error,operation);try{const updated=await request(`sessions/${id}`,{signal:controller.signal});if(!disposed)view=updated;}catch{pollNotice='暂时无法读取最新进度，请稍等。';}}}
      finally{clearTimeout(waitTimer);waitLong=false;locked=false;transcriptPreview.stop();if(!disposed)draw();}
      if(succeeded&&!disposed)await autoPlayResponse({help:operation==='help'});
      if(succeeded&&!disposed&&view.status==='completed')void requestExpressionReview();
    }
    async function record() {
      if(capture.state==='recording'){stopRecording(false);return;}
      if(capture.state!=='idle'||locked||disposed)return;
      recordingPurpose=tutorMode?'tutor':'practice';captureError='';playbackError='';stopPlayback();await capture.start();
    }
    function switchTutor(next){
      if(disposed||locked||view.busy||capture.state!=='idle'||listening())return;
      modeScroll[tutorMode?'tutor':'practice']=panel.querySelector('.partner-scene')?.scrollTop??0;
      restoreModeScroll=modeScroll[next?'tutor':'practice'];
      stopPlayback();tutorMode=next;activeOption=null;captureError='';playbackError='';actionError='';renderedView=null;
      focusKey='record';pendingFocus=true;draw();
    }
    async function rehearse(feedback) {
      if(locked||disposed)return;
      locked=true;stopRecording();stopPlayback();
      try {
        const next=await request('sessions',{method:'POST',body:{taskId:view.taskId,activityId:view.activityId,requestId:crypto.randomUUID(),retry:{sessionId:id,attemptId:feedback.attemptId}},signal:controller.signal});
        navigateWorkspace(`${workspacePage().area}?session=${next.id}`);
      } finally {locked=false;}
    }
    function followsLatest(scene){return (scene.scrollHeight??0)-(scene.clientHeight??0)-(scene.scrollTop??0)<64;}
    function preserveConversationPosition(change){
      const scene=panel.querySelector('.practice-conversation'),follow=scene&&followsLatest(scene);
      change();
      if(follow)scene.scrollTop=scene.scrollHeight;
    }
    function draw() {
      syncBatch();
      if(view.status!=='active')capture.releaseDevice();
      options.onView?.(view);
      const active=view.status==='active'||listening(),recording=capture.state!=='idle',report=!!options.simulation&&!active;
      const previousScene=panel.querySelector('.partner-scene'),scrollTop=previousScene?.scrollTop??0;
      const follow=revealHint||!previousScene||followsLatest(previousScene);
      panel.classList.toggle('simulation-review-panel',report);
      panel.classList.toggle('student-review-panel',!active&&!options.simulation);
      const previouslyFocused=panel.contains(document.activeElement)?document.activeElement:null;
      if(previouslyFocused?.dataset.focus)focusKey=previouslyFocused.dataset.focus;
      for(const detail of panel.querySelectorAll('details[data-key]')){if(detail.open)openDetails.add(detail.dataset.key);else openDetails.delete(detail.dataset.key);}
      const control=(label,action,style='secondary',key=label)=>{const node=button(label,action,style);node.dataset.focus=key;node.addEventListener('click',()=>{focusKey=key;pendingFocus=true;},{capture:true});return node;};
      const speedControls=()=>el('div',{class:'practice-speed',role:'group','aria-label':'播放语速'},el('span',{},'语速'),...playbackRates.map(rate=>{
        const node=control(`${rate}×`,()=>{playbackRate=rate;applyPartnerRate();draw();},'secondary small',`rate-${rate}`);
        node.setAttribute('aria-label',`${rate===0.5?'很慢':rate===0.75?'慢一点':'正常'}，${rate} 倍速`);node.setAttribute('aria-pressed',String(rate===playbackRate));return node;
      }));
      const fold=(key,label,...contents)=>{
        const node=disclosure(label,...contents);node.dataset.key=key;node.open=openDetails.has(key);
        node.querySelector('summary').dataset.focus=key;
        return node;
      };
      const progress=view.progress??{current:1,total:1};
      const currentStepNumber=view.currentStep??progress.current;
      const subtitle=view.activityTitle??view.courseTitle;
      const rail=el('aside',{class:'practice-rail','aria-label':'任务进度'},p(active?'本次任务':'口语练习','eyebrow'),el('h1',{class:active?'sr-only':undefined},view.title??'这次练习'),!active&&subtitle&&subtitle!==view.title?p(subtitle,'course-subtitle'):null);
      const taskContent=active?el('div',{class:'practice-task-content',id:`practice-tasks-${id}`}):rail;
      if(active){
        const taskToggle=control(panel.classList.contains('tasks-expanded')?'收起任务':'任务',()=>preserveConversationPosition(()=>{
          const expanded=panel.classList.toggle('tasks-expanded');
          taskToggle.setAttribute('aria-expanded',String(expanded));taskToggle.textContent=expanded?'收起任务':'任务';
        }),'secondary small practice-task-toggle','toggle-tasks');
        taskToggle.setAttribute('aria-controls',taskContent.id);
        taskToggle.setAttribute('aria-expanded',String(panel.classList.contains('tasks-expanded')));rail.append(taskToggle);
      }
      if(active&&!view.teachingActivities?.length)rail.append(p(`第 ${currentStepNumber} / ${progress.total} 步：${view.stepLabels?.[currentStepNumber-1]??'按当前目标练习'}`,'practice-current-activity practice-current-step'));
      if(view.taskProgress?.totalActivities>1)taskContent.append(p(`已完成 ${view.taskProgress.completedActivities} / ${view.taskProgress.totalActivities} 个完整情境`,'form-note'));
      if(view.notice)taskContent.append(p(view.notice.message,'form-note'));
      const steps=el('ol',{class:'practice-steps'});
      for(let index=1;index<=progress.total;index++){
        const currentStep=active&&index===currentStepNumber;
        const label=view.stepLabels?.[index-1]??`第 ${index} 步`;
        const completed=view.completionEvidence?.[index-1]?.completed===true;
        steps.append(el('li',{'aria-current':currentStep?'step':undefined,class:currentStep?'current-step':completed?'completed-step':''},el('span',{class:'step-number','aria-label':completed?'已达成':undefined},String(index)),el('div',{},el('strong',{},label),currentStep?p(view.instruction,'practice-instruction'):null)));
      }
      rail.append(p(active?`第 ${currentStepNumber} / ${progress.total} 步`:'本次练习已结束','mobile-progress'));
      if(view.teachingActivities?.length&&!view.rehearsal){
        const groups=view.teachingActivities,playing=listening()?batchTurns()[batchShown-1]?.turnId:null;
        const current=groups.find(a=>a.turnIds?.includes(playing))?.id??view.currentTeachingActivityId;
        if(current!==followedActivity){if(followedActivity)openDetails.delete(`activity-${followedActivity}`);followedActivity=current;if(current)openDetails.add(`activity-${current}`);}
        const now=groups.find(a=>a.id===current);
        rail.append(p(now?`活动 ${groups.indexOf(now)+1} / ${groups.length} · ${now.title}`:`本课时 · ${groups.length} 个教学活动`,'practice-current-activity'));
        const nodes=[...steps.children],allGoals=view.completionEvidence??[];
        for(const [i,a]of groups.entries()){
          const list=el('ol',{class:'practice-steps'});
          for(const g of a.goals){const index=allGoals.findIndex(item=>item.id===g.id);if(index>=0&&nodes[index])list.append(nodes[index]);}
          const done=a.goals.filter(g=>g.completed).length;
          const group=fold(`activity-${a.id}`,`活动 ${i+1} · ${a.title} · ${a.goals.length?`${done}/${a.goals.length} 目标`:'参与聆听'}`,list.children.length?list:p('这个完整情境没有你需要回复的目标，请听其他人物交流。','form-note'));
          group.classList.add('practice-activity-group');if(a.id===current)group.classList.add('is-current');taskContent.append(group);
        }
        taskContent.append(p(active?'点击活动可查看目标；练习按整课顺序继续。':'展开活动可查看本次已达成和还需再练的目标。','form-note practice-activity-note'));
      }else taskContent.append(steps);
      if(view.taskView?.contextZh)taskContent.append(fold('context','看看练习场景',p(view.taskView.contextZh)));
      if(active)rail.append(taskContent);
      let stage=el('div',{class:'practice-stage'});const dialogueTurns=view.response.dialogueTurns;
      const partner=el('div',{class:'partner-message'},...(dialogueTurns?.length?dialogueTurns.map(t=>el('div',{class:'scene-spoken-turn'},...(view.art?[artImages.picture(view.art.avatars?.[t.dialogue?.speakerRoleId],loadArt,{name:t.dialogue?.speakerRoleZh??''})]:[]),p(messageLabel({role:'assistant',dialogue:t.dialogue}),'eyebrow'),p(t.text,'partner-text'))):[p(view.response.text,'partner-text')]));
      const roleView=view.tutoring&&view.practiceResponse?{...view,response:view.practiceResponse}:view;
      const identity=practiceIdentity(roleView);
      if(identity&&listening()){const current=batchTurns()[batchShown-1]?.dialogue;identity.partnerRoleId=current?.speakerRoleId;identity.partnerRoleZh=current?.speakerRoleZh;identity.roleTransitionZh='';}
      if(identity)stage.append(el('section',{class:'practice-identity','aria-label':'本次角色'},
        el('div',{class:'practice-identity-people'},el('div',{},p(report?'学生扮演':'你的角色','eyebrow'),...(view.art?[artImages.picture(view.art.avatars?.[view.learnerRoleId??view.roleCast?.learner?.id],loadArt,{name:identity.learnerRoleZh})]:[]),el('strong',{},identity.learnerRoleZh)),
          el('span',{class:'practice-identity-link','aria-hidden':'true'},'↔'),el('div',{},p(listening()?'正在发言':active?'现在对谁说':'本次交流对象','eyebrow'),el('strong',{},active?identity.partnerRoleZh??'小伙伴':identity.encounteredPartners.length?identity.encounteredPartners.map(r=>r.nameZh).join('、'):'尚无交流记录'))),
        identity.partners.length?el('div',{class:'practice-role-cast'},p('AI 可扮演','eyebrow'),...identity.partners.map(r=>el('span',{class:`practice-role-chip${active&&(r.id&&identity.partnerRoleId?r.id===identity.partnerRoleId:r.nameZh===identity.partnerRoleZh)?' is-current':''}`},...(view.art?[artImages.picture(view.art.avatars?.[r.id],loadArt,{name:r.nameZh})]:[]),r.nameZh,active&&(r.id&&identity.partnerRoleId?r.id===identity.partnerRoleId:r.nameZh===identity.partnerRoleZh)?el('small',{},'当前'):null))):null,
        active&&identity.roleTransitionZh&&!identity.roleTransitionZh.startsWith(`现在以${identity.learnerRoleZh}的身份对`)?p(identity.roleTransitionZh,'practice-role-transition'):null));
      let currentGoal;
      if(active&&view.instruction){
        const goal=el('section',{class:'practice-current-goal','aria-label':'当前目标'},p(listening()?'先听听他们怎么说':'这次试着','eyebrow'));
        goal.append(view.instruction.length>90?fold('current-goal',`${view.instruction.slice(0,80)}…`,p(view.instruction)):p(view.instruction));currentGoal=goal;
        if(tutorMode)goal.querySelector('.eyebrow').textContent='当前任务';
      }
      if(view.rehearsal&&active)stage.append(el('section',{class:'practice-focus'},p('再练这一句','eyebrow'),p('上次练的句子'),p(view.rehearsal.referenceText,'feedback-reference'),p(view.rehearsal.words.length?`这次多留意 ${view.rehearsal.words.join('、')}，再和小伙伴说一遍。`:'再和小伙伴说一遍吧。'),p('这次会新增一条练习记录，上次的记录不变。','form-note')));
      const replayPartner=view.response.audioUrl&&(!view.tutoring||tutorMode||!active)?control(el('span',{class:'icon-label'},icon('play'),view.tutoring?'再听老师的回答':'再听一次'),()=>playPartner(),'secondary replay-partner','replay-partner'):null;
      const portrait=view.art?(dialogueTurns?.length?null:artImages.picture(view.art.avatars?.[view.response.dialogue?.speakerRoleId??identity?.partnerRoleId],loadArt,{name:view.response.dialogue?.speakerRoleZh??identity?.partnerRoleZh??''})):el('img',{class:'partner-portrait',src:'/assets/learning/default-partner.png',alt:'',width:'1254',height:'1254',decoding:'async','aria-hidden':'true'});
      const partnerCopy=el('div',{class:'partner-copy'},p(view.response.speaker==='system'?'练习提示':dialogueTurns?.length?'情境中的交流':view.response.dialogue?messageLabel({role:'assistant',dialogue:view.response.dialogue}):view.taskView?.partnerRoleZh?`小伙伴 · ${view.taskView.partnerRoleZh}`:'小伙伴','partner-label'),partner);
      const partnerScene=active?(tutorMode?el('section',{class:'partner-scene practice-conversation practice-tutor',role:'region','aria-label':'语音求助'},
        el('header',{class:'practice-tutor-header'},control('← 回到练习',()=>switchTutor(false),'quiet-button practice-tutor-back','tutor-mode'),el('h2',{},'问问老师'),p('情境已暂停 · 求助不计入目标','form-note'),currentGoal),
        el('div',{class:'practice-thread tutor-thread','aria-live':'polite'},
          ...(view.conversation??[]).filter(m=>m.kind==='help').map(m=>el('article',{class:`practice-turn scene-spoken-turn ${m.role==='assistant'?'is-partner':'is-learner'}`},
            el('div',{class:'practice-turn-heading'},p(m.role==='assistant'?'老师':'你','eyebrow')),
            p(m.role==='assistant'?m.text:m.text.replace(/^(?:语音求助|查看帮助)：/u,''),'partner-text'))),
          !(view.conversation??[]).some(m=>m.kind==='help')?el('div',{class:'tutor-empty'},el('h3',{},'哪里需要帮忙？'),p('可以用中文或英语提问，也可以选择下方的快捷提示。','form-note')):null))
        :conversation({...roleView,conversation:(view.conversation??[]).filter(m=>m.kind!=='help')},loadArt,{pendingTranscript,student:!options.simulation,onMarkIssue:options.simulation?options.onMarkIssue:null,...(hasBatch()?{visibleTurns:batchShown,playingTurn:!batchDone&&audio&&partnerAudio&&!audio.paused?batchShown-1:undefined}:{})})):el('div',{class:'partner-scene'},portrait,partnerCopy);
      if(active)stage.append(partnerScene);
      if(view.art?.background){const picture=artImages.picture(view.art.background,loadArt,{background:true});if(active)taskContent.append(fold('scene-art','查看场景插画',picture));else stage.prepend(picture);}
      if(!active&&replayPartner)partnerCopy.append(replayPartner);
      panel.dataset.state=active?'active':'ended';
      panel.dataset.mode=tutorMode?'tutor':'practice';
      // Capture state changes only rebuild controls. Keep the scene in place so
      // opening or denying the microphone does not detach the image and rail.
      const batchRender=`${batchShown}:${batchDone}:${batchPaused}:${!!(audio&&partnerAudio&&!audio.paused)}`;
      if((active||report)&&renderedView===view&&renderedBatch===batchRender){
        stage=panel.querySelector('.practice-stage');
        for(const child of [...stage.children])if(!child.classList.contains('partner-scene')&&!child.classList.contains('practice-focus')&&!child.classList.contains('practice-identity')&&!child.classList.contains('practice-current-goal')&&!child.classList.contains('art-background'))child.remove();
      }else{panel.replaceChildren(rail,stage);renderedView=view;renderedBatch=batchRender;if(active){revealHint=false;const restored=restoreModeScroll;restoreModeScroll=null;queueMicrotask(()=>{if(partnerScene.isConnected)partnerScene.scrollTop=restored??(follow?partnerScene.scrollHeight:scrollTop);});}}
      stage.classList.toggle('has-focus',!!(view.rehearsal&&active));
      const tools=active?el('aside',{class:'practice-tools','aria-label':'回应操作'}):stage;
      if(active)stage.append(tools);
      if(currentGoal&&!tutorMode){
        currentGoal.querySelector('.eyebrow').textContent=tutorMode?'当前任务':'这次试着';tools.append(currentGoal);
      }
      if(!active&&replayPartner)partnerCopy.append(speedControls());
      if(actionError)tools.append(el('div',{class:'recording-error practice-action-error',role:'alert'},p(actionError),p('可以更新进度核对当前对话，不会自动重发录音。','form-note')));
      if(playbackError)tools.append(el('div',{class:'recording-error practice-playback-error',role:'alert'},p(playbackError)));
      if(pollNotice)tools.append(el('div',{class:'practice-connection',role:'status'},p(pollNotice),p('正在重新检查连接，当前对话不会被清空。','form-note')));
      if(waitLong||view.busy)tools.append(el('div',{class:'practice-connection',role:'status'},p(waitLong?'等待比平时久一些，可以更新进度。':'正在等待回应…')));
      if(actionError||pollNotice||waitLong||view.busy)tools.append(control('更新进度',updateProgress,'secondary','update-progress'));
      let sessionOptions;
      if(active) {
        if(listening()){
          const current=batchTurns()[batchShown-1],name=current?.dialogue?.speakerRoleZh??'伙伴';
          tools.append(el('section',{class:'practice-listening','aria-label':'伙伴对话播放'},p(`${batchPaused?'已暂停':playbackError?'请重听或逐句查看':audio&&!audio.paused?name+'正在说话':playbackController?'正在准备语音':'逐句查看'} · ${batchShown} / ${batchTurns().length}`,'form-note'),
            el('div',{class:'actions'},control(audio?(batchPaused?'继续播放':'暂停播放'):'播放对话',toggleBatch,'secondary small','pause-dialogue'),
              control(batchShown<batchTurns().length?'看下一句':view.status==='completed'?'查看预演结果':'开始回应',nextLine,'secondary small','next-dialogue'),control('从头重听',()=>playPartner(),'quiet-button','replay-dialogue')),speedControls()));
        }
        const controls=el('fieldset',{class:'practice-controls',...(locked||view.busy||capture.state==='stopping'?{disabled:''}:{})},el('legend',{class:'sr-only'},'练习操作'));
        const processing=locked||view.busy||capture.state==='stopping';
        const waiting=locked||view.busy?'正在等待回应…':capture.state==='stopping'?'正在准备发送…':playbackController?'正在准备播放…':null;
        const title=waiting??(listening()?'先听伙伴对话':capture.state==='preparing'?'正在准备录音…':capture.state==='requesting'?'正在开启麦克风…':capture.state==='recording'?'我在听，慢慢说':captureError?'录音还没开始':view.step==='choose'?'你们都喜欢哪种水果？':'轮到你啦');
        const cue=el('div',{class:'speaking-cue'},el('h2',{role:'status','aria-live':'polite'},title),p(listening()?'听完后轮到你回应，也可以逐句查看。':capture.state==='recording'?'说完后点击发送，最多 30 秒。':capture.state==='preparing'?'正在确认可以开始，请稍等。':capture.state==='requesting'?'如果浏览器询问，请允许使用麦克风；也可以取消。':locked||view.busy?'正在处理，请稍等。':captureError?'请先检查下方提示，再试一次。':view.step==='choose'?'选出你和小伙伴共同喜欢的水果，也可以开口告诉我。':capture.ready?'麦克风已就绪，点击后才开始录音。':'点击下面的按钮，开始说话吧！'));
        if(capture.state==='idle'&&!processing&&!listening()&&!captureError)cue.classList.add('is-idle');
        const recordButton=control(el('span',{class:'icon-label'},icon('microphone'),processing?'正在处理…':listening()?'正在听伙伴对话':capture.state==='preparing'?'正在准备录音…':capture.state==='requesting'?'正在开启麦克风…':capture.state==='recording'?'说完了，发送':'点击开始说话'),record,'record-primary','record');recordButton.disabled=preview||processing||['preparing','requesting'].includes(capture.state)||listening();
        if(tutorMode){if(processing||capture.state==='recording'||!recording)cue.querySelector('h2').textContent=waiting??(recording?'正在听你的问题':'想问老师什么？');if(!recording)cue.querySelector('p').textContent='当前情境已暂停，求助后点击“回到练习”继续。';if(!processing&&!recording)recordButton.querySelector('span').textContent='点击说出问题';}
        if(waiting)cue.querySelector('p').textContent=playbackController?'正在获取回复音频，请稍等。':pendingTranscript?'已识别，正在准备回应。':capture.state==='stopping'&&!locked?'正在整理刚才的录音，请稍等。':'正在发送并等待回应，请稍等；不会自动重复提交。';
        controls.append(cue,recordButton);
        if(captureError)controls.append(el('div',{class:'recording-error',role:'alert'},p(captureError),
          p(captureError.includes('未获允许')?'请在地址栏的网站设置中允许麦克风，再点击开始说话。':'检查设备连接与系统麦克风设置后，可以重新录制。','form-note'),
          el('a',{href:'/device-check',target:'_blank',rel:'noopener'},'检查麦克风与声音')));
        if(['preparing','requesting','recording'].includes(capture.state))controls.append(control('取消录音',()=>stopRecording(),'secondary','cancel-record'));
        const optionRow=el('div',{class:'practice-option-row'}),optionPanels=[];
        function selectOption(key){
          activeOption=key;
          for(const item of optionPanels){
            item.body.hidden=item.key!==key;
            item.toggle.setAttribute('aria-expanded',String(!item.body.hidden));
          }
        }
        function addOption(key,label,...contents){
          const body=el('section',{class:`practice-option-panel${key==='session'?' practice-session-menu':''}`,id:`practice-${key}-${id}`,'aria-label':label},...contents);
          const toggle=control(label,()=>preserveConversationPosition(()=>selectOption(activeOption===key?null:key)),'secondary practice-option-toggle',key);
          toggle.setAttribute('aria-controls',body.id);
          body.dataset.key=key;
          optionPanels.push({key,toggle,body});optionRow.append(toggle);
          const closeOnEscape=event=>{
            if(event.key!=='Escape'||body.hidden)return;
            event.preventDefault();event.stopPropagation();preserveConversationPosition(()=>selectOption(null));toggle.focus();
          };
          toggle.addEventListener('keydown',closeOnEscape);body.addEventListener('keydown',closeOnEscape);
          return body;
        }
        let skipAction;
        if(!recording&&!listening()){
          const help=el('div',{class:'actions tutor-quick-actions'},...[[ 'instruction','讲讲任务'],['keyword','给个关键词'],['starter','帮我开头'],['example','给个示范']].map(([kind,label])=>control(label,()=>act('help',{kind}), 'secondary small',`help-${kind}`)));
          const skip=control('先跳过这个目标',async()=>{if(await confirmAction('先跳过这个目标？','这个目标会保留为未完成，不会计入已达成的成果。'))await act('skip');},'quiet-button','skip');
          addOption('audio','听与语速',replayPartner??p('这段暂时没有可播放的语音。','form-note'),speedControls());
          if(tutorMode)controls.append(help);
          else{optionRow.append(control('问问老师',()=>switchTutor(true),'secondary practice-tutor-switch','tutor-mode'));skipAction=skip;}
        }
        if(listening())controls.disabled=true;
        tools.append(controls);
        const tutorBack=stage.querySelector('.practice-tutor-back');if(tutorBack)tutorBack.disabled=processing||capture.state!=='idle';
        const stop=control('结束本次练习',async()=>{
          if(locked||recording||view.busy||view.status!=='active')return;
          if(!await confirmAction('结束这次练习？','已发送的对话会保存在记录里，未完成的目标不会算作完成。如果想继续这次进度，请选“稍后继续”。'))return;
          if(disposed||locked||view.status!=='active')return;
          locked=true;stopRecording();stopPlayback();draw();
          try{const labels=view.stepLabels;view=await request(`sessions/${id}/stop`,{method:'POST',body:{},signal:controller.signal});view.stepLabels=labels;}
          catch(error){if(!disposed)actionError=practiceError(error);}
          finally{locked=false;if(!disposed)draw();}
        },'quiet-button','stop');stop.disabled=locked||recording||!!view.busy||view.status!=='active';
        if(!tutorMode)sessionOptions=addOption('session','练习选项',skipAction,...(!options.simulation?[el('a',{href:workspacePage().area,class:'practice-pause'},'稍后继续'),p('已发送的对话和进度会保留；未发送的录音会取消。','form-note')]:[]),stop);
        if(optionRow.children.length)controls.append(optionRow,...optionPanels.map(item=>item.body));
        selectOption(optionPanels.some(item=>item.key===activeOption)?activeOption:null);
      } else if(report) {
        stage.append(createPreviewReport(ui,{view,activity:options.activity,revision:options.courseRevision,status:simulationStatus(view),state:reportState,
          onShowContent:options.onShowContent,onFeedback:options.onFeedback,
          onRequestReview:view.canRequestLanguageReview===false?null:requestExpressionReview,reviewBusy:reviewInFlight||view.busy,reviewNotice,
          canReplay:f=>clip?.attemptId===f.attemptId&&!recording&&!locked,onReplay:replayClip,
          onReplayPartner:view.response.audioUrl&&(view.response.audioExpiresAt??view.expiresAt)>Date.now()?()=>playPartner():null}));
      } else {
        const review=practiceReview(view);
        const recommendation=reviewNextStep(view),recommended=recommendation.kind==='sentence'?recommendation.feedback:null;
        let nextAction=null;
        if(recommended)nextAction=el('section',{class:'practice-next'},el('h3',{},'这一句，再试试'),p(recommended.referenceText,'feedback-reference'),control('再练这一句',()=>rehearse(recommended),'','rehearse-primary'));
        else if(['task','next'].includes(recommendation.kind)&&view.availability?.canStart&&(!view.taskDueAt||Date.parse(view.taskDueAt)>Date.now())){
          const activity=recommendation.activity??view.taskProgress?.activities.find(a=>a.id===view.activityId);
          if(activity&&activity.ready!==false&&(!activity.activeSessionId||view.availability.canContinue!==false)){
            const key=JSON.stringify([view.taskId,activity,recommendation.kind]);
            if(nextActivityStart?.key!==key)nextActivityStart={key,node:activityStart(recommendation.kind==='task'?{...activity,activeSessionId:null}:activity,{id:view.taskId,progress:view.taskProgress},request,recommendation.kind==='task'?(view.learningReview?'再练整个情境':'再练这个情境'):recommendation.label,{primary:true,roleId:recommendation.kind==='task'?view.learnerRoleId:undefined})};
            nextAction=el('section',{class:'practice-next'},el('h3',{},recommendation.kind==='task'?(view.learningReview?'再完整练一次这个情境':'下一次，先把这个目标练好'):'准备好，进入下一个情境'),nextActivityStart.node);
          }
        }
        let result;
        if(view.learningReview){
          result=createLessonReview(ui,{view,state:lessonReviewState,onRehearse:rehearse,onReplay:replayClip,canReplay:s=>clip?.attemptId===s.id&&!recording&&!locked,
            actions:[nextAction??p('回到“我的练习”，查看当前可以开始的情境。'),options.onReturn?control('返回课程确认',options.onReturn,'secondary','finish'):el('a',{class:'button-link secondary',href:workspacePage().area,'data-focus':'finish'},'回到我的练习')]});
        }else{
        result=el('section',{class:'practice-outcome','aria-label':'这次练习回顾'},p(options.simulation?'学生体验 · 本次回顾':'本次练习','eyebrow'),el('h2',{},view.status==='completed'&&view.taskComplete!==false?'完成了，来看看这次的收获':'这次先练到这里'),
          p(view.status==='completed'&&view.taskComplete!==false?view.rehearsal?'这一句练完了，上次的任务记录也还在。':`你完成了「${view.activityTitle??view.courseTitle}」这个完整情境。`:'这次先练到这里，可以在下面查看已有的对话和反馈。'),
          el('div',{class:'practice-review-stats'},...[[(review.total?`${review.completed} / ${review.total}`:'—'),'沟通目标'],[String(view.outcome?.spoken??0),'语音表达'],[String(view.outcome?.help??0),'使用提示']].map(([value,label])=>el('div',{},el('strong',{},value),p(label)))),
          el('div',{class:'practice-review-grid'},
            el('section',{class:'practice-review-positive'},el('h3',{},review.positives.length?'这次做得好的':'本次记录'),review.empty?p(review.empty):null,...review.positives.map(item=>el('article',{},el('h4',{},item.title),p(item.text),item.example?p(item.inputMode==='audio'?'你说过 · 自动识别，可能有误':'你写过','review-evidence-label'):null,item.example?el('blockquote',{},item.example):null))),
            el('section',{class:'practice-review-improve'},el('h3',{},'下一次可以更好'),el('ul',{},...review.suggestions.map(text=>el('li',{},text))))),
          options.simulation?el('section',{class:'practice-review-verification'},el('h3',{},'课程验证'),p(simulationStatus(view).title),...(!view.simulation?.complete?simulationStatus(view).missing.map(text=>p(text)):[])):null,
          nextAction??p('回到“我的练习”，查看当前可以开始的情境。'),
          fold('outcome','查看练习次数',outcome(view.outcome)),options.onReturn?control('返回课程确认',options.onReturn,'secondary','finish'):el('a',{class:`button-link${nextAction?' secondary':''}`,href:workspacePage().area,'data-focus':'finish'},'回到我的练习'));
        if(view.completionEvidence?.length)result.append(fold('goals','查看沟通成果',...(view.resultVersion===1?[p(goalResultSummary(goalResultCounts(view.completionEvidence)))]:[]),...view.completionEvidence.map(g=>el('div',{},p(`${teachingGoalLabel(view,g)} · ${goalResultLabel(g)}`),...g.evidence.map(e=>p(`${e.inputMode==='audio'?'说':'打字'}：${e.text}`)),g.help?p(`用过 ${g.help} 次提示`):null))));
        if(view.feedbackCoverage?.spoken)result.append(p(`共 ${view.feedbackCoverage.spoken} 次语音表达，其中 ${view.feedbackCoverage.obtained} 次已获得发音参考；反馈还在准备或暂不可用，也可以继续练习。`,'form-note'));
        const highlight=review.positives.find(item=>item.example);
        const firstDetails=result.querySelector('.practice-review-stats');
        result.insertBefore(el('div',{class:'practice-takeaway'},highlight?el('div',{},p(highlight.inputMode==='audio'?'记住你说过的这一句 · 自动识别，可能有误':'记住你写过的这一句','eyebrow'),el('blockquote',{},highlight.example)):null,p(review.suggestions[0])),firstDetails);
        const learningDetails=fold('learning-details','查看完整练习回顾',firstDetails,result.querySelector('.practice-review-grid'),result.querySelector('[data-key=outcome]'),result.querySelector('[data-key=goals]'));
        result.append(learningDetails);
        }
        // Put the actual result first. Activity/role structure remains available on demand.
        const structure=fold('practice-details','查看活动与角色',rail,...[...stage.children].filter(n=>n.classList.contains('practice-identity')||n.classList.contains('art-background')));
        stage.prepend(result);stage.append(structure);
        if((view.outcome?.spoken??0)+(view.outcome?.written??0)>0)stage.append(fold('last-response','回看小伙伴最后一句',partnerScene));
      }
      const feedbackList=el('div',{class:'practice-feedback'});
      const expandedFeedback=new Set([...feedbackBody.querySelectorAll('.feedback-card')].filter(card=>card.querySelector('details')?.open).map(card=>card.dataset.attemptId));
      for(const feedback of view.feedback??[]) {
        const canReplay=clip?.attemptId===feedback.attemptId&&!recording&&!locked;
        const card=feedbackCard(feedback,{canReplay,rehearse:!active&&feedback.canRehearse?()=>rehearse(feedback):null});card.dataset.attemptId=feedback.attemptId;
        if(expandedFeedback.has(feedback.attemptId)&&card.querySelector('details'))card.querySelector('details').open=true;
        if(canReplay)card.append(control('回听这段录音',replayClip));feedbackList.append(card);
      }
      const feedbackFocus=feedbackBody.contains(document.activeElement)?document.activeElement?.dataset.focus:null;
      feedbackBody.replaceChildren(feedbackList,...(!clip?[p(view.recording?'留存的作业录音可以在练习回顾中播放。':'想再听听自己的发音，可以重新录一句。','form-note')]:[]));
      const sessionExtras=sessionOptions??tools;
      if(!report&&!tutorMode&&feedbackList.children.length&&(active||!view.learningReview)){feedbackLaunch.textContent=`发音反馈 · ${feedbackList.children.length} 段`;feedbackLaunch.disabled=recording||locked||!!view.busy;sessionExtras.append(feedbackLaunch);}
      if(feedbackDialog.open&&feedbackFocus){const target=[...feedbackBody.querySelectorAll('[data-focus]')].find(node=>node.dataset.focus===feedbackFocus);(target??feedbackDialog.querySelector('h2')).focus({preventScroll:true});}
      if(!report&&!tutorMode&&clip&&!recording&&!locked&&!(view.feedback??[]).some(f=>f.attemptId===clip.attemptId))sessionExtras.append(control('回听刚才的录音',replayClip,'secondary'));
      if(!active&&!report){
        if(view.recording&&!station)stage.append(studentRecordingPlayer(ui,view.recording,`/api/recordings/${current().tenant.id}/self/${view.recording.id}`));
        const history=transcript(view,loadArt);history.dataset.key='conversation';history.open=openDetails.has('conversation');history.querySelector('summary').dataset.focus='conversation';stage.append(history);
      }
      if((previouslyFocused||pendingFocus)&&focusKey){const target=[...panel.querySelectorAll('[data-focus]')].find(n=>n.dataset.focus===(!active&&pendingFocus?'finish':focusKey));if(target&&!target.matches(':disabled')){target.focus({preventScroll:true});pendingFocus=false;}}
    }
    draw();
    pollTimer=setInterval(async()=>{if(disposed||locked||reviewInFlight||pollInFlight||Date.now()<pollRetryAt)return;pollInFlight=true;const pollRevision=view.revision,pollStatus=view.status;try{
      if(station)await api('/api/station/context',{anonymous:true,signal:controller.signal});
      const pending=view.feedback?.some(f=>f.status==='pending');
      if(view.status!=='active'&&!pending&&!view.busy){if(!station)clearInterval(pollTimer);return;}
      if(view.status==='active')await check();
      if((view.busy||pending)&&!locked&&capture.state==='idle'){
        const revision=view.revision,updated=await request(`sessions/${id}`,{signal:controller.signal});
        if(!disposed&&!locked&&!reviewInFlight&&capture.state==='idle'&&view.revision===revision&&updated.revision>=revision){view=updated;draw();await autoPlayResponse();}
      }
      pollFailures=0;pollRetryAt=0;
      if(pollNotice&&!disposed){pollNotice='';draw();}
    }catch(error){
      // A check started while active may return after the final answer. Do not
      // replace a newer completed view with that stale access failure.
      if(disposed||locked||view.revision!==pollRevision||view.status!==pollStatus)return;
      if(error.status===429||error.status>=500||!error.status&&!error.code){
        pollFailures++;pollRetryAt=Date.now()+Math.min(60000,2000*2**Math.min(pollFailures,5));
        pollNotice='连接暂时不稳定，正在帮你恢复，请稍等。';draw();return;
      }
      clear();panel.classList.add('practice-unavailable');panel.replaceChildren(el('div',{class:'practice-recovery'},el('h2',{},'练习已暂停'),p(practiceError(error)),options.onReturn?button('返回课程确认',options.onReturn):el('a',{href:workspacePage().area},'返回我的练习')));
    }finally{pollInFlight=false;}},2000);
    if(options.autoplay===false)autoAudioUrl=view.response.audioUrl;
    else if(view.status==='active')await autoPlayResponse();
  }
  async function station() {
    clear();const main=el('main',{id:'main',class:'learning-main'}),header=el('header',{class:'learning-header'});document.querySelector('#app').replaceChildren(el('div',{class:'learning-shell'},header,main));
    const mark=generation;
    try {
      const data=await api('/api/station/context',{anonymous:true});
      if(mark!==generation||document.hidden)return;
      header.append(el('a',{class:'brand',href:'/station'},'开口小伙伴'),el('div',{class:'actions'},p(`当前学生 · ${data.student.displayName}`),button('交还老师',async()=>{clear();await api('/api/station/exit',{method:'POST',body:{},anonymous:true});navigateWorkspace('/login');},'secondary')));
      if(query.has('session'))header.append(el('a',{href:'/station',class:'exit-practice'},'返回我的练习'));
      if(!query.has('session'))main.append(heading(data.organization,`你好，${data.student.displayName}`,data.className));
      await learner(main,data);
      const privacy=disclosure('共享设备与录音说明',p(`本次使用至 ${dateText(data.expiresAt)}。换人前，请先交还老师。`),p('录音用于本次练习的转写与发音反馈，离开页面将取消未发送的录音。需要停止授权时，请交还老师处理。'));privacy.classList.add('learning-privacy');main.append(privacy);
    } catch(error){if(document.hidden||!main.isConnected)return;main.append(el('h1',{},'暂时无法打开学生练习'),p(practiceError(error,'load')),button('重新连接',()=>render()),el('a',{href:'/login'},'返回登录'));}
  }
  const studentPage=()=>['/learn','/station'].includes(workspacePage().area);
  function suspendPage(){
    clear();
    if(!studentPage())return;
    resumePending=true;resumeStarted=false;
    document.querySelector('#app').replaceChildren(el('main',{id:'main',class:'learning-main'},p('返回后将确认身份并读取练习进度。','form-note')));
  }
  function resumePage(){if(studentPage()&&resumePending&&!resumeStarted&&!document.hidden){resumeStarted=true;document.querySelector('#app').replaceChildren(el('main',{id:'main',class:'learning-main'},p('正在确认身份并读取练习进度…','form-note')));return render();}}
  window.addEventListener('pagehide',suspendPage);
  window.addEventListener('pageshow',event=>{if(event.persisted)return resumePage();});
  document.addEventListener('visibilitychange',()=>{if(!studentPage())return;if(document.hidden)suspendPage();else return resumePage();});
  return {platform,assignments,learner,station,practice,clear,pause:()=>pausePlayback()};
}
