import {setTimeout as delay} from 'node:timers/promises';

// A local wake-up only. No score, transcript, audio or DB connection is shared
// with waiting requests. Every reader gets its own authorized session snapshot.
export function createFeedbackWaiters() {
  const active=new Map();
  const key=(tenant,id,attempt)=>JSON.stringify([tenant,id,attempt]);
  let total=0;
  return {
    begin(tenant,id,attempt){
      const name=key(tenant,id,attempt),entry={ready:new AbortController(),count:0};
      active.set(name,entry);
      return ()=>{
        if(active.get(name)===entry)active.delete(name);
        entry.ready.abort();
      };
    },
    lookup(tenant,id,attempt){
      const entry=active.get(key(tenant,id,attempt));
      if(!entry)return null;
      return async (signal,onWait)=>{
        signal?.throwIfAborted();
        if(entry.count>=2 || total>=128 || entry.ready.signal.aborted)return;
        entry.count++;total++;
        try{
          const wake=signal?AbortSignal.any([signal,entry.ready.signal]):entry.ready.signal;
          onWait?.();
          try{await delay(1800,undefined,{signal:wake});}
          catch(error){if(!wake.aborted)throw error;}
          signal?.throwIfAborted();
        }finally{
          entry.count--;total--;
        }
      };
    },
    close(){
      for(const entry of active.values())entry.ready.abort();
      active.clear();
    }
  };
}
