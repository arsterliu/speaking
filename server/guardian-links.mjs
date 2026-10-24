import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createTenantService } from './tenant-service.mjs';
import { tenantServiceAvailable } from './tenant-access.mjs';
import { loginName, passwordIdentityIssuer } from './account-auth.mjs';
import { fault, requireValue } from './errors.mjs';

const supportedScopes=['learning_summary','recording_authorization'];
const digest=token=>createHash('sha256').update(token).digest('hex');
const id=value=>{requireValue(typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(value),'INVALID_ID','标识无效。');return value;};
const iso=value=>value?new Date(value).toISOString():null;
const within=tx=>({transaction:work=>work(tx)});
function shape(value,keys) {
  requireValue(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k)),'INVALID_INPUT','字段缺失或包含不允许的字段。');
}
function scopesOf(value) {
  requireValue(Array.isArray(value)&&value.length>0&&value.length<=supportedScopes.length&&new Set(value).size===value.length&&value.every(s=>supportedScopes.includes(s)),'INVALID_GUARDIAN_SCOPE','请选择有效的家长访问范围。');
  return [...value].sort();
}

// INTERNAL foundation for I7b. actor must come from authenticated server context,
// never request data. This module adds no HTTP routes or student impersonation.
export function createGuardianLinks(database,{now=Date.now}={}) {
  async function transaction(work) {
    try{return await database.transaction(async tx=>{
      requireValue((await tx.query("SELECT to_regclass('speaking.guardian_links') AS name")).rows[0]?.name,'GUARDIAN_NOT_INSTALLED','家长关联尚未安装，请由部署人员执行迁移 007。',503);
      return work(tx);
    });}catch(error){
      if(error.code==='23505')throw fault('GUARDIAN_LINK_EXISTS','此学生与账号已有有效关联或待处理邀请。',409);
      if(error.code==='23503')throw fault('GUARDIAN_LINK_INVALID','关联对象无效或不属于本机构。',409);
      throw error;
    }
  }
  async function lockTenant(tx,tenant) {
    const row=(await tx.query('SELECT * FROM speaking.tenants WHERE id=$1 FOR UPDATE',[id(tenant)])).rows[0];
    requireValue(row,'GUARDIAN_LINK_UNAVAILABLE','关联不存在或当前无权访问。',404);return row;
  }
  function available(tenant) {
    requireValue(tenantServiceAvailable({...tenant,serviceUntil:iso(tenant.service_until)},now()),'INSTITUTION_UNAVAILABLE','机构服务暂不可用。',403);
  }
  async function account(tx,actor) {
    const row=(await tx.query(`SELECT a.id,a.status,u.username FROM speaking.accounts a LEFT JOIN speaking.auth_users u ON a.auth_subject=u.id AND a.auth_issuer=$2 WHERE a.id=$1 FOR SHARE OF a`,[id(actor),passwordIdentityIssuer])).rows[0];
    requireValue(row?.status==='active','ACCOUNT_UNAVAILABLE','账号不可用，请重新登录或联系机构。',403);return row;
  }
  async function manager(tx,actor,tenant,write=false) {
    const row=await lockTenant(tx,tenant);
    const access=await createTenantService(within(tx),{now}).getAccess(actor,tenant);
    requireValue(access.membership.roles.some(r=>['org_owner','org_admin'].includes(r)),'GUARDIAN_MANAGEMENT_REQUIRED','需要本机构负责人或教务权限。',403);
    if(write)available(row);return row;
  }
  async function student(tx,tenant,studentId,active=true) {
    const row=(await tx.query(`SELECT m.id,m.user_id,m.display_name,m.status,a.status AS account_status,
      EXISTS(SELECT 1 FROM speaking.membership_roles r WHERE r.tenant_id=m.tenant_id AND r.membership_id=m.id AND r.role='student') AS is_student
      FROM speaking.student_profiles p JOIN speaking.memberships m ON m.tenant_id=p.tenant_id AND m.id=p.membership_id
      JOIN speaking.accounts a ON a.id=m.user_id WHERE p.tenant_id=$1 AND p.membership_id=$2 FOR SHARE OF m,a`,[tenant,id(studentId)])).rows[0];
    requireValue(row&&(!active||row.status==='active'&&row.account_status==='active'&&row.is_student),'STUDENT_UNAVAILABLE','学生身份不存在或当前不可用。',403);return row;
  }
  async function audit(tx,actor,row,action,extra={}) {
    await tx.query('INSERT INTO speaking.audit_events(id,tenant_id,actor_id,action,target_id,details,created_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)',
      [randomUUID(),row.tenant_id,actor,action,row.id,JSON.stringify({studentId:row.student_membership_id,scopes:row.scopes,...extra}),new Date(now())]);
  }
  const statusOf=row=>row.status==='pending'&&new Date(row.expires_at).getTime()<=now()?'expired':row.status;
  const relationDto=(row,pupil,tenant)=>({id:row.id,tenantId:row.tenant_id,studentId:row.student_membership_id,studentName:pupil.display_name,organization:tenant.name,scopes:[...row.scopes],status:statusOf(row),acceptedAt:iso(row.accepted_at)});
  const managementDto=row=>({id:row.id,tenantId:row.tenant_id,studentId:row.student_membership_id,username:row.target_username,scopes:[...row.scopes],status:statusOf(row),verificationReference:row.verification_reference,verifiedBy:row.verified_by,createdAt:iso(row.created_at),expiresAt:iso(row.expires_at),acceptedAt:iso(row.accepted_at),revokedAt:iso(row.revoked_at),revokeReason:row.revoke_reason});
  async function pending(tx,token) {
    requireValue(typeof token==='string'&&/^[A-Za-z0-9_-]{43}$/u.test(token),'GUARDIAN_INVITATION_UNAVAILABLE','关联邀请无效、已处理或已过期。',404);
    // Discover the tenant, then consistently lock tenant -> link. Re-read after
    // taking the lock so simultaneous acceptance/revocation cannot use stale data.
    const first=(await tx.query('SELECT tenant_id FROM speaking.guardian_links WHERE token_hash=$1',[digest(token)])).rows[0];
    requireValue(first,'GUARDIAN_INVITATION_UNAVAILABLE','关联邀请无效、已处理或已过期。',404);
    const tenant=await lockTenant(tx,first.tenant_id);
    const row=(await tx.query('SELECT * FROM speaking.guardian_links WHERE tenant_id=$1 AND token_hash=$2 FOR UPDATE',[tenant.id,digest(token)])).rows[0];
    requireValue(row&&statusOf(row)==='pending','GUARDIAN_INVITATION_UNAVAILABLE','关联邀请无效、已处理或已过期。',404);
    await manager(tx,row.verified_by,tenant.id,true);
    const pupil=await student(tx,tenant.id,row.student_membership_id);
    return {row,tenant,pupil};
  }
  async function designated(tx,actor,row,pupil) {
    const user=await account(tx,actor);
    requireValue(user.username===row.target_username,'GUARDIAN_ACCOUNT_MISMATCH','请使用关联邀请指定的账号登录。',403);
    requireValue(user.id!==pupil.user_id,'GUARDIAN_SELF_LINK','学生不能将本人账号关联为自己的家长。',409);
  }
  async function revokeRow(tx,actor,row,reason) {
    if(!['pending','active'].includes(row.status))return {ok:true};
    await tx.query("UPDATE speaking.guardian_links SET status='revoked',revoked_by=$3,revoked_at=$4,revoke_reason=$5 WHERE tenant_id=$1 AND id=$2",[row.tenant_id,row.id,actor,new Date(now()),reason]);
    await audit(tx,actor,row,'guardian.link.revoked',{reason});return {ok:true};
  }
  return {
    createInvitation:(actor,tenant,input)=>transaction(async tx=>{
      shape(input,['studentId','username','scopes','verificationReference','confirmed']);
      requireValue(input.confirmed===true,'GUARDIAN_VERIFICATION_REQUIRED','请先核验家长与学生的关系及允许访问的范围。');
      const scopes=scopesOf(input.scopes),username=loginName(input.username),reference=input.verificationReference;
      requireValue(typeof reference==='string'&&reference.trim().length>0&&reference.length<=160&&!/[\u0000-\u001f\u007f]/u.test(reference),'INVALID_VERIFICATION_REFERENCE','请填写机构内的核验材料编号，不上传证件。');
      await manager(tx,actor,tenant,true);const pupil=await student(tx,tenant,input.studentId);
      const own=await account(tx,pupil.user_id);requireValue(own.username!==username,'GUARDIAN_SELF_LINK','学生不能将本人账号关联为自己的家长。',409);
      const expired=(await tx.query("UPDATE speaking.guardian_links SET status='expired' WHERE tenant_id=$1 AND student_membership_id=$2 AND target_username=$3 AND status='pending' AND expires_at<=$4 RETURNING *",[tenant,pupil.id,username,new Date(now())])).rows;
      for(const row of expired)await audit(tx,actor,row,'guardian.invitation.expired');
      const token=randomBytes(32).toString('base64url');
      const row=(await tx.query(`INSERT INTO speaking.guardian_links(id,tenant_id,student_membership_id,target_username,scopes,token_hash,verification_reference,verified_by,created_at,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,[randomUUID(),tenant,pupil.id,username,scopes,digest(token),reference.trim(),actor,new Date(now()),new Date(now()+72*3600_000)])).rows[0];
      await audit(tx,actor,row,'guardian.invitation.created');return {...managementDto(row),token};
    }),
    // Future registration flow may read only the bound login name. No child or
    // institution identity is disclosed to an unauthenticated token holder.
    registrationTarget:token=>transaction(async tx=>{const {row}=await pending(tx,token);return {username:row.target_username,expiresAt:iso(row.expires_at)};}),
    preview:(actor,token)=>transaction(async tx=>{const {row,pupil,tenant}=await pending(tx,token);await designated(tx,actor,row,pupil);return {...relationDto(row,pupil,tenant),expiresAt:iso(row.expires_at)};}),
    accept:(actor,token,input)=>transaction(async tx=>{
      shape(input,['confirmed']);requireValue(input.confirmed===true,'GUARDIAN_ACCEPTANCE_REQUIRED','请先确认关联的学生及访问范围。');
      const {row,pupil,tenant}=await pending(tx,token);await designated(tx,actor,row,pupil);
      const accepted=(await tx.query("UPDATE speaking.guardian_links SET status='active',guardian_user_id=$3,accepted_at=$4 WHERE tenant_id=$1 AND id=$2 RETURNING *",[tenant.id,row.id,actor,new Date(now())])).rows[0];
      await audit(tx,actor,accepted,'guardian.invitation.accepted');return relationDto(accepted,pupil,tenant);
    }),
    listStudent:(actor,tenant,studentId)=>transaction(async tx=>{
      await manager(tx,actor,tenant);await student(tx,tenant,studentId,false);
      return (await tx.query('SELECT * FROM speaking.guardian_links WHERE tenant_id=$1 AND student_membership_id=$2 ORDER BY created_at DESC,id DESC',[tenant,studentId])).rows.map(managementDto);
    }),
    listMine:actor=>transaction(async tx=>{
      await account(tx,actor);
      const rows=(await tx.query(`SELECT g.*,m.display_name,t.name FROM speaking.guardian_links g
        JOIN speaking.memberships m ON m.tenant_id=g.tenant_id AND m.id=g.student_membership_id
        JOIN speaking.accounts a ON a.id=m.user_id JOIN speaking.tenants t ON t.id=g.tenant_id
        WHERE g.guardian_user_id=$1 AND g.status='active' AND m.status='active' AND a.status='active'
        AND EXISTS(SELECT 1 FROM speaking.membership_roles r WHERE r.tenant_id=m.tenant_id AND r.membership_id=m.id AND r.role='student')
        AND t.status IN ('active','trial') AND (t.service_until IS NULL AND t.status='active' OR t.service_until>$2)
        ORDER BY t.name,m.display_name,g.id`,[actor,new Date(now())])).rows;
      return rows.map(row=>relationDto(row,row,row));
    }),
    manageMine:actor=>transaction(async tx=>{
      await account(tx,actor);
      const rows=(await tx.query(`SELECT g.*,m.display_name,m.status AS member_status,a.status AS account_status,t.name,t.status AS tenant_status,t.service_until,
        EXISTS(SELECT 1 FROM speaking.membership_roles r WHERE r.tenant_id=m.tenant_id AND r.membership_id=m.id AND r.role='student') AS is_student
        FROM speaking.guardian_links g JOIN speaking.memberships m ON m.tenant_id=g.tenant_id AND m.id=g.student_membership_id
        JOIN speaking.accounts a ON a.id=m.user_id JOIN speaking.tenants t ON t.id=g.tenant_id
        WHERE g.guardian_user_id=$1 AND g.status='active' ORDER BY g.created_at,g.id`,[actor])).rows;
      return rows.map(row=>{
        const available=row.member_status==='active'&&row.account_status==='active'&&row.is_student&&tenantServiceAvailable({status:row.tenant_status,serviceUntil:iso(row.service_until)},now());
        return {...relationDto(row,available?row:{display_name:'关联学生暂不可用'},row),available};
      });
    }),
    revoke:(actor,tenant,linkId)=>transaction(async tx=>{
      await manager(tx,actor,tenant);
      const row=(await tx.query('SELECT * FROM speaking.guardian_links WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[tenant,id(linkId)])).rows[0];
      requireValue(row,'GUARDIAN_LINK_UNAVAILABLE','关联不存在或当前无权访问。',404);return revokeRow(tx,actor,row,'institution_request');
    }),
    revokeMine:(actor,tenant,linkId)=>transaction(async tx=>{
      await lockTenant(tx,tenant);await account(tx,actor);
      const row=(await tx.query('SELECT * FROM speaking.guardian_links WHERE tenant_id=$1 AND id=$2 AND guardian_user_id=$3 FOR UPDATE',[tenant,id(linkId),actor])).rows[0];
      requireValue(row,'GUARDIAN_LINK_UNAVAILABLE','关联不存在或当前无权访问。',404);return revokeRow(tx,actor,row,'guardian_request');
    }),
    // Future endpoints must use this gate for the actual local DB read/write in
    // the same transaction. Do not return/cache a grant as a reusable credential,
    // hold it over a network call, or pass the parent's identity as the student.
    withChildAccess:(actor,tenant,linkId,scope,work,{allowUnavailable=false}={})=>transaction(async tx=>{
      requireValue(supportedScopes.includes(scope)&&typeof work==='function','INVALID_GUARDIAN_SCOPE','访问范围无效。');
      const organization=await lockTenant(tx,tenant);if(!allowUnavailable)available(organization);await account(tx,actor);
      const row=(await tx.query("SELECT * FROM speaking.guardian_links WHERE tenant_id=$1 AND id=$2 AND guardian_user_id=$3 AND status='active' FOR SHARE",[tenant,id(linkId),actor])).rows[0];
      requireValue(row&&row.scopes.includes(scope),'GUARDIAN_LINK_UNAVAILABLE','关联不存在或当前无权访问。',404);
      const pupil=await student(tx,tenant,row.student_membership_id,!allowUnavailable);
      return work(tx,Object.freeze({tenantId:tenant,studentId:pupil.id,guardianId:actor,linkId:row.id,scope}));
    }),
  };
}
