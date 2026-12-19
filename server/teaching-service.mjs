import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createTenantService } from './tenant-service.mjs';
import { requireValue, fault } from './errors.mjs';

export const recordingNoticeVersion = 'speech-practice-v2';
export const supportsRecordingNotice = version => ['speech-practice-v1',recordingNoticeVersion].includes(version);
const hash = value => createHash('sha256').update(value).digest('hex');
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
function id(value) { requireValue(typeof value === 'string' && uuid.test(value), 'INVALID_ID', '标识无效。'); return value; }
function text(value, max = 80, empty = false) {
  requireValue(typeof value === 'string' && value.length <= max && (empty || value.trim().length > 0) && !/[\u0000-\u001f\u007f]/u.test(value), 'INVALID_INPUT', '请填写有效且长度合适的文本。');
  return value.trim();
}
function shape(input, keys) { requireValue(input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === keys.length && keys.every(key => Object.hasOwn(input, key)), 'INVALID_INPUT', '字段缺失或包含不允许的字段。'); }
function date(value) { requireValue(typeof value === 'string' && /Z$|[+-]\d{2}:\d{2}$/u.test(value) && Number.isFinite(Date.parse(value)), 'INVALID_DATE', '日期须包含时区。'); return new Date(value); }
function courseClass(row) { return { id: row.id, tenantId: row.tenant_id, name: row.name, status: row.status }; }
const rolesSelect = `ARRAY(SELECT role FROM speaking.membership_roles r WHERE r.tenant_id=m.tenant_id AND r.membership_id=m.id) AS roles`;
const membersSelect = `SELECT m.*, a.status AS account_status, ${rolesSelect}, p.student_number, p.grade FROM speaking.memberships m
  JOIN speaking.accounts a ON a.id=m.user_id LEFT JOIN speaking.student_profiles p ON p.tenant_id=m.tenant_id AND p.membership_id=m.id`;

