import { randomUUID } from 'node:crypto';
import { createTenantService } from './tenant-service.mjs';
import {within, learningId, learningText, learningAudit} from './learning-context.mjs';
import { requireValue } from './errors.mjs';
import { summarizeCosts } from './costs.mjs';
import { safeAssessmentDiagnostic, assessmentDiagnosticView } from './assessment-diagnostics.mjs';

// All reservations take the same tenant lock as classroom writes. The ledger,
// not an in-process counter, is the authority across processes and restarts.
export async function reserveService(tx,{tenantId,sessionId,kind,key,now=Date.now()}) {
  requireValue(['practice','assessment','call'].includes(kind),'INVALID_QUOTA','服务项目无效。');
  await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE',[tenantId]);
  const prior=(await tx.query('SELECT * FROM speaking.service_reservations WHERE tenant_id=$1 AND kind=$2 AND operation_key=$3',[tenantId,kind,key])).rows[0];
  if(prior)return prior;
  const period=(await tx.query('SELECT * FROM speaking.service_periods WHERE tenant_id=$1 AND starts_at<=$2 AND ends_at>$2 AND enabled=true',[tenantId,new Date(now)])).rows[0];
  requireValue(period,'SERVICE_ALLOWANCE','练习服务暂不可用，请联系老师。',403);
  const used=Number((await tx.query('SELECT count(*) AS n FROM speaking.service_reservations WHERE tenant_id=$1 AND period_id=$2 AND kind=$3',[tenantId,period.id,kind])).rows[0].n);
  requireValue(used<period[`${kind}_limit`],'SERVICE_ALLOWANCE','本阶段可用练习次数已用完，请联系老师。',429);
  return (await tx.query('INSERT INTO speaking.service_reservations(id,tenant_id,period_id,session_id,kind,operation_key,created_at) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[randomUUID(),tenantId,period.id,sessionId,kind,key,new Date(now)])).rows[0];
}
export async function beginUsage(tx,{tenantId,sessionId,provider,stage,model,reservedCny=null,priceBasis=null,now=Date.now()}) {
  const id=randomUUID(),reservation=await reserveService(tx,{tenantId,sessionId,kind:'call',key:id,now});
  await tx.query(`INSERT INTO speaking.provider_usage(id,tenant_id,session_id,reservation_id,provider,stage,model,reserved_cny,price_basis,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[id,tenantId,sessionId,reservation.id,provider,stage,String(model).slice(0,120),reservedCny,priceBasis,new Date(now)]);
  return id;
}
function safeMetrics(entry) {
  const result={};
  for(const k of ['inputSeconds','latencyMs'])if(Number.isFinite(entry[k])&&entry[k]>=0)result[k]=entry[k];
  for(const k of ['prompt_tokens','completion_tokens','characters'])if(Number.isSafeInteger(entry.usage?.[k])&&entry.usage[k]>=0)result[k]=entry.usage[k];
  // Responses are untrusted. Do not persist request bodies, native errors or credentials.
  if(entry.stage==='pronunciation') {
    const diagnostic=safeAssessmentDiagnostic(entry.assessmentDiagnostic);
    if(diagnostic)result.assessmentDiagnostic=diagnostic;
  }
  return result;
}
export async function finishUsage(database,tenantId,id,entry) {
  const estimate=summarizeCosts([entry]);
  await database.transaction(async tx=>{
    await tx.query(`UPDATE speaking.provider_usage SET status=$4,metrics=$5::jsonb,estimated_cny=$6,price_basis=COALESCE(price_basis,$7) WHERE tenant_id=$1 AND id=$2 AND session_id=$3`,[tenantId,id,entry.sessionId,entry.ok?'responded':'unknown',JSON.stringify(safeMetrics(entry)),estimate.estimatedCny,`configured-catalog:${estimate.priceCheckedOn}`]);
    await tx.query(`UPDATE speaking.service_reservations SET status=$3 WHERE tenant_id=$1 AND id=(SELECT reservation_id FROM speaking.provider_usage WHERE tenant_id=$1 AND id=$2)`,[tenantId,id,entry.ok?'consumed':'unknown']);
  });
}
export function createServiceUsage(database,{now=Date.now}={}) {
  async function platform(tx,actor) {requireValue(await createTenantService(within(tx),{now}).isPlatformAdmin(actor),'PLATFORM_REQUIRED','仅平台管理员可操作。',403);}
  async function periods(tx,tenant,currentAt=null) {
    return (await tx.query(`SELECT p.id,p.starts_at AS "startsAt",p.ends_at AS "endsAt",p.enabled,p.practice_limit AS "practiceLimit",p.assessment_limit AS "assessmentLimit",p.call_limit AS "callLimit",
      (SELECT count(*)::int FROM speaking.service_reservations r WHERE r.period_id=p.id AND r.kind='practice') AS "practicesUsed",
      (SELECT count(*)::int FROM speaking.service_reservations r WHERE r.period_id=p.id AND r.kind='assessment') AS "assessmentsUsed",
      (SELECT count(*)::int FROM speaking.service_reservations r WHERE r.period_id=p.id AND r.kind='call') AS "callsUsed"
      FROM speaking.service_periods p WHERE tenant_id=$1
      ${currentAt?'AND enabled AND starts_at<=$2 AND ends_at>$2':''} ORDER BY starts_at DESC`,currentAt?[tenant,currentAt]:[tenant])).rows;
  }
  return {
    // Same two classroom balances as the workspace alerts. Billing and provider usage stay platform-only.
    async classroomBalance(actor,tenant) {return database.transaction(async tx=>{
      const access=await createTenantService(within(tx),{now}).getAccess(actor,tenant);
      requireValue(access.permissions.includes('members.read'),'TENANT_FORBIDDEN','需要机构管理权限。',403);
      const [period]=access.serviceAvailable?await periods(tx,tenant,new Date(now())):[];
      return {serviceAvailable:access.serviceAvailable,period:period?{
        endsAt:period.endsAt,
        practice:Math.max(0,period.practiceLimit-period.practicesUsed),
        assessment:Math.max(0,period.assessmentLimit-period.assessmentsUsed),
        low:period.practiceLimit-period.practicesUsed<=period.practiceLimit*0.1
          ||period.assessmentLimit-period.assessmentsUsed<=period.assessmentLimit*0.1
      }:null};
    });},
    async read(actor,tenant,{scope='all',before=null}={}) {return database.transaction(async tx=>{
      await platform(tx,actor);learningId(tenant);
      requireValue(['all','pending','unknown','reconciled'].includes(scope),'INVALID_USAGE_SCOPE','请选择有效的账单范围。');
      const params=[tenant],where=['u.tenant_id=$1'];
      if(scope==='pending'||scope==='unknown')where.push('u.actual_cny IS NULL');
      if(scope==='reconciled')where.push('u.actual_cny IS NOT NULL');
      if(scope==='unknown'){
        params.push(new Date(now()-7*86400000));
        where.push("u.status='unknown' AND u.created_at>=$2");
      }
      if(before!==null){
        const index=params.push(learningId(before));
        // Compare the stored timestamp and id together. JS timestamps would lose sub-millisecond precision.
        where.push(`(u.created_at,u.id)<(SELECT b.created_at,b.id FROM speaking.provider_usage b
          WHERE b.tenant_id=$1 AND b.id=$${index})`);
      }
      const stored=(await tx.query(`SELECT u.id,u.session_id AS "sessionId",u.provider,u.stage,u.model,u.status,u.metrics,u.reserved_cny AS "reservedCny",u.estimated_cny AS "estimatedCny",u.price_basis AS "priceBasis",u.actual_cny AS "actualCny",u.bill_reference AS "billReference",u.created_at AS "createdAt",a.status AS "assessmentStatus",a.expires_at AS "assessmentExpiresAt"
        FROM speaking.provider_usage u LEFT JOIN LATERAL (SELECT status,expires_at FROM speaking.learning_assessments WHERE tenant_id=u.tenant_id AND usage_id=u.id ORDER BY created_at DESC,id DESC LIMIT 1) a ON true
        WHERE ${where.join(' AND ')} ORDER BY u.created_at DESC,u.id DESC LIMIT 101`,params)).rows;
      const rows=stored.slice(0,100).map(({assessmentStatus,assessmentExpiresAt,...row})=>{
        const metrics=safeMetrics({...row.metrics,usage:row.metrics,stage:row.stage});
        return {...row,metrics,...(row.stage==='pronunciation'?{assessmentDiagnostic:assessmentDiagnosticView(metrics.assessmentDiagnostic,{status:assessmentStatus,expiresAt:assessmentExpiresAt},now())}:{})};
      });
      const totals=(await tx.query(`SELECT count(*)::int AS calls,count(*) FILTER (WHERE actual_cny IS NULL)::int AS "unreconciled",COALESCE(sum(actual_cny),0) AS "knownActualCny",COALESCE(sum(estimated_cny),0) AS "knownEstimatedCny",count(*) FILTER (WHERE estimated_cny IS NULL)::int AS "unknownEstimates" FROM speaking.provider_usage WHERE tenant_id=$1`,[tenant])).rows[0];
      return {periods:await periods(tx,tenant),rows,totals,nextBefore:stored.length>100?rows.at(-1).id:null};
    });},
    async savePeriod(actor,tenant,input) {return database.transaction(async tx=>{
      await platform(tx,actor);learningId(tenant);
      requireValue(Object.keys(input).every(k=>['id','startsAt','endsAt','enabled','practiceLimit','assessmentLimit','callLimit'].includes(k)),'INVALID_INPUT','服务权益字段无效。');
      for(const k of ['practiceLimit','assessmentLimit','callLimit'])requireValue(Number.isSafeInteger(input[k])&&input[k]>=0&&input[k]<=(k==='callLimit'?10000000:1000000),'INVALID_LIMIT','额度需要填写范围内的整数。');
      requireValue(typeof input.enabled==='boolean','INVALID_INPUT','请选择服务状态。');
      requireValue((await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE',[tenant])).rows[0],'TENANT_NOT_FOUND','机构不存在。',404);
      const id=input.id?learningId(input.id):randomUUID(),all=await periods(tx,tenant),prior=all.find(p=>p.id===id);
      if(input.id)requireValue(prior,'PERIOD_NOT_FOUND','服务周期不存在。',404);
      requireValue([input.startsAt,input.endsAt].every(value=>typeof value==='string'||value instanceof Date),'INVALID_PERIOD','请填写服务起止时间。');
      const start=new Date(input.startsAt).getTime(),end=new Date(input.endsAt).getTime();
      requireValue(Number.isFinite(start)&&Number.isFinite(end)&&end>start,'INVALID_PERIOD','服务结束时间必须晚于开始时间。');
      if(prior) {
        requireValue(start===new Date(prior.startsAt).getTime()&&end===new Date(prior.endsAt).getTime(),'IMMUTABLE_PERIOD','已创建的服务周期不能更改起止时间。',409);
        requireValue(input.practiceLimit>=prior.practicesUsed&&input.assessmentLimit>=prior.assessmentsUsed&&input.callLimit>=prior.callsUsed,'LIMIT_BELOW_USAGE','额度不能低于已占用次数。',409);
      }
      requireValue(!all.some(p=>p.id!==id&&new Date(p.startsAt).getTime()<end&&new Date(p.endsAt).getTime()>start),'PERIOD_OVERLAP','服务周期不能重叠，停用的周期也保留原范围。',409);
      await tx.query(`INSERT INTO speaking.service_periods(id,tenant_id,starts_at,ends_at,enabled,practice_limit,assessment_limit,call_limit) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO UPDATE SET enabled=$5,practice_limit=$6,assessment_limit=$7,call_limit=$8`,[id,tenant,new Date(start),new Date(end),input.enabled,input.practiceLimit,input.assessmentLimit,input.callLimit]);
      // Global platform audit: tenant audit readers must not receive internal
      // limits or supplier billing details through the generic audit endpoint.
      await learningAudit(tx,actor,null,'service.period.updated',id,{tenantId:tenant,enabled:input.enabled,practiceLimit:input.practiceLimit,assessmentLimit:input.assessmentLimit,callLimit:input.callLimit});
      return {id};
    });},
    async reconcile(actor,tenant,id,input) {return database.transaction(async tx=>{
      await platform(tx,actor);learningId(tenant);learningId(id);
      requireValue(Object.keys(input).every(k=>['actualCny','billReference'].includes(k))&&typeof input.actualCny==='number'&&Number.isFinite(input.actualCny)&&input.actualCny>=0&&input.actualCny<=100000&&Number(input.actualCny.toFixed(8))===input.actualCny,'INVALID_BILL','请填写已核对的人民币实扣金额（最多 8 位小数）。');
      const reference=learningText(input.billReference,200);
      const row=(await tx.query('SELECT * FROM speaking.provider_usage WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[tenant,id])).rows[0];requireValue(row,'USAGE_NOT_FOUND','调用记录不存在。',404);
      requireValue(row.actual_cny==null||Number(row.actual_cny)===input.actualCny&&row.bill_reference===reference,'ALREADY_RECONCILED','此记录已核对，不能直接覆盖原账单。',409);
      if(row.actual_cny!=null)return {ok:true};
      await tx.query('UPDATE speaking.provider_usage SET actual_cny=$3,bill_reference=$4,reconciled_by=$5,reconciled_at=$6 WHERE tenant_id=$1 AND id=$2',[tenant,id,input.actualCny,reference,actor,new Date(now())]);
      await learningAudit(tx,actor,null,'usage.reconciled',id,{tenantId:tenant,actualCny:input.actualCny,billReference:reference});return {ok:true};
    });},
  };
}
