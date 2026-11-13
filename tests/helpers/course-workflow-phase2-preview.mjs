import {randomUUID} from 'node:crypto';
import {writeFile,mkdir} from 'node:fs/promises';
import {accountFixture} from './accounts.mjs';
import {publicationFixture} from './publication-fixture.mjs';
import {previewRuntimeOptions,syntheticAudio} from './preview-runtime.mjs';
import {visitingScene} from '../../fixtures/scene-authoring-example.mjs';
import {initializeSpeechSettings,createSpeechSettings} from '../../server/speech-settings.mjs';
import {createSpeechPreview} from '../../server/speech-preview.mjs';
import {createCourseArt} from '../../server/course-art.mjs';
import {createWorkspaceApp} from '../../server/workspace-http.mjs';

// Disposable browser QA only. Never reads .env or calls real text, image or voice services.
const outputDir=process.env.SPEAKING_WORKFLOW_QA_OUTPUT??'artifacts/private/course-ux-phase2';
const cleanups=[],f=await accountFixture({after:fn=>cleanups.push(fn)});
let spoken='';const pkg=visitingScene(),runtime=previewRuntimeOptions({asrText:()=>spoken,goalExamples:Object.fromEntries(pkg.turns.map(t=>[t.id,t.text]))});
const h=await publicationFixture(f,{scene:true,previewOptions:runtime});await initializeSpeechSettings(f.database,runtime.config);
const speechSettings=createSpeechSettings(f.database,{publication:h.publication,config:runtime.config});
const speechPreview=createSpeechPreview(f.database,{settings:speechSettings,providerFactory:()=>({synthesize:async()=>({bytes:Buffer.from(syntheticAudio.base64,'base64')})})});
const art=createCourseArt(f.database,{publication:h.publication,models:h.models,autoRun:false,generate:async()=>{throw Error('Synthetic QA: image generation disabled');}});
async function make(title,complete=false){console.log('Preparing '+title);const c=await h.make({actor:f.platform,tenant:null,shared:true});await f.database.query("UPDATE speaking.authoring_revisions SET proposal=jsonb_set(proposal,'{title}',$2::jsonb) WHERE draft_id=$1",[c.draft.id,JSON.stringify(title)]);if(complete)for(const r of pkg.roles.filter(r=>r.playable)){spoken=pkg.turns.find(t=>t.speakerRoleId===r.id).text;await h.preview(c,'first',r.id);}return c;}
const editing=await make('做客交流 · 内容准备'),ready=await make('做客交流 · 提交检查',true),returned=await make('做客交流 · 退回检查',true),published=await make('做客交流 · 正式版检查',true);
const submission=await h.publication.submit(f.platform.id,null,returned.draft.id,h.submission(1));await h.publication.decide(f.platform.id,null,returned.draft.id,{requestId:randomUUID(),revision:1,reviewId:submission.reviewId,decision:'return',note:'请缩短招待饮料活动的帮助提示，并核对客人的表达难度。'});
const approval=await h.approve(published);await h.publication.publish(f.platform.id,null,published.draft.id,h.publishInput(1,approval.reviewId,null));
const pending=await make('做客交流 · 待审核检查',true),approved=await make('做客交流 · 待发布检查',true); await h.publication.submit(f.platform.id,null,pending.draft.id,h.submission(1)); await h.approve(approved);
const server=createWorkspaceApp({...f,materials:h.materials,authoring:h.authoring,authoringModels:h.models,publication:h.publication,speechSettings,speechPreview,art});
let busy=false;const pump=setInterval(async()=>{if(busy)return;busy=true;try{await h.materials.runNext();await h.authoring.runNext();}finally{busy=false;}},250);
server.listen(Number(new URL(f.baseURL).port),'127.0.0.1',async()=>{const meta={baseURL:f.baseURL,editing:editing.draft.id,ready:ready.draft.id,returned:returned.draft.id,published:published.draft.id,pending:pending.draft.id,approved:approved.draft.id};await mkdir(outputDir,{recursive:true});await writeFile(`${outputDir}/session.json`,JSON.stringify(meta,null,2));console.log(JSON.stringify(meta));});
async function close(){clearInterval(pump);server.closeAllConnections();await new Promise(r=>server.close(r));await speechPreview.close();await h.close();for(const fn of cleanups.reverse())await fn();process.exit(0);}
process.once('SIGINT',close);process.once('SIGTERM',close);
