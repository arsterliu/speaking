import {workspaceLocation as location} from './workspace-routes.js';
import {createArtImages} from './course-art-images.js';
export function createCourseArtViews(ui){
  const {el,p,button,field,form,api}=ui,images=createArtImages(ui);
  const mounts=new WeakMap();
  async function mount(host,endpoint,{readonly=false,onChange}={}){
    mounts.get(host)?.();
    let data,timer,loading=false,settingsLabel,styleLabel,stylePicker,failures=0,sequence=0;
    const controller=new AbortController(),dispose=()=>{clearTimeout(timer);controller.abort();};mounts.set(host,dispose);
    const connected=()=>!controller.signal.aborted&&host.isConnected;
    host.replaceChildren(p('正在读取课程插画…'));
    const load=id=>api(`${endpoint}/assets/${id}`,{binary:true});
    const slots=el('div',{class:'course-art-grid'}),inheritance=el('div',{}),message=p('','form-note');message.setAttribute('role','status');
    async function mutate(body){
      const stamp=++sequence,updated=await api(endpoint,{method:'POST',signal:controller.signal,body:{revision:data.revision,...(data.style?.id?{expectedStyleId:data.style.id}:{}),...body}});
      if(!connected()||stamp!==sequence)return;
      data=updated;failures=0;onChange?.(data.manifest);paintSlots();paintStyle();schedule();
      if(settingsLabel)settingsLabel.textContent=`图片大小设置 · 头像 ${data.limits.avatarKB} KB / 背景 ${data.limits.backgroundKB} KB`;
      message.textContent=body.action==='style'?'画风已保存。可生成需更新的配图，确认采用后替换当前图片。':['adopt','skip','settings'].includes(body.action)?'已保存。图片变更需要重新提交审核；已有对话与语音验证记录保留。':'已保存。生成和上传的图片需要确认采用。';
    }
    function paintStyle(){
      if(styleLabel)styleLabel.textContent=`统一画风：${data.style?.name??'温暖儿童绘本'}。自动结合本课情境、人物、材料事实和示例对话准备配图。`;
      if(stylePicker)stylePicker.value=data.style.id;
      const c=data.curriculum;inheritance.replaceChildren();
      if(c){
        inheritance.append(p(c.frozen?`本修订保留审核时的画风和图片大小：头像 ${data.limits.avatarKB} KB / 背景 ${data.limits.backgroundKB} KB。后续工作稿继承《${c.title}》的整课设置。`:`继承《${c.title}》的统一画风和大小：头像 ${data.limits.avatarKB} KB / 背景 ${data.limits.backgroundKB} KB。${c.enabled?'已启用自动配图。':'尚未启用自动配图。'}`,'step-note'));
        if(c.canConfigure&&c.planId)inheritance.append(el('a',{class:'button-link secondary',href:`${location.pathname}?view=authoring&batchPlan=${c.planId}&settings=images`},'前往整课图片设置'));
        else inheritance.append(p('整课图片设置由课程创建者或机构管理员统一调整。','form-note'));
      }
    }
    function schedule(){
      clearTimeout(timer);if(!connected())return dispose();
      const active=data.slots.some(s=>s.jobs.some(j=>['queued','running'].includes(j.status)));
      const waiting=data.editable&&data.curriculum?.enabled&&!data.curriculum.frozen&&data.slots.some(s=>!s.skipped&&(!s.adoptedId||s.needsStyleUpdate)&&!s.candidates.length);
      if(!active&&!waiting)return;
      timer=setTimeout(async()=>{
        if(!connected())return dispose();if(host.hidden)return schedule();
        if(loading)return schedule();loading=true;
        const stamp=sequence;
        try{const updated=await api(endpoint,{signal:controller.signal});if(!connected()||stamp!==sequence)return;data=updated;if(failures)message.textContent='图片进度已恢复更新。';failures=0;paintSlots();paintStyle();}
        catch(e){if(connected()){if([401,403,404].includes(e.status)){message.textContent=e.message;dispose();return;}failures++;message.textContent='暂时无法读取图片进度，稍后会自动重试。';}}
        finally{loading=false;schedule();}
      },failures?Math.min(30000,3000*2**Math.min(failures,4)):active?3000:10000);
    }
    function paintSlots(){
      slots.replaceChildren(...data.slots.map(s=>{
        const active=s.jobs.find(j=>['queued','running'].includes(j.status)),adopted=s.adopted??s.candidates.find(c=>c.id===s.adoptedId);
        const card=el('section',{class:'course-art-slot'},el('h3',{},s.title),p(s.adoptedId?'已采用':s.skipped?'暂不配图':'尚未配图','eyebrow'));
        if(s.needsStyleUpdate)card.append(p(`当前图片为原画风，可按“${data.style.name}”生成新候选后替换。`,'step-note'));
        if(s.reuseCount>1)card.append(p(`与本课另外 ${s.reuseCount-1} 处共用，采用或移除会同步生效。`,'form-note'));
        if(adopted)card.append(images.picture(adopted,load,{name:s.title,background:s.kind==='background'}));
        if(active)card.append(p(active.status==='queued'?'等待生成':'正在生成并压缩…','step-note'));
        else if(s.jobs[0]?.message)card.append(p(s.jobs[0].message,'step-note'));
        if(data.editable&&!readonly){
          const generate=button(s.candidates.length?'重新生成候选':s.needsStyleUpdate?'按新画风生成':'生成图片',()=>mutate({action:'generate',slotKey:s.key,requestId:crypto.randomUUID()}));generate.disabled=!!active;
          const upload=form('上传图片',[field('选择图片（PNG、JPEG、WebP，最大 20 MB）','image',{type:'file',accept:'image/png,image/jpeg,image/webp'})],async(_values,node)=>{
            const file=node.querySelector('[name=image]').files?.[0];if(!file||file.size>20*1024*1024)throw Error('请选择不超过 20 MB 的图片。');
            const base64=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=()=>reject(Error('图片读取失败'));r.readAsDataURL(file);});
            await mutate({action:'upload',slotKey:s.key,base64});
          });
          card.append(el('div',{class:'actions'},generate,...(active?[button('停止生成',()=>mutate({action:'cancel',slotKey:s.key}),'secondary')]:[]),button(s.adoptedId?'移除配图':'暂不配图',()=>mutate({action:'skip',slotKey:s.key,expectedAssetId:s.adoptedId,groupState:s.groupState}),'secondary')),el('details',{},el('summary',{},'上传或替换图片'),upload));
        }
        for(const candidate of s.candidates.filter(c=>c.id!==s.adoptedId)){
          card.append(el('div',{class:'art-candidate'},images.picture(candidate,load,{name:s.title,background:s.kind==='background'}),p(`${(candidate.bytes/1024).toFixed(1)} KB · ${candidate.width} × ${candidate.height}`,'form-note'),data.editable&&!readonly?button('采用这张',()=>mutate({action:'adopt',slotKey:s.key,assetId:candidate.id,expectedAssetId:s.adoptedId,groupState:s.groupState}),'secondary'):null));
        }
        return card;
      }));
    }
    try{
      data=await api(endpoint,{signal:controller.signal});if(!connected())return;
      styleLabel=p('');paintStyle();
      host.replaceChildren(el('h2',{},'课程插画'),styleLabel,p('相同人物定义和相同场景信息的配图在本课共用；角色选择、预演和学生对话使用已采用的图片。'),p('生成图片会使用本机 Codex 额度；候选图片经压缩后，确认采用才会生效。生成失败可上传替代或暂不配图。','form-note'),message);
      host.append(inheritance);
      if(data.editable&&!readonly){
        if(!data.curriculum&&data.styles?.length){
          const styleForm=form('保存画风',[field('整课画风','styleId',{choices:data.styles.map(s=>[s.id,`${s.name} · ${s.description}`]),value:data.style.id})],values=>mutate({action:'style',styleId:values.styleId}));
          stylePicker=styleForm.querySelector('[name=styleId]');
          stylePicker.value=data.style.id;
          host.append(styleForm,p('选定的画风用于整课后续生图。切换后可按新画风生成候选，已有图片确认替换后才更新。','form-note'));
        }
        const settings=form('保存图片大小限制',[
          field('头像上限（KB）','avatarKB',{type:'number',min:5,max:100,value:data.limits.avatarKB}),
          field('背景上限（KB）','backgroundKB',{type:'number',min:50,max:2048,value:data.limits.backgroundKB}),
        ],values=>mutate({action:'settings',limits:{avatarKB:Number(values.avatarKB),backgroundKB:Number(values.backgroundKB)}}));
        settingsLabel=el('summary',{},`图片大小设置 · 头像 ${data.limits.avatarKB} KB / 背景 ${data.limits.backgroundKB} KB`);
        if(!data.curriculum)host.append(el('details',{class:'art-settings'},settingsLabel,p('每门课程独立设置，1 KB = 1024 字节。保存后的新图片必须满足上限；已发布版本保持原图。','form-note'),settings));
        host.append(button('生成缺少或需更新的配图',async()=>{
          const seen=new Set(),missing=data.slots.filter(s=>{
            const identity=s.fingerprint??s.key;
            if(s.adoptedId&&!s.needsStyleUpdate||s.skipped||s.candidates.length||s.jobs.some(j=>['queued','running'].includes(j.status))||seen.has(identity))return false;
            seen.add(identity);return true;
          });
          for(const s of missing)await mutate({action:'generate',slotKey:s.key,requestId:crypto.randomUUID()});
          if(!missing.length)message.textContent='当前没有缺少的配图；已有候选请先确认采用。';
        }));
      }
      host.append(slots);paintSlots();schedule();
    }catch(e){if(connected())host.replaceChildren(p(e.message,'error'));}
    return dispose;
  }
  return{mount};
}
