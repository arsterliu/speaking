import { createStudentRecordingStore } from '../server/student-recording-store.mjs';
import { requireValue } from '../server/errors.mjs';

try {
  const storage=createStudentRecordingStore({env:{...process.env,NODE_ENV:'production'}});
  requireValue(storage,'RECORDING_STORAGE_CONFIG','请配置专用 OSS 录音桶及服务端凭据。');
  await storage.configureLifecycle();
  await storage.verify();
  process.stdout.write('专用录音桶的生命周期规则已就绪。\n');
} catch (error) {
  process.stderr.write(error.code?.startsWith('RECORDING_') ? `${error.message}\n` : 'OSS 配置失败，请核对录音桶权限和凭据。\n');
  process.exitCode=1;
}
