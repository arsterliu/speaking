// Disposable UI acceptance: production components, synthetic microphone and API.
// No microphone device, database, speech recognition or paid provider is used.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
const root=new URL('../../public/',import.meta.url);
const surface=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/workspace.css"><link rel="stylesheet" href="/theme.css"><link rel="stylesheet" href="/learning-ui.css">
<body><p>合成录音界面验证 · 不调用麦克风或外部服务</p><main class="learning-main"></main>
<script type="module">
import {createLearningViews} from '/workspace-learning.js';
function el(tag,attrs={},...children){const n=document.createElement(tag);for(const [k,v]of Object.entries(attrs)){if(v==null)continue;if(k.startsWith('on'))n.addEventListener(k.slice(2),v);else n.setAttribute(k,v);}n.append(...children.flat(Infinity).filter(v=>v!=null&&v!==false));return n;}
const p=(t,c)=>el('p',{class:c},t),button=(t,fn,c)=>el('button',{type:'button',class:c,onclick:fn},t);
const ui={el,p,button,field:(l,n,a)=>el('label',{},l,el('input',{name:n,...a})),form:(l,f,fn)=>el('form',{onsubmit:fn},...f,button(l,()=>{})),current:()=>({}),api:async()=>({}),notice:console.log};
Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>({getTracks:()=>[track]})},configurable:true});
const track={readyState:'live',enabled:true,addEventListener(){},removeEventListener(){},stop(){}};
window.MediaRecorder=class{static isTypeSupported(){return true;}constructor(){this.mimeType='audio/webm';this.state='inactive';}start(){this.state='recording';}stop(){this.state='inactive';this.ondataavailable?.({data:new Blob(['synthetic'],{type:this.mimeType})});queueMicrotask(()=>this.onstop?.());}};
const dialogue={speakerRoleId:'host',speakerRoleZh:'主人',addresseeRoleId:'guest',addresseeRoleZh:'客人'};
let pending=null,state={status:'active',revision:1,title:'录音等待体验验证',activityTitle:'打招呼',learnerRoleId:'guest',roleCast:{learner:{id:'guest',nameZh:'客人'},partners:[{id:'host',nameZh:'主人'}]},taskView:{learnerRoleZh:'客人',partnerRoleId:'host',partnerRoleZh:'主人'},instruction:'向主人打招呼',progress:{current:1,total:2},stepLabels:['打招呼','回应欢迎'],completionEvidence:[{id:'a',completed:false},{id:'b',completed:false}],response:{text:'Hello! Welcome.',dialogue},feedback:[],conversation:[{id:'1-assistant',role:'assistant',text:'Hello! Welcome.',dialogue}]};
const request=async(path,options={})=>{
 if(path.endsWith('/access'))return {ok:true,...(pending?{pendingTranscript:pending}:{})};
 if(path.endsWith('/submit')){const body=options.body;await new Promise(r=>setTimeout(r,250));pending={requestId:body.requestId,revision:body.revision,text:'Hello! Thank you for having me.'};await new Promise(r=>setTimeout(r,8000));pending=null;state={...state,revision:2,progress:{current:2,total:2},response:{text:'Nice to meet you.',dialogue},conversation:[...state.conversation,{id:'2-user',role:'user',text:'Hello! Thank you for having me.',inputMode:'audio'},{id:'2-assistant',role:'assistant',text:'Nice to meet you.',dialogue}]};}
 return structuredClone(state);
};
await createLearningViews(ui).practice(document.querySelector('main'),request,'synthetic',false,false,{autoplay:false});
</script>`;
const server=createServer(async(req,res)=>{try{if(req.url==='/'){res.setHeader('content-type','text/html; charset=utf-8');res.end(surface);return;}const path=new URL(req.url,'http://local').pathname;if(path.includes('..'))throw Error();const bytes=await readFile(new URL('.'+path,root));res.setHeader('content-type',path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':'application/octet-stream');res.end(bytes);}catch{res.writeHead(404);res.end();}});
server.listen(0,'127.0.0.1',()=>console.log('Synthetic UI: http://127.0.0.1:'+server.address().port));