export function createTeachingService(database, { now = Date.now } = {}) {
  async function transaction(work) {
    try { return await database.transaction(work); }
    catch (error) {
      if (error.code === '23505') throw fault('TEACHING_RECORD_EXISTS', '学号或教学关系已存在，请检查现有记录。', 409);
      if (error.code === '23503') throw fault('TEACHING_RELATION_INVALID', '教学关系无效，不能跨机构关联。', 409);
      throw error;
    }
  }
  async function access(tx, actor, tenantId, lock = false) {
    id(tenantId);
    if (lock) await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE', [tenantId]);
    return createTenantService({ transaction: work => work(tx) }, { now }).getAccess(actor, tenantId);
  }
  function manager(ctx, write = false) {
    requireValue(ctx.membership.roles.some(role => ['org_owner','org_admin'].includes(role)), 'TEACHING_FORBIDDEN', '需要本机构管理权限。', 403);
    if (write) available(ctx);
  }
  function available(ctx) { requireValue(ctx.serviceAvailable, 'INSTITUTION_UNAVAILABLE', '机构服务暂不可用。', 403); }
  async function classRow(tx, tenantId, classId) {
    const row = (await tx.query('SELECT * FROM speaking.classes WHERE tenant_id=$1 AND id=$2', [tenantId, id(classId)])).rows[0];
    requireValue(row, 'CLASS_NOT_FOUND', '班级不存在或无权访问。', 404); return row;
  }
  async function assigned(tx, ctx, classId) {
    requireValue(ctx.membership.roles.includes('teacher'), 'TEACHING_FORBIDDEN', '需要教师身份。', 403);
    const row = (await tx.query("SELECT membership_id FROM speaking.class_teachers WHERE tenant_id=$1 AND class_id=$2 AND membership_id=$3 AND status='active'", [ctx.tenant.id, classId, ctx.membership.id])).rows[0];
    requireValue(row, 'CLASS_NOT_FOUND', '班级不存在或无权访问。', 404);
  }
  async function member(tx, tenantId, membershipId) {
    const row = (await tx.query(`${membersSelect} WHERE m.tenant_id=$1 AND m.id=$2`, [tenantId, id(membershipId)])).rows[0];
    requireValue(row, 'MEMBER_NOT_FOUND', '成员不存在或不属于本机构。', 404); return row;
  }
  const eligible = (row, role) => row.status === 'active' && row.account_status === 'active' && row.roles.includes(role);
  async function student(tx, tenantId, membershipId) {
    const row = await member(tx, tenantId, membershipId);
    requireValue(eligible(row, 'student'), 'STUDENT_UNAVAILABLE', '学生身份不可用。', 403); return row;
  }
  async function ensureProfile(tx, tenantId, membershipId) {
    await tx.query('INSERT INTO speaking.student_profiles (tenant_id,membership_id) VALUES ($1,$2) ON CONFLICT (tenant_id,membership_id) DO NOTHING', [tenantId,membershipId]);
  }
  async function audit(tx, actor, tenantId, action, target, details = {}) {
    await tx.query('INSERT INTO speaking.audit_events (id,tenant_id,actor_id,action,target_id,details) VALUES ($1,$2,$3,$4,$5,$6::jsonb)', [randomUUID(),tenantId,actor,action,target,JSON.stringify(details)]);
  }
  async function authorization(tx, tenantId, membershipId, details = false) {
    const row = (await tx.query(`SELECT * FROM speaking.recording_authorizations WHERE tenant_id=$1 AND student_membership_id=$2
      ORDER BY (status='active') DESC,recorded_at DESC,id DESC LIMIT 1`, [tenantId,membershipId])).rows[0];
    if (!row) return { status: 'not_recorded', allowed: false };
    const status = row.status !== 'active' ? row.status : !supportsRecordingNotice(row.notice_version) ? 'outdated'
      : new Date(row.expires_at).getTime() <= now() ? 'expired' : 'active';
    return { id: row.id, status, allowed: status === 'active', expiresAt: new Date(row.expires_at).toISOString(),
      ...(status==='active'&&row.notice_version!==recordingNoticeVersion?{previousNotice:true}:{}),
      ...(details ? { noticeVersion: row.notice_version, source: row.source, evidenceReference: row.evidence_reference,
        grantedAt: new Date(row.granted_at).toISOString(), recordedAt: new Date(row.recorded_at).toISOString(),
        revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null, revokeReason: row.revoke_reason } : {}) };
  }
  async function studentDto(tx, row, details = false) {
    return { id: row.id, displayName: row.display_name, status: row.status, eligible: eligible(row,'student'),
      studentNumber: row.student_number ?? '', grade: row.grade ?? '', authorization: await authorization(tx,row.tenant_id,row.id,details) };
  }
  async function teacherCanSeeStudent(tx, ctx, studentId) {
    requireValue(ctx.membership.roles.includes('teacher'), 'TEACHING_FORBIDDEN', '需要教师身份。', 403);
    const rows = await tx.query(`SELECT e.class_id FROM speaking.class_enrollments e JOIN speaking.classes c ON c.tenant_id=e.tenant_id AND c.id=e.class_id
      JOIN speaking.class_teachers t ON t.tenant_id=e.tenant_id AND t.class_id=e.class_id WHERE e.tenant_id=$1 AND e.membership_id=$2
      AND e.status='active' AND c.status='active' AND t.status='active' AND t.membership_id=$3`, [ctx.tenant.id,studentId,ctx.membership.id]);
    requireValue(rows.rows.length, 'STUDENT_NOT_FOUND', '学生不存在或不在任教范围内。', 404);
  }
  async function roster(tx, ctx, classId, scope) {
    const row = await classRow(tx,ctx.tenant.id,classId);
    if (scope === 'manage') manager(ctx); else { await assigned(tx,ctx,classId); requireValue(row.status==='active','CLASS_UNAVAILABLE','班级已归档。',403); }
    const teacherRows = (await tx.query(`${membersSelect} JOIN speaking.class_teachers r ON r.tenant_id=m.tenant_id AND r.membership_id=m.id
      WHERE r.tenant_id=$1 AND r.class_id=$2 AND r.status='active' ORDER BY m.display_name,m.id`, [ctx.tenant.id,classId])).rows;
    const pupilRows = (await tx.query(`${membersSelect} JOIN speaking.class_enrollments e ON e.tenant_id=m.tenant_id AND e.membership_id=m.id
      WHERE e.tenant_id=$1 AND e.class_id=$2 AND e.status='active' ORDER BY m.display_name,m.id`, [ctx.tenant.id,classId])).rows;
    const students = []; for (const pupil of pupilRows) if (scope==='manage' || eligible(pupil,'student')) students.push(await studentDto(tx,pupil,scope==='manage'));
    return { ...courseClass(row), canAssign:ctx.membership.roles.includes('teacher')&&teacherRows.some(t=>t.id===ctx.membership.id&&eligible(t,'teacher')), teachers: teacherRows.filter(item => scope==='manage' || eligible(item,'teacher')).map(item => ({ id:item.id,displayName:item.display_name,eligible:eligible(item,'teacher') })), students };
  }
  async function recordingAllowed(tx, ctx, studentId) {
    available(ctx); const row = await student(tx,ctx.tenant.id,studentId);
    const consent = await authorization(tx,ctx.tenant.id,studentId);
    requireValue(consent.allowed, 'RECORDING_NOT_AUTHORIZED', '这位学生的录音授权尚未生效或已撤回。', 403);
    return { row, consent };
  }
  async function station(tx, token) {
    requireValue(typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(token), 'STATION_EXPIRED', '学生模式已结束，请交还给老师。', 401);
    const row = (await tx.query('SELECT * FROM speaking.student_stations WHERE token_hash=$1', [hash(token)])).rows[0];
    requireValue(row?.status==='active' && new Date(row.expires_at).getTime()>now(), 'STATION_EXPIRED', '学生模式已结束，请交还给老师。', 401);
    const instructor = await member(tx,row.tenant_id,row.teacher_membership_id);
    const ctx = await access(tx,instructor.user_id,row.tenant_id);
    await assigned(tx,ctx,row.class_id);
    const group = await classRow(tx,row.tenant_id,row.class_id);
    requireValue(group.status==='active','CLASS_UNAVAILABLE','班级已归档。',403);
    const enrolled = (await tx.query("SELECT membership_id FROM speaking.class_enrollments WHERE tenant_id=$1 AND class_id=$2 AND membership_id=$3 AND status='active'", [row.tenant_id,row.class_id,row.student_membership_id])).rows.length;
    requireValue(enrolled,'STUDENT_NOT_FOUND','当前学生已不在这个班级。',403);
    const { row:pupil,consent } = await recordingAllowed(tx,ctx,row.student_membership_id);
    requireValue(consent.id===row.authorization_id,'RECORDING_NOT_AUTHORIZED','录音授权已变化，请重新交接设备。',403);
    return { id:row.id,tenantId:row.tenant_id,organization:ctx.tenant.name,classId:row.class_id,className:group.name,
      student:{ id:pupil.id,displayName:pupil.display_name },expiresAt:new Date(row.expires_at).toISOString(),authorization:consent };
  }
  return {
    listClasses: (actor,tenantId,scope='manage') => transaction(async tx => {
      const ctx=await access(tx,actor,tenantId); if(scope==='manage') manager(ctx); else requireValue(ctx.membership.roles.includes('teacher'),'TEACHING_FORBIDDEN','需要教师身份。',403);
      const result=await tx.query(`SELECT c.* FROM speaking.classes c WHERE c.tenant_id=$1 ${scope==='manage' ? '' : "AND c.status='active' AND EXISTS (SELECT 1 FROM speaking.class_teachers t WHERE t.tenant_id=c.tenant_id AND t.class_id=c.id AND t.membership_id=$2 AND t.status='active')"} ORDER BY c.created_at,c.id`,scope==='manage'?[tenantId]:[tenantId,ctx.membership.id]);
      const groups=[];
      for(const row of result.rows) {
        const detail=await roster(tx,ctx,row.id,scope);
        const students=detail.students.filter(x=>x.eligible);
        groups.push({...courseClass(row),teachers:detail.teachers,studentCount:students.length,
          authorizedCount:students.filter(x=>x.authorization.allowed).length,
          ...(scope==='manage'?{unavailableStudentCount:detail.students.length-students.length}:{})});
      }
      return groups;
    }),
    getClass: (actor,tenantId,classId,scope='manage') => transaction(async tx => roster(tx,await access(tx,actor,tenantId),id(classId),scope)),
    createClass: (actor,tenantId,input) => transaction(async tx => {
      shape(input,['name']); manager(await access(tx,actor,tenantId,true),true); const classId=randomUUID();
      const row=(await tx.query('INSERT INTO speaking.classes (id,tenant_id,name) VALUES ($1,$2,$3) RETURNING *',[classId,tenantId,text(input.name)])).rows[0];
      await audit(tx,actor,tenantId,'class.created',classId); return courseClass(row);
    }),
    updateClass: (actor,tenantId,classId,input) => transaction(async tx => {
      shape(input,['name','status']); requireValue(['active','archived'].includes(input.status),'INVALID_CLASS_STATE','班级状态无效。');
      manager(await access(tx,actor,tenantId,true),input.status==='active'); await classRow(tx,tenantId,classId);
      const row=(await tx.query('UPDATE speaking.classes SET name=$3,status=$4,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *',[tenantId,classId,text(input.name),input.status])).rows[0];
      await audit(tx,actor,tenantId,'class.updated',classId,{status:input.status}); return courseClass(row);
    }),
    setRelationship: (actor,tenantId,classId,kind,input) => transaction(async tx => {
      shape(input,['membershipId','status']); requireValue(['teachers','students'].includes(kind)&&['active','removed'].includes(input.status),'INVALID_RELATION','教学关系无效。');
      manager(await access(tx,actor,tenantId,true),input.status==='active'); const group=await classRow(tx,tenantId,classId);
      const person=await member(tx,tenantId,input.membershipId); const role=kind==='teachers'?'teacher':'student';
      if(input.status==='active') { requireValue(group.status==='active','CLASS_UNAVAILABLE','请先恢复班级。',403); requireValue(eligible(person,role),'INVALID_CLASS_MEMBER','请先为成员设置有效的教师或学生身份。',403); }
      if(kind==='students') await ensureProfile(tx,tenantId,person.id);
      const table=kind==='teachers'?'class_teachers':'class_enrollments';
      await tx.query(`INSERT INTO speaking.${table} (tenant_id,class_id,membership_id,status) VALUES ($1,$2,$3,$4)
        ON CONFLICT (tenant_id,class_id,membership_id) DO UPDATE SET status=EXCLUDED.status,updated_at=now()`,[tenantId,classId,person.id,input.status]);
      await audit(tx,actor,tenantId,kind==='teachers'?'class.teacher_changed':'class.enrollment_changed',classId,{membershipId:person.id,status:input.status}); return {ok:true};
    }),
    listStudents: (actor,tenantId) => transaction(async tx => {
      manager(await access(tx,actor,tenantId)); const rows=(await tx.query(`${membersSelect} WHERE m.tenant_id=$1 AND EXISTS (SELECT 1 FROM speaking.membership_roles r WHERE r.tenant_id=m.tenant_id AND r.membership_id=m.id AND r.role='student') ORDER BY m.display_name,m.id`,[tenantId])).rows;
      const result=[]; for(const row of rows) result.push(await studentDto(tx,row,true)); return result;
    }),
    saveProfile: (actor,tenantId,studentId,input) => transaction(async tx => {
      shape(input,['studentNumber','grade']); manager(await access(tx,actor,tenantId,true),true); await student(tx,tenantId,studentId);
      await tx.query(`INSERT INTO speaking.student_profiles (tenant_id,membership_id,student_number,grade) VALUES ($1,$2,$3,$4)
        ON CONFLICT (tenant_id,membership_id) DO UPDATE SET student_number=EXCLUDED.student_number,grade=EXCLUDED.grade,updated_at=now()`,[tenantId,studentId,text(input.studentNumber,32,true)||null,text(input.grade,40,true)]);
      await audit(tx,actor,tenantId,'student.profile_updated',studentId); return studentDto(tx,await student(tx,tenantId,studentId),true);
    }),
    grantAuthorization: (actor,tenantId,studentId,input) => transaction(async tx => {
      shape(input,['source','evidenceReference','grantedAt','expiresAt','noticeVersion','confirmed']);
      manager(await access(tx,actor,tenantId,true),true); await student(tx,tenantId,studentId); await ensureProfile(tx,tenantId,studentId);
      requireValue(input.confirmed===true&&supportsRecordingNotice(input.noticeVersion)&&['guardian','adult_self'].includes(input.source),'INVALID_AUTHORIZATION','请核对用途、告知版本和实际授权来源。');
      const grantedAt=date(input.grantedAt),expiresAt=date(input.expiresAt);
      requireValue(grantedAt.getTime()<=now()&&expiresAt.getTime()>now()&&expiresAt>grantedAt,'INVALID_AUTHORIZATION_PERIOD','授权日期不能在未来，有效期须晚于当前时间。');
      await tx.query("UPDATE speaking.recording_authorizations SET status='superseded' WHERE tenant_id=$1 AND student_membership_id=$2 AND status='active'",[tenantId,studentId]);
      await tx.query(`INSERT INTO speaking.recording_authorizations (id,tenant_id,student_membership_id,purpose,notice_version,source,evidence_reference,granted_at,expires_at,recorded_by)
        VALUES ($1,$2,$3,'speech_practice',$4,$5,$6,$7,$8,$9)`,[randomUUID(),tenantId,studentId,input.noticeVersion,input.source,text(input.evidenceReference,160),grantedAt,expiresAt,actor]);
      await audit(tx,actor,tenantId,'student.authorization_recorded',studentId,{purpose:'speech_practice',noticeVersion:input.noticeVersion}); return authorization(tx,tenantId,studentId,true);
    }),
    revokeAuthorization: (actor,tenantId,studentId,reason) => transaction(async tx => {
      requireValue(['learner_request','guardian_request','record_correction'].includes(reason),'INVALID_REASON','请选择停止授权的原因。');
      const ctx=await access(tx,actor,tenantId,true); await member(tx,tenantId,studentId);
      if(ctx.membership.roles.some(role=>['org_owner','org_admin'].includes(role))) manager(ctx);
      else if(ctx.membership.roles.includes('student')) requireValue(ctx.membership.id===studentId,'STUDENT_NOT_FOUND','只能管理本人的录音授权。',404);
      else await teacherCanSeeStudent(tx,ctx,studentId);
      await tx.query("UPDATE speaking.recording_authorizations SET status='revoked',revoked_by=$3,revoked_at=$4,revoke_reason=$5 WHERE tenant_id=$1 AND student_membership_id=$2 AND status='active'",[tenantId,studentId,actor,new Date(now()),reason]);
      await audit(tx,actor,tenantId,'student.authorization_revoked',studentId,{reason}); return {ok:true};
    }),
    myLearning: (actor,tenantId) => transaction(async tx => {
      const ctx=await access(tx,actor,tenantId); requireValue(ctx.membership.roles.includes('student'),'TEACHING_FORBIDDEN','需要学生身份。',403);
      const row=await student(tx,tenantId,ctx.membership.id);
      const classes=(await tx.query("SELECT c.* FROM speaking.classes c JOIN speaking.class_enrollments e ON e.tenant_id=c.tenant_id AND e.class_id=c.id WHERE e.tenant_id=$1 AND e.membership_id=$2 AND e.status='active' AND c.status='active' ORDER BY c.created_at,c.id",[tenantId,row.id])).rows.map(courseClass);
      // Only the deadline belongs on the home page. Keep family details on the confirmation page.
      const pending=(await tx.query(`SELECT expires_at FROM speaking.student_family_requests
        WHERE tenant_id=$1 AND student_membership_id=$2 AND status='pending' AND expires_at>$3`,
        [tenantId,row.id,new Date(now())])).rows[0];
      return {student:await studentDto(tx,row),classes,serviceAvailable:ctx.serviceAvailable,
        ...(pending?{familyConfirmationDueAt:new Date(pending.expires_at).toISOString()}:{})};
    }),
    assertStudentCanRecord: (actor,tenantId) => transaction(async tx => {
      const ctx=await access(tx,actor,tenantId); requireValue(ctx.membership.roles.includes('student'),'TEACHING_FORBIDDEN','需要学生身份。',403);
      const {row,consent}=await recordingAllowed(tx,ctx,ctx.membership.id); return {tenantId,studentId:row.id,authorizationId:consent.id};
    }),
    createStation: (actor,tenantId,classId,studentId) => transaction(async tx => {
      const ctx=await access(tx,actor,tenantId,true); available(ctx); await assigned(tx,ctx,id(classId));
      const group=await classRow(tx,tenantId,classId); requireValue(group.status==='active','CLASS_UNAVAILABLE','班级已归档。',403);
      const enrollment=(await tx.query("SELECT membership_id FROM speaking.class_enrollments WHERE tenant_id=$1 AND class_id=$2 AND membership_id=$3 AND status='active'",[tenantId,classId,id(studentId)])).rows.length;
      requireValue(enrollment,'STUDENT_NOT_FOUND','学生不在这个班级。',404);
      const {consent}=await recordingAllowed(tx,ctx,studentId); const token=randomBytes(32).toString('base64url'); const stationId=randomUUID();
      const expires=new Date(Math.min(now()+20*60_000,Date.parse(consent.expiresAt),ctx.tenant.serviceUntil?Date.parse(ctx.tenant.serviceUntil):Infinity));
      await tx.query(`INSERT INTO speaking.student_stations (id,tenant_id,class_id,student_membership_id,teacher_membership_id,authorization_id,token_hash,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,[stationId,tenantId,classId,studentId,ctx.membership.id,consent.id,hash(token),expires]);
      await audit(tx,actor,tenantId,'student_station.started',studentId,{classId,stationId}); return {token,expiresAt:expires.toISOString()};
    }),
    getStation: token=>transaction(tx=>station(tx,token)),
    endStation: token=>transaction(async tx=>{
      if(typeof token==='string'&&/^[A-Za-z0-9_-]{43}$/u.test(token)) await tx.query("UPDATE speaking.student_stations SET status='revoked' WHERE token_hash=$1",[hash(token)]);
      return {ok:true};
    }),
  };
}
