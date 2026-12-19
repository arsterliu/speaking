import {courseBucket} from '../server/course-resources.mjs';
import { createPostgresDatabase } from '../server/database.mjs';
import { runtimeConfig, databaseReadiness } from '../server/runtime-operations.mjs';
import { runTool } from './pg-operations.mjs';

const checks = [];
let database;
const check = (name, state, message) => checks.push({ name, state, message });
try {
  const runtime = runtimeConfig();
  check('运行配置', 'pass', runtime.production ? '部署模式' : '本机验证模式');
  check('HTTPS', runtime.baseURL.startsWith('https:') ? 'pass' : 'pending', runtime.baseURL.startsWith('https:') ? '配置为 HTTPS，证书与设备访问仍需验收' : '仅本机浏览器可使用 HTTP；手机访问需 HTTPS');
  check('保存期限', runtime.retentionDays ? 'pass' : 'pending', runtime.retentionDays ? `${runtime.retentionDays} 天` : '尚未配置，不执行自动清除');
  check('认证密钥', process.env.SPEAKING_AUTH_SECRET?.length >= 32 ? 'pass' : 'pending', '只检查是否配置，不输出内容');
  check('课堂语音', runtime.classroomEnabled ? 'enabled' : 'disabled', runtime.classroomEnabled ? '已配置启用，仍需逐项验收' : '保持关闭');
  for (const [name, args] of [['ffmpeg', ['-version']], ['pg_dump', ['--version']], ['pg_restore', ['--version']]]) {
    try { await runTool(name, args, { timeout: 5000 }); check(name, 'pass', '命令可执行'); }
    catch { check(name, 'pending', '未发现可执行工具'); }
  }
  if (process.env.SPEAKING_DATABASE_URL) {
    database = createPostgresDatabase({ connectionString: process.env.SPEAKING_DATABASE_URL });
    const ready = await databaseReadiness(database);
    if (ready) {
      const bucket=await courseBucket();
      const needsBucket=(await database.query("SELECT 1 FROM speaking.course_resources WHERE state='ready' LIMIT 1")).rows.length>0;
      check('课程资源',bucket?'pass':needsBucket?'fail':'disabled',bucket?'通过私有桶配置检查，读写仍需实测':needsBucket?'已有外部资源但未配置课程桶':'保留数据库教材与磁盘配图');
    }
    check('PostgreSQL', ready ? 'pass' : 'pending', ready ? '连接与当前版本要求的迁移检查通过；多连接与恢复需单独测试' : '连接不可用或尚未完成当前版本要求的迁移');
  } else check('PostgreSQL', 'pending', '尚未配置专用数据库');
} catch { check('运行配置', 'fail', '配置检查未通过，请核对示例文件；未输出密钥与连接地址'); }
finally { if (database) await database.close(); }
check('真实课堂验收', 'pending', '设备录音、课程审核、授权核验与真实样本须由实际参与者验收');
process.stdout.write(`${JSON.stringify({ checks, classroomApproved: false }, null, 2)}\n`);
if (checks.some(item => item.state === 'fail' || item.state === 'pending' && !['HTTPS', '真实课堂验收'].includes(item.name))) process.exitCode = 1;
