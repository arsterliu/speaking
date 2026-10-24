import { randomUUID } from 'node:crypto';
import { accountFixture } from './accounts.mjs';
import { publicationFixture } from './publication-fixture.mjs';
import { createWorkspaceApp } from '../../server/workspace-http.mjs';
import { createCourseIssues } from '../../server/course-issues.mjs';
import { createTeachingService } from '../../server/teaching-service.mjs';
import { createServiceUsage } from '../../server/service-usage.mjs';

// Disposable memory database and synthetic providers. Never loads .env or production content.
const cleanups=[],f=await accountFixture({after:work=>cleanups.push(work)}),h=await publicationFixture(f);
const course=await h.make({actor:f.platform,tenant:null,shared:true});await h.preview(course);const review=await h.approve(course);
const release=await h.publication.publish(f.platform.id,null,course.draft.id,h.publishInput(1,review.reviewId,null));
await h.publication.createRevision(f.platform.id,null,course.draft.id,{requestId:randomUUID(),revision:1});await h.preview(course);await h.publication.submit(f.platform.id,null,course.draft.id,h.submission(2));
const pending=await h.authoring.create(f.platform.id,null,{requestId:randomUUID(),selectionId:course.selection.id});
await f.database.query("UPDATE speaking.authoring_jobs SET status='failed',reason='合成验收：制作需要检查，没有外部调用。' WHERE id=$1",[pending.id]);
const privateCourse=await h.make();await h.preview(privateCourse);await h.approve(privateCourse);
const issues=createCourseIssues(f.database,{publication:h.publication,materials:h.materials,models:h.models});
await issues.create(f.teacher.id,f.alpha.id,{requestId:randomUUID(),publicationId:release.publicationId,category:'interaction',title:'请核对主动提问后的引导',reproduction:'合成验收：请检查主动提问后能否正常进入后续目标，不包含学生信息。',privacyConfirmed:true});
const member=await f.tenants.addMember(f.owner.id,f.alpha.id,{userId:f.platform.id,displayName:'平台兼任教务（合成）',roles:['org_admin','teacher']});
const teaching=createTeachingService(f.database),group=await teaching.createClass(f.owner.id,f.alpha.id,{name:'周六口语班（合成）'});
for(const membershipId of [member.id,f.teacherMember.id])await teaching.setRelationship(f.owner.id,f.alpha.id,group.id,'teachers',{membershipId,status:'active'});
await createServiceUsage(f.database).savePeriod(f.platform.id,f.alpha.id,{startsAt:new Date(Date.now()-60000).toISOString(),endsAt:new Date(Date.now()+86400000).toISOString(),enabled:true,practiceLimit:0,assessmentLimit:100,callLimit:1000});
await f.tenants.setTenantState(f.platform.id,f.beta.id,{status:'active',serviceUntil:new Date(Date.now()+2*86400000).toISOString()});
const server=createWorkspaceApp({...f,materials:h.materials,authoring:h.authoring,authoringModels:h.models,publication:h.publication,issues});
server.listen(Number(new URL(f.baseURL).port),'127.0.0.1',()=>process.stdout.write(JSON.stringify({baseURL:f.baseURL,publicDraftId:course.draft.id,privateDraftId:privateCourse.draft.id,jobId:pending.id})+'\n'));
async function close(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await server.authoringClosed;await server.materialsClosed;await h.close();for(const work of cleanups.reverse())await work();process.exit(0);}
process.once('SIGINT',close);process.once('SIGTERM',close);
