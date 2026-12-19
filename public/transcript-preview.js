// Read-only progress, tied to one request and revision. Late reads cannot append
// an old recording to a newer turn or turn tentative text into saved evidence.
export function createTranscriptPreview({read,onChange,schedule=setTimeout,unschedule=clearTimeout,interval=600,initialDelay=interval}){
  let active=null;
  function stop(){if(active){unschedule(active.timer);active.controller.abort();active=null;}onChange(null);}
  function start(requestId,revision){
    stop();const item={requestId,revision,controller:new AbortController()};active=item;
    const poll=async()=>{
      try{
        const result=await read(item.controller.signal);
        if(active!==item)return;
        const value=result?.pendingTranscript;
        if(value?.requestId===requestId&&value.revision===revision&&typeof value.text==='string'&&value.text.trim()&&value.text.length<=2000){onChange(value);return;}
      }catch{if(active!==item)return;}
      if(active===item)item.timer=schedule(poll,interval);
    };
    // Give the POST time to reach the classroom. A server that cannot wait
    // (e.g. another worker) falls back to the normal read-only polling rate.
    item.timer=schedule(poll,initialDelay);
  }
  return {start,stop};
}
