import { isIP } from 'node:net';
import { appOrigin } from './account-auth.mjs';
import { retentionDays } from './learning-retention.mjs';
import { requireValue } from './errors.mjs';

const normalizedIp = value => value?.startsWith('::ffff:') ? value.slice(7) : value;
export function trustedProxies(value = '') {
  const addresses = value.split(',').map(value => normalizedIp(value.trim())).filter(Boolean);
  requireValue(addresses.every(value => isIP(value)), 'INVALID_PROXY', '可信代理须填写逗号分隔的精确 IP 地址。', 500);
  return [...new Set(addresses)];
}
export function requestIp(req, proxies = []) {
  const peer = normalizedIp(req.socket.remoteAddress) || 'unknown';
  // Single-hop proxy must OVERWRITE X-Real-IP. Ignore client-supplied chains.
  const forwarded = req.headers['x-real-ip'];
  return proxies.includes(peer) && typeof forwarded === 'string' && isIP(forwarded)
    ? normalizedIp(forwarded) : peer;
}
export function runtimeConfig(env = process.env) {
  const port = Number(env.PORT || 4173), baseURL = env.SPEAKING_APP_URL || `http://127.0.0.1:${port}`;
  requireValue(Number.isInteger(port) && port > 0 && port <= 65535, 'INVALID_PORT', '监听端口无效。', 500);
  appOrigin(baseURL);
  const production = env.NODE_ENV === 'production', classroomEnabled = env.SPEAKING_CLASSROOM_ENABLED === 'true';
  const days = env.SPEAKING_LEARNING_RETENTION_DAYS ? retentionDays(env.SPEAKING_LEARNING_RETENTION_DAYS) : null;
  if (production || classroomEnabled) {
    requireValue(env.SPEAKING_DATABASE_URL && env.SPEAKING_AUTH_SECRET?.length >= 32 && days,
      'RUNTIME_NOT_CONFIGURED', '运行前须配置数据库、认证密钥与学习内容保存期限。', 503);
  }
  requireValue(!production || baseURL.startsWith('https:'), 'HTTPS_REQUIRED', '部署环境必须使用 HTTPS 应用来源。', 503);
  return { port, baseURL, production, classroomEnabled, retentionDays: days,
    trustedProxyIps: trustedProxies(env.SPEAKING_TRUSTED_PROXY_IPS) };
}

export async function databaseReadiness(database) {
  if (!database) return false;
  try {
    const result = await database.query('SELECT max(version) AS version FROM speaking.schema_migrations');
    // Material workspaces require source and durable parsing tables. Migrations
    // remain explicit; never start workers against an older schema.
    return result.rows[0]?.version===32;
  } catch { return false; }
}
