import { createAudioCapture } from './audio-capture.js';

const byId = id => document.getElementById(id);
const supported = Boolean(navigator.mediaDevices?.getUserMedia && globalThis.MediaRecorder);
const ready = globalThis.isSecureContext && supported;
const returnPath = new URLSearchParams(location.search).get('returnTo');
const returnToHelp=/^\/account\?view=help(?:&returnTo=[a-zA-Z0-9%_.~-]+)?$/u.test(returnPath??'');
if (['/learn','/station','/login','/workspaces'].includes(returnPath)||returnToHelp) {
  document.querySelector('.brand').href = returnPath;
  byId('return-link').href = returnPath;
  byId('return-link').textContent = returnToHelp ? '返回使用帮助 →' : returnPath === '/station' ? '返回练习 →' : returnPath === '/login' ? '返回登录 →' : returnPath === '/workspaces' ? '返回工作台 →' : '返回我的练习 →';
}
byId('secure-check').textContent = isSecureContext ? '✓ 当前连接允许使用麦克风' : '请使用安全的 HTTPS 地址打开此页面';
byId('support-check').textContent = supported ? '✓ 浏览器支持录音' : '当前浏览器无法录音，请换用 Chrome 等浏览器';
let objectUrl, timer, startedAt, played = false;
const player = byId('playback');
function clearClip() {
  player.pause(); player.removeAttribute('src'); player.load();
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = null; played = false;
  byId('playback-section').hidden = true;
  byId('heard-yes').disabled = true; byId('heard-no').disabled = true;
  byId('hearing-result').textContent = '先播放录音，听听声音是否清楚。';
}
function stateChanged(state) {
  clearInterval(timer);
  byId('record-start').disabled = !ready || state !== 'idle';
  byId('record-stop').disabled = state !== 'recording';
  byId('record-cancel').disabled = !['requesting','recording'].includes(state);
  byId('record-status').textContent = {idle:'准备好后，点击开始录音。',requesting:'请允许浏览器使用麦克风；也可以取消本次录音。',recording:'正在录音，请说一句话。',stopping:'正在准备回放…'}[state];
  if (state === 'recording') {
    startedAt = performance.now();
    timer = setInterval(() => {
      const seconds = Math.min(30, Math.floor((performance.now() - startedAt) / 1000));
      byId('record-progress').value = seconds; byId('record-time').textContent = `已录 ${seconds} 秒 / 最多 30 秒`;
    }, 250);
  }
}
const capture = createAudioCapture({ onState: stateChanged, onError: message => { byId('record-status').textContent = message; },
  onClip: (blob, info) => {
    objectUrl = URL.createObjectURL(blob); player.src = objectUrl; player.playbackRate = 1;
    byId('clip-detail').textContent = `已录 ${(info.durationMs / 1000).toFixed(1)} 秒。点击播放，检查耳机或扬声器的声音。`;
    byId('playback-section').hidden = false;
  } });
byId('record-start').addEventListener('click', () => { clearClip(); byId('record-progress').value = 0; byId('record-time').textContent = '最多录 30 秒，到时会自动停止。'; void capture.start(); });
byId('record-stop').addEventListener('click', () => capture.finish());
byId('record-cancel').addEventListener('click', () => { capture.cancel(); byId('record-status').textContent = '本次录音已取消。'; });
byId('clear-recording').addEventListener('click', () => { clearClip(); byId('record-start').focus(); });
player.addEventListener('playing', () => { played = true; byId('heard-yes').disabled = false; byId('heard-no').disabled = false; });
player.addEventListener('error', () => { byId('hearing-result').textContent = '这段录音未能播放，请换用系统浏览器重试。'; });
byId('heard-yes').addEventListener('click', () => { if (played) byId('hearing-result').textContent = '声音没问题，可以返回原页面继续。'; });
byId('heard-no').addEventListener('click', () => { if (played) byId('hearing-result').textContent = '请调高媒体音量、检查耳机连接，并在安静的位置再录一次。'; });
function leave() { capture.cancel(); clearClip(); byId('record-status').textContent = '已清除录音并释放麦克风，回来后请重新录制。'; }
window.addEventListener('pagehide', leave);
document.addEventListener('visibilitychange', () => { if (document.hidden) leave(); });
stateChanged('idle');
