import {workspacePage} from './workspace-routes.js';

// Check only what is knowable before a student starts a new session. Do not
// request permission, open a stream or try a recording in the background.
export function practiceDeviceIssue(preview,env=globalThis) {
  if(preview||(!env.location?.protocol&&env.isSecureContext===undefined))return '';
  if(!env.isSecureContext)return '这个地址不能使用麦克风。请向老师获取 HTTPS 练习链接。';
  if(typeof env.navigator?.mediaDevices?.getUserMedia!=='function'||typeof env.MediaRecorder!=='function')
    return '当前浏览器不支持录音。请用设备自带的浏览器打开练习链接，或请老师帮忙更换设备。';
  return '';
}

export function practiceDeviceLink() {
  return '/device-check?returnTo='+(workspacePage().area==='/station'?'/station':'/learn');
}

export function roleEntryFacts(role) {
  if(!role.goals?.length)return '';
  const count='开口 '+role.goals.length+' 次';
  if(!Number.isInteger(role.openingTurns)||role.openingTurns<0)return count;
  return count+' · '+(role.openingTurns?'先听 '+role.openingTurns+' 轮':'你先说');
}

export function roleEntryAdvice(roles) {
  const fallback='选好角色，就能看看这次要做什么。';
  if(roles.length<2||!roles.every(r=>r.goals?.length&&Number.isInteger(r.openingTurns)&&r.openingTurns>=0))return fallback;
  const first=roles.reduce((a,b)=>a.openingTurns<b.openingTurns?a:b);
  const most=roles.reduce((a,b)=>a.goals.length>=b.goals.length?a:b,first);
  const early='想早点开口，试试「'+first.nameZh+'」。';
  return first===most?early:early+'想多说几次，试试「'+most.nameZh+'」。';
}
