import { Worker } from 'node:worker_threads';
import { fault } from './errors.mjs';

// CPU parsing is isolated from HTTP and bounded. It is a local operation, never
// an LLM/OCR call. Treat all extracted strings as untrusted content.
export function parseMaterialFile(input, { signal, timeoutMs = 90000 } = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./material-parser-worker.mjs', import.meta.url), {
      workerData: input, resourceLimits: { maxOldGenerationSizeMb: 256 },
      env: {}, stdout: true, stderr: true,
    });
    // Library diagnostics can contain file text. Do not forward them to logs.
    worker.stdout.resume(); worker.stderr.resume();
    let settled = false;
    const finish = (error, result) => {
      if (settled) return; settled = true;
      clearTimeout(timer); signal?.removeEventListener('abort', abort);
      void worker.terminate(); error ? reject(error) : resolve(result);
    };
    const abort = () => finish(fault('PARSE_CANCELED', '处理已停止。', 409));
    const timer = setTimeout(() => finish(fault('PARSE_TIMEOUT', '材料处理超时，已保存原件；可缩小页码范围后重试。', 422)), timeoutMs);
    worker.on('message', value => value.error ? finish(fault(value.error, value.message, 422)) : finish(null, value));
    worker.on('error', () => finish(fault('PARSE_FAILED', '材料暂时无法解析，请检查文件或缩小页码范围。', 422)));
    worker.on('exit', () => { if (!settled) finish(fault('PARSE_FAILED', '材料处理已中断，原件仍已保存。', 422)); });
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}
