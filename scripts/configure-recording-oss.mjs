import { createStudentRecordingStore } from '../server/student-recording-store.mjs';
import { requireValue } from '../server/errors.mjs';
import { storageProvider } from '../server/cos-storage.mjs';

try {
  requireValue(storageProvider(process.env)===(process.argv[2]??'oss'),'RECORDING_STORAGE_CONFIG','配置命令与当前存储服务不匹配。');
  const storage=createStudentRecordingStore({env:{...process.env,NODE_ENV:'production'}});
  requireValue(storage,'RECORDING_STORAGE_CONFIG','请配置专用录音桶及服务端凭据。');
  await storage.configureLifecycle();
  await storage.verify();
  process.stdout.write('专用录音桶的生命周期规则已就绪。\n');
} catch (error) {
  process.stderr.write(error.code?.startsWith('RECORDING_') || error.code==='COS_UNSAFE' ? `${error.message}\n` : '配置失败，请核对录音桶权限和凭据。\n');
  process.exitCode=1;
}
