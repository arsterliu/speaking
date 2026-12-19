import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { requireValue } from './errors.mjs';
import { cosBucket, storageProvider } from './cos-storage.mjs';
import { isDeepStrictEqual } from 'node:util';

export const maxRecordingDays = 30;
export const recordingLifecycleRules = Array.from({length:maxRecordingDays}, (_, index) => {
  const days = index + 1;
  return { id:`student-recordings-${days}d`, status:'Enabled',
    prefix:`student-recordings/${days}d/`, expiration:{days:days + 2} };
});

function objectKey(recording) {
  return `student-recordings/${recording.retention_days}d/${recording.id}`;
}

export function createStudentRecordingStore({env=process.env, directory=resolve('data/student-recordings'), client}={}) {
  if (env.NODE_ENV !== 'production') {
    return {
      async put(recording, bytes) {
        await mkdir(directory, {recursive:true, mode:0o700});
        await writeFile(join(directory, recording.id), bytes, {mode:0o600, flag:'wx'});
      },
      read: recording => readFile(join(directory, recording.id)),
      async remove(recording) {
        try { await unlink(join(directory, recording.id)); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      },
    };
  }
  if (storageProvider(env)==='cos') {
    const storage=cosBucket(env,'RECORDINGS',client);
    if (!storage) return null;
    const expected=recordingLifecycleRules.map(rule=>({
      ID:rule.id,Status:rule.status,Filter:{Prefix:rule.prefix},Expiration:{Days:rule.expiration.days}
    }));
    async function checkRules(configure) {
      await storage.verify();
      const cos=await storage.getClient();
      const {Rules}=await cos.getBucketLifecycle({...storage.params});
      if (Rules.length===expected.length && expected.every(rule=>Rules.some(actual=>
        isDeepStrictEqual(rule,{...actual,Expiration:{...actual.Expiration,Days:Number(actual.Expiration?.Days)}})))) return;
      requireValue(configure,'RECORDING_LIFECYCLE_REQUIRED','请先配置录音桶生命周期规则。',503);
      requireValue(Rules.length===0,'RECORDING_LIFECYCLE_CONFLICT','已有生命周期规则，请核对专用录音桶。',409);
      await cos.putBucketLifecycle({...storage.params,Rules:structuredClone(expected)});
    }
    return {
      verify:()=>checkRules(false),
      configureLifecycle:()=>checkRules(true),
      put:(recording,bytes)=>storage.put(objectKey(recording),bytes,recording.mime_type),
      read:recording=>storage.read(objectKey(recording)),
      remove:recording=>storage.remove(objectKey(recording))
    };
  }
  const bucket = env.SPEAKING_RECORDINGS_OSS_BUCKET;
  const region = env.SPEAKING_RECORDINGS_OSS_REGION || 'oss-cn-guangzhou';
  const accessKeyId = env.SPEAKING_RECORDINGS_OSS_ACCESS_KEY_ID;
  const accessKeySecret = env.SPEAKING_RECORDINGS_OSS_ACCESS_KEY_SECRET;
  if (![bucket, accessKeyId, accessKeySecret].some(Boolean)) return null;
  requireValue(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u.test(bucket ?? '') &&
    /^oss-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(region) && !region.endsWith('-internal') &&
    accessKeyId && accessKeySecret,
  'RECORDING_STORAGE_CONFIG', '请填写专用 OSS 录音桶、地域及服务端凭据。', 503);

  let clientPromise;
  const getClient = () => client ?? (clientPromise ??= import('ali-oss').then(({default:OSS}) =>
    new OSS({bucket, region, accessKeyId, accessKeySecret, authorizationV4:true, secure:true, timeout:8000})));

  function exactRules(rules) {
    return rules.length === recordingLifecycleRules.length && recordingLifecycleRules.every(expected =>
      rules.some(rule => rule.id === expected.id && rule.status === 'Enabled' &&
        rule.prefix === expected.prefix && Number(rule.expiration?.days) === expected.expiration.days &&
        Object.keys(rule.expiration).length === 1 &&
        Object.keys(rule).every(key => ['id','status','prefix','expiration'].includes(key))));
  }
  async function lifecycle() {
    const oss = await getClient();
    const [acl, versions, config] = await Promise.all([
      oss.getBucketACL(bucket), oss.getBucketVersioning(bucket), oss.getBucketLifecycle(bucket).catch(error => {
        if (error.code === 'NoSuchLifecycle') return {rules:[]};
        throw error;
      }),
    ]);
    requireValue(acl.acl === 'private' && !versions.versionStatus,
      'RECORDING_BUCKET_UNSAFE', '录音桶须为私有读写，且从未开启版本控制。', 503);
    return config.rules ?? [];
  }
  return {
    async verify() {
      requireValue(exactRules(await lifecycle()), 'RECORDING_LIFECYCLE_REQUIRED', '请先配置录音桶生命周期规则。', 503);
    },
    async configureLifecycle() {
      const rules = await lifecycle();
      if (exactRules(rules)) return;
      requireValue(rules.length === 0, 'RECORDING_LIFECYCLE_CONFLICT', '已有生命周期规则，请核对专用录音桶。', 409);
      // The SDK mutates the submitted rule IDs while serializing the XML.
      const oss=await getClient();
      await oss.putBucketLifecycle(bucket,structuredClone(recordingLifecycleRules));
    },
    async put(recording, bytes) {
      const oss=await getClient();
      await oss.put(objectKey(recording),bytes,{
        mime:recording.mime_type,headers:{'Cache-Control':'no-store','x-oss-storage-class':'Standard'},
      });
    },
    async read(recording) {
      const oss=await getClient();
      return (await oss.get(objectKey(recording))).content;
    },
    async remove(recording) {
      const oss=await getClient();
      await oss.delete(objectKey(recording));
    },
  };
}
