import {workspacePage,navigateWorkspace} from './workspace-routes.js';
import { createDesignHelpers } from './workspace-design.js';
const states={open:'待处理',in_progress:'处理中',awaiting_verification:'待核对',resolved:'已解决',no_change:'暂不修订'};
const categories={material:'材料与来源',goals:'任务目标',interaction:'互动逻辑',feedback:'反馈说明'};
export function createIssueViews(ui){
  const {el,p,button,field,form,section,heading,api,current,render,notice,dateText}=ui;
  const {disclosure,confirmAction,searchableList,empty}=createDesignHelpers({el,p});
  const area=()=>workspacePage().area==='/admin'?'platform':workspacePage().area==='/org'?'org':'teach';
  const base=()=>area()==='platform'?'/api/platform/course-issues':`/api/${area()}/${current().tenant.id}/course-issues`;
  const content=()=>base().replace(/course-issues$/u,'content');
  const route=id=>`${workspacePage().area}?view=issues${id?`&issue=${id}`:''}`;
  const bound=()=>{let previous,id;return body=>{const value=JSON.stringify(body);if(value!==previous){previous=value;id=crypto.randomUUID();}return{...body,requestId:id};};};
  const words=(label,name='note')=>{const id=crypto.randomUUID();return el('div',{class:'form-field'},el('label',{for:id},label),el('textarea',{id,name,rows:'4',maxlength:'2000',minlength:'10',required:''}));};
  const check=(label,name='confirmed')=>el('label',{class:'check-field'},el('input',{type:'checkbox',name,value:'yes',required:''}),label);
  function reportForm({publicationId,activities=[],activityId=null,recipient=null}){
    const send=bound(),scopeNote=p(`${recipient==='platform'?'本次提交给平台内容队列。':recipient==='institution'?'本次提交给本机构内容负责人。':'机构私有课由本机构处理，公共课交平台内容队列。'}提交后可在“课程问题”查看进度和结果。`,'form-note');
    return disclosure('课程有问题',scopeNote,p('请描述课程怎样复现这个问题，不填写学生姓名或原话，不附录音。学生的发音和练习表现请在课堂中单独反馈。'),form('提交课程问题',[
      field('问题类型','category',{choices:Object.entries(categories)}),field('对应情境','activityId',{choices:[['','本课时全部内容'],...activities.map(a=>[a.id,a.title])],required:undefined,value:activityId??''}),
      field('问题概述','title',{maxlength:'120',placeholder:'例如：这个提问不能推进活动'}),words('如何复现？期望发生什么？','reproduction'),check('以上说明不包含学生姓名、原话或录音。','privacyConfirmed')
    ],async data=>{const result=await api(base(),{method:'POST',body:send({publicationId,activityId:data.activityId||null,category:data.category,title:data.title,reproduction:data.reproduction,privacyConfirmed:data.privacyConfirmed==='yes'})});navigateWorkspace(route(result.id));}));
  }
  async function view(main){
    const id=new URLSearchParams(workspacePage().query).get('issue');document.title='课程问题 · 开口小伙伴';
    main.append(heading('教学内容','课程问题','跟进课程问题的处理、修订和实际核对结果。'));
    if(id)return detail(main,id);
    const data=await api(base()),list=section('问题与处理结果',p(area()==='platform'?'这里接收公共课程问题。机构私有课的问题由所属机构处理。':'这里显示本机构提交的问题和本机构接收的待处理问题。公共课交平台，私有课留在本机构。','form-note'));
    searchableList(list,{label:'查找课程问题',placeholder:'课程、问题或处理状态',rows:data.items.map(i=>({text:`${i.title} ${i.courseTitle} ${states[i.state]}`,tags:[i.state,i.updated?'updated':'read'],
      node:el('article',{class:'member'},el('div',{class:'member-head'},el('h2',{},i.title),el('span',{class:'badge'},states[i.state])),p(`${i.courseTitle} · 修订 ${i.courseRevision} · ${i.activityTitle}`),
        p(`${i.recipient==='platform'?'平台内容队列':'本机构内容队列'} · ${i.claimed?'已有负责人处理':'待负责人认领'} · ${dateText(i.updatedAt)}`,'form-note'),i.updated?p('有新的处理进度','step-note'):null,el('a',{href:route(i.id)},'查看进度与结果 →'))})),filters:[['all','全部'],['open','待处理'],['in_progress','处理中'],['awaiting_verification','待核对'],['updated','新进度'],['resolved','已解决']]});
    if(!data.items.length)list.append(empty('还没有课程问题','可从已发布课程预览或班级报告提交。'));
    if(data.items.length===200)list.append(p('显示最近 200 项。','form-note'));
    main.append(list);
  }
  async function detail(main,id){
    const d=await api(`${base()}/${id}`);await api(`${base()}/${id}/read`,{method:'POST',body:{version:d.version}});
    const cap=d.capabilities,url=`${base()}/${id}`,send=bound();
    const act=async(action,body={})=>{await api(`${url}/${action}`,{method:'POST',body:send({version:d.version,...body})});await render();notice('处理进度已保存。');};
    const edit=(label,action,description,extra=[])=>disclosure(label,description?p(description):null,form(label,[words('具体检查或处理说明'),...extra],async data=>act(action,{note:data.note})));
    main.append(el('a',{href:route()},'← 课程问题'),section(d.title,p(states[d.state],'step-note'),p(`${d.courseTitle} · 修订 ${d.courseRevision} · ${d.activityTitle} · ${categories[d.category]}`),
      p(d.recipient==='platform'?'接收范围：平台内容队列。此问题未自动开放本机构的学生记录。':'接收范围：本机构内容负责人。'),p(d.reproduction),el('a',{href:`${workspacePage().area}?view=published&publication=${d.publicationId}`},'查看原发布版本')));
    if(d.needsEvidence&&cap.respond)main.append(p('负责人需要更多复现说明，请在下方补充；不要发送学生原话或录音。','step-note'));
    if(d.resolutionNote){const result=section('处理说明',p(d.resolutionNote),p(d.impact,'form-note'));
      if(d.replacement)result.append(p(`关联修订版：${d.replacement.title} · 修订 ${d.replacement.revision}${d.replacement.assignable?' · 可布置':' · 暂不可新使用'}`),el('a',{href:`${workspacePage().area}?view=published&publication=${d.replacement.id}`},'查看修订后的课程'));
      main.append(result);
    }
    if(!cap.writable)main.append(p('机构服务暂不可用，问题和处理记录仍已保留。','step-note'));
    if(cap.writable&&cap.handle&&['open','in_progress'].includes(d.state)){
      if(!d.claimed||d.state==='open')main.append(button('认领并处理',()=>act('claim')));
      else if(d.claimedByMe)main.append(p('当前由你处理这个问题。','form-note'));
      else if(cap.manage)main.append(disclosure('接手这个问题',form('确认接手',[words('接手原因')],async data=>{if(await confirmAction('接手这个问题？','原负责人的处理记录会保留，后续由你继续核对。','确认接手'))await act('claim',{takeover:true,note:data.note});})));
    }
    if(cap.writable&&cap.handle&&d.claimedByMe&&d.state==='in_progress'){
      main.append(edit('请提交者补充说明','requestEvidence','说明需要补充哪些操作步骤，不要求上传学生原话或录音。'));
      if(cap.revise){
        main.append(...[disclosure('准备本课修订',p('关联本课的新修订草稿，修改后仍需预演、审核和发布。'),button('创建或打开关联修订',async()=>{const result=await api(`${url}/revision`,{method:'POST',body:send({version:d.version,confirmed:true})});navigateWorkspace(`${workspacePage().area}?view=authoring&draft=${result.draftId}&issue=${id}`);})),
          d.revisionDraftId?el('a',{href:`${workspacePage().area}?view=authoring&draft=${d.revisionDraftId}&issue=${id}`},'继续审阅关联草稿'):null,
          d.revisionJobId?el('a',{href:`${workspacePage().area}?view=authoring&job=${d.revisionJobId}&issue=${id}`},'查看新来源制作进度'):null].filter(Boolean));
        const selections=await api(content().replace(/content$/u,'materials/selections'));
        const choices=selections.filter(s=>s.state==='active').map(s=>[s.id,`${s.title} · 修订 ${s.revision} · 第 ${s.pages.join('、')} 页`]);
        if(choices.length)main.append(disclosure('改用新来源重新制作',p('新来源会生成关联课程草稿，不复制已撤销材料的旧方案。原课程和原任务保留，制作后仍需预演、审核和发布。'),form('使用新来源制作',[
          field('选用新材料','selectionId',{choices}),words('这次修订希望解决什么？','instructions'),check('已核对来源和制作要求，确认发起新的制作作业。')
        ],async data=>{const result=await api(`${url}/revision`,{method:'POST',body:send({version:d.version,selectionId:data.selectionId,instructions:data.instructions,confirmed:data.confirmed==='yes'})});navigateWorkspace(`${workspacePage().area}?view=authoring&job=${result.jobId}&issue=${id}`);})));else main.append(p('需要换来源时，请先在课件材料中选用有效页面，再回到这里制作。','form-note'));
      }else main.append(p('准备修订须有编课权限。请联系内容管理者安排编写者或接手此问题。','form-note'));
      const releases=(await api(`${content()}/publications`)).items.filter(p=>p.id!==d.publicationId&&(p.draftId===d.revisionDraftId||p.draftId===undefined)&&p.state==='active');
      const verification=disclosure('提交处理结果供核对',form('提交待核对结果',[
        field('处理方式','kind',{choices:[['revision','已修订并发布'],['explanation','给出具体解释']]}),
        field('关联已发布修订版（修订时必选）','replacementPublicationId',{choices:[['','选择已审核发布的修订版'],...releases.map(p=>[p.id,`${p.title} · 修订 ${p.revision}`])],required:undefined}),words('修订了什么？应怎样重新核对？')
      ],async data=>act('verification',{kind:data.kind,note:data.note,...(data.kind==='revision'?{replacementPublicationId:data.replacementPublicationId}:{})})));
      main.append(verification,edit('说明暂不修订的原因','noChange','请说明核对结论和课堂建议。不能只填写“已收到”。'));
    }
    if(cap.writable&&cap.respond&&['open','in_progress','awaiting_verification'].includes(d.state))main.append(disclosure('补充复现说明',form('保存补充说明',[words('补充的操作步骤'),check('补充说明不包含学生姓名、原话或录音。','privacyConfirmed')],async data=>act('supplement',{note:data.note,privacyConfirmed:data.privacyConfirmed==='yes'}))));
    if(cap.writable&&cap.respond&&d.state==='awaiting_verification')main.append(section('核对处理结果',p('请按上方步骤检查修订或解释。只有你确认解决，问题才会关闭；仍有问题会退回处理中。'),form('保存核对结果',[
      field('核对结果','accepted',{choices:[['yes','已解决'],['no','仍有问题']]}),words('实际核对的步骤和结果'),check('已实际核对，确认以上结果。')
    ],async data=>act('verify',{accepted:data.accepted==='yes',note:data.note,confirmed:data.confirmed==='yes'}))));
    if(cap.writable&&cap.respond&&['resolved','no_change'].includes(d.state))main.append(edit('仍有问题，重新提出','reopen','原处理和核对记录保留，请说明还存在哪些问题。'));
    main.append(disclosure('查看处理记录',...d.history.map(e=>el('article',{class:'result-row'},p(`${e.side==='handler'?'内容负责人':'提交机构'} · ${dateText(e.created_at)}`,'form-note'),p(e.note)))),button('刷新处理进度',()=>location.reload(),'secondary'));
  }
  return{view,reportForm};
}
