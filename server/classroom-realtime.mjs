import {createHash,randomUUID} from 'node:crypto';
import {createRealtimeAsr} from './realtime-asr.mjs';
import {waveFromPcm} from './pronunciation-assessment.mjs';
import {recordingNoticeVersion} from './teaching-service.mjs';
import {learningId} from './learning-context.mjs';
import {beginUsage,finishUsage} from './service-usage.mjs';
import {requireValue,fault} from './errors.mjs';

const model='qwen3-asr-flash-realtime';
const invalid=()=>fault('REALTIME_INTERRUPTED','实时识别已中断。本句未提交，不会自动重发。可关闭实时模式后重新录音。',409);
const check=ok=>{if(!ok)throw invalid();};
const fingerprint=({requestId,revision})=>createHash('sha256')
  .update(JSON.stringify(['realtime-v1',requestId,revision])).digest('hex');
const owner=(turn,p,input)=>turn && turn.p.tenantId===p.tenantId && turn.p.actorId===p.actorId &&
  turn.p.sessionId===p.sessionId && turn.requestId===input.requestId && turn.revision===input.revision;

// Audio and uncommitted text stay in this worker only. The SQL lease, request
// and usage reservation enforce exclusion and idempotency across workers.
export function createClassroomRealtime({database,session,config,budget,enabled,now,factory=createRealtimeAsr}){
  const opening=new Map(),active=new Map(),cleaning=new Set();
  let closed=false;
  async function authorization(tx,row){
    if(!enabled || closed || row.status!=='active')return null;
    const result=await tx.query(`SELECT id FROM speaking.recording_authorizations
      WHERE tenant_id=$1 AND student_membership_id=$2 AND status='active' AND notice_version=$3 AND expires_at>$4`,
      [row.tenant_id,row.student_id,recordingNoticeVersion,new Date(now())]);
    return result.rows[0]?.id;
  }
  function valid(turn){
    check(active.get(turn.id)===turn && !turn.controller.signal.aborted && !closed);
  }
  async function verify(tx,row,turn){
    valid(turn);
    check(row.lease_id===turn.lease && new Date(row.lease_until).getTime()>now() &&
      row.revision===turn.revision && row.public_view?.expiresAt>now() &&
      await authorization(tx,row)===turn.authorization);
    valid(turn);
  }
  const authorize=turn=>database.transaction(async tx=>verify(tx,await session(tx,turn.p,turn.id,true),turn));
  function detach(turn){
    active.delete(turn.id);
    clearInterval(turn.watchdog);
    turn.controller.abort();
    turn.stream?.close();
    turn.parts.length=0;
    turn.partial=null;
  }
  function bill(turn,ok){
    turn.settlement??=finishUsage(database,turn.p.tenantId,turn.usageId,{
      stage:'asr',model,sessionId:turn.id,latencyMs:Math.round(performance.now()-turn.started),
      inputSeconds:turn.bytes/32000,pricingRegion:'China-Beijing',ok
    });
    return turn.settlement;
  }
  function discard(turn){
    if(!turn || active.get(turn.id)!==turn)return turn?.cleanup;
    detach(turn);
    turn.text=null;
    const tasks=[bill(turn,false),database.transaction(async tx=>{
      await tx.query(`UPDATE speaking.learning_sessions SET lease_id=NULL,lease_until=NULL
        WHERE tenant_id=$1 AND id=$2 AND lease_id=$3`,[turn.p.tenantId,turn.id,turn.lease]);
      await tx.query(`UPDATE speaking.learning_requests SET status='unknown'
        WHERE tenant_id=$1 AND session_id=$2 AND request_id=$3 AND status='pending'`,[turn.p.tenantId,turn.id,turn.requestId]);
    })];
    turn.cleanup=Promise.allSettled(tasks).then(results=>{
      if(results.some(r=>r.status==='rejected'))process.stderr.write('实时识别清理未完成，保留调用预留并等待租约到期。\n');
      cleaning.delete(turn.cleanup);
    });
    cleaning.add(turn.cleanup);
    return turn.cleanup;
  }
  async function begin(p,id,input,signal,pending){
    const {requestId,revision}=input;
    const lease=randomUUID();
    const reserved=await database.transaction(async tx=>{
      const row=await session(tx,p,id,true);
      const consent=await authorization(tx,row);
      check(!pending.cancelled && !signal?.aborted && consent && row.revision===revision && row.public_view?.expiresAt>now() && !active.has(id) &&
        (!row.lease_id || new Date(row.lease_until).getTime()<=now()));
      const inserted=await tx.query(`INSERT INTO speaking.learning_requests VALUES($1,$2,$3,$4,'pending')
        ON CONFLICT DO NOTHING RETURNING request_id`,[p.tenantId,id,requestId,fingerprint(input)]);
      check(inserted.rows.length===1);
      await tx.query(`UPDATE speaking.learning_sessions SET lease_id=$3,lease_until=$4,public_view=public_view-'pendingTranscript'
        WHERE tenant_id=$1 AND id=$2`,[p.tenantId,id,lease,new Date(now()+55_000)]);
      const usageId=await beginUsage(tx,{tenantId:p.tenantId,sessionId:id,stage:'asr',provider:'aliyun',model,now:now()});
      check(!pending.cancelled && !signal?.aborted && !closed);
      requireValue(budget.used<config.maxCalls,'PROVIDER_BUDGET','当前服务调用次数已达到上限。',429);
      budget.used++;
      return {usageId,authorization:consent};
    });
    const turn={...reserved,id,p,revision,requestId,lease,controller:new AbortController(),
      next:0,bytes:0,parts:[],partial:null,last:now(),started:performance.now()};
    active.set(id,turn);
    if(pending.cancelled || closed || signal?.aborted){
      await discard(turn);
      throw invalid();
    }
    turn.watchdog=setInterval(async()=>{
      if(now()-turn.last>8000 || performance.now()-turn.started>48_000)return discard(turn);
      if(turn.checking || turn.busy && !turn.stream)return;
      turn.checking=true;
      try{await authorize(turn);}catch{discard(turn);}finally{turn.checking=false;}
    },1000);
    turn.watchdog.unref();
    return turn;
  }
  async function receive(p,id,input,signal){
    requireValue(enabled && !closed && !p.stationToken,'REALTIME_OFF','当前课堂未开启实时识别，请使用普通录音。',409);
    learningId(id);learningId(input?.requestId);
    const {action,sequence,pcm}=input;
    check(Number.isSafeInteger(input.revision) && ['append','finish','cancel'].includes(action));
    const extra=action==='append'?['sequence','pcm','consent']:action==='finish'?['sequence']:[];
    check(Object.keys(input).every(k=>['action','requestId','revision',...extra].includes(k)));
    let bytes,turn=active.get(id);
    if(action==='cancel'){
      const pending=opening.get(id);
      if(owner(pending,p,input))pending.cancelled=true;
      if(owner(turn,p,input))await discard(turn);
      return {cancelled:true};
    }
    if(action==='append'){
      check(input.consent==='realtime-v1' && typeof pcm==='string' && pcm.length<=42668 &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(pcm));
      bytes=Buffer.from(pcm,'base64');
      check(bytes.length && bytes.length<=32000 && bytes.length%2===0 && bytes.toString('base64')===pcm);
    }
    if(!turn && action==='append' && sequence===0){
      // A cancel can arrive while the very first packet awaits the SQL lock.
      // Register ownership synchronously, before any reservation or network I/O.
      check(!opening.has(id) && active.size+opening.size<128 && !signal?.aborted);
      const pending={p,requestId:input.requestId,revision:input.revision};
      opening.set(id,pending);
      try{
        pending.ready=begin(p,id,input,signal,pending);
        turn=await pending.ready;
      }finally{opening.delete(id);}
    }
    check(owner(turn,p,input) && !turn.busy && !turn.text);
    turn.busy=true;
    const interrupt=()=>{void discard(turn);};
    signal?.addEventListener('abort',interrupt,{once:true});
    try{
      check(!signal?.aborted && sequence===turn.next);
      if(turn.next>0)await authorize(turn);
      valid(turn);
      if(action==='append'){
        check(turn.next<200 && turn.bytes+bytes.length<=960000);
        turn.stream??=factory({key:config.speechKey,signal:turn.controller.signal,onFailure:interrupt,
          onPartial:text=>{if(typeof text==='string' && text.length<=2000)turn.partial=text;}});
        turn.parts.push(bytes);
        turn.bytes+=bytes.length;
        await turn.stream.append(bytes);
        // A WebSocket handshake may outlive the original authorization.
        if(turn.partial && turn.partial!==turn.lastDraft){
          await authorize(turn);
          turn.lastDraft=turn.partial;
        }
        valid(turn);
        turn.next++;
        return {partial:turn.partial};
      }
      check(turn.next>0);
      const text=await turn.stream.finish();
      check(typeof text==='string' && text.trim() && text.length<=2000);
      await bill(turn,true);
      await authorize(turn);
      valid(turn);
      turn.text=text.trim();
      return {text:turn.text};
    }catch{
      await discard(turn);
      throw invalid();
    }finally{
      signal?.removeEventListener('abort',interrupt);
      turn.last=now();
      turn.busy=false;
    }
  }
  return {
    receive,authorization,fingerprint,
    async prepare(tx,p,row,input){
      const turn=active.get(row.id);
      check(owner(turn,p,input) && turn.text && !turn.busy);
      await verify(tx,row,turn);
      await tx.query('UPDATE speaking.learning_sessions SET lease_until=$3 WHERE tenant_id=$1 AND id=$2',
        [p.tenantId,row.id,new Date(now()+120000)]);
      return turn;
    },
    take(turn){
      valid(turn);
      const audio={mimeType:'audio/wav',base64:waveFromPcm(Buffer.concat(turn.parts)).toString('base64')};
      detach(turn);
      return {text:turn.text,audio,durationSeconds:turn.bytes/32000};
    },
    stop(id){
      const pending=opening.get(id);
      if(pending)pending.cancelled=true;
      void discard(active.get(id));
    },
    async close(){
      closed=true;
      for(const turn of active.values())discard(turn);
      await Promise.allSettled([...opening.values()].map(pending=>pending.ready));
      await Promise.all([...cleaning]);
    }
  };
}
