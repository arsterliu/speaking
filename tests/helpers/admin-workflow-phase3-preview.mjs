import {randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {accountFixture} from './accounts.mjs';
import {publicationFixture} from './publication-fixture.mjs';
import {createWorkspaceApp} from '../../server/workspace-http.mjs';

// Disposable QA database and synthetic models only. No .env, no real provider.
// localhost isolates browser cookies from the normal 127.0.0.1 workspace.
const cleanups=[],f=await accountFixture({after:fn=>cleanups.push(fn)},{baseURL:'http://localhost:4187'}),h=await publicationFixture(f);
for(const [name,roles,review,publish] of [['reviewer_phase3',['teacher'],true,false],['publisher_phase3',['teacher'],false,true],['admin_phase3',['org_admin'],true,true]]){
  const user=await f.account(name),member=await f.tenants.addMember(f.owner.id,f.alpha.id,{userId:user.id,displayName:`${name}（隔离验收）`,roles});
  if(roles.includes('teacher'))await h.publication.setPermissions(f.owner.id,f.alpha.id,{requestId:randomUUID(),membershipId:member.id,canReview:review,canPublish:publish});
}
async function course(title,options){const c=await h.make(options);await f.database.query("UPDATE speaking.authoring_revisions SET proposal=jsonb_set(proposal,'{title}',$2::jsonb) WHERE draft_id=$1",[c.draft.id,JSON.stringify(title)]);await h.preview(c);return c;}
const pending=await course('隔离验收 · 教师提交待审核'),approved=await course('隔离验收 · 审核通过待发布'),returned=await course('隔离验收 · 退回待修改'),invalid=await course('隔离验收 · 来源撤销待处理');
await h.publication.submit(f.teacher.id,f.alpha.id,pending.draft.id,h.submission(1));await h.approve(approved);
for(const c of [returned,invalid]){
  const s=await h.publication.submit(f.teacher.id,f.alpha.id,c.draft.id,h.submission(1));
  if(c===returned)await h.publication.decide(f.owner.id,f.alpha.id,c.draft.id,{requestId:randomUUID(),revision:1,reviewId:s.reviewId,decision:'return',note:'请缩短帮助说明，并保留现有教学目标。'});
  else await h.materials.changeState(f.owner.id,f.alpha.id,c.source.id,{version:(await h.materials.get(f.owner.id,f.alpha.id,c.source.id)).version,action:'revoke',confirmed:true});
}
const paused=await h.authoring.create(f.teacher.id,f.alpha.id,{requestId:randomUUID(),selectionId:pending.selection.id});
await h.authoring.runNext();
await f.database.query("UPDATE speaking.authoring_jobs SET status='waiting_service',reason='课程 token 预算已用完' WHERE id=$1",[paused.id]);
await f.database.query('UPDATE speaking.authoring_token_budgets SET token_limit=1 WHERE id=(SELECT budget_id FROM speaking.authoring_jobs WHERE id=$1)',[paused.id]);
const publicCourse=await course('隔离验收 · 平台公共课时',{actor:f.platform,tenant:null,shared:true});await h.approve(publicCourse);
const server=createWorkspaceApp({...f,materials:h.materials,authoring:h.authoring,authoringModels:h.models,publication:h.publication});
server.listen(4187,'127.0.0.1',async()=>{const meta={baseURL:f.baseURL,tenant:f.alpha.id,pending:pending.draft.id,approved:approved.draft.id,returned:returned.draft.id,invalid:invalid.draft.id,paused:paused.id,publicCourse:publicCourse.draft.id};await mkdir('artifacts/private/admin-workflow-phase3',{recursive:true});await writeFile('artifacts/private/admin-workflow-phase3/session.json',JSON.stringify(meta,null,2));console.log(JSON.stringify(meta));});
async function close(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await server.authoringClosed;await server.materialsClosed;await h.close();for(const fn of cleanups.reverse())await fn();process.exit(0);}
process.once('SIGINT',close);process.once('SIGTERM',close);
