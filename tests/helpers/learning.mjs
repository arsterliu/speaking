import { createTeachingService,recordingNoticeVersion } from '../../server/teaching-service.mjs';
import {createLearningCatalog} from '../../server/learning-catalog.mjs';
import {courseRuntimeHash} from '../../server/course-runtime.mjs';
import { createHash,randomUUID } from 'node:crypto';
import { fixed } from '../../server/course.mjs';
import { createCourses,fruitAdapter } from '../../server/courses.mjs';
import { createInstitutionLearning } from '../../server/institution-learning.mjs';
import { loadConfig } from '../../server/providers.mjs';
import { createServiceUsage } from '../../server/service-usage.mjs';
// Historical fixtures bypass the retired publication API. Never used by the app.
export async function seedHistoricalCourse(f,adapter=fruitAdapter,reviewNote='仅用于合成账号的历史课程测试。') {
  const definition=adapter.definition?{kind:'oral',packageSource:JSON.stringify(adapter.definition),runtimeHash:courseRuntimeHash}:{kind:'fruit',instructions:adapter.course.instructions,fixed,runtimeHash:courseRuntimeHash};
  const metadata={title:adapter.course.title,description:adapter.course.description,steps:adapter.course.steps.length};
  const hash=createHash('sha256').update(JSON.stringify({definition,metadata,version:adapter.course.version})).digest('hex');
  const row=(await f.database.query(`INSERT INTO speaking.course_versions(id,course_key,engine_version,content_hash,definition,metadata,reviewed_by,review_note)
    VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8) RETURNING *`,[randomUUID(),adapter.course.id,adapter.course.version,hash,JSON.stringify(definition),JSON.stringify(metadata),f.platform.id,reviewNote])).rows[0];
  return{id:row.id,...metadata,publishedAt:row.published_at};
}
export async function seedLearning(f,{now=Date.now,...options}={}) {
  const usage=createServiceUsage(f.database,{now});
  for(const tenant of [f.alpha,f.beta])await usage.savePeriod(f.platform.id,tenant.id,{startsAt:new Date(now()-60000).toISOString(),endsAt:new Date(now()+30*86400000).toISOString(),enabled:true,practiceLimit:100,assessmentLimit:100,callLimit:1000});
  const teaching=createTeachingService(f.database,{now});
  const group=await teaching.createClass(f.owner.id,f.alpha.id,{name:'周六口语一班'});
  for(const [kind,member] of [['teachers',f.teacherMember],['students',f.studentMember]])await teaching.setRelationship(f.owner.id,f.alpha.id,group.id,kind,{membershipId:member.id,status:'active'});
  const grant=()=>teaching.grantAuthorization(f.owner.id,f.alpha.id,f.studentMember.id,{source:'guardian',evidenceReference:'SYNTHETIC-QA-ONLY',grantedAt:new Date(now()-1000).toISOString(),expiresAt:new Date(now()+86400000).toISOString(),noticeVersion:recordingNoticeVersion,confirmed:true});await grant();
  const courses=createCourses({draftPath:'not-a-course-file'}),catalog=createLearningCatalog(f.database,{courses,now});
  const version=await seedHistoricalCourse(f);
  await catalog.grant(f.platform.id,f.alpha.id,{versionId:version.id,status:'active'});
  const task=await catalog.assign(f.teacher.id,f.alpha.id,{classId:group.id,versionId:version.id,title:'水果野餐',studentIds:null,dueAt:null});
  const learning=createInstitutionLearning(f.database,{now,enabled:true,preview:true,config:loadConfig({}),...options});
  const login=await f.signIn(f.student),session=await f.auth.session(login.headers);
  await f.database.query('INSERT INTO speaking.workspace_sessions(auth_session_id,selected_tenant_id) VALUES($1,$2)',[session.session.id,f.alpha.id]);
  return {teaching,group,catalog,version,task,learning,grant,login,principal:{actorId:f.student.id,tenantId:f.alpha.id,sessionId:session.session.id}};
}
