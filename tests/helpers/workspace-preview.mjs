import { accountFixture } from './accounts.mjs';
import { createWorkspaceApp } from '../../server/workspace-http.mjs';
import { createApp } from '../../server/http.mjs';
import { createStore } from '../../server/store.mjs';
import { loadConfig } from '../../server/providers.mjs';
import { createPracticeSettingsStore } from '../../server/practice-settings.mjs';
import { createHmac } from 'node:crypto';
import { seedLearning,seedHistoricalCourse } from './learning.mjs';
import { randomUUID } from 'node:crypto';
import { syntheticConfig,syntheticResult,insertSyntheticAttempt } from './feedback.mjs';
import { mkdir,writeFile,readFile } from 'node:fs/promises';
import { createOralCourse } from '../../server/oral-course.mjs';
import { createLearningCatalog } from '../../server/learning-catalog.mjs';
import { syntheticDiagnosticAssessor } from './diagnostics.mjs';
import { createGuardianLinks } from '../../server/guardian-links.mjs';

// Explicit, disposable UI QA only. No .env, external providers or persistent data.
const cleanups = [];
const fixture = await accountFixture({ after: work => cleanups.push(work) });
let sample=syntheticResult(),diagnosticAssessor=null;
const {catalog,learning,teaching,principal,task,group}=await seedLearning(fixture,{pronunciation:{config:syntheticConfig,normalize:async audio=>audio,assessorFactory:async()=>({assess:async(pcm,options)=>diagnosticAssessor?diagnosticAssessor.assess(pcm,options):sample})}});
await teaching.saveProfile(fixture.owner.id,fixture.alpha.id,fixture.studentMember.id,{studentNumber:'QA001',grade:'三年级'});
let practice=await learning.start(principal,{taskId:task.id,requestId:randomUUID()});
for(const text of ['Yes, I like apples.',"No, I don't like bananas.",'Do you like apples?','Do you like bananas?'])practice=await learning.action(principal,practice.id,'submit',{text,revision:practice.revision,requestId:randomUUID()});
practice=await learning.action(principal,practice.id,'decide',{choice:'apples',revision:practice.revision,requestId:randomUUID()});
for(const score of [syntheticResult(),syntheticResult({apples:34.4,bananas:16})]) {
  sample=score;const input=await insertSyntheticAttempt(fixture.database,fixture.alpha.id,practice.id,{attempt:{target:'apples'}});await learning.assess(principal,practice.id,input);
}
// Optional disposable states for product-design QA. Never used by the actual app.
if(process.argv.includes('--course-states')) {
  const course=createOralCourse(JSON.parse(await readFile(new URL('../../fixtures/oral-config-example.json',import.meta.url),'utf8')));
  const additional=createLearningCatalog(fixture.database,{courses:{get:id=>id===course.course.id?course:undefined,list:()=>[course]}});
  const version=await seedHistoricalCourse(fixture,course);
  await additional.grant(fixture.platform.id,fixture.alpha.id,{versionId:version.id,status:'active'});
  await additional.assign(fixture.teacher.id,fixture.alpha.id,{classId:group.id,versionId:version.id,title:'教室里的小伙伴（合成验收）',studentIds:null,dueAt:null});
}
if(process.argv.includes('--diagnostic-states')) {
  for(const kind of ['unauthorized','timeout']) {
    diagnosticAssessor=await syntheticDiagnosticAssessor(kind);
    const input=await insertSyntheticAttempt(fixture.database,fixture.alpha.id,practice.id);
    await learning.assess(principal,practice.id,input);
  }
  diagnosticAssessor=null;
  sample={status:'unassessable',segments:[],issues:['no-match'],endReason:'session-stopped'};
  const input=await insertSyntheticAttempt(fixture.database,fixture.alpha.id,practice.id);
  await learning.assess(principal,practice.id,input);
  sample=syntheticResult();
}
if(process.argv.includes('--design-states')) {
  const invited=await fixture.account('invited_teacher');
  await fixture.account('waiting_member');
  const multi=await fixture.account('multi_teacher');
  await fixture.tenants.addMember(fixture.owner.id,fixture.alpha.id,{userId:multi.id,displayName:'兼任教务的老师',roles:['teacher','org_admin']});
  await fixture.tenants.addMember(fixture.other.id,fixture.beta.id,{userId:multi.id,displayName:'另一机构的老师',roles:['teacher']});
  const invitation=await fixture.invites.createMember(fixture.owner.id,fixture.alpha.id,{username:invited.username,displayName:'受邀老师',roles:['teacher']});
  const fresh=await fixture.invites.createMember(fixture.owner.id,fixture.alpha.id,{username:'new_student_qa',displayName:'待加入学生',roles:['student']});
  await mkdir(new URL('../../artifacts/private/',import.meta.url),{recursive:true});
  await writeFile(new URL('../../artifacts/private/design-states.json',import.meta.url),JSON.stringify({baseURL:fixture.baseURL,existingInvitation:`${fixture.baseURL}/join#token=${invitation.token}`,newInvitation:`${fixture.baseURL}/join#token=${fresh.token}`},null,2));
}
const owners = new WeakMap();
if(process.argv.includes('--family-states')) {
  const guardians=createGuardianLinks(fixture.database),parent=await fixture.account('family_parent');
  const args={studentId:fixture.studentMember.id,username:parent.username,scopes:['learning_summary','recording_authorization'],verificationReference:'SYNTHETIC-FAMILY-UI',confirmed:true};
  const link=await guardians.createInvitation(fixture.owner.id,fixture.alpha.id,args);await guardians.accept(parent.id,link.token,{confirmed:true});
  const sibling=await fixture.account('sibling_qa'),siblingMember=await fixture.tenants.addMember(fixture.owner.id,fixture.alpha.id,{userId:sibling.id,displayName:'小周',roles:['student']});
  await teaching.saveProfile(fixture.owner.id,fixture.alpha.id,siblingMember.id,{studentNumber:'QA002',grade:'四年级'});
  const second=await guardians.createInvitation(fixture.owner.id,fixture.alpha.id,{...args,studentId:siblingMember.id});await guardians.accept(parent.id,second.token,{confirmed:true});
  const invitation=await guardians.createInvitation(fixture.owner.id,fixture.alpha.id,{...args,username:'new_parent_qa'});
  await mkdir(new URL('../../artifacts/private/',import.meta.url),{recursive:true});
  await writeFile(new URL('../../artifacts/private/family-states.json',import.meta.url),JSON.stringify({baseURL:fixture.baseURL,studentId:fixture.studentMember.id,tenantId:fixture.alpha.id,linkId:link.id,family:`${fixture.baseURL}/learn?view=children&institution=${fixture.alpha.id}&child=${link.id}`,org:`${fixture.baseURL}/org?view=students&student=${fixture.studentMember.id}`,newInvitation:`${fixture.baseURL}/family-join#token=${invitation.token}`},null,2));
}
const lab = createApp({ store: createStore(), config: loadConfig({}), practiceSettingsStore: createPracticeSettingsStore(),
  expectedOrigin: fixture.baseURL, resolveOwner: req => owners.get(req) });
const server = createWorkspaceApp({ ...fixture, catalog,learning,legacy: (req, res, login) => {
  owners.set(req, createHmac('sha256', fixture.secret).update(login.actorId).digest('hex')); lab.emit('request', req, res);
} });
server.listen(Number(new URL(fixture.baseURL).port), '127.0.0.1', () => process.stdout.write(`一次性工作台验收环境：${fixture.baseURL}\n账号为 tests/helpers/accounts.mjs 中的合成账号，仅存在于内存。\n`));
async function close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); lab.emit('close'); for (const work of cleanups.reverse()) await work(); process.exit(0); }
process.once('SIGINT', close); process.once('SIGTERM', close);
