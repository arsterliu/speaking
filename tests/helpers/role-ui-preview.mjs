import { randomUUID } from 'node:crypto';
import { accountFixture } from './accounts.mjs';
import { publicationFixture } from './publication-fixture.mjs';
import { createWorkspaceApp } from '../../server/workspace-http.mjs';
import { createTeachingService } from '../../server/teaching-service.mjs';
import { createGuardianLinks } from '../../server/guardian-links.mjs';

// Isolated in-memory data and synthetic generation only. Never loads .env.local.
const cleanups=[],f=await accountFixture({after:work=>cleanups.push(work)}),h=await publicationFixture(f);
const teaching=createTeachingService(f.database),guardians=createGuardianLinks(f.database);
const staff=async(username,roles)=>{
  const user=await f.account(username),member=await f.tenants.addMember(f.owner.id,f.alpha.id,{userId:user.id,displayName:`${username}（合成）`,roles});
  return {user,member};
};
const admin=await staff('org_admin_qa',['org_admin']),reviewer=await staff('review_only_qa',['teacher']),publisher=await staff('publish_only_qa',['teacher']);
await h.materials.setAuthor(f.owner.id,f.alpha.id,{membershipId:f.teacherMember.id,enabled:false});
for(const [person,canReview,canPublish]of [[reviewer,true,false],[publisher,false,true]])await h.publication.setPermissions(f.owner.id,f.alpha.id,{requestId:randomUUID(),membershipId:person.member.id,canReview,canPublish});
const ownerMember=(await f.tenants.listMembers(f.owner.id,f.alpha.id)).find(member=>member.roles.includes('org_owner'));
await f.tenants.setMemberRoles(f.owner.id,f.alpha.id,ownerMember.id,['org_owner','teacher']);
await f.tenants.addMember(f.owner.id,f.alpha.id,{userId:f.platform.id,displayName:'平台兼学生（合成）',roles:['student']});
const group=await teaching.createClass(f.owner.id,f.alpha.id,{name:'待安排学生的班级（合成）'});
for(const member of [f.teacherMember,ownerMember,reviewer.member,publisher.member])await teaching.setRelationship(f.owner.id,f.alpha.id,group.id,'teachers',{membershipId:member.id,status:'active'});
await teaching.saveProfile(f.owner.id,f.alpha.id,f.studentMember.id,{studentNumber:'QA001',grade:'三年级'});
const parent=await f.account('guardian_qa'),invite=await guardians.createInvitation(f.owner.id,f.alpha.id,{studentId:f.studentMember.id,username:parent.username,scopes:['learning_summary'],verificationReference:'SYNTHETIC-ROLE-AUDIT',confirmed:true});
await guardians.accept(parent.id,invite.token,{confirmed:true});
const course=await h.make({actor:f.platform,tenant:null,shared:true});await h.preview(course);const review=await h.approve(course);
const release=await h.publication.publish(f.platform.id,null,course.draft.id,h.publishInput(1,review.reviewId,null));
const failed=await h.authoring.create(f.platform.id,null,{requestId:randomUUID(),selectionId:course.selection.id});
await f.database.query("UPDATE speaking.authoring_jobs SET status='failed',reason='合成验收：处理结果需要核对，未调用外部服务。' WHERE id=$1",[failed.id]);
await f.tenants.setTenantState(f.platform.id,f.beta.id,{status:'suspended',serviceUntil:null});
const server=createWorkspaceApp({...f,materials:h.materials,authoring:h.authoring,authoringModels:h.models,publication:h.publication});
server.listen(Number(new URL(f.baseURL).port),'127.0.0.1',()=>process.stdout.write(JSON.stringify({baseURL:f.baseURL,groupId:group.id,publicationId:release.publicationId,jobId:failed.id,accounts:['platform_admin','owner_alpha','owner_beta',admin.user.username,f.teacher.username,reviewer.user.username,publisher.user.username,f.student.username,parent.username]})+'\n'));
async function close(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await server.authoringClosed;await server.materialsClosed;await h.close();for(const work of cleanups.reverse())await work();process.exit(0);}
process.once('SIGINT',close);process.once('SIGTERM',close);
