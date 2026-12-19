import {execFile} from 'node:child_process';
import {join} from 'node:path';

const full='Thank you! Your home looks lovely.';
export const practiceSamples=[
  {id:'cold',expected:true,text:full},
  {id:'warm',expected:true,text:full},
  {id:'partial',expected:false,text:'Thank you!'}
];
export const words=text=>text?.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ');

export async function practiceClips() {
  const clips=new Map();
  for (const {text} of practiceSamples) if (!clips.has(text)) clips.set(text,await practiceSampleAudio(text));
  return clips;
}

// Input is plain text on stdin. Only a fixed command runs in PowerShell.
// SetOutputToWaveStream keeps the synthetic clip off disk and speakers.
const synthesize = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$wave = New-Object System.IO.MemoryStream
try {
  $english = @($voice.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'en-US' })
  if (!$english.Count) { throw 'Missing English voice' }
  $preferred = $english | Where-Object { $_.VoiceInfo.Name -eq 'Microsoft Zira Desktop' } | Select-Object -First 1
  if (!$preferred) { $preferred = $english[0] }
  $voice.SelectVoice($preferred.VoiceInfo.Name)
  $voice.SetOutputToWaveStream($wave)
  $voice.Speak([Console]::In.ReadToEnd())
  $voice.SetOutputToNull()
  $wave.WriteTo([Console]::OpenStandardOutput())
} finally {
  $voice.Dispose()
  $wave.Dispose()
}`;

function pipe(command,args,input,message) {
  // The calling benchmark may have provider credentials in its environment.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(systemroot|windir|path|pathext|temp|tmp|appdata|localappdata|userprofile)$/i.test(key)));
  return new Promise((resolve,reject)=>{
    const child=execFile(command,args,{env,windowsHide:true,timeout:15000,maxBuffer:4*1024*1024,encoding:'buffer'},
      (error,bytes)=>error||!bytes.length?reject(new Error(message)):resolve(bytes));
    child.stdin.on('error',()=>reject(new Error(message)));
    child.stdin.end(input);
  });
}

export async function practiceSampleAudio(text) {
  if(typeof text!=='string'||!/[a-z]/i.test(text)||!/^[a-z0-9 .,?!'’-]{1,180}$/i.test(text)){
    throw new Error('验收语音仅支持 180 个字符以内的英文短句。');
  }
  if(process.platform!=='win32')throw new Error('本地合成验收样例需要 Windows 的离线英语语音。');
  const powershell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const wave=await pipe(powershell,['-NoProfile','-NonInteractive','-Command',synthesize],
    text.replaceAll('’',"'"),'离线语音合成失败，请确认已安装 Windows 英语（美国）语音且当前进程能访问系统音色。');
  const opus=await pipe('ffmpeg',['-hide_banner','-loglevel','error','-protocol_whitelist','pipe',
    '-f','wav','-i','pipe:0','-ac','1','-ar','48000','-c:a','libopus','-f','webm','pipe:1'],
    wave,'测试录音编码失败，请确认本机 FFmpeg 支持 WebM 和 libopus。');
  return {mimeType:'audio/webm;codecs=opus',base64:opus.toString('base64')};
}
