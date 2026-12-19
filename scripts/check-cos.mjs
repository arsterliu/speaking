import { cosHost, internalAddresses, storageProvider, cosBucket } from '../server/cos-storage.mjs';
import { createStudentRecordingStore } from '../server/student-recording-store.mjs';
import { probeObjects } from './cos-probe.mjs';
import { saveProbe } from '../server/operations-evidence.mjs';

const env=process.env;
const [mode,name,region='ap-guangzhou',...extra]=process.argv.slice(2);
let step='参数';
try {
  if (mode==='--dns' && name && !extra.length) {
    step='内网解析';
    const records=await internalAddresses(cosHost(name,region));
    console.log('COS 内网 IPv4 解析通过，地址为 '+records.map(r=>r.address).join('、')+'。尚未检查桶权限。');
  } else if (mode==='--probe' && ['assets','recordings'].includes(name) && process.argv.length===4 && storageProvider(env)==='cos') {
    const role=name.toUpperCase(), prefix='SPEAKING_'+role+'_COS_';
    let times;
    try {
      step=role+' 内网解析';
      await internalAddresses(cosHost(env[prefix+'BUCKET'],env[prefix+'REGION']||'ap-guangzhou'));
      step=role+' 私有桶与权限';
      const bucket=cosBucket(env,role);
      if(role==='RECORDINGS') await createStudentRecordingStore({env:{...env,NODE_ENV:'production'}}).verify();
      else await bucket.verify();
      times=await probeObjects(bucket,role);
    } finally {
      if(env.NODE_ENV==='production')await saveProbe('data',env,role,times??null)
        .catch(()=>console.error('探测结果未能写入运维记录。'));
    }
    console.log(role+' 4 KiB 探测通过，各步骤耗时（毫秒） '+JSON.stringify(times));
  } else {
    if (mode || storageProvider(env)!=='cos') throw Error();
    for(const role of ['ASSETS','RECORDINGS','BACKUP','RESTORE']) {
      step=role;
      const prefix='SPEAKING_'+role+'_COS_';
      if (!['BUCKET','SECRET_ID','SECRET_KEY'].some(k=>env[prefix+k]) && role!=='ASSETS') continue;
      await internalAddresses(cosHost(env[prefix+'BUCKET'],env[prefix+'REGION'] || 'ap-guangzhou'));
      if(role==='RECORDINGS') await createStudentRecordingStore({env:{...env,NODE_ENV:'production'}}).verify();
      else await cosBucket(env,role).verify();
      console.log(role+' 内网解析与桶配置检查通过。');
    }
    console.log('未上传、删除或修改对象，读写权限仍需实测。');
  }
} catch (error) {
  console.error(error.code==='PROBE_FAILED'?error.message:'COS 检查失败，请核对 '+step+' 的桶名、地域、内网 DNS、权限、版本控制和录音生命周期。');
  process.exitCode=1;
}
