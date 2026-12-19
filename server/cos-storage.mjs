import { lookup } from 'node:dns/promises';
import { isIPv4 } from 'node:net';
import { requireValue } from './errors.mjs';

const roles = ['ASSETS','RECORDINGS','BACKUP','RESTORE'];
const configured = (env, provider) => roles.some(role =>
  ['BUCKET','SECRET_ID','SECRET_KEY','ACCESS_KEY_ID','ACCESS_KEY_SECRET']
    .some(field => env[`SPEAKING_${role}_${provider}_${field}`]));

export function storageProvider(env) {
  // Existing installations without an explicit selection keep their OSS / local behavior.
  const provider = env.SPEAKING_STORAGE_PROVIDER || 'oss';
  requireValue(['cos','oss'].includes(provider) && !configured(env,provider==='cos'?'OSS':'COS'),
    'STORAGE_PROVIDER_CONFIG','请选择一种对象存储服务，并移除另一种服务的桶名和凭据。',503);
  return provider;
}

export function cosHost(Bucket, Region) {
  requireValue(/^[a-z0-9][a-z0-9-]*-\d+$/.test(Bucket ?? '') && Bucket.length<=63 &&
    /^[a-z]+-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(Region),
    'COS_CONFIG','请核对包含 APPID 的 COS 桶全名和地域。',503);
  return `${Bucket}.cos.${Region}.myqcloud.com`;
}

export async function internalAddresses(host, resolve=lookup) {
  const records = await resolve(host,{all:true,family:4});
  requireValue(records.length && records.every(({address}) => {
    const [a,b] = address.split('.').map(Number);
    return isIPv4(address) && (a===10 || (a===169 && b===254) || (a===100 && b>=64 && b<=127));
  }), 'COS_NETWORK','COS 域名未全部解析到允许的内网 IPv4 地址，请检查地域和 DNS。',503);
  return records;
}

// Check the very addresses used by each new socket, including SDK retries.
export function restrictNetwork(request, host, resolve=lookup) {
  request.proxy = null;
  request.lookup = (name, options, callback) => {
    if (name!==host) return callback(Error('Unexpected COS endpoint'));
    internalAddresses(name,resolve).then(records => {
      if (options.all) callback(null, records);
      else callback(null,records[0].address,4);
    },callback);
  };
}

export function cosBucket(env,role,client) {
  const prefix = 'SPEAKING_'+role+'_COS_';
  const Bucket = env[prefix+'BUCKET'];
  const Region = env[prefix+'REGION'] || 'ap-guangzhou';
  const SecretId = env[prefix+'SECRET_ID'];
  const SecretKey = env[prefix+'SECRET_KEY'];
  if (!Bucket && !SecretId && !SecretKey && (role==='RECORDINGS' ||
    (role==='ASSETS' && env.SPEAKING_ASSETS_REQUIRED!=='true'))) return null;
  const host = cosHost(Bucket,Region);
  const internal = env.SPEAKING_COS_REQUIRE_INTERNAL || 'true';
  requireValue(SecretId && SecretKey && ['true','false'].includes(internal) &&
    !roles.some(other => other!==role && env['SPEAKING_'+other+'_COS_BUCKET']===Bucket),
    'COS_CONFIG','请核对 COS 独立桶、服务端凭据和内网开关。',503);
  if (role==='RESTORE') requireValue(env.SPEAKING_ASSETS_COS_BUCKET && Bucket.startsWith('speaking-restore-'),
    'COS_CONFIG','恢复演练需要指定源课程桶和独立的 speaking-restore- 测试桶。',503);

  const params = {Bucket,Region};
  let sdk;
  async function connect() {
    if (client) return client;
    const {default:COS} = await import('cos-nodejs-sdk-v5');
    const cos = new COS({SecretId,SecretKey,Protocol:'https:',StrictSsl:true,
      Timeout:role==='BACKUP'?300000:role==='RECORDINGS'?8000:30000,
      FollowRedirect:false,AutoSwitchHost:false,UseAccelerate:false});
    if (internal==='true') cos.on('before-send',request => restrictNetwork(request,host));
    return cos;
  }
  const getClient = () => sdk ??= connect();
  async function verify() {
    const cos = await getClient();
    const [acl,version] = await Promise.all([
      cos.getBucketAcl({...params}),cos.getBucketVersioning({...params})
    ]);
    // COS ignores forbid-overwrite when versioning is enabled.
    requireValue(acl.ACL==='private' && !acl.Grants?.some(g=>g.Grantee?.URI || g.Grantee?.ID==='qcs::cam::anyone:anyone') &&
      version.VersioningConfiguration && !version.VersioningConfiguration.Status,
      'COS_UNSAFE','COS 桶须为私有读写，且从未开启版本控制。',503);
  }
  return {
    getClient,params,verify,
    async put(Key,Body,ContentType,size=Body.length) {
      const Headers = {'x-cos-forbid-overwrite':'true'};
      if (role==='RECORDINGS') Headers['Cache-Control']='no-store';
      await (await getClient()).putObject({...params,Key,Body,ContentType,ContentLength:size,Headers});
    },
    async read(Key) {
      return (await (await getClient()).getObject({...params,Key})).Body;
    },
    async remove(Key) {
      await (await getClient()).deleteObject({...params,Key});
    }
  };
}
