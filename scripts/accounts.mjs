import { emitKeypressEvents } from 'node:readline';
import { createPostgresDatabase } from '../server/database.mjs';
import { createAccountAuth, loginName, passwordIdentityIssuer } from '../server/account-auth.mjs';
import { createTenantService } from '../server/tenant-service.mjs';

async function passwordPrompt() {
  if (process.env.SPEAKING_ACCOUNT_PASSWORD) return process.env.SPEAKING_ACCOUNT_PASSWORD;
  if (!process.stdin.isTTY) throw new Error('interactive input required');
  process.stdout.write('请输入密码（12—128 位，输入不回显）：');
  emitKeypressEvents(process.stdin); process.stdin.setRawMode(true); process.stdin.resume();
  return new Promise((resolve, reject) => {
    let password = '';
    const finish = () => { process.stdin.off('keypress', handle); process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n'); };
    function handle(str, key) {
      if (key.ctrl && key.name === 'c') { finish(); reject(new Error('cancelled')); }
      else if (key.name === 'return') { finish(); resolve(password); }
      else if (key.name === 'backspace') password = [...password].slice(0, -1).join('');
      else if (str && !key.ctrl && !key.meta) password += str;
    }
    process.stdin.on('keypress', handle);
  });
}
let database;
try {
  const [command, value, ...extra] = process.argv.slice(2);
  if (!['bootstrap', 'reset'].includes(command) || extra.length) throw new Error('invalid arguments');
  const username = loginName(value);
  database = createPostgresDatabase({ connectionString: process.env.SPEAKING_DATABASE_URL });
  const initialized = (await database.query('SELECT singleton FROM speaking.platform_initialization')).rows.length > 0;
  if (command === 'bootstrap' && initialized) throw new Error('already initialized');
  const password = await passwordPrompt();
  if (password.length < 12 || password.length > 128) throw new Error('password length');
  let recoveryToken;
  const auth = createAccountAuth({ pool: database.pool, baseURL: process.env.SPEAKING_APP_URL || 'http://127.0.0.1:4173', secret: process.env.SPEAKING_AUTH_SECRET,
    recoverySink: command === 'reset' ? async data => { recoveryToken = data.token; } : undefined });
  const headers = new Headers({ 'x-real-ip': 'deployment-cli' });
  if (command === 'bootstrap') {
    const response = await auth.register({ username, password, name: '平台管理员' }, headers);
    if (!response.ok) throw new Error('registration failed');
    const result = await response.json();
    await createTenantService(database).bootstrapPlatformAdmin({ issuer: passwordIdentityIssuer, subject: result.user.id });
    process.stdout.write('平台管理员已创建。请使用刚设置的账号与密码登录 /login。\n');
  } else {
    const user = (await database.query('SELECT id FROM speaking.auth_users WHERE username = $1', [username])).rows[0];
    if (!user) throw new Error('unknown account');
    const actor = await createTenantService(database).resolveVerifiedAccount({ issuer: passwordIdentityIssuer, subject: user.id });
    const response = await auth.dispatch('/request-password-reset', { email: `${username}@accounts.speaking.invalid` }, headers);
    if (!response.ok || !recoveryToken) throw new Error('recovery unavailable');
    const reset = await auth.dispatch('/reset-password', { token: recoveryToken, newPassword: password }, headers);
    if (!reset.ok) throw new Error('recovery failed');
    await database.query("INSERT INTO speaking.audit_events (id, actor_id, action, target_id, details) VALUES (gen_random_uuid(), NULL, 'account.deployment_password_reset', $1, '{\"source\":\"deployment_cli\"}'::jsonb)", [actor.id]);
    process.stdout.write('密码已重置，原登录会话已撤销。请通过已确认的私密渠道告知账号持有人。\n');
  }
} catch (error) {
  process.stderr.write(`${error.status ? error.message : '账号命令未完成。请核对命令参数、数据库迁移、认证配置及初始化状态；不会输出密码或恢复令牌。'}\n`);
  process.exitCode = 1;
} finally { if (database) await database.close(); }
