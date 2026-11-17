import {accountFixture} from './accounts.mjs';
import {seedLearning} from './learning.mjs';
import {createWorkspaceApp} from '../../server/workspace-http.mjs';
import {once} from 'node:events';
import {writeFile} from 'node:fs/promises';
// Disposable integration preview: no .env, persisted accounts, or real providers.
const cleanups=[],f=await accountFixture({after:fn=>cleanups.push(fn)},{baseURL:'http://127.0.0.1:4191'});
const l=await seedLearning(f);
const app=createWorkspaceApp({database:f.database,auth:f.auth,baseURL:f.baseURL,secret:f.secret,catalog:l.catalog,learning:l.learning});
app.listen(4191,'127.0.0.1');await once(app,'listening');
await writeFile(new URL('../../output/account-flow-preview.json',import.meta.url),JSON.stringify({url:f.baseURL,tenantId:f.alpha.id,classId:l.group.id,studentId:f.studentMember.id},null,2));
console.log('隔离账号流程验收服务：http://127.0.0.1:4191');
process.on('SIGINT',async()=>{app.close();await l.learning.close();for(const fn of cleanups.reverse())await fn();process.exit(0);});
