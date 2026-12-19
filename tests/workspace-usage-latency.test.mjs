import test from 'node:test';
import assert from 'node:assert/strict';
import {createUsageViews} from '../public/workspace-usage.js';
import {ViewNode} from './helpers/view-dom.mjs';

test('平台调用明细显示各环节耗时，支持按环节查找并兼容无计时的历史账单',async t=>{
  for(const [key,value] of Object.entries({document:{},location:{pathname:'/admin/usage',search:'?tenant=alpha',hash:''}})){
    const previous=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>previous?Object.defineProperty(globalThis,key,previous):delete globalThis[key]);
  }
  const el=(...args)=>new ViewNode(...args),main=el('main'),calls=[];
  const row=(stage,metrics)=>({id:'call-'+stage,provider:'fixture',stage,model:'sample',status:'responded',
    createdAt:'2026-12-12T00:00:00Z',actualCny:'0.012',billReference:'已登记',metrics});
  const data={periods:[],totals:{calls:7,unreconciled:1,knownActualCny:'0.072',unknownEstimates:7},nextBefore:'call-tts',
    rows:[row('asr',{latencyMs:719,inputSeconds:3.6}),row('understand',{latencyMs:1094}),row('check',{latencyMs:3753}),
      {...row('pronunciation',{latencyMs:4020}),assessmentDiagnostic:{title:'评测完成',nextStep:'可查看反馈'}},row('tts',{latencyMs:0})]};
  const ui={el,p:(text,className)=>el('p',{class:className},text),field:label=>el('label',{},label),
    button:(label,work)=>el('button',{work},label),form:(label,fields)=>el('form',{},...fields,el('button',{type:'submit'},label)),
    heading:(_,label)=>el('h1',{},label),section:(label,...items)=>el('section',{},el('h2',{},label),...items),dateText:d=>d,
    api:async path=>{
      calls.push(path);
      if(path==='/api/platform/tenants')return [{id:'alpha',name:'示例机构',status:'active'}];
      if(path.endsWith('before=call-tts'))return {rows:[{...row('pronunciation'),id:'old-assessment'},{...row('tts',{}),id:'old-tts',status:'unknown',actualCny:null}],nextBefore:null};
      return data;
    }};
  await createUsageViews(ui).platform(main);
  const cards=()=>main.querySelectorAll('.platform-call');
  assert.deepEqual(cards().map(card=>card.querySelector('h3').textContent),
    ['语音识别','对话理解','对话复核','发音测评','语音合成'].map(stage=>'fixture · '+stage));
  assert.deepEqual(cards().map(card=>card.textContent.match(/调用耗时 (\S+ (?:毫秒|秒))/u)?.[1]),
    ['719 毫秒','1.094 秒','3.753 秒','4.02 秒','0 毫秒']);
  assert.match(cards()[3].textContent,/评测完成/);
  assert.match(cards()[3].textContent,/实扣 ¥0\.012/);
  assert.match(main.textContent,/语音合成不含音频下载/);
  const search=main.querySelector('input[type=search]');
  search.value='对话复核';search.dispatchEvent(new Event('input'));
  assert.deepEqual(cards().filter(card=>!card.hidden),[cards()[2]]);
  search.value='发音评测';search.dispatchEvent(new Event('input'));
  assert.deepEqual(cards().filter(card=>!card.hidden),[cards()[3]]);
  search.value='';search.dispatchEvent(new Event('input'));
  await main.querySelectorAll('button').find(node=>node.textContent==='加载更早的调用').click();
  assert.deepEqual(calls,['/api/platform/tenants','/api/platform/tenants/alpha/usage?scope=all','/api/platform/tenants/alpha/usage?scope=all&before=call-tts']);
  for(const card of cards().slice(5))assert.match(card.textContent,/调用耗时未记录/);
  assert.equal(cards().length,7);
  assert.match(cards()[6].textContent,/响应结果未知.*登记已核对账单/);
});
