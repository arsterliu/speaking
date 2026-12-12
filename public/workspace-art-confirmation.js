import {createArtImages} from './course-art-images.js';
import {createCurriculumArtSettings,artSettingsSavedMessage} from './curriculum-art-settings.js';

export function createArtConfirmation(ui){
  const {el,p,button,field,form,api}=ui,images=createArtImages(ui);
  async function mount(host,endpoint,{activities=[],roleControl,onPreview=()=>{},onChange=()=>{},onContinue=()=>{},onTrial=()=>{}}={}){
    const settingsPanels=createCurriculumArtSettings(ui);
    const controller=new AbortController(),choices=new Map(),choiceVersions=new Map(),regenerations=new Map(),openReplacements=new Set(),roleRows=new Map();let data,timer,busy=false,refreshing=false,sequence=0,failures=0,selectedActivity=activities[0]?.id,closed=false;
    const connected=()=>!closed&&host.isConnected;
    const status=p('正在读取配图准备情况…','form-note');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
    const heading=el('h2',{},'配图确认'),settings=el('div',{class:'art-confirm-settings'}),list=el('div',{class:'art-confirm-list'}),actions=el('div',{class:'art-confirm-actions'}),progress=p('','form-note');
    host.replaceChildren(heading,settings,progress,list,status,actions);
    const load=id=>api(`${endpoint}/assets/${id}`,{binary:true,signal:controller.signal});
    const groups=()=>[...new Map(data.slots.map(s=>[s.fingerprint??s.key,s])).values()];
    const choice=s=>choices.get(s.fingerprint??s.key);
    const selectionChanged=()=>groups().some(s=>choice(s)?.assetId!==(s.adoptedId??(s.skipped?null:undefined)));
    function notifyPreview(){
      const previews={};
      for(const s of data.slots){
        const selected=choice(s)?.assetId,asset=selected===s.adoptedId?s.adopted:s.candidates.find(a=>a.id===selected);
        if(!asset)continue;
        const activity=previews[s.activityId]??={avatars:{}};
        if(s.kind==='background')activity.background=asset;else activity.avatars[s.roleId]=asset;
      }
      const changed=selectionChanged();
      onPreview(previews,load,{changed});
    }
    function receive(updated,{saved=false}={}){
      if(!Array.isArray(updated?.slots)||!updated.style?.id)throw Error('暂时无法读取配图状态，请重新进入本课后再试。');
      data=updated;
      for(const s of groups()){
        const key=s.fingerprint??s.key,old=choices.get(key);
        const pending=regenerations.get(key),job=pending&&s.jobs.find(j=>j.id===pending.requestId);
        if(job&&['ready','failed','unknown'].includes(job.status)){
          regenerations.delete(key);
          const candidate=job.status==='ready'&&s.candidates.find(a=>a.id===job.asset_id);
          if(candidate){
            if(old?.groupState===s.groupState&&pending.groupState===s.groupState&&old?.assetId===pending.assetId&&(choiceVersions.get(key)??0)===pending.choiceVersion){
              choices.set(key,{assetId:candidate.id,groupState:s.groupState,expectedAssetId:s.adoptedId??null});
              status.textContent='新候选已生成并显示，请确认采用。';continue;
            }
            status.textContent='新候选已生成，可在“更换”中查看；已保留你的当前选择。';
          }
        }
        if(old&&old.groupState===s.groupState&&(old.assetId===null||old.assetId===s.adoptedId||s.candidates.some(a=>a.id===old.assetId)))continue;
        if(!saved&&old&&old.groupState!==s.groupState)status.textContent='图片已被调整，请核对最新选择后再确认。';
        choices.set(key,{assetId:s.adoptedId??(s.skipped?null:s.candidates[0]?.id),groupState:s.groupState,expectedAssetId:s.adoptedId??null});
      }
      onChange(data);paint();notifyPreview();schedule();
    }
    async function mutate(body){
      if(busy)return;busy=true;const stamp=++sequence;paintActions();status.textContent='正在保存…';
      try{const updated=await api(endpoint,{method:'POST',signal:controller.signal,body:{revision:data.revision,expectedStyleId:data.style.id,...body}});if(!connected()||stamp!==sequence)return;status.textContent=body.action==='confirm'?'配图选择已保存。':body.action==='generate'?'已加入生成队列，完成后将显示新候选，仍需确认采用。':body.action==='cancel'?'已停止生成，当前选择保留。':'图片已上传，请确认采用。';receive(updated,{saved:true});return updated;}
      catch(error){if(connected()&&stamp===sequence){status.textContent=error.message;failures++;try{const latest=await api(endpoint,{signal:controller.signal});if(connected()&&stamp===sequence)receive(latest);}catch{}}}
      finally{busy=false;if(connected())paintActions();}
    }
    function setChoice(s,assetId){
      if(busy)return;
      status.textContent='配图选择尚未保存，确认后用于正式预演。';
      const key=s.fingerprint??s.key;choiceVersions.set(key,(choiceVersions.get(key)??0)+1);
      choices.set(s.fingerprint??s.key,{assetId,groupState:s.groupState,expectedAssetId:s.adoptedId??null});paint();notifyPreview();
    }
    function regenerate(s){
      if(busy)return;
      const key=s.fingerprint??s.key,requestId=crypto.randomUUID();
      regenerations.set(key,{requestId,assetId:choice(s)?.assetId,groupState:s.groupState,choiceVersion:choiceVersions.get(key)??0});
      return mutate({action:'generate',slotKey:s.key,requestId});
    }
    function slotName(s){const a=activities.find(a=>a.id===s.activityId);return s.kind==='background'?'场景背景':(a?.package.roles??a?.package.rolePlan?.roles??[]).find(r=>r.id===s.roleId)?.nameZh??s.title;}
    function row(s){
      const selected=choice(s)?.assetId,asset=selected===s.adoptedId?s.adopted:s.candidates.find(a=>a.id===selected),active=s.jobs.find(j=>['queued','running'].includes(j.status));
      const check=el('input',{type:'checkbox','aria-label':`采用${slotName(s)}`});check.checked=!!selected;check.disabled=busy||!data.editable||!asset&&!s.candidates.length&&!s.adoptedId;
      check.addEventListener('change',()=>setChoice(s,check.checked?(s.adoptedId??s.candidates[0]?.id):null));
      const text=el('div',{class:'art-confirm-row-text'},el('strong',{},slotName(s)),p(active?active.status==='queued'?'等待生成':'正在生成并压缩':selected?s.adoptedId===selected?'已采用':'候选待确认':selected===null?'暂不配图':'尚未配图','form-note'));
      if(s.reuseCount>1)text.append(p(`本小节 ${s.reuseCount} 处共用`,'form-note'));
      const thumbnail=asset?images.picture(asset,load,{name:slotName(s),background:s.kind==='background'}):p(active?'生成中':'暂无图片','art-confirm-empty');
      const row=el('div',{class:'art-confirm-row'},el('div',{class:'art-confirm-row-main'},check,thumbnail,text));
      if(s.kind==='avatar'&&roleControl){const role=roleControl(s);row.classList.add('has-role-sound');row.append(role);roleRows.set(s,role);}
      const others=s.uses?.some(use=>{try{return JSON.parse(use.key)[0]===selectedActivity;}catch{return false;}});
      if(activities.length>1&&s.activityId!==selectedActivity&&!others)row.hidden=true;
      if(!data.editable)return row;
      const details=el('details',{class:'art-confirm-replace'},el('summary',{},asset||s.candidates.length?'更换':'生成或上传'));
      const key=s.fingerprint??s.key;details.open=openReplacements.has(key);
      details.addEventListener('toggle',()=>{if(!details.isConnected)return;if(details.open)openReplacements.add(key);else openReplacements.delete(key);});
      const options=el('div',{class:'art-confirm-options'});
      for(const candidate of [s.adopted,...s.candidates].filter((a,i,all)=>a&&all.findIndex(b=>b?.id===a.id)===i))options.append(el('div',{class:'art-confirm-candidate'},images.picture(candidate,load,{name:slotName(s),background:s.kind==='background'}),button(candidate.id===selected?'已选择':'选择此图',()=>setChoice(s,candidate.id),'secondary')));
      const generate=button(active?'正在生成…':asset||s.candidates.length?'重新生成':'生成图片',()=>regenerate(s),'secondary');generate.disabled=busy||!!active;
      options.append(generate,button('此处暂不配图',()=>setChoice(s,null),'quiet-button'));
      if(active)options.append(button('停止生成',()=>mutate({action:'cancel',slotKey:s.key}),'secondary'));
      const upload=form('上传替换',[field('选择图片（PNG、JPEG、WebP，最大 20 MB）','image',{type:'file',accept:'image/png,image/jpeg,image/webp'})],async(_values,node)=>{
        const file=node.querySelector('[name=image]').files?.[0];if(!file||file.size>20*1024*1024)throw Error('请选择不超过 20 MB 的图片。');
        const base64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(Error('图片读取失败'));reader.readAsDataURL(file);});
        const updated=await mutate({action:'upload',slotKey:s.key,base64});
        if(updated){const fresh=updated.slots.find(x=>x.key===s.key);if(fresh?.candidates[0])setChoice(fresh,fresh.candidates[0].id);}
      });
      details.append(options,upload);row.append(details);
      if(s.jobs[0]?.message&&!active)row.append(p(s.jobs[0].message,'form-note art-confirm-job-message'));
      return row;
    }
    async function confirm(skipAll=false){
      const decisions=groups().map(s=>({slotKey:s.key,...choice(s),assetId:skipAll?null:choice(s)?.assetId}));
      if(decisions.some(d=>d.assetId===undefined)){status.textContent='请为缺少的图片选择候选，或明确选择暂不配图。';return;}
      const updated=await mutate({action:'confirm',decisions});if(updated?.preparation.ready)await onContinue(updated);
    }
    function paintActions(){
      actions.replaceChildren();if(!data)return;
      const selected=groups().filter(s=>choice(s)?.assetId).length,pending=groups().filter(s=>choice(s)?.assetId===undefined).length;
      if(data.editable){
        const unchanged=data.preparation?.ready&&groups().every(s=>choice(s)?.assetId===(s.adoptedId??(s.skipped?null:undefined)));
        const primary=button(busy?'正在保存…':unchanged?'进入正式预演':`确认 ${selected} 张并进入预演`,()=>unchanged?onContinue(data):confirm(),'primary');primary.disabled=busy||pending>0;
        const skip=button('本课暂不配图',()=>confirm(true),'secondary');skip.disabled=busy;
        actions.append(p(pending?`还有 ${pending} 处未准备好，可点击生成、上传或选择暂不配图。`:'确认人物与场景无误后，再进行正式预演。','form-note'),primary,skip,p('暂不配图将保存为无图版本；之后仍可手动添加。','form-note'));
      }else actions.append(p('当前修订仅供查看。需要调整配图时，请回到可编辑工作稿。','form-note'));
      actions.append(button('先试对话',onTrial,'quiet-button'),p('先试对话不计入正式预演。','form-note'));
    }
    function paint(){
      const c=data.curriculum;settings.replaceChildren(el('div',{class:'art-confirm-setting-title'},el('strong',{},'整课图片设置'),p('手动生成','art-confirm-enabled')),p(data.style.name,'form-note'));
      if(c?.canConfigure&&c.planId&&!c.frozen)settings.append(settingsPanels.launcher({endpoint:`${endpoint.split('/authoring/')[0]}/authoring-batches/plans/${c.planId}`,label:'更改整课设置',className:'quiet-button art-settings-link',focusTarget:()=>settings.querySelector('button'),onSave:async saved=>{status.textContent=artSettingsSavedMessage(saved.enabled);const stamp=++sequence,updated=await api(endpoint,{signal:controller.signal});if(connected()&&stamp===sequence)receive(updated);}}));
      else if(c)settings.append(p(c.frozen?'本修订保留审核时的图片设置。':'由课程创建者或机构管理员统一调整。','form-note'));
      else settings.append(p('本课可手动生成或上传配图。','form-note'));
      const slots=groups(),available=slots.filter(s=>s.adoptedId||s.candidates.length).length,active=slots.filter(s=>s.jobs.some(j=>['queued','running'].includes(j.status))).length;
      progress.textContent=`配图已准备 ${available} / ${slots.length}${active?` · ${active} 张排队或生成中`:''}${data.preparation?.ready&&!selectionChanged()?' · 已确认':' · 等待你确认'}`;
      roleRows.clear();list.replaceChildren(...slots.map(row));paintActions();
    }
    function schedule(){
      clearTimeout(timer);if(!connected())return;
      const active=data.slots.some(s=>s.jobs.some(j=>['queued','running'].includes(j.status)));
      if(!active&&!failures)return;
      timer=setTimeout(async()=>{
        if(!connected())return;if(busy||refreshing)return schedule();
        const stamp=sequence;refreshing=true;
        try{const updated=await api(endpoint,{signal:controller.signal});if(connected()&&stamp===sequence){if(failures)status.textContent='图片进度已恢复更新。';failures=0;receive(updated);}}
        catch(error){if(connected()&&stamp===sequence){status.textContent='暂时无法读取图片进度，已保留当前选择，稍后会重试。';if([401,403,404].includes(error.status)){dispose();return;}failures++;}}
        finally{refreshing=false;if(connected())schedule();}
      },failures?Math.min(30000,3000*2**Math.min(failures,4)):active?3000:10000);
    }
    function dispose(){closed=true;clearTimeout(timer);controller.abort();settingsPanels.clear();}
    try{const updated=await api(endpoint,{signal:controller.signal});if(connected()){status.textContent='点击“生成或上传”准备图片；生成的是候选，确认采用后才会用于学生练习。';receive(updated);}}
    catch(error){if(connected()){status.textContent=error.message;actions.replaceChildren(button('重新读取配图',async()=>{try{const updated=await api(endpoint,{signal:controller.signal});if(connected()){status.textContent='配图已读取，请确认当前选择。';receive(updated);}}catch(e){if(connected())status.textContent=e.message;}},'secondary'));}}
    return{dispose,refreshRoles(){
      if(!connected())return;
      for(const [slot,node]of roleRows){const next=roleControl(slot);node.replaceWith(next);roleRows.set(slot,next);}
    },selectActivity(id){selectedActivity=id;if(data)paint();},get data(){return data;}};
  }
  return{mount};
}
