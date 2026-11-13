import {practiceError} from './practice-errors.js';
const captureFaults=new WeakSet();
function captureFault(message){const error=new Error(message);captureFaults.add(error);return error;}
export const MAX_RECORD_MS = 30000;
export const MAX_RECORD_BYTES = 8 * 1024 * 1024;

export function microphoneError(error) {
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') return '麦克风未获允许。请在浏览器的网站权限和系统设置中允许麦克风，然后重试。';
  if (error?.name === 'NotFoundError') return '没有找到麦克风。请连接麦克风或检查设备设置。';
  if (error?.name === 'NotReadableError' || error?.name === 'AbortError') return '麦克风暂时无法使用，可能被其他程序占用或已断开。请检查后重试。';
  return captureFaults.has(error)?error.message:practiceError(error,'record');
}

// Both classroom practice and the device check use this capture lifecycle.
// Device checks release every stream; practice can retain a disabled stream.
// Each recording still owns its chunks and generation. Late callbacks cannot
// revive a cancelled recording or release a later recording's device.
export function createAudioCapture({ onState = () => {}, onClip = () => {}, onError = () => {}, validate = async () => {},
  reuseStream = false,
  mediaDevices = globalThis.navigator?.mediaDevices, Recorder = globalThis.MediaRecorder,
  visible = () => !globalThis.document?.hidden, secure = () => globalThis.isSecureContext,
  now = () => performance.now(), schedule = setTimeout, unschedule = clearTimeout } = {}) {
  let active = null, retained = null, state = 'idle', generation = 0;
  const setState = value => { state = value; onState(value); };
  const usable = lease => lease && !lease.closed && lease.stream.getTracks().length > 0
    && lease.stream.getTracks().every(track => track.readyState !== 'ended');
  function closeLease(lease) {
    if (!lease || lease.closed) return;
    lease.closed = true;
    if (retained === lease) retained = null;
    for (const track of lease.stream.getTracks()) {
      track.removeEventListener('ended', lease.ended);
      track.stop();
    }
  }
  function leaseStream(stream) {
    const lease = { stream, closed: false };
    lease.ended = () => {
      closeLease(lease);
      if (active?.lease === lease && state !== 'stopping') fail(active, captureFault('麦克风已中断，本段录音已取消。请检查设备后重新录制。'));
      else onError('麦克风已断开，下次说话前请检查设备并重新开启。');
    };
    for (const track of stream.getTracks()) {
      if (reuseStream) track.enabled = false;
      track.addEventListener('ended', lease.ended);
    }
    return lease;
  }
  function releaseDevice() { closeLease(retained); }
  function release(item, keep = false) {
    unschedule(item.timer);
    if (item.released) return;
    item.released = true;
    if (keep && reuseStream && active === item && visible() && usable(item.lease)) {
      for (const track of item.lease.stream.getTracks()) track.enabled = false;
      retained = item.lease;
    } else {
      closeLease(item.lease);
    }
  }
  function cancel() {
    generation++;
    const item = active; active = null;
    releaseDevice();
    if (item) {
      release(item); closeLease(item.lease); item.chunks.length = 0;
      try { if (item.recorder?.state !== 'inactive') item.recorder?.stop(); } catch {}
    }
    setState('idle');
  }
  function fail(item, error) {
    if (active !== item) return;
    cancel(); onError(microphoneError(error));
  }
  function finish() {
    const item = active;
    if (!item || state !== 'recording') return;
    item.durationMs = Math.min(MAX_RECORD_MS, Math.max(0, now() - item.startedAt));
    setState('stopping');
    try { item.recorder.stop(); release(item, true); }
    catch (error) { fail(item, error); }
  }
  async function start() {
    if (state !== 'idle') return false;
    const item = { generation: ++generation, chunks: [], size: 0 };
    active = item; setState(reuseStream ? 'preparing' : 'requesting');
    const valid = () => active === item && generation === item.generation && visible();
    try {
      if (!secure() || !mediaDevices?.getUserMedia || !Recorder) throw captureFault('当前页面暂时不能录音，请从正式练习入口打开，或换一个支持录音的浏览器。');
      await validate();
      if (!valid()) { if (active === item) cancel(); return false; }
      if (usable(retained)) {
        item.lease = retained; retained = null;
      } else {
        releaseDevice();
        if (reuseStream) setState('requesting');
        const stream = await mediaDevices.getUserMedia({ audio: true, video: false });
        // A cancelled permission request may resolve after a new start.
        // Do not reuse item.released here: this newly arrived lease must close.
        item.lease = leaseStream(stream);
        if (!valid()) { closeLease(item.lease); if (active === item) cancel(); return false; }
        if (reuseStream) setState('preparing');
        await validate();
      }
      if (!valid()) { release(item); if (active === item) cancel(); return false; }
      if (!usable(item.lease)) throw captureFault('麦克风已断开，请检查设备后重试。');
      const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm']
        .find(type => Recorder.isTypeSupported?.(type));
      item.recorder = new Recorder(item.lease.stream, mimeType ? { mimeType } : undefined);
      if (!item.recorder.mimeType?.startsWith('audio/')) throw captureFault('浏览器没有提供可用的录音格式，请换用支持录音的浏览器。');
      item.recorder.ondataavailable = event => {
        if (active !== item || !event.data.size) return;
        item.size += event.data.size;
        if (item.size > MAX_RECORD_BYTES) return fail(item, captureFault('录音较大，本段已取消。请说短一点再试。'));
        item.chunks.push(event.data);
      };
      item.recorder.onerror = () => fail(item, captureFault('录音中断，本段未发送，请重新录制。'));
      item.recorder.onstop = async () => {
        release(item, true);
        if (active !== item) return;
        if (state !== 'stopping' || !visible()) return fail(item, captureFault('录音已中断，本段未发送，请重新录制。'));
        const blob = new Blob(item.chunks, { type: item.recorder.mimeType }); item.chunks.length = 0;
        if (!blob.size) return fail(item, captureFault('没有录到声音，请检查麦克风后重试。'));
        try { await onClip(blob, { durationMs: item.durationMs, mimeType: blob.type, bytes: blob.size,
          isCurrent: () => active === item && visible() }); }
        catch (error) { if (active === item) onError(microphoneError(error)); }
        finally { if (active === item) { active = null; setState('idle'); } }
      };
      for (const track of item.lease.stream.getTracks()) track.enabled = true;
      item.startedAt = now(); item.recorder.start(250); setState('recording');
      item.timer = schedule(finish, MAX_RECORD_MS);
      return true;
    } catch (error) {
      if (active === item) fail(item, error); else { release(item); closeLease(item.lease); }
      return false;
    }
  }
  return { start, finish, cancel, releaseDevice, get ready() { return Boolean(usable(retained)); }, get state() { return state; } };
}
