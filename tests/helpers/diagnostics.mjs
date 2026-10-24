import { createTencentAssessor } from '../../server/pronunciation-tencent.mjs';
import { syntheticConfig } from './feedback.mjs';

// Uses the real adapter with an in-memory WebSocket, never a network connection.
export async function syntheticDiagnosticAssessor(kind='unauthorized') {
  class Socket extends EventTarget {
    readyState=1;bufferedAmount=0;
    constructor() {
      super();queueMicrotask(()=>{
        if(kind==='timeout')return;
        if(kind==='connection-closed'){this.dispatchEvent(new Event('close'));return;}
        if(kind==='invalid-response'){this.dispatchEvent(new MessageEvent('message',{data:'private-invalid-body'}));return;}
        this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({code:4002,message:'UnauthorizedOperation private-provider-secret signed-url'})}));
      });
    }
    send() {}
    close(){this.readyState=3;}
  }
  const adapter=await createTencentAssessor(syntheticConfig(),{WebSocketClass:Socket});
  return {assess:(pcm,options)=>adapter.assess(pcm,{...options,timeoutMs:kind==='timeout'?20:1000})};
}
