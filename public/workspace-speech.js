import {createDesignHelpers} from './workspace-design.js';

export function createSpeechViews({el,p,button,form,section,heading,api,render,notice}){
  const {actionPanel,confirmAction}=createDesignHelpers({el,p});
  let player,url,generation=0;
  function clear(){generation++;player?.pause();player?.remove();player=null;if(url)URL.revokeObjectURL(url);url=null;}
  const select=(label,name,voices,value,automatic=false)=>{
    const id=`voice-${crypto.randomUUID()}`;
    const input=el('select',{id,name},...(automatic?[el('option',{value:'auto'},'自动建议')]:[]),...voices.map(v=>el('option',{value:v.id},`${v.nameZh} · ${v.descriptionZh} (${v.id})`)));
    input.value=value;
    return {node:el('div',{class:'form-field'},el('label',{for:id},label),input),input};
  };
  async function listen(base,voiceId,host,draftId){
    if(!await confirmAction('试听这个声音？','将使用语音服务合成固定英文样句，并产生服务用量。已有有效试听会直接复用。','开始试听'))return;
    clear();const mine=generation;
    const status=p('正在准备试听…','form-note');host.replaceChildren(status);
    let result=await api(`${base}/previews`,{method:'POST',body:{requestId:crypto.randomUUID(),voiceId,sampleVersion:'speech-sample-en-v1',confirmed:true,...(draftId?{draftId}:{})}});
    for(let i=0;result.status==='running'&&i<40;i++){
      await new Promise(resolve=>setTimeout(resolve,1000));if(mine!==generation||!host.isConnected)return;
      result=await api(`${base}/previews/${result.id}`);
    }
    if(mine!==generation||!host.isConnected)return;
    if(!result.available){status.textContent=result.message??'试听仍在处理中，请稍后重新查看。';return;}
    const blob=await api(`${base}/previews/${result.id}/audio`,{binary:true});if(mine!==generation||!host.isConnected)return;
    url=URL.createObjectURL(blob);player=el('audio',{controls:'',src:url,'aria-label':'英文音色试听'});host.replaceChildren(p('固定英文样句试听','form-note'),player);
    await player.play().catch(()=>{});
  }
  async function platform(main){
    const base='/api/platform/speech',value=await api(`${base}/settings`);
    main.append(heading('平台设置','音色设置','为新工作稿提供默认声音。已有工作稿、正式课程和练习保持原声。'));
    if(!value.editable){main.append(section('音色设置尚未就绪',p(value.reason)));return;}
    const enabled=new Set(value.enabledVoiceIds),defaultSelect=select('默认声音','defaultVoice',value.voices,value.defaultVoice);
    defaultSelect.input.addEventListener('change',clear);
    const checks=value.voices.map(v=>el('label',{class:'check-field'},el('input',{type:'checkbox',name:'enabledVoice',value:v.id,...(enabled.has(v.id)?{checked:''}:{})}),el('span',{},`${v.nameZh} · ${v.descriptionZh}`)));
    const audio=el('div',{'aria-live':'polite'});
    const fields=[defaultSelect.node,button('试听默认声音',()=>listen(base,defaultSelect.input.value,audio)),audio,el('fieldset',{},el('legend',{},'可供新选择的音色'),...checks),p('移除音色只停止新的选择，不改变已保存课程。','form-note')];
    const requestId=crypto.randomUUID();let previousFingerprint;
    const editor=form('保存默认设置',fields,async()=>{
      const selected=checks.filter(c=>c.querySelector('input').checked).map(c=>c.querySelector('input').value);
      const content={version:value.version,defaultVoice:defaultSelect.input.value,enabledVoiceIds:selected};
      const fingerprint=JSON.stringify(content);if(previousFingerprint&&previousFingerprint!==fingerprint)throw Error('上次保存结果尚未确认，请刷新设置后再修改。');previousFingerprint=fingerprint;
      await api(`${base}/settings`,{method:'PUT',body:{...content,requestId}});clear();await render();notice('已保存，新工作稿将使用新的默认设置。');
    });
    main.append(section('当前语音设置',p(`默认：${value.voices.find(v=>v.id===value.defaultVoice)?.nameZh??value.defaultVoice} · 可选 ${enabled.size} 种声音`),actionPanel({label:'调整默认声音',content:editor,onDiscard:clear})));
    if(value.previewUsage?.length)main.append(section('音色试听用量',p(`保留期内调用 ${value.previewUsage.reduce((n,r)=>n+r.calls,0)} 次 · 已记录输入 ${value.previewUsage.reduce((n,r)=>n+r.known_characters,0)} 字符 · 结果待核实 ${value.previewUsage.find(r=>r.status==='unknown')?.calls??0} 次`),p('仅统计音色选择器的试听，结果未知不按免费或零用量处理。','form-note')));
  }
  function draft(main,{base,draftId,voiceChange=false,compact=false}){
    const host=el('section',{class:'section speech-settings'});let previousPanel,summaryValue,requestedRole,summaryFailed=false;
    const launch=button(compact?'人物与声音':'查看与选择人物声音',async()=>{
      clear();const mine=generation,value=await api(`${base}/drafts/${draftId}`);
      if(mine!==generation||!host.isConnected)return;
      const voices=value.voices.filter(v=>value.enabledVoiceIds.includes(v.id)||value.roles.some(r=>r.voiceId===v.id)||v.id===value.defaultVoice);
      const defaultSelect=select('没有人物身份时的默认声音','defaultVoice',voices,value.defaultVoice),audio=el('div',{'aria-live':'polite'});
      const rows=value.roles.map((r,i)=>{const control=select(`${r.activityTitle} · ${r.nameZh}`,'role-'+i,voices,r.mode==='manual'?r.voiceId:'auto',true);
        const text=p(`${r.relationshipZh??''} · 当前声音：${value.voices.find(v=>v.id===r.voiceId)?.nameZh??r.voiceId}`,'form-note');
        const preview=button('试听这个人物',()=>listen(base,control.input.value==='auto'?r.voiceId:control.input.value,audio,draftId));
        control.input.addEventListener('change',clear);if(!value.editable)control.input.disabled=true;
        return {r,control,node:el('div',{class:'member'},control.node,text,...(value.editable?[preview]:[]))};});
      defaultSelect.input.disabled=!value.editable;defaultSelect.input.addEventListener('change',clear);
      const fields=[defaultSelect.node,...rows.map(x=>x.node),audio];
      if(value.changes?.length)fields.unshift(el('section',{},el('h3',{},'本次声音改动'),...value.changes.map(c=>p(`${c.nameZh}：${c.before} → ${c.after}`,'form-note'))));
      if(!value.editable)fields.push(p(value.supported?'当前稿件只读；请先撤回审核或创建工作稿修订。':'当前语音服务不支持后台选音色。','form-note'));
      let lastBody,lastId;
      const save=async content=>{const suggested=content.useCurrentDefaults&&value.suggestion?value.roles.filter(r=>value.suggestion.activities[r.activityId]?.roles[r.roleId]!==r.voiceId).map(r=>`${r.nameZh}：${r.voiceId} → ${value.suggestion.activities[r.activityId]?.roles[r.roleId]}`).join('；'):'';
        if(!await confirmAction('保存人物声音？',`${suggested?`建议改动：${suggested}。`:''}将创建新修订，需要重新完成各角色预演和审核。现有正式版和练习保持原声。`,'保存声音'))return;
        const fingerprint=JSON.stringify(content);if(fingerprint!==lastBody){lastBody=fingerprint;lastId=crypto.randomUUID();}
        await api(`${base}/drafts/${draftId}`,{method:'PUT',body:{requestId:lastId,revision:value.revision,...content}});clear();await render();notice('人物声音已保存，请预演当前修订。');};
      const content=value.editable?form('保存声音并创建修订',fields,()=>save({defaultVoice:defaultSelect.input.value,roles:rows.map(({r,control})=>({activityId:r.activityId,roleId:r.roleId,mode:control.input.value==='auto'?'auto':'manual',...(control.input.value==='auto'?{}:{voiceId:control.input.value})}))})):el('div',{},...fields);
      if(value.editable)content.append(button('使用当前平台建议',()=>save({useCurrentDefaults:true,defaultsVersion:value.defaultsVersion}),'quiet-button'));
      const panel=actionPanel({label:'打开人物声音',title:'人物声音',description:'学生扮演的人物声音也用于示范和其他选角中的 AI 对话。',content,onDiscard:clear});
      previousPanel?.remove();previousPanel=panel;host.append(panel);
      const internalLaunch=panel.querySelector('button');internalLaunch.hidden=true;
      panel.querySelector('dialog').addEventListener('close',()=>{panel.remove();if(previousPanel===panel)previousPanel=null;if(launch.isConnected)launch.focus({preventScroll:true});},{once:true});
      internalLaunch.click();
      if(requestedRole){rows.find(({r})=>r.activityId===requestedRole.activityId&&r.roleId===requestedRole.roleId)?.control.input.focus();requestedRole=null;}
    });
    if(compact){host.classList.add('speech-settings-compact');host.append(launch);}
    else host.append(el('div',{class:'section-header'},el('h2',{},'人物声音')),p(voiceChange?'人物声音已更新，请重新完成各角色预演后提交审核。':'为本课时人物试听并选择声音。保存后创建新修订，原正式版保持原声。'),launch);
    host.open=role=>{requestedRole=role;return launch.click();};
    host.roleSummary=slot=>{
      if(!summaryValue)return el('div',{class:'art-confirm-role-sound'},p(summaryFailed?'声音暂不可用':'正在读取声音…','form-note'));
      const keys=new Set([slot.key,...(slot.uses??[]).map(use=>use.key)]);
      const roles=summaryValue.roles.filter(r=>keys.has(JSON.stringify([r.activityId,'avatar',r.roleId]))||r.activityId===slot.activityId&&r.roleId===slot.roleId);
      return el('div',{class:'art-confirm-role-sound'},...roles.map(r=>el('div',{},p(`${roles.length>1?r.activityTitle+' · ':''}声音：${summaryValue.voices.find(v=>v.id===r.voiceId)?.nameZh??r.voiceId}`,'form-note'),button(summaryValue.editable?'试听与调整声音':'查看声音',()=>host.open(r),'quiet-button'))));
    };
    host.summarize=async(target,{includeRoles=true}={})=>{
      summaryFailed=false;
      let value;
      try{value=await api(`${base}/drafts/${draftId}`);}
      catch(error){summaryFailed=true;throw error;}
      if(!target.isConnected)return;
      summaryValue=value;
      const name=id=>value.voices.find(v=>v.id===id)?.nameZh??id;
      target.replaceChildren(el('h2',{},'人物与声音'),p('沿用已保存的声音；调整并保存后会创建新修订，需要重新预演。','form-note'),
        p(`默认声音：${name(value.defaultVoice)}`),...(includeRoles?[el('div',{class:'studio-sound-roles'},...value.roles.map(r=>p(`${r.activityTitle} · ${r.nameZh}：${name(r.voiceId)}`)))]:[]),
        ...(!value.supported?[p('当前语音服务暂不支持选择其他音色。','form-note')]:[]),button(value.editable?'试听与调整人物声音':'查看人物声音',()=>host.open(),'secondary'));
    };
    main.append(host);return host;
  }
  return {platform,draft,clear};
}
