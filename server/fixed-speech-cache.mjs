import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,unlink,readdir,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {validateFixedAudio} from './fixed-media.mjs';

const roots=new Map(),defaultDirectory=fileURLToPath(new URL('../data/fixed-speech-cache/',import.meta.url));
// Only server-selected fixed lines enter here; files contain WAV, never input
// recordings or credentials. Identity includes tenant, course revision and voice.
export function createFixedSpeechCache({directory=defaultDirectory,now=Date.now,ttlMs=7*86400000,maxBytes=128*1024*1024}={}){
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
  return {async getOrCreate(identity,signal,produce){
    signal.throwIfAborted();
    const key=createHash('sha256').update(JSON.stringify(['fixed-speech-v1',identity])).digest('hex'),path=join(root,`${key}.wav`);
    try{
      const info=await stat(path);
      if(now()-info.mtimeMs<ttlMs&&info.size<=Math.min(maxBytes,8*1024*1024)){
        const bytes=await readFile(path);validateFixedAudio(bytes);signal.throwIfAborted();return {bytes,mimeType:'audio/wav'};
      }
    }catch{signal.throwIfAborted();}
    if(shared.pending.has(key)){const audio=await shared.pending.get(key);signal.throwIfAborted();return copy(audio);}
    const work=(async()=>{
      const audio=await produce();signal.throwIfAborted();
      if(audio?.mimeType!=='audio/wav'||!Buffer.isBuffer(audio.bytes))throw Error('Invalid fixed speech');
      validateFixedAudio(audio.bytes);
      if(audio.bytes.length<=Math.min(maxBytes,8*1024*1024)){
        const temporary=join(root,`${key}.${randomUUID()}.tmp`);
        try{await mkdir(root,{recursive:true});await writeFile(temporary,audio.bytes,{flag:'wx'});signal.throwIfAborted();await rename(temporary,path);
          shared.cleanup=shared.cleanup.then(prune,prune).catch(()=>{});await shared.cleanup;
        }catch{await unlink(temporary).catch(()=>{});signal.throwIfAborted();}
      }
      return copy(audio);
    })();
    shared.pending.set(key,work);
    try{return copy(await work);}finally{if(shared.pending.get(key)===work)shared.pending.delete(key);}
  }};
}
