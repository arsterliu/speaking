import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { checksum } from '../server/course-resources.mjs';
import { scheduled, rotate } from '../scripts/scheduled-backup.mjs';
import { verifyBundle } from '../scripts/course-resource-operations.mjs';
import { probeObjects } from '../scripts/cos-probe.mjs';

async function folder(t){
  const root=await mkdtemp(join(tmpdir(),'speaking-schedule-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}
async function create(dir){
  const dump=Buffer.from('synthetic '+dir);
  await writeFile(join(dir,'database.dump'),dump);
  const manifest=Buffer.from(JSON.stringify({format:1,dumpHash:checksum(dump),entries:[],snapshot:{legacy:[],objects:[]}}));
  await writeFile(join(dir,'manifest.json'),manifest);
  return checksum(manifest);
}
const log=()=>{};

test('本地轮换只清理已核验的日常副本，保留手工和升级备份',async t=>{
  const root=await folder(t);
  for(const name of ['upgrade-keep','manual','.partial-test']) await mkdir(join(root,name));
  const results=[];
  for(let i=0;i<4;i++) results.push(await scheduled({root,create,keep:3,log}));
  const current=await readdir(root);
  assert.equal(current.length,6);
  assert.ok(!current.includes(results[0].name));
  for(const {name,hash} of results.slice(1)) await verifyBundle(join(root,name),hash);
  await writeFile(join(root,results[1].name,'other'),'preserve');
  await assert.rejects(rotate(root,1),/Unexpected files/);
  assert.deepEqual(await readdir(root),current);
});

test('远程校验失败和归档损坏不轮换上一份完整备份',async t=>{
  const root=await folder(t), opts={root,create,keep:1,log};
  const good=await scheduled(opts);
  const remote={async put(){},getStream:()=>({stream:Readable.from(['broken'])})};
  await assert.rejects(scheduled({...opts,remote}),/verification failed/);
  await assert.rejects(scheduled({...opts,create:async dir=>{await create(dir);return 'bad';}}));
  await verifyBundle(join(root,good.name),good.hash);
  assert.equal((await readdir(root)).filter(n=>n.startsWith('daily-')).length,2);
});

test('远程副本清单最后写，逐件回读后才报告成功',async t=>{
  const root=await folder(t), data=new Map();
  const remote={async put(key,path){data.set(key,await readFile(path));},getStream:key=>({stream:Readable.from([data.get(key)])})};
  const result=await scheduled({root,create,remote,log});
  assert.ok(result.uploaded);
  assert.deepEqual([...data.keys()],['database.dump','manifest.json'].map(n=>'bundles/'+result.hash+'/'+n));
});

function fake(){
  const objects=new Map();
  return {objects,async put(k,b){objects.set(k,b);},async remove(k){objects.delete(k);},
    async read(k){if(objects.has(k)) return objects.get(k);
      throw Object.assign(Error('missing'),{statusCode:404,code:'NoSuchKey'});}};
}
test('COS 探测使用独立小对象，回读并确认已删除',async()=>{
  for(const role of ['ASSETS','RECORDINGS']){
    const store=fake();
    const result=await probeObjects(store,role);
    assert.deepEqual(Object.keys(result),['上传','回读','删除','删除确认']);
    assert.equal(store.objects.size,0);
  }
  await assert.rejects(probeObjects(fake(),'BACKUP'));
});
test('COS 探测校验失败必须清理，上传冲突不得误删，403 不作为删除成功',async()=>{
  const store=fake();
  await assert.rejects(probeObjects({...store,read:key=>store.objects.has(key)?Buffer.from('broken'):store.read(key)},'ASSETS'),/内容校验/);
  assert.equal(store.objects.size,0);
  let removed=false;
  await assert.rejects(probeObjects({...store,put(){throw Error();},remove(){removed=true;}},'ASSETS'),/上传/);
  assert.equal(removed,false);
  await assert.rejects(probeObjects({...store,read:key=>{if(!store.objects.has(key))throw Error('403');return store.read(key);}},'ASSETS'),/删除确认/);
  await assert.rejects(probeObjects({...store,remove(){throw Error();}},'ASSETS'),/删除未通过.*probe-/);
});
