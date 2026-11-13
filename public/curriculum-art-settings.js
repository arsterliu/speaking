import {createDesignHelpers} from './workspace-design.js';
const presets=[['warm-storybook-v1','温暖儿童绘本'],['clean-cartoon-v1','清爽卡通'],['soft-watercolor-v1','柔和水彩']];
export const artSettingsSavedMessage=enabled=>enabled?'已开启自动配图，符合条件的课时将自动补齐缺少的图片候选，仍需确认采用。':'已关闭自动配图，已有图片保留。';
export function createCurriculumArtFields({el,p,field},value={}, {creating=false}={}){
  const enabled=field('课程配图','artEnabled',{choices:[['off','暂不自动配图'],['on','自动生成背景和角色头像候选']]}),mode=enabled.querySelector('select');mode.value=value.enabled?'on':'off';
  const style=field('统一画风','artStyleId',{choices:value.styles?.map(s=>[s.id,s.name])??presets}),picker=style.querySelector('select');picker.value=value.styleId??presets[0][0];
  const avatar=field('头像上限（KB）','artAvatarKB',{type:'number',min:5,max:100,value:value.limits?.avatarKB??20});
  const background=field('背景上限（KB）','artBackgroundKB',{type:'number',min:50,max:2048,value:value.limits?.backgroundKB??300});
  const options=el('div',{class:'curriculum-art-options'},style,el('details',{},el('summary',{},'图片大小 · 默认头像 20 KB / 背景 300 KB'),avatar,background));
  const effect=p('','form-note art-settings-effect');effect.setAttribute('aria-live','polite');
  const sync=()=>{options.hidden=mode.value!=='on';effect.textContent=creating?(mode.value==='on'?'课时通过内容检查后，将自动生成背景和角色头像候选，使用所选图片服务的额度；仍需人工确认采用。':'新课时暂不自动生成图片，可在课程设置中随时开启。'):(mode.value==='on'?'保存后，已通过内容检查的可编辑课时会自动补齐缺少的图片候选，使用所选图片服务的额度，仍需确认采用。已有候选、已采用或明确跳过的配图不会重复生成。':'保存后不再新增自动配图，并撤下尚未发送的自动任务。已有图片保留；已发出的请求可能继续完成。');};mode.addEventListener('change',sync);sync();
  const root=el('fieldset',{class:'curriculum-art-fields'},el('legend',{},'课程图片（选填）'),enabled,options,effect);
  return{root,read:data=>({enabled:(data.artEnabled??mode.value)==='on',styleId:data.artStyleId??picker.value,limits:{avatarKB:Number(data.artAvatarKB??avatar.querySelector('input').value),backgroundKB:Number(data.artBackgroundKB??background.querySelector('input').value)}})};
}

// Open the same whole-course settings without leaving the current lesson/list.
export function createCurriculumArtSettings(ui){
  const {el,p,button,form,api,notice=()=>{}}=ui,{actionPanel}=createDesignHelpers({el,p});
  const requests=new Set(),panels=new Set();let generation=0;
  function launcher({endpoint,label='整课配图设置',courseTitle='',onSave=()=>{},focusTarget,className='secondary'}){
    const launch=button(label,async()=>{
      if(requests.size)return;
      const mark=generation,controller=new AbortController();requests.add(controller);
      try{
        const d=await api(endpoint,{signal:controller.signal});
        if(mark!==generation)return;
        if(!d.artSettings)throw Error('当前课程的配图设置暂不可用，请核对材料状态。');
        const fields=createCurriculumArtFields(ui,d.artSettings),title=d.title??courseTitle;
        let requestBody,requestId;
        const content=d.writable?form('保存配图设置',[fields.root],async values=>{
          const input={version:d.artSettings.version,...fields.read(values)},key=JSON.stringify(input);
          if(key!==requestBody){requestBody=key;requestId=crypto.randomUUID();}
          const saved=await api(`${endpoint}/art-settings`,{method:'PUT',signal:controller.signal,body:{requestId,...input}});
          if(mark!==generation)return;
          dialog.close();notice(artSettingsSavedMessage(saved.enabled));
          try{await onSave(saved);}catch{notice('配图设置已保存，当前进度暂未刷新，请稍后重新读取。');}
          const target=focusTarget?.()??launch;if(target.isConnected)target.focus({preventScroll:true});
        }):el('div',{},p('当前仅可查看整课配图设置，请联系课程创建者或管理员调整。','form-note'),fields.root);
        if(!d.writable)for(const input of fields.root.querySelectorAll('input,select'))input.disabled=true;
        const panel=actionPanel({label:'整课配图设置',title:'整课配图设置',description:`${title} · 所有课时共用此设置；审核中和已发布版本保留原设置。保存后留在当前页面。`,content});
        const dialog=panel.querySelector('dialog'),internalLaunch=panel.querySelector('button');
        panels.add(panel);document.body.append(panel);internalLaunch.click();internalLaunch.hidden=true;
        dialog.addEventListener('close',()=>{panels.delete(panel);requests.delete(controller);panel.remove();const target=focusTarget?.()??launch;if(target.isConnected)target.focus({preventScroll:true});},{once:true});
      }catch(error){requests.delete(controller);if(mark===generation&&!controller.signal.aborted)throw error;}
    },className);
    return launch;
  }
  function clear(){generation++;for(const request of requests)request.abort();requests.clear();for(const panel of panels){panel.querySelector('dialog')?.close();panel.remove();}panels.clear();}
  return{launcher,clear};
}
