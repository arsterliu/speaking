import {navigateWorkspace} from './workspace-routes.js';

const labels={new:'新增',same:'相同',update:'更新',local:'保留本地修改',conflict:'两端有变化，默认保留本地',locked:'审核或修改中，跳过'};
export function packageSize(bytes){
  if(bytes<1024)return bytes+' B';
  return bytes<1048576?(bytes/1024).toFixed(1)+' KB':(bytes/1048576).toFixed(1)+' MB';
}
export function exportPanel({el,p,button,api},base,id,title){
  const include=el('input',{type:'checkbox'});
  const status=p('','form-note');
  status.setAttribute('role','status');
  const download=button('下载 ZIP',async()=>{
    status.textContent='正在整理课稿和图片…';
    try{
      const blob=await api(base+'/packages/export',{method:'POST',body:{id,include:include.checked},binary:true});
      const href=URL.createObjectURL(blob);
      const link=el('a',{download:(title||'课程包').replace(/[\\/:*?"<>|]/gu,'-')+'.zip'});
      link.href=href;
      link.click();
      setTimeout(()=>URL.revokeObjectURL(href),60000);
      status.textContent=`已生成课程包 · ${packageSize(blob.size)}`;
    }catch(e){status.textContent=e.message;}
  },'primary');
  return el('details',{class:'course-transfer'},el('summary',{},'导出课程包'),
    p('打包本课程已有的全部工作稿、配图和角色声音设置。不含制作记录、审核结果、学生数据或音频缓存。'),
    p('默认只带教材索引，目标空间需要有内容相同的教材页。'),
    el('label',{class:'check-field'},include,el('span',{},'我有权向目标环境交付教材，随包附上引用页的文字和预览图')),
    el('div',{class:'actions'},download,status));
}

export function importPanel({el,p,button,api},base,route){
  const picker=el('input',{type:'file',accept:'.zip,application/zip','aria-label':'选择课程包 ZIP'});
  const status=el('p',{class:'form-note',role:'status'}),results=el('div',{});
  const send=(path,file)=>api(base+'/packages/'+path,{method:'POST',rawBody:file});
  picker.addEventListener('change',()=>{results.replaceChildren();status.textContent='';});
  const inspect=button('检查课程包',async()=>{
    const file=picker.files[0];
    results.replaceChildren();
    if(!file||file.size>160*1048576){status.textContent='请选择不超过 160 MB 的课程包 ZIP。';return;}
    status.textContent='正在核对教材、课稿、图片和声音设置…';
    try{
      const report=await send('check',file);
      if(picker.files[0]!==file)return;
      const {rows,materials,token}=report,replace=new Map();
      const counts=Object.keys(labels).map(k=>[k,rows.filter(r=>r.status===k).length]).filter(([,n])=>n);
      status.textContent=`《${report.title}》共 ${rows.length} 课 · `+counts.map(([k,n])=>labels[k]+' '+n).join(' · ');
      const identical=rows.every(r=>r.status==='same');
      results.append(...materials.map(m=>p(`《${m.title}》${m.create?'将新建私有教材，仅包含引用页':'已匹配本地修订 '+m.revision}`)),
        p(identical?'全部课时内容相同，不会新增工作稿或重置复核、预演进度。':'导入只写入工作稿。已有发布版和已布置任务保持不变。新增或更新的课时需单独复核、预演和审核。'));
      if(report.voiceMissing)results.append(p('当前没有默认音色，请在语音预演前配置。','step-note'));
      const list=el('ol',{class:'transfer-lessons'});
      for(const r of rows){
        const item=el('li',{},el('strong',{},r.title),
          el('div',{class:'transfer-meta'},...[labels[r.status],'来源修订 '+r.revision,'已配图 '+r.adopted,'已跳过 '+r.skipped,'待配图 '+r.pending].map(label=>el('span',{},label))));
        if(r.changes?.length)item.append(p('变化项 · '+r.changes.join('、'),'form-note'));
        if(!['local','same','locked'].includes(r.status))for(const v of r.fallbacks)item.append(p(`${v.name} 的音色 ${v.from} 不可用，将使用 ${v.to||'待配置的默认音色'}`,'step-note'));
        if(r.status==='conflict'){
          const choice=el('input',{type:'checkbox'});
          replace.set(r.id,choice);
          item.append(el('label',{class:'check-field'},choice,el('span',{},'用包内课稿和配图创建新修订，替换当前工作稿')));
        }
        list.append(item);
      }
      const apply=button('确认导入',async()=>{
        if(file!==picker.files[0])return;
        const params=new URLSearchParams({token});
        for(const [id,c] of replace)if(c.checked)params.append('replace',id);
        status.textContent='正在导入，请稍候…';
        picker.disabled=inspect.disabled=true;
        try{
          const data=await send('import?'+params,file);
          navigateWorkspace(route('&curriculum='+data.curriculumId));
        }catch(e){status.textContent=e.message;results.replaceChildren();}
        finally{picker.disabled=inspect.disabled=false;}
      },'primary');
      results.append(list,apply);
    }catch(e){status.textContent=e.message;}
  });
  return el('details',{class:'course-transfer'},el('summary',{},'导入课程包'),
    p('选择另一套开口小伙伴环境导出的 ZIP。检查通过并确认后才会写入当前空间。'),
    el('div',{class:'actions'},picker,inspect),status,results);
}
