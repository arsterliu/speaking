export const MAX_RECORD_MS = 30000;
export const MAX_RECORD_BYTES = 8 * 1024 * 1024;

export function microphoneError(error) {
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') return '麦克风未获允许。请在浏览器的网站权限和系统设置中允许麦克风，然后重试。';
  if (error?.name === 'NotFoundError') return '没有找到麦克风。请连接麦克风或检查设备设置。';
  if (error?.name === 'NotReadableError' || error?.name === 'AbortError') return '麦克风暂时无法使用，可能被其他程序占用或已断开。请检查后重试。';
  return error?.message || '录音未完成，请检查麦克风后重试。';
}

// Both classroom practice and the device check use this capture lifecycle.
// Each request owns its stream: a late permission response cannot revive a
// cancelled recording or consume a later recording's chunks.
export function createAudioCapture({ onState = () => {}, onClip = () => {}, onError = () => {}, validate = async () => {},
  mediaDevices = globalThis.navigator?.mediaDevices, Recorder = globalThis.MediaRecorder,
  visible = () => !globalThis.document?.hidden, secure = () => globalThis.isSecureContext,
  now = () => performance.now(), schedule = setTimeout, unschedule = clearTimeout } = {}) {
  let active = null, state = 'idle', generation = 0;
  const setState = value => { state = value; onState(value); };
  function release(item) {
    unschedule(item.timer);
    for (const track of item.stream?.getTracks() ?? []) {
      track.removeEventListener('ended', item.ended);
      track.stop();
    }
  }
  function cancel() {
    generation++;
    const item = active; active = null;
    if (item) {
      release(item); item.chunks.length = 0;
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
    try { item.recorder.stop(); release(item); }
    catch (error) { fail(item, error); }
  }
  async function start() {
    if (state !== 'idle') return false;
    const item = { generation: ++generation, chunks: [], size: 0 };
    active = item; setState('requesting');
    const valid = () => active === item && generation === item.generation && visible();
    try {
      if (!secure() || !mediaDevices?.getUserMedia || !Recorder) throw new Error('当前页面不能录音。请使用 HTTPS 地址和支持麦克风的浏览器。');
      await validate();
      if (!valid()) { if (active === item) cancel(); return false; }
      item.stream = await mediaDevices.getUserMedia({ audio: true, video: false });
      if (!valid()) { release(item); if (active === item) cancel(); return false; }
      await validate();
      if (!valid()) { release(item); if (active === item) cancel(); return false; }
      const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm']
        .find(type => Recorder.isTypeSupported?.(type));
      item.recorder = new Recorder(item.stream, mimeType ? { mimeType } : undefined);
      if (!item.recorder.mimeType?.startsWith('audio/')) throw new Error('浏览器没有提供可用的录音格式，请换用支持录音的浏览器。');
      item.ended = () => fail(item, new Error('麦克风已中断，本段录音已取消。请检查设备后重新录制。'));
      for (const track of item.stream.getTracks()) track.addEventListener('ended', item.ended);
      item.recorder.ondataavailable = event => {
        if (active !== item || !event.data.size) return;
        item.size += event.data.size;
        if (item.size > MAX_RECORD_BYTES) return fail(item, new Error('录音较大，本段已取消。请说短一点再试。'));
        item.chunks.push(event.data);
      };
      item.recorder.onerror = () => fail(item, new Error('录音中断，本段未发送，请重新录制。'));
      item.recorder.onstop = async () => {
        release(item);
        if (active !== item) return;
        if (state !== 'stopping' || !visible()) return fail(item, new Error('录音已中断，本段未发送，请重新录制。'));
        const blob = new Blob(item.chunks, { type: item.recorder.mimeType }); item.chunks.length = 0;
        if (!blob.size) return fail(item, new Error('没有录到声音，请检查麦克风后重试。'));
        try { await onClip(blob, { durationMs: item.durationMs, mimeType: blob.type, bytes: blob.size,
          isCurrent: () => active === item && visible() }); }
        catch (error) { if (active === item) onError(microphoneError(error)); }
        finally { if (active === item) { active = null; setState('idle'); } }
      };
      item.startedAt = now(); item.recorder.start(250); setState('recording');
      item.timer = schedule(finish, MAX_RECORD_MS);
      return true;
    } catch (error) {
      if (active === item) fail(item, error); else release(item);
      return false;
    }
  }
  return { start, finish, cancel, get state() { return state; } };
}
