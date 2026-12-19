import { randomBytes, randomUUID } from 'node:crypto';

export async function probeObjects(bucket, role) {
  const prefix={ASSETS:'courses/platform/preview/', RECORDINGS:'student-recordings/1d/'}[role];
  if(!prefix) throw Error('Unsupported probe role');
  const key=prefix+'probe-'+randomUUID();
  const payload=randomBytes(4096), times={};
  let step;
  async function measure(name,work){
    step=name;
    const start=performance.now();
    const value=await work();
    times[name]=Math.round(performance.now()-start);
    return value;
  }
  let uploaded=false;
  try {
    await measure('上传',()=>bucket.put(key,payload,'application/octet-stream'));
    uploaded=true;
    let problem;
    try {
      const result=await measure('回读',()=>bucket.read(key));
      if(!payload.equals(result)) problem='内容校验';
    } catch { problem='回读'; }
    await measure('删除',()=>bucket.remove(key));
    await measure('删除确认',async()=>{
      try { await bucket.read(key); }
      catch (error) {
        if(error.statusCode===404 && (error.code??error.error?.Code)==='NoSuchKey')return;
        throw error;
      }
      throw Error('Still exists');
    });
    if(problem){step=problem;throw Error();}
    return times;
  } catch {
    // Never delete on a failed/ambiguous PUT, which could have encountered an existing key.
    const hint=!uploaded || ['删除','删除确认'].includes(step) ? '，请核对探测对象 '+key : '，探测对象已清理';
    throw Object.assign(Error(role+' '+step+'未通过'+hint),{code:'PROBE_FAILED'});
  }
}
