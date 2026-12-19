import { cpus, freemem, totalmem } from 'node:os';
import { statfs } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { backupStatus, probeStatus } from './operations-evidence.mjs';
import { databaseReadiness } from './runtime-operations.mjs';

const stages=['asr','pronunciation','tts'];
const codes=new Set(['request','course','recording','media','retention','local','database','storage','speech','backup','host']);
function counters(){
  return cpus().reduce((sum,{times})=>{
    sum.total+=Object.values(times).reduce((n,v)=>n+v,0);
    sum.idle+=times.idle;
    return sum;
  },{idle:0,total:0});
}
async function hostSample(directory){
  const before=counters();
  const [disk]=await Promise.all([statfs(directory).catch(()=>null),wait(240)]);
  const after=counters(), span=after.total-before.total;
  return {
    cpu:span>0?Math.min(100,Math.max(0,Math.round(100*(1-(after.idle-before.idle)/span)))):null,
    memory:{total:totalmem(),free:freemem()},rss:process.memoryUsage.rss(),uptime:Math.floor(process.uptime()),
    disk:disk?.blocks?{total:disk.blocks*disk.bsize,free:disk.bavail*disk.bsize}:null
  };
}

async function speechUsage(database,now){
  const {rows}=await database.query(`SELECT stage,
      count(*)::int AS calls,
      count(*) FILTER (WHERE status='responded')::int AS responded,
      count(*) FILTER (WHERE unresolved)::int AS unresolved,
      max(created_at) FILTER (WHERE unresolved) AS last_unknown,
      count(*) FILTER (WHERE unresolved AND reason='unauthorized')::int AS denied,
      count(*) FILTER (WHERE unresolved AND reason='timeout')::int AS timeout,
      count(*) FILTER (WHERE stage='pronunciation' AND metrics->'assessmentDiagnostic'->>'outcome'='unassessable')::int AS unassessable,
      count(*) FILTER (WHERE stage='pronunciation' AND metrics->'assessmentDiagnostic'->>'outcome'='succeeded')::int AS assessed,
      round(avg(CASE WHEN status='responded' AND jsonb_typeof(metrics->'latencyMs')='number'
        THEN (metrics->>'latencyMs')::numeric END)) AS latency
    FROM (
      SELECT stage,status,metrics,created_at,
        status='unknown' AND (created_at<=$2 OR metrics<>'{}'::jsonb) AS unresolved,
        CASE WHEN stage='pronunciation' THEN metrics->'assessmentDiagnostic'->>'reason' END AS reason
      FROM speaking.provider_usage
      WHERE created_at>=$1 AND created_at<=$3 AND stage IN ('asr','pronunciation','tts')
    ) AS recent GROUP BY stage`,
    [new Date(now-86400000),new Date(now-120000),new Date(now)]);
  return stages.map(stage=>{
    const r=rows.find(row=>row.stage===stage);
    return {stage,calls:r?.calls??0,responded:r?.responded??0,unresolved:r?.unresolved??0,
      recent:(r?.calls??0)-(r?.responded??0)-(r?.unresolved??0),
      lastUnknown:r?.last_unknown??null,assessed:r?.assessed??0,unassessable:r?.unassessable??0,
      denied:r?.denied??0,timeout:r?.timeout??0,ms:r?.latency==null?null:Number(r.latency)};
  });
}

async function storageUsage(database,recordings,env,dir){
  const {rows}=await database.query(`SELECT kind,count(*)::int AS files,sum(byte_length) AS bytes
    FROM speaking.course_resources WHERE state='ready' GROUP BY kind
    UNION ALL SELECT 'recordings',count(*)::int,sum(byte_length) FROM speaking.student_recordings WHERE status='ready'`);
  const provider=env.SPEAKING_STORAGE_PROVIDER==='cos'?'COS':'OSS';
  const course=database.resources?provider:'local';
  const audio=!recordings?.enabled?'disabled':env.NODE_ENV==='production'?provider:'local';
  async function group(kinds,type,role){
    const set=rows.filter(row=>kinds.includes(row.kind));
    const probe=type==='COS'?await probeStatus(dir,env,role).catch(()=>({unreadable:true})):null;
    return {type,files:set.reduce((n,r)=>n+r.files,0),bytes:set.reduce((n,r)=>n+Number(r.bytes),0),probe};
  }
  return {
    courses:await group(['original','preview','background','avatar','speech'],course,'ASSETS'),
    recordings:await group(['recordings'],audio,'RECORDINGS')
  };
}

// Never retain request paths, exceptions, provider responses or user identifiers.
export function createPlatformOperations(database,{recordings,env=process.env,now=Date.now,
  directory='data',sample=hostSample}={}){
  const incidents=[];
  function record(code){
    if(!codes.has(code))return;
    const time=now(),last=incidents[0];
    if(last?.code===code&&time-Date.parse(last.at)<60000){
      last.count++;last.at=new Date(time).toISOString();
    }else incidents.unshift({code,count:1,at:new Date(time).toISOString()});
    incidents.length=Math.min(incidents.length,40);
  }
  let cached,until=0,flight;
  async function collect(){
    const time=now();
    async function part(code,read){
      try {return await read();}
      catch {record(code);return null;}
    }
    const [host,db,storage,speech,backup]=await Promise.all([
      part('host',()=>sample(directory)),
      part('database',async()=>{
        const start=performance.now();
        if(!await databaseReadiness(database))throw Error();
        return {ms:Math.round(performance.now()-start)};
      }),
      part('storage',()=>storageUsage(database,recordings,env,directory)),
      part('speech',()=>speechUsage(database,time)),
      part('backup',()=>env.SPEAKING_DAILY_STATUS_FILE?backupStatus(env.SPEAKING_DAILY_STATUS_FILE,time):{state:'none'})
    ]);
    const events=incidents.map(row=>({...row}));
    for(const row of speech??[])if(row.unresolved)events.push({code:row.stage,at:row.lastUnknown,count:row.unresolved,denied:row.denied,timeout:row.timeout});
    for(const item of Object.values(storage??{}))if(item.probe?.ok===false)events.push({code:'probe',at:item.probe.at,count:1});
    if(backup?.state==='failed')events.push({code:'daily',at:backup.at,count:1});
    return {at:new Date(time).toISOString(),host,db,storage,speech,backup,
      classroom:env.SPEAKING_CLASSROOM_ENABLED==='true',
      events:events.filter(e=>Date.parse(e.at)>=time-86400000).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)).slice(0,12)};
  }
  return {record,async read(){
    if(cached&&now()<until)return cached;
    flight??=collect().then(data=>{cached=data;until=now()+5000;return data;}).finally(()=>{flight=null;});
    return flight;
  }};
}
