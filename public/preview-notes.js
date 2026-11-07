export function createPreviewNotes(ui,{state,onCommit,onClose,onSaved=()=>{},onDraft=()=>{}}){
  const {el,p,button,form}=ui;
  const list=el('div',{class:'preview-note-list'}),editor=el('div',{}),status=p('','form-note');status.setAttribute('role','status');
  const root=el('aside',{class:'simulation-content simulation-notes','aria-label':'预演问题记录',hidden:''},el('header',{class:'simulation-content-header'},el('h2',{},'预演问题记录'),button('收起问题记录',onClose,'quiet-button')),el('div',{class:'simulation-content-body'},p('本标签页暂存问题，保存后记入待提交的修改意见，你可以继续预演。生成修改候选仍需返回课程明确提交。','form-note'),list,editor,status));
  function paint(){
    list.replaceChildren(...state.records.map(record=>el('article',{class:'preview-note'},el('strong',{},record.context.stage??'当前活动'),record.context.quote?el('blockquote',{},record.context.quote):null,p(record.comment),button('编辑记录',()=>{if(state.draft&&state.editing!==record.id){status.textContent='请先保存当前问题，再编辑其他记录。';return;}state.editing=record.id;state.context=record.context;state.draft=record.comment;paint();},'quiet-button'))));
    const c=state.context??{},inputId=`preview-note-${crypto.randomUUID()}`,textarea=el('textarea',{id:inputId,name:'previewNote',rows:5,maxlength:600,required:''},state.draft??''),input=el('div',{class:'form-field'},el('label',{for:inputId},'问题或修改建议'),textarea);
    textarea.addEventListener('input',()=>{state.draft=textarea.value;onDraft();});
    editor.replaceChildren(c.quote?el('blockquote',{class:'preview-note-quote'},p([c.speaker,c.stage].filter(Boolean).join(' · '),'eyebrow'),p(c.quote)):p('记录当前活动需要调整的内容。','form-note'),form('保存问题并继续预演',[input],async values=>{
      const comment=String(values.previewNote??'').trim();if(!comment||comment.length>600)throw Error('请填写 1 至 600 字的问题说明。');
      const previous=state.records.find(r=>r.id===state.editing),context=state.context??{};
      const body=[`预演问题 · ${context.activity??'当前活动'}${context.stage?' · '+context.stage:''}`,context.speaker?`人物：${context.speaker}`:null,context.quote?`台词：${context.quote}`:null,`建议：${comment}`].filter(Boolean).join('\n');
      await onCommit(previous?.body,body);
      const record={id:previous?.id??crypto.randomUUID(),context,comment,body};
      if(previous)state.records[state.records.indexOf(previous)]=record;else state.records.push(record);
      state.draft='';state.context=null;state.editing=null;paint();status.textContent='已记入待提交的修改意见，可以继续预演。';onSaved();
    }));
  }
  function open(context){
    if(context&&state.draft){status.textContent='请先保存正在填写的问题，再标记其他台词。';}
    else if(context){state.context=context;state.editing=null;}
    paint();root.hidden=false;onDraft();editor.querySelector('textarea,input')?.focus({preventScroll:true});
  }
  return{root,open};
}
