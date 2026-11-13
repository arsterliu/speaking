import {requireValue} from './errors.mjs';
export const catalogVersion='qwen-flash-voices-v1';
export const sampleVersion='speech-sample-en-v1';
export const speechSample='Hello! Welcome to our English practice. What would you like to do today?';
export const speechVoices=[
  ['Cherry','芊悦','亲切自然女声','female'],['Serena','苏瑶','温柔女声','female'],
  ['Maia','四月','知性温柔女声','female'],['Jennifer','詹妮弗','美语女声','female'],
  ['Ethan','晨煦','阳光男声','male'],['Ryan','甜茶','富有表现力男声','male'],
  ['Aiden','艾登','美语男声','male'],['Bunny','萌小姬','活泼女孩声','female'],
  ['Momo','茉兔','俏皮女声','female'],['Bella','萌宝','女孩声','female'],
  ['Pip','顽屁小孩','调皮男孩声','male'],['Mochi','沙小弥','少年男声','male'],
  ['Kai','凯','舒缓男声','male'],['Moon','月白','清朗男声','male'],
].map(([id,nameZh,descriptionZh,gender])=>({id,nameZh,descriptionZh,gender,languages:['en','zh'],supportedModels:['qwen3-tts-flash']}));
export const voiceIds=speechVoices.map(v=>v.id);
export function supportsVoiceSelection(config){try{const url=new URL(config.ttsUrl);return config.ttsModel==='qwen3-tts-flash'&&url.protocol==='https:'&&url.hostname==='dashscope.aliyuncs.com'&&!url.username&&!url.password;}catch{return false;}}
export function validVoice(id){requireValue(voiceIds.includes(id),'SPEECH_VOICE_INVALID','请选择可用的音色。');return id;}
export function preferredVoices(role){
  const description=`${role.nameZh} ${role.relationshipZh}`;
  return /妈妈|母亲|mother|\bmum\b|\bmom\b/iu.test(role.nameZh)?['Serena','Maia','Jennifer']
    :/爸爸|父亲|father|\bdad\b/iu.test(role.nameZh)?['Ethan','Ryan','Aiden']
    :/女孩|女儿|女生|姐姐|妹妹|\bgirl\b|daughter/iu.test(description)?['Bunny','Momo','Bella']
    :['Pip','Mochi','Ethan','Ryan','Aiden','Kai','Moon','Cherry'];
}
