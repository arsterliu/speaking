import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,unlink,readdir,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {validateFixedAudio} from './fixed-media.mjs';

const roots=new Map(),defaultDirectory=fileURLToPath(new URL('../data/fixed-speech-cache/',import.meta.url));
export const fixedSpeechIdentity=(scope,course,config,input)=>({
  scope,courseId:course.id,version:course.version,model:config.ttsModel,endpoint:config.ttsUrl,
  service:config.speechProfile?.serviceFingerprint??null,text:input.text,voice:input.voice
});
export const publicationScope=(publicationId,activityId)=>`published:${publicationId}:${activityId}`;

// Only the publication worker writes this namespace. Runtime misses, including
// extra help, are filled in the original tenant-scoped cache.
export function withPublishedSpeech(cache,publicationId,activityId){
  if(!cache?.read||!publicationId)return cache;
  return {async getOrCreate(identity,signal,produce){
    const published=await cache.read({...identity,scope:publicationScope(publicationId,activityId)},signal);
    return published??cache.getOrCreate(identity,signal,produce);
  }};
}
// Only server-selected fixed lines enter here; files contain WAV, never input
// recordings or credentials. Identity includes tenant, course revision and voice.
export function createFixedSpeechCache({directory=defaultDirectory,archive,now=Date.now,ttlMs=7*86400000,maxBytes=128*1024*1024}={}){
  const root=resolve(directory);
  if(!roots.has(root))roots.set(root,{pending:new Map(),cleanup:Promise.resolve()});
  const shared=roots.get(root),copy=audio=>({...audio,bytes:Buffer.from(audio.bytes)});
  async function prune(){
    const files=await readdir(root,{withFileTypes:true}),entries=[];
    for(const file of files)if(file.isFile()&&/^[a-f0-9]{64}\.wav$/u.test(file.name)){
      const path=join(root,file.name),info=await stat(path).catch(()=>null);if(info)entries.push({path,size:info.size,time:info.mtimeMs});
    }
    let total=entries.reduce((sum,e)=>sum+e.size,0);
    for(const entry of entries.sort((a,b)=>a.time-b.time))if(now()-entry.time>=ttlMs||total>maxBytes){await unlink(entry.path).catch(()=>{});total-=entry.size;}
  }
  const fileKey=identity=>createHash('sha256').update(JSON.stringify(['fixed-speech-v1',identity])).digest('hex');
  async function readFileEntry(key,signal){
    signal.throwIfAborted();
    const path=join(root,`${key}.wav`);
    try{
      const info=await stat(path);
      if(now()-info.mtimeMs<ttlMs&&info.size<=Math.min(maxBytes,8*1024*1024)){
        const bytes=await readFile(path);validateFixedAudio(bytes);signal.throwIfAborted();return {bytes,mimeType:'audio/wav'};
      }
    }catch{signal.throwIfAborted();}
    return null;
  }
  const published=identity=>archive && identity.scope?.startsWith('published:');
  // Keep local-only entries separate. An old warm file is not proof that
  // publication has been persisted in the new storage.
  const cacheKey=identity=>published(identity)
    ? createHash('sha256').update('archived:'+fileKey(identity)).digest('hex') : fileKey(identity);
  async function warm(key,audio,signal){
    if(audio.bytes.length>Math.min(maxBytes,8*1024*1024))return;
    const temporary=join(root,key+'.'+randomUUID()+'.tmp');
    try{
      await mkdir(root,{recursive:true});
      await writeFile(temporary,audio.bytes,{flag:'wx'});
      signal.throwIfAborted();
      await rename(temporary,join(root,key+'.wav'));
      shared.cleanup=shared.cleanup.then(prune,prune).catch(()=>{});
      await shared.cleanup;
    }catch{await unlink(temporary).catch(()=>{});signal.throwIfAborted();}
  }
  // Concurrent students share a cold read. One student's turn deadline must
  // not cancel the download for everybody else or trigger paid synthesis.
  const downloads=new Map();
  async function loadPublished(identity,signal){
    signal.throwIfAborted();
    const key=fileKey(identity);
    if(!downloads.has(key)){
      downloads.set(key,archive.read(key).finally(()=>downloads.delete(key)));
    }
    const bytes=await new Promise((resolve,reject)=>{
      const stop=()=>reject(signal.reason);
      signal.addEventListener('abort',stop,{once:true});
      downloads.get(key).then(resolve,reject).finally(()=>signal.removeEventListener('abort',stop));
    });
    signal.throwIfAborted();
    if(!bytes)return null;
    validateFixedAudio(bytes);
    const audio={bytes,mimeType:'audio/wav'};
    await warm(cacheKey(identity),audio,signal);
    return audio;
  }
  // A class can start while the same line is being prepared. Share only the
  // exact in-flight key. A miss must not populate another scope.
  async function read(identity,signal){
    const key=cacheKey(identity),hit=await readFileEntry(key,signal);
    if(hit)return hit;
    const inFlight=shared.pending.get(key);
    if(!inFlight)return published(identity)?loadPublished(identity,signal):null;
    const audio=await inFlight;
    signal.throwIfAborted();
    return copy(audio);
  }
  return {read,hasReady:async(identity,signal)=>!!(await readFileEntry(cacheKey(identity),signal) || (published(identity)&&await loadPublished(identity,signal))),
    async getOrCreate(identity,signal,produce){
    const key=cacheKey(identity);
    const hit=await readFileEntry(key,signal);
    if(hit)return hit;
    if(shared.pending.has(key)){const audio=await shared.pending.get(key);signal.throwIfAborted();return copy(audio);}
    const work=(async()=>{
      let audio;
      if(published(identity)){
        const saved=await loadPublished(identity,signal);
        if(saved)return saved;
        audio=await readFileEntry(fileKey(identity),signal);
      }
      audio??=await produce();signal.throwIfAborted();
      if(audio?.mimeType!=='audio/wav'||!Buffer.isBuffer(audio.bytes))throw Error('Invalid fixed speech');
      validateFixedAudio(audio.bytes);
      if(published(identity)){
        const bytes=await archive.save(fileKey(identity),audio.bytes,identity.scope);
        signal.throwIfAborted();
        audio={bytes,mimeType:'audio/wav'};
      }
      await warm(key,audio,signal);
      return copy(audio);
    })();
    shared.pending.set(key,work);
    try{return copy(await work);}finally{if(shared.pending.get(key)===work)shared.pending.delete(key);}
  }};
}
