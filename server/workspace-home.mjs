import { readCourseSummaries } from './authoring-course-summary.mjs';
import { courseCounts } from '../public/workspace-course-state.js';
import { createTenantService } from './tenant-service.mjs';
import { createCoursePublication } from './course-publication.mjs';
import {within, learningId} from './learning-context.mjs';
import { requireValue } from './errors.mjs';

// Read-only summaries. No prompts, source bodies, student records or provider credentials.
export function createWorkspaceHome(database,{now=Date.now}={}) {
  async function read(actor,{area='platform',tenantId=null}={}) {
    requireValue(['platform','org','teach'].includes(area),'WORKSPACE_INVALID','请选择有效的工作身份。');
    return database.transaction(async tx=>{
      const services=createTenantService(within(tx),{now}),platform=area==='platform';
      const tenant=platform?null:tenantId;
      let access;
      if(!platform){
        requireValue(tenant,'TENANT_SELECTION_REQUIRED','请先选择机构和身份。',409);
        learningId(tenant);await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE',[tenant]);
        access=await services.getAccess(actor,tenant);
        const roles=area==='org'?['org_owner','org_admin']:['teacher'];
        requireValue(roles.some(r=>access.membership.roles.includes(r)),'WORKSPACE_FORBIDDEN','当前身份不能进入这个工作台。',403);
      }
      const ctx=await createCoursePublication(within(tx),{now}).access(actor,tenant);
      const path=platform?'/admin':`/${area}`,route=(view,extra='')=>`${path}?view=${view}${extra}`;
      const todo=[],recent=[],alerts=[],lessonTasks=[];
      const group=(key,title,rows,make,fallback)=>{
        const items=rows.slice(0,3).map(make);todo.push({key,title,count:rows[0]?.total??0,href:items[0]?.href??fallback,items});
      };
      for(const [allowed,state,key,title]of [[ctx.canReview,'pending','review','待审核课程'],[ctx.canPublish,'approved','publish','待发布课程']])if(allowed){
        const rows=(await tx.query(`SELECT d.id,origin.job_id AS "lessonId",r.proposal->>'title' AS title,d.updated_at,COALESCE(o.curriculum_id,s.material_id) AS "curriculumId",COALESCE(curr.title,o.source_snapshot->>'title') AS "curriculumTitle",count(*) OVER()::int AS total
          FROM speaking.authoring_drafts d JOIN speaking.authoring_revisions r ON r.draft_id=d.id AND r.revision=d.revision
          JOIN speaking.material_selections s ON s.id=d.selection_id
          JOIN speaking.authoring_revisions origin ON origin.draft_id=d.id AND origin.revision=1 JOIN speaking.authoring_jobs o ON o.id=origin.job_id LEFT JOIN speaking.authoring_curricula curr ON curr.id=o.curriculum_id
          WHERE d.owner_tenant_id IS NOT DISTINCT FROM $1::uuid AND d.approval=$2 ORDER BY d.updated_at,d.id`,[tenant,state])).rows;
        lessonTasks.push(...rows.map(r=>({...r,id:r.lessonId,kind:'lesson',href:route('review',`&draft=${r.id}`),groupHref:route('review'),status:state==='pending'?'待审核':'待发布',action:state==='pending'?'审核小节':'查看并发布'})));
        group(key,title,rows,r=>({title:r.title,href:route('review',`&draft=${r.id}`),status:state==='pending'?'等待审核':'审核已通过',updatedAt:r.updated_at}),route('review'));
      }
      if(ctx.canAuthor){
        const courses=await readCourseSummaries(tx,{tenant,actor,canManage:ctx.manager,membershipId:ctx.membershipId??null});
        const entry=c=>({id:c.id,curriculumId:c.curriculumId??c.materialId??c.id,curriculumTitle:c.curriculumTitle??c.sourceTitle??c.title,kind:'lesson',groupHref:route('authoring',`&curriculum=${c.curriculumId??c.materialId??c.id}`),title:c.title,href:route('authoring',`&course=${c.id}`),status:c.label,action:c.action,updatedAt:c.updatedAt});
        const returned=courses.filter(c=>c.state==='returned');
        group('returned','退回待修改',returned.slice(0,3).map(c=>({...c,total:returned.length})),entry,route('authoring'));
        const needs=courses.filter(c=>c.needsAttention&&c.state!=='returned');
        group('authoring','制作待处理',needs.slice(0,3).map(c=>({...c,total:needs.length})),entry,route('authoring'));
        const previews=courses.filter(c=>['unreviewed','reviewable'].includes(c.state));
        group('preview','课时待确认',previews.slice(0,3).map(c=>({...c,total:previews.length})),entry,route('authoring'));
        lessonTasks.push(...[...returned,...needs,...previews].map(entry));
        const plans=(await tx.query(`SELECT DISTINCT ON(p.curriculum_id) p.id,p.material_id,p.curriculum_id,c.title,p.updated_at,
          (SELECT status FROM speaking.authoring_plan_jobs WHERE plan_id=p.id ORDER BY created_at DESC,id DESC LIMIT 1) AS status
          FROM speaking.authoring_plans p JOIN speaking.authoring_curricula c ON c.id=p.curriculum_id WHERE p.owner_tenant_id IS NOT DISTINCT FROM $1::uuid AND ($2::boolean OR p.created_by=$3)
          ORDER BY p.curriculum_id,p.created_at DESC,p.id DESC`,[tenant,ctx.manager,actor])).rows;
        for(const plan of plans)if(['failed','waiting_service','needs_input','interrupted','unknown'].includes(plan.status))lessonTasks.push({id:plan.id,kind:'course',curriculumId:plan.curriculum_id,curriculumTitle:plan.title,title:'课程小节规划',status:'规划尚未完成',action:'查看原因并继续',href:route('authoring',`&batchPlan=${plan.id}`),groupHref:route('authoring',`&curriculum=${plan.curriculum_id}`)});
        const materialGroups=new Map();
        for(const c of courses){
          const key=c.curriculumId??c.materialId??c.id;
          if(!materialGroups.has(key))materialGroups.set(key,[]);
          materialGroups.get(key).push(c);
        }
        for(const [materialId,items] of materialGroups){
          recent.push({kind:'课程',title:items[0].curriculumTitle??items[0].sourceTitle??items[0].title,status:courseCounts(items),
            href:route('authoring',`&curriculum=${materialId}`),
            action:'查看小节',items:items.slice(0,4).map(entry),total:items.length,updatedAt:items[0].updatedAt});
        }
        for(const plan of plans)if(!materialGroups.has(plan.curriculum_id))recent.push({kind:'课程',title:plan.title,status:'查看小节规划与准备进度',href:route('authoring',`&curriculum=${plan.curriculum_id}`),action:'查看小节',items:[],updatedAt:plan.updated_at});
      }
      const handling=ctx.manager||ctx.canReview||ctx.canPublish;
      const issueRows=(await tx.query(`SELECT id,title,state,updated_at,count(*) OVER()::int AS total FROM speaking.course_issues
        WHERE (handler_tenant_id IS NOT DISTINCT FROM $1::uuid AND $2::boolean AND state IN ('open','in_progress'))
          OR (origin_tenant_id IS NOT DISTINCT FROM $1::uuid AND ($3::boolean OR created_by=$4) AND state='awaiting_verification')
        ORDER BY updated_at,id LIMIT 3`,[tenant,handling,ctx.manager,actor])).rows;
      group('issues','课程问题待跟进',issueRows,r=>({title:r.title,href:route('issues',`&issue=${r.id}`),status:r.state==='awaiting_verification'?'等待核对结果':r.state==='open'?'等待认领':'处理中',updatedAt:r.updated_at}),route('issues'));

      let classes=0;
      if(!platform){
        const groups=(await tx.query(`SELECT c.id,c.name,c.updated_at,count(*) OVER()::int AS total FROM speaking.classes c WHERE c.tenant_id=$1 AND c.status='active'
          AND ($2::boolean OR EXISTS(SELECT 1 FROM speaking.class_teachers t WHERE t.tenant_id=c.tenant_id AND t.class_id=c.id AND t.membership_id=$3 AND t.status='active'))
          ORDER BY c.updated_at DESC,c.id LIMIT 4`,[tenant,area==='org',ctx.membershipId])).rows;
        classes=groups[0]?.total??0;
        recent.push(...groups.map(r=>({kind:'班级',title:r.name,status:'查看教学安排',href:area==='org'?route('classes',`&class=${r.id}`):`/teach?class=${r.id}`,updatedAt:r.updated_at})));
        if(!access.serviceAvailable)alerts.push({title:'机构服务暂不可用',detail:ctx.manager?'已有工作记录仍可查看，请联系平台管理员核对服务状态。':'已有工作记录仍可查看，请联系机构负责人核对服务状态。',href:area==='org'?'/org':'/teach',items:[]});
      }
      const time=new Date(now()),soon=new Date(now()+7*86400000);
      if(platform){
        const due=(await tx.query(`SELECT id,name,service_until,count(*) OVER()::int AS total FROM speaking.tenants
          WHERE status IN ('trial','active') AND service_until<=$1 ORDER BY service_until,id LIMIT 3`,[soon])).rows;
        if(due.length)alerts.push({title:'机构服务到期提醒',detail:`${due[0].total} 家机构已到期或将在 7 天内到期。`,href:'/admin',items:due.map(r=>({title:r.name,detail:new Date(r.service_until)<=time?'已到期':'7 天内到期',href:`/admin?tenant=${r.id}`}))});
        const unknown=(await tx.query(`SELECT u.tenant_id,t.name,count(*)::int AS n FROM speaking.provider_usage u JOIN speaking.tenants t ON t.id=u.tenant_id
          WHERE u.status='unknown' AND u.actual_cny IS NULL AND u.created_at>=$1 GROUP BY u.tenant_id,t.name ORDER BY count(*) DESC,u.tenant_id LIMIT 3`,[new Date(now()-7*86400000)])).rows;
        const reviewLink=id=>`/admin?view=usage&tenant=${id}&scope=unknown#billing`;
        if(unknown.length)alerts.push({title:'调用结果待核对',detail:'以下机构近 7 天存在结果未知、实扣未核对的调用。',href:reviewLink(unknown[0].tenant_id),items:unknown.map(r=>({title:r.name,detail:`${r.n} 次待核对`,href:reviewLink(r.tenant_id)}))});
        const policy=(await tx.query('SELECT enabled FROM speaking.authoring_policy WHERE id=1')).rows[0];
        if(!policy.enabled)alerts.push({title:'课程制作尚未开放',detail:'准备开始制作时，先设置各环节使用的模型和课程 token 预算，再开放课程制作。',href:'/admin?view=models',items:[]});
        const bindings=(await tx.query(`SELECT count(*)::int AS n FROM speaking.authoring_bindings b JOIN speaking.authoring_connections c ON c.id=b.connection_id
          WHERE NOT c.revoked AND b.purpose IN ('understand','generate','review')`)).rows[0].n;
        if(bindings<3)alerts.push({title:'课程制作模型尚未设置完整',detail:`${3-bindings} 个课程制作环节尚未启用模型，请在“模型服务”中添加、测试并启用。`,href:'/admin?view=models',items:[]});
      }
      const low=(await tx.query(`WITH used AS (SELECT period_id,kind,count(*)::int AS n FROM speaking.service_reservations WHERE ($1::boolean OR tenant_id=$2::uuid) GROUP BY period_id,kind)
        SELECT p.tenant_id,t.name,p.practice_limit-COALESCE(pr.n,0) AS practice,p.assessment_limit-COALESCE(ar.n,0) AS assessment,
          p.call_limit-COALESCE(cr.n,0) AS calls,count(*) OVER()::int AS total
        FROM speaking.service_periods p JOIN speaking.tenants t ON t.id=p.tenant_id
        LEFT JOIN used pr ON pr.period_id=p.id AND pr.kind='practice' LEFT JOIN used ar ON ar.period_id=p.id AND ar.kind='assessment' LEFT JOIN used cr ON cr.period_id=p.id AND cr.kind='call'
        WHERE ($1::boolean OR p.tenant_id=$2::uuid) AND p.enabled AND p.starts_at<=$3 AND p.ends_at>$3 AND t.status IN ('trial','active') AND (t.service_until IS NULL OR t.service_until>$3)
          AND (p.practice_limit-COALESCE(pr.n,0)<=p.practice_limit*0.1 OR p.assessment_limit-COALESCE(ar.n,0)<=p.assessment_limit*0.1 OR ($1::boolean AND p.call_limit-COALESCE(cr.n,0)<=p.call_limit*0.1))
        ORDER BY t.name,p.id LIMIT 3`,[platform,tenant,time])).rows;
      const quotaRoute=area==='org'?route('classes'):path;
      if(low.length)alerts.push({title:'服务额度不足',detail:platform?`${low[0].total} 个当前服务周期的剩余额度已达 10% 或更低。`:ctx.manager?'当前服务周期的部分剩余额度已达 10% 或更低，请联系平台核对额度或调整教学安排。':'当前服务周期的部分剩余额度已达 10% 或更低，请联系机构负责人安排。',href:platform?`/admin?view=usage&tenant=${low[0].tenant_id}`:quotaRoute,items:low.map(r=>({title:r.name,detail:`练习剩余 ${Math.max(0,r.practice)} 次 · 反馈剩余 ${Math.max(0,r.assessment)} 次${platform?` · 调用剩余 ${Math.max(0,r.calls)} 次`:''}`,href:platform?`/admin?view=usage&tenant=${r.tenant_id}`:quotaRoute}))});

      const quickLinks=[];
      if(ctx.canAuthor)quickLinks.push({title:'添加课件材料',href:route('materials'),detail:'上传或选用本课材料'},{title:'制作课程',href:route('authoring'),detail:'创建新课或继续工作稿'});
      if(ctx.canReview||ctx.canPublish)quickLinks.push({title:'内容审核',href:route('review'),detail:ctx.canReview&&ctx.canPublish?'核对课程并决定审核与发布':ctx.canReview?'核对课程并给出审核决定':'查看审核结果并发布课程'});
      if(platform)quickLinks.push({title:'机构与服务',href:'/admin',detail:'维护机构和服务状态'});
      else quickLinks.push({title:area==='org'?'班级管理':'我的班级',href:area==='org'?route('classes'):'/teach',detail:`${classes} 个在读班级`});
      return {area,scopeLabel:platform?'平台内容与机构服务':`${access.tenant.name} · ${area==='org'?'机构管理':'教师'}`,serviceAvailable:ctx.writable,capabilities:{author:ctx.canAuthor,review:ctx.canReview,publish:ctx.canPublish,manage:ctx.manager},
        todo,courseTodos:groupCourseTodos(lessonTasks).map(g=>({...g,href:ctx.canAuthor?route('authoring',`&curriculum=${g.id}`):g.href,overviewLabel:ctx.canAuthor?'查看全部小节':'查看审核与发布'})),recent:recent.sort((a,b)=>new Date(b.updatedAt)-new Date(a.updatedAt)).slice(0,8),alerts,quickLinks,classes};
    });
  }
  return {read};
}

// Group authorized action records only; titles never determine identity.
export function groupCourseTodos(tasks){
  const groups=new Map();
  const priority={生成未完成:0,需要核对问题:0,退回待修改:0,规划尚未完成:0,待确认配图:1,待预演确认:1,待提交审核:1,待审核:2,待发布:3};
  for(const task of [...tasks].sort((a,b)=>(priority[a.status]??0)-(priority[b.status]??0))){
    const key=task.curriculumId??task.id;
    if(!groups.has(key))groups.set(key,{id:key,title:task.curriculumTitle??task.title,href:task.groupHref,items:[]});
    const g=groups.get(key);if(!g.items.some(i=>i.kind===task.kind&&i.id===task.id))g.items.push(task);
  }
  return [...groups.values()].map(g=>({...g,lessonCount:g.items.filter(i=>i.kind==='lesson').length,courseCount:g.items.filter(i=>i.kind==='course').length,
    items:g.items.sort((a,b)=>(priority[a.status]??0)-(priority[b.status]??0))}));
}
