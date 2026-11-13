import {accountFixture,testPassword} from './accounts.mjs';
import {publicationFixture} from './publication-fixture.mjs';
import {previewRuntimeOptions,syntheticAudio} from './preview-runtime.mjs';
import {initializeSpeechSettings,createSpeechSettings} from '../../server/speech-settings.mjs';
import {createSpeechPreview} from '../../server/speech-preview.mjs';
import {createWorkspaceApp} from '../../server/workspace-http.mjs';
import {writeFile,mkdir} from 'node:fs/promises';
const cleanup=[],f=await accountFixture({after:fn=>cleanup.push(fn)}),runtime=previewRuntimeOptions();
const h=await publicationFixture(f,{scene:true,previewOptions:runtime});
await initializeSpeechSettings(f.database,runtime.config);
const course=await h.make({actor:f.platform,tenant:null,shared:true});
const speechSettings=createSpeechSettings(f.database,{publication:h.publication,config:runtime.config});
const speechPreview=createSpeechPreview(f.database,{settings:speechSettings,providerFactory:()=>({synthesize:async()=>({bytes:Buffer.from(syntheticAudio.base64,'base64')})})});
const server=createWorkspaceApp({...f,publication:h.publication,authoring:h.authoring,materials:h.materials,authoringModels:h.models,speechSettings,speechPreview});
server.listen(Number(new URL(f.baseURL).port),'127.0.0.1',async()=>{
  const metadata={baseURL:f.baseURL,platform:`${f.baseURL}/admin?view=speech`,draft:`${f.baseURL}/admin?view=authoring&draft=${course.draft.id}`,username:f.platform.username,password:testPassword};
  await mkdir('artifacts/private/speech-ui',{recursive:true});await writeFile('artifacts/private/speech-ui/session.json',JSON.stringify(metadata,null,2));console.log(JSON.stringify(metadata));
});
process.on('SIGINT',()=>server.close(async()=>{await speechPreview.close();await h.close();for(const fn of cleanup.reverse())await fn();process.exit(0);}));
