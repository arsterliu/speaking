import { randomUUID,createHash } from 'node:crypto';
import { createCoursePublication } from './course-publication.mjs';
import { createCourseAuthoring } from './course-authoring.mjs';
import { createContentMaterials } from './content-materials.mjs';
import { within,learningAudit } from './learning-catalog.mjs';
import { shape,text,uuid,stableJson } from './authoring-contract.mjs';
import { requireValue } from './errors.mjs';

const hash=v=>createHash('sha256').update(stableJson(v)).digest('hex');
const categories=['material','goals','interaction','feedback'];
const note=value=>{const n=text(value,2000);requireValue(n.length>=10,'ISSUE_NOTE_REQUIRED','请说明检查步骤、具体结论或需要补充的内容，至少 10 个字。');return n;};
export function createCourseIssues(database,{publication,materials,models,now=Date.now,courseFormat='complete-scene-v1'}={}) {
  const scope=(tx,actor,tenant)=>createCoursePublication(within(tx),{now}).access(actor,tenant);
  const transaction=work=>database.transaction(work);
  const manager=ctx=>ctx.manager||ctx.canReview||ctx.canPublish;
  function rights(ctx,r){const handler=r.handler_tenant_id===ctx.tenant&&manager(ctx),reporter=r.origin_tenant_id===ctx.tenant&&(r.created_by===ctx.actor||ctx.manager);return{handle:!!handler,respond:!!reporter,manage:ctx.manager,revise:!!handler&&ctx.canAuthor,writable:ctx.writable};}
  async function issue(tx,ctx,id,lock=false){
    const r=(await tx.query(`SELECT i.*,p.draft_id AS base_draft_id,p.revision AS base_revision,p.snapshot->'proposal'->>'title' AS course_title,p.snapshot->'proposal'->'activities' AS activities
      FROM speaking.course_issues i JOIN speaking.course_publications p ON p.id=i.publication_id
      WHERE i.id=$1 AND (i.origin_tenant_id IS NOT DISTINCT FROM $2::uuid OR i.handler_tenant_id IS NOT DISTINCT FROM $2::uuid) ${lock?'FOR UPDATE OF i':''}`,[uuid(id),ctx.tenant])).rows[0];
    requireValue(r,'ISSUE_NOT_FOUND','课程问题不存在或无权查看。',404);return r;
  }
  async function repeated(tx,ctx,requestId,fingerprint){
    uuid(requestId);await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`course-issue:${ctx.actor}:${requestId}`]);
    const prior=(await tx.query('SELECT * FROM speaking.course_issue_events WHERE actor_id=$1 AND request_id=$2',[ctx.actor,requestId])).rows[0];
    if(prior){requireValue(prior.fingerprint===fingerprint,'REQUEST_CONFLICT','请求内容已改变，请核对后重新提交。',409);return prior.response;}
  }
  async function event(tx,ctx,r,input,action,side,message,result){
    await tx.query('INSERT INTO speaking.course_issue_events(id,issue_id,actor_id,request_id,fingerprint,action,version,side,note,response) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)',[randomUUID(),r.id,ctx.actor,input.requestId,hash({tenant:ctx.tenant,id:r.id,action,input}),action,result.version,side,message,JSON.stringify(result)]);
    await learningAudit(tx,ctx.actor,ctx.tenant,`course_issue.${action}`,r.id,{version:result.version});return result;
  }
  async function create(actor,tenant,input){
    shape(input,['requestId','publicationId','activityId','category','title','reproduction','privacyConfirmed']);uuid(input.publicationId);text(input.title,120);note(input.reproduction);
    requireValue(categories.includes(input.category)&&input.privacyConfirmed===true,'ISSUE_INVALID','请选择问题类型，并确认说明中不包含学生姓名、原话或录音。');
    return transaction(async tx=>{
      const ctx=await scope(tx,actor,tenant);requireValue(ctx.writable,'CONTENT_UNAVAILABLE','机构暂不可提交新问题，已有记录保留。',409);
      const p=await createCoursePublication(within(tx),{now}).published(actor,tenant,input.publicationId);
      const fingerprint=hash({tenant,id:null,action:'created',input}),prior=await repeated(tx,ctx,input.requestId,fingerprint);if(prior)return prior;
      const raw=(await tx.query('SELECT * FROM speaking.course_publications WHERE id=$1',[p.id])).rows[0];
      const activity=input.activityId||null;requireValue(!activity||raw.snapshot.proposal.activities.some(a=>a.id===activity),'ISSUE_INVALID','请选择这个发布版本中的活动。');
      const id=randomUUID();await tx.query('INSERT INTO speaking.course_issues(id,publication_id,origin_tenant_id,handler_tenant_id,created_by,activity_id,category,title,reproduction) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[id,p.id,tenant,raw.owner_tenant_id,actor,activity,input.category,input.title.trim(),input.reproduction.trim()]);
      const result={id,version:1,state:'open',recipient:raw.owner_tenant_id===null?'platform':'institution'};
      // Creation fingerprints use null id, since the client has no id yet.
      await tx.query('INSERT INTO speaking.course_issue_events(id,issue_id,actor_id,request_id,fingerprint,action,version,side,note,response) VALUES($1,$2,$3,$4,$5,\'created\',1,\'reporter\',$6,$7::jsonb)',[randomUUID(),id,actor,input.requestId,fingerprint,'已提交课程问题；未自动附加学习明细。',JSON.stringify(result)]);
      await learningAudit(tx,actor,tenant,'course_issue.created',id,{recipient:result.recipient});return result;
    });
  }
  async function dto(tx,ctx,r,detail=false){
    const cap=rights(ctx,r),seen=(await tx.query('SELECT version FROM speaking.course_issue_reads WHERE issue_id=$1 AND actor_id=$2',[r.id,ctx.actor])).rows[0]?.version??0;
    const output={id:r.id,publicationId:r.publication_id,courseTitle:r.course_title,courseRevision:r.base_revision,activityId:r.activity_id,activityTitle:r.activities.find(a=>a.id===r.activity_id)?.title??'整节课程',
      category:r.category,title:r.title,state:r.state,version:r.version,recipient:r.handler_tenant_id===null?'platform':'institution',
      updated:seen<r.version,createdAt:r.created_at,updatedAt:r.updated_at,claimed:!!r.claimed_by,claimedByMe:r.claimed_by===ctx.actor,needsEvidence:r.needs_evidence,
      resolutionKind:r.resolution_kind,resolutionNote:r.resolution_note,replacementPublicationId:r.replacement_publication_id,capabilities:cap};
    if(detail){
      output.reproduction=r.reproduction;
      output.history=(await tx.query('SELECT action,version,side,note,created_at FROM speaking.course_issue_events WHERE issue_id=$1 ORDER BY version',[r.id])).rows;
      if(cap.handle){const j=r.revision_job_id?(await tx.query('SELECT status,target_draft_id FROM speaking.authoring_jobs WHERE id=$1',[r.revision_job_id])).rows[0]:null;
        output.revisionDraftId=r.revision_draft_id??j?.target_draft_id??null;output.revisionJobId=r.revision_job_id;output.revisionJobStatus=j?.status??null;}
      if(r.replacement_publication_id){const p=await createCoursePublication(within(tx),{now}).published(ctx.actor,ctx.tenant,r.replacement_publication_id);output.replacement={id:p.id,title:p.title,revision:p.revision,state:p.state,assignable:p.assignable};}
      output.impact=r.replacement_publication_id?'新布置可使用修订版；原任务、学生成果与分数保留原版本，请核对后重新布置。':'原任务和学生成果保留；请按处理说明决定是否需要调整课堂安排。';
    }
    return output;
  }
  async function list(actor,tenant){return transaction(async tx=>{const ctx=await scope(tx,actor,tenant);
    const ids=(await tx.query('SELECT id FROM speaking.course_issues WHERE origin_tenant_id IS NOT DISTINCT FROM $1::uuid OR handler_tenant_id IS NOT DISTINCT FROM $1::uuid ORDER BY updated_at DESC,id DESC LIMIT 200',[tenant])).rows;
    const items=[];for(const {id}of ids)items.push(await dto(tx,ctx,await issue(tx,ctx,id)));return{items,canHandle:manager(ctx),updates:items.filter(i=>i.updated).length};
  });}
  async function detail(actor,tenant,id){return transaction(async tx=>{const ctx=await scope(tx,actor,tenant);return dto(tx,ctx,await issue(tx,ctx,id),true);});}
  async function read(actor,tenant,id,input){shape(input,['version']);return transaction(async tx=>{const ctx=await scope(tx,actor,tenant);
    const r=await issue(tx,ctx,id);requireValue(Number.isSafeInteger(input.version)&&input.version>=1&&input.version<=r.version,'ISSUE_CHANGED','问题版本已变化，请刷新。',409);
    await tx.query('INSERT INTO speaking.course_issue_reads VALUES($1,$2,$3) ON CONFLICT(issue_id,actor_id) DO UPDATE SET version=GREATEST(speaking.course_issue_reads.version,excluded.version)',[id,actor,input.version]);return{ok:true};
  });}
  async function mutate(actor,tenant,id,input,action,work){
    return transaction(async tx=>{const ctx=await scope(tx,actor,tenant);requireValue(ctx.writable,'CONTENT_UNAVAILABLE','当前暂不可处理问题，记录仍已保留。',409);const fingerprint=hash({tenant,id,action,input}),prior=await repeated(tx,ctx,input.requestId,fingerprint);
      const r=await issue(tx,ctx,id,true);if(prior)return prior;
      requireValue(Number.isSafeInteger(input.version)&&r.version===input.version,'ISSUE_CHANGED','问题已被更新，请刷新后处理。',409);
      const result=await work(tx,ctx,r,rights(ctx,r));
      await tx.query('UPDATE speaking.course_issues SET version=version+1,updated_at=$2 WHERE id=$1',[id,new Date(now())]);
      return event(tx,ctx,r,input,action,result.side,result.note,{id,version:r.version+1,...result.value});
    });
  }
  const handler=(ctx,r,cap)=>{requireValue(cap.handle,'ISSUE_FORBIDDEN','此问题由接收范围内的内容负责人处理。',403);requireValue(r.claimed_by===ctx.actor,'ISSUE_NOT_CLAIMED','请先认领这个问题；其他负责人处理时需明确接手。',409);};
  async function claim(actor,tenant,id,input){shape(input,['requestId','version','takeover','note']);return mutate(actor,tenant,id,input,'claimed',async(tx,ctx,r,cap)=>{
    requireValue(cap.handle,'ISSUE_FORBIDDEN','需要本接收范围内的内容处理权限。',403);requireValue(['open','in_progress'].includes(r.state),'ISSUE_CHANGED','当前问题不能认领。',409);
    requireValue(!r.claimed_by||r.claimed_by===actor||ctx.manager&&input.takeover===true,'ISSUE_CLAIMED','已有负责人处理，请由有权管理者确认接手。',409);
    const message=r.claimed_by&&r.claimed_by!==actor?note(input.note):'内容负责人已认领，开始核对问题。';
    await tx.query("UPDATE speaking.course_issues SET state='in_progress',claimed_by=$2 WHERE id=$1",[id,actor]);return{side:'handler',note:message,value:{state:'in_progress'}};
  });}
  async function supplement(actor,tenant,id,input){shape(input,['requestId','version','note','privacyConfirmed']);const message=note(input.note);requireValue(input.privacyConfirmed===true,'ISSUE_INVALID','请确认补充说明不包含学生姓名、原话或录音。');return mutate(actor,tenant,id,input,'supplemented',async(tx,ctx,r,cap)=>{
    requireValue(cap.respond,'ISSUE_FORBIDDEN','请由提交者或其机构管理者补充说明。',403);requireValue(['open','in_progress','awaiting_verification'].includes(r.state),'ISSUE_CHANGED','请先重新打开已结束的问题。',409);
    await tx.query('UPDATE speaking.course_issues SET needs_evidence=false WHERE id=$1',[id]);return{side:'reporter',note:message,value:{state:r.state}};
  });}
  async function requestEvidence(actor,tenant,id,input){shape(input,['requestId','version','note']);const message=note(input.note);return mutate(actor,tenant,id,input,'evidence_requested',async(tx,ctx,r,cap)=>{
    handler(ctx,r,cap);requireValue(r.state==='in_progress','ISSUE_CHANGED','当前问题不能请求补充。',409);await tx.query('UPDATE speaking.course_issues SET needs_evidence=true WHERE id=$1',[id]);return{side:'handler',note:message,value:{state:r.state}};
  });}
  async function revision(actor,tenant,id,input){shape(input,['requestId','version','selectionId','instructions','confirmed']);requireValue(input.confirmed===true,'ISSUE_CONFIRM_REQUIRED','请确认修订方式；新来源制作会按当前配置发起新的制作作业。');
    return mutate(actor,tenant,id,input,'revision_started',async(tx,ctx,r,cap)=>{
      handler(ctx,r,cap);requireValue(r.state==='in_progress'&&ctx.canAuthor,'ISSUE_FORBIDDEN','请由获编课权限的处理人准备修订。',403);
      let draftId=null,jobId=null,message;
      if(input.selectionId){
        uuid(input.selectionId);const instructions=note(input.instructions);
        // New source starts an independent generation. Never copy a revoked
        // source's proposal or student dialogue into the model request.
        const localMaterials=createContentMaterials(within(tx),{autoRun:false,now}),localPublication=createCoursePublication(within(tx),{now});
        const localModels={snapshot:async()=>Object.fromEntries((await tx.query('SELECT purpose,connection_id FROM speaking.authoring_bindings')).rows.map(r=>[r.purpose,r.connection_id]))};
        const authoring=createCourseAuthoring(within(tx),{courseFormat,materials:localMaterials,models:localModels,publication:localPublication,autoRun:false,now});
        try{const j=await authoring.create(actor,tenant,{requestId:input.requestId,selectionId:input.selectionId,goal:instructions.slice(0,500)});jobId=j.id;}finally{await authoring.close();await localMaterials.close();}
        message='已从新来源建立关联制作作业，旧发布版和旧任务保留。仍须预演、审核和发布。';
      }else{
        const local=createCoursePublication(within(tx),{now}),d=await local.detail(actor,tenant,r.base_draft_id);requireValue(d.capabilities.edit,'ISSUE_FORBIDDEN','请由该课程编写者、协作者或内容管理者修订。',403);
        if(d.revision===r.base_revision){const result=await local.createRevision(actor,tenant,d.id,{requestId:input.requestId,revision:d.revision});draftId=result.draftId;}
        else{requireValue(d.revision>r.base_revision,'ISSUE_CHANGED','课程当前修订不匹配。',409);await local.sourceForEditor(actor,tenant,d.id);draftId=d.id;}
        message='已关联本课的新修订草稿。修改后须重新预演、审核和发布，旧任务不变。';
      }
      await tx.query('INSERT INTO speaking.course_revision_links(id,issue_id,base_publication_id,draft_id,job_id,created_by) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),id,r.publication_id,draftId,jobId,actor]);
      await tx.query('UPDATE speaking.course_issues SET revision_draft_id=$2,revision_job_id=$3 WHERE id=$1',[id,draftId,jobId]);
      return{side:'handler',note:message,value:{state:r.state,draftId,jobId}};
    });
  }
  async function verification(actor,tenant,id,input){shape(input,['requestId','version','kind','note','replacementPublicationId']);const message=note(input.note);requireValue(['revision','explanation'].includes(input.kind),'ISSUE_INVALID','请选择修订或具体解释。');return mutate(actor,tenant,id,input,'verification_requested',async(tx,ctx,r,cap)=>{
    handler(ctx,r,cap);requireValue(r.state==='in_progress','ISSUE_CHANGED','请先处理这个问题。',409);let replacement=null;
    if(input.kind==='revision'){
      replacement=uuid(input.replacementPublicationId);const p=await createCoursePublication(within(tx),{now}).published(actor,tenant,replacement);requireValue(p.assignable&&p.id!==r.publication_id,'ISSUE_REVISION_REQUIRED','请关联已经审核发布且可使用的修订版。',409);
      const raw=(await tx.query('SELECT * FROM speaking.course_publications WHERE id=$1',[replacement])).rows[0];
      const linked=(await tx.query(`SELECT 1 FROM speaking.course_revision_links l LEFT JOIN speaking.authoring_jobs j ON j.id=l.job_id WHERE l.issue_id=$1 AND COALESCE(l.draft_id,j.target_draft_id)=$2`,[id,raw.draft_id])).rows.length;
      requireValue(linked&&raw.owner_tenant_id===r.handler_tenant_id&&(raw.draft_id!==r.base_draft_id||raw.revision>r.base_revision),'ISSUE_REVISION_REQUIRED','修订版必须来自这个问题的关联草稿，且保持原使用范围。',409);
    }else requireValue(!input.replacementPublicationId,'ISSUE_INVALID','说明类处理不应关联无关版本。');
    await tx.query("UPDATE speaking.course_issues SET state='awaiting_verification',resolution_kind=$2,resolution_note=$3,replacement_publication_id=$4,needs_evidence=false WHERE id=$1",[id,input.kind,message,replacement]);return{side:'handler',note:message,value:{state:'awaiting_verification'}};
  });}
  async function verify(actor,tenant,id,input){shape(input,['requestId','version','accepted','note','confirmed']);const message=note(input.note);requireValue(typeof input.accepted==='boolean'&&input.confirmed===true,'ISSUE_CONFIRM_REQUIRED','请说明实际核对结果并确认。');return mutate(actor,tenant,id,input,'verified',async(tx,ctx,r,cap)=>{
    requireValue(cap.respond,'ISSUE_FORBIDDEN','请由提交者或其机构管理者确认结果。',403);requireValue(r.state==='awaiting_verification','ISSUE_CHANGED','还没有待核对的处理结果。',409);
    if(input.accepted&&r.replacement_publication_id){const p=await createCoursePublication(within(tx),{now}).published(actor,tenant,r.replacement_publication_id);requireValue(p.assignable,'ISSUE_REVISION_REQUIRED','修订版已停止使用，请让内容负责人重新检查。',409);}
    const state=input.accepted?'resolved':'in_progress';await tx.query('UPDATE speaking.course_issues SET state=$2,verified_by=$3 WHERE id=$1',[id,state,input.accepted?actor:null]);return{side:'reporter',note:message,value:{state}};
  });}
  async function noChange(actor,tenant,id,input){shape(input,['requestId','version','note']);const message=note(input.note);return mutate(actor,tenant,id,input,'no_change',async(tx,ctx,r,cap)=>{
    handler(ctx,r,cap);requireValue(r.state==='in_progress','ISSUE_CHANGED','请先核对问题后说明不修订的原因。',409);await tx.query("UPDATE speaking.course_issues SET state='no_change',resolution_kind='explanation',resolution_note=$2,replacement_publication_id=NULL,verified_by=NULL,needs_evidence=false WHERE id=$1",[id,message]);return{side:'handler',note:message,value:{state:'no_change'}};
  });}
  async function reopen(actor,tenant,id,input){shape(input,['requestId','version','note']);const message=note(input.note);return mutate(actor,tenant,id,input,'reopened',async(tx,ctx,r,cap)=>{
    requireValue(cap.respond,'ISSUE_FORBIDDEN','请由提交者或其机构管理者重新提出问题。',403);requireValue(['resolved','no_change'].includes(r.state),'ISSUE_CHANGED','当前问题尚未结束。',409);
    await tx.query("UPDATE speaking.course_issues SET state='open',claimed_by=NULL,needs_evidence=false,verified_by=NULL WHERE id=$1",[id]);return{side:'reporter',note:message,value:{state:'open'}};
  });}
  return{create,list,detail,read,claim,supplement,requestEvidence,revision,verification,verify,noChange,reopen};
}
