import { accountFixture } from './accounts.mjs';
import { createContentMaterials } from '../../server/content-materials.mjs';
import { createWorkspaceApp } from '../../server/workspace-http.mjs';
import { tinyPdf } from './material-files.mjs';
import { mkdir,writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';

// Disposable UI acceptance environment. It has no .env file or external models.
const cleanups=[];
const f=await accountFixture({after:work=>cleanups.push(work)});
const materials=createContentMaterials(f.database);
const args=title=>({requestId:randomUUID(),title,kind:'text',text:'A: Do you like apples?\nB: Yes, I like apples.\nA: What about bananas?',files:[],usageNote:'平台自编课堂验收材料，仅作功能验证。',allowAdapt:true,allowDownload:false});
const shared=await materials.create(f.platform.id,null,args('水果交流 · 公共材料'));
await materials.changeState(f.platform.id,null,shared.id,{version:shared.version,action:'share',confirmed:true});
await materials.create(f.platform.id,null,args('待开放的平台材料'));
await materials.create(f.owner.id,f.alpha.id,{...args('本机构水果对话'),usageNote:'机构自编材料，仅供本机构教学使用。'});
await materials.setAuthor(f.owner.id,f.alpha.id,{membershipId:f.teacherMember.id,enabled:true});
const pdf=tinyPdf(3);
const png=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="720" height="500"><rect width="720" height="500" fill="#fffdf5"/><text x="50" y="85" font-size="34" fill="#245b46">Let us talk about fruit</text><circle cx="240" cy="240" r="75" fill="#ef9376"/><text x="180" y="360" font-size="30" fill="#243f35">apples</text><path d="M450 180 Q440 320 600 280 Q495 380 450 180" fill="#f5cd66"/><text x="445" y="360" font-size="30" fill="#243f35">bananas</text></svg>')).png().toBuffer();
await mkdir('output/playwright/material-samples',{recursive:true});
await writeFile('output/playwright/material-samples/fruit.pdf',pdf);
await writeFile('output/playwright/material-samples/fruit.png',png);
const server=createWorkspaceApp({...f,materials});
server.listen(Number(new URL(f.baseURL).port),'127.0.0.1',()=>process.stdout.write(`I8a1 UI QA: ${f.baseURL}\nSynthetic accounts: owner_alpha / teacher_alpha / platform_admin\n`));
async function close(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await server.materialsClosed;for(const cleanup of cleanups.reverse())await cleanup();process.exit(0);}
process.once('SIGINT',close);process.once('SIGTERM',close);
