import {setTimeout as delay} from 'node:timers/promises';

// A tentative transcript is never a completed attempt or goal evidence.
export function pendingTranscript(row,now=Date.now()){
  const item=row.public_view?.pendingTranscript;
  return row.lease_id&&new Date(row.lease_until).getTime()>now&&row.state?.status==='active'
    &&item?.revision===row.state.revision&&typeof item.requestId==='string'&&typeof item.text==='string'&&item.text.length<=2000?item:null;
}
export function createTranscriptProgress(database,kind){
  const table=kind==='preview'?'authoring_previews':kind==='learning'?'learning_sessions':null;
  if(!table)throw Error('Invalid transcript scope');
  return async(id,lease,value)=>{
    if(typeof value.text!=='string'||!value.text.trim()||value.text.length>2000)return;
    await database.query(`UPDATE speaking.${table} SET public_view=jsonb_set(COALESCE(public_view,'{}'::jsonb),'{pendingTranscript}',$3::jsonb)
      WHERE id=$1 AND lease_id=$2 AND lease_until>now() AND state->>'status'='active' AND (state->>'revision')::int=$4`,
    [id,lease,JSON.stringify({requestId:value.requestId,revision:value.revision,text:value.text}),value.revision]);
  };
}

// Only a wake-up signal lives in this process. A reader on another worker
// falls back to the ordinary access response. Never hold a transaction open
// while waiting: publication and revocation both need the same tenant lock.
export function createTranscriptWaiters() {
  const active=new Map();
  let total=0;
  return {
    begin(lease,{requestId,revision},signal) {
      const published=new AbortController();
      const ready=AbortSignal.any([published.signal,signal]);
      active.set(lease,{requestId,revision,ready,count:0});
      return {
        publish:()=>published.abort(),
        close(){active.delete(lease);published.abort();}
      };
    },
    async access(read,{wait=false,signal}={}) {
      signal?.throwIfAborted();
      const first=await read();
      const entry=wait&&!first.pending&&active.get(first.lease);
      if(!entry || entry.count>=2 || total>=128)
        return first.pending?{ok:true,pendingTranscript:first.pending}:{ok:true};
      entry.count++;total++;
      try {
        // A publish racing the first read leaves ready aborted. Re-read
        // immediately in that case rather than missing the notification.
        const wake=signal?AbortSignal.any([signal,entry.ready]):entry.ready;
        try {await delay(1000,undefined,{signal:wake});}
        catch(error){if(!wake.aborted)throw error;}
        signal?.throwIfAborted();
        const {lease,pending}=await read();
        if(!pending || lease!==first.lease || pending.requestId!==entry.requestId || pending.revision!==entry.revision)return {ok:true};
        return {ok:true,pendingTranscript:pending};
      } finally {
        entry.count--;total--;
      }
    }
  };
}
