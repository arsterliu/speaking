import {randomUUID} from 'node:crypto';
import {createFixedSpeechCache} from './fixed-speech-cache.mjs';
import {planPublishedSpeech,publicationInputs} from './published-lines.mjs';
export {partnerLines} from './published-lines.mjs';
import {createProvider,loadConfig} from './providers.mjs';
import {speechHash} from './speech-profile.mjs';
import {restorePublishedActivities} from './course-publication.mjs';
import {learningAudit} from './learning-context.mjs';
import {requireValue} from './errors.mjs';

const active=`FROM speaking.course_publications p
  JOIN speaking.course_publication_state ps ON ps.publication_id=p.id
  JOIN speaking.material_selections sel ON sel.id=p.selection_id
  JOIN speaking.materials m ON m.id=sel.material_id
  WHERE p.id=$1 AND ps.state='active' AND m.state='active' AND m.allow_adapt`;

// Automatic preparation and explicit refills share the same serial worker.
// Never replay an interrupted paid request on restart. A new check measures
// the files actually available on this instance.
export function createPublicationSpeech(database,{config=loadConfig(),cache=createFixedSpeechCache(),providerFactory=createProvider}={}){
  const shutdown=new AbortController(),signal=shutdown.signal;
  const jobs=new Map(),instance=randomUUID();
  let tail=Promise.resolve();
  const busy=job=>job?.status==='queued'||job?.status==='running';
  const progress=id=>jobs.has(id)?{...jobs.get(id)}:null;

  function reserve(id,manual){
    requireValue(!signal.aborted&&!busy(jobs.get(id)),'SPEECH_BUSY','正在准备语音，请稍后重新检查。',409);
    const job={id:randomUUID(),manual,status:'queued',reused:0,generated:0,calls:0,characters:0};
    const previous=jobs.get(id);
    jobs.set(id,job);
    return {
      job,
      cancel(){if(previous)jobs.set(id,previous);else jobs.delete(id);},
      start(options){
        tail=tail.then(()=>prepare(id,job,options)).catch(()=>{
          job.status='interrupted';
          if(!signal.aborted)process.stderr.write('课时语音未全部准备好，请重新检查缺少的台词。\n');
        }).finally(()=>{
          // Keep a bounded number of recent results for the check panel.
          if(jobs.size>128)for(const [key,value] of jobs){
            if(!busy(value)&&key!==id)jobs.delete(key);
            if(jobs.size<=128)break;
          }
        });
      }
    };
  }

  async function inspect(actor,row,enabled){
    const {id,snapshot}=row,previous=jobs.get(id);
    const {cache:summary,missing}=await planPublishedSpeech(id,restorePublishedActivities(snapshot),snapshot.speech,config,cache,row);
    const result={cache:summary,progress:progress(id)};
    if(!missing?.length||!enabled||busy(previous)||previous!==jobs.get(id)||signal.aborted)return {result};
    const available=providerFactory({mode:'live',config}).capabilities.speech;
    const limit=available?Math.floor(config.maxCalls):0;
    let calls=0,characters=0,reusable=0;
    const lines=missing.filter(line=>{
      if(line.reusable){reusable++;return true;}
      if(calls>=limit)return false;
      calls++;characters+=[...line.input.text].length;
      return true;
    });
    // Bind confirmation to this precise set of allowed calls, not just a
    // count. Another check, concurrent job or changed cache cannot expand it.
    const token=lines.length?speechHash({instance,actor,id,version:row.version,prior:previous?.id,lines}):null;
    result.refill={token,reusable,calls,characters,deferred:missing.length-lines.length,available};
    return {result,reserve(confirmation,guard){
      requireValue(token&&confirmation===token&&previous===jobs.get(id),'SPEECH_PLAN_CHANGED','语音缺口或配置已变化，请重新检查并确认。',409);
      const task=reserve(id,true);
      return {cancel:task.cancel,jobId:task.job.id,start:()=>task.start({actor,lines,guard,version:row.version,deferred:missing.length-lines.length})};
    }};
  }

  async function prepare(id,job,manual){
    job.status='running';
    const {rows:[p]}=await database.query(`SELECT p.draft_id,p.revision,p.published_by,p.owner_tenant_id,
      p.snapshot-'previews' AS snapshot,ps.version ${active}`,[id]);
    if(!p||!p.snapshot.speech?.profile||manual&&manual.version!==p.version){job.status='stopped';return;}
    const provider=providerFactory({mode:'live',config});
    try{
      if(manual)await manual.guard();
      const lines=manual?.lines??publicationInputs(id,restorePublishedActivities(p.snapshot),p.snapshot.speech,config,p);
      for(const {input,key,previewKey,reusable} of lines){
        signal.throwIfAborted();
        await cache.getOrCreate(key,signal,async()=>{
          const preview=await cache.read(previewKey,signal);
          if(preview){job.reused++;return preview;}
          if(reusable)throw Error('Confirmed preview copy expired');
          if(!provider.capabilities.speech||job.calls>=config.maxCalls)throw Error('Speech unavailable or budget reached');
          if(manual)await manual.guard();
          else if(!(await database.query(`SELECT 1 ${active}`,[id])).rows.length)throw Error('Publication unavailable');
          signal.throwIfAborted();
          job.calls++;job.characters+=[...input.text].length;
          const audio=await provider.synthesize(input,signal);
          job.generated++;
          return audio;
        });
        if(manual&&!await cache.hasReady(key,signal))throw Error('Speech was not saved');
      }
      job.status='finished';
    }finally{
      const {calls,characters,reused,generated,status}=job;
      await learningAudit(database,manual?.actor??p.published_by,p.owner_tenant_id,'course.speech_prepared',id,
        {jobId:job.id,manual:!!manual,reused,generated,calls,characters,deferred:manual?.deferred??0,
          complete:status==='finished'&&!manual?.deferred});
    }
  }
  return {
    inspect,progress,
    enqueue(id){
      if(signal.aborted||busy(jobs.get(id)))return;
      reserve(id,false).start();
    },
    drain:()=>tail,
    close(){shutdown.abort();return tail;}
  };
}
