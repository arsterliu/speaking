import {messageLabel} from './dialogue-label.js';

// The server transcript is authoritative. Hints supplement dialogue, never replace it.
export function createPracticeConversation({el,p,button},images){
  let lastResponse;
  return function conversation(view,load,{onMarkIssue,visibleTurns,playingTurn,student=false,pendingTranscript}={}){
    const response=view.response??{},hint=response.speaker==='system'||response.dialogue?.speakerRoleId==='platform';
    if(!hint)lastResponse=response;
    let turns=(view.conversation??[]).filter(m=>m.text&&(m.role==='user'||m.role==='assistant'&&m.dialogue?.speakerRoleId!=='platform'&&m.dialogue?.speakerRoleZh!=='练习提示'));
    if(!turns.length&&lastResponse){const r=lastResponse;turns=r.dialogueTurns?.length?r.dialogueTurns.map(t=>({...t,role:'assistant'})):[{role:'assistant',text:r.text,dialogue:r.dialogue}];}
    const batch=response.dialogueTurns??[];
    if(Number.isInteger(visibleTurns)&&batch.length){
      // The saved transcript remains complete. Only the current batch is paced
      // on the practice surface; report/history continue to read the original.
      turns=turns.filter(m=>{const index=batch.findIndex((t,i)=>m.id===`${view.revision}-assistant-${i}`);return index<0||index<visibleTurns;});
      if(!view.conversation?.length)turns=turns.slice(0,visibleTurns);
    }
    // Highlight the current response without truncating the saved conversation
    // or revealing turns that have not been played yet.
    const lastPartner=turns.findLastIndex(m=>m.role==='assistant');
    const thread=el('div',{class:'partner-message practice-thread','aria-label':'最近对话','aria-live':'polite'},...turns.map((m,index)=>{
      const label=m.dialogue?messageLabel(m,{student}):m.role==='user'?'你':'小伙伴';
      const speaking=Number.isInteger(playingTurn)&&m.id===`${view.revision}-assistant-${playingTurn}`;
      const current=speaking||!Number.isInteger(playingTurn)&&index===lastPartner&&index===turns.length-1;
      return el('article',{class:`scene-spoken-turn practice-turn ${m.role==='user'?'is-learner':'is-partner'}${speaking?' is-speaking':''}${current?' is-current-response':''}`},
        current&&!view.art?el('img',{class:'practice-companion',src:'/assets/learning/default-partner.png',alt:'',width:'80',height:'80',decoding:'async','aria-hidden':'true'}):null,
        el('div',{class:'practice-turn-heading'},...(view.art&&m.dialogue?.speakerRoleId?[images.picture(view.art.avatars?.[m.dialogue.speakerRoleId],load,{name:m.dialogue.speakerRoleZh??''})]:[]),p(label,'eyebrow'),
          ...(onMarkIssue?[button('标记问题',()=>onMarkIssue({message:m,goal:view.instruction,step:view.currentStep??view.progress?.current}),'quiet-button practice-mark-issue')]:[])),
        p(m.text,'partner-text'),speaking?p('正在说话','practice-speaking-label'):null);
    }));
    if(pendingTranscript?.text)thread.append(el('article',{class:'scene-spoken-turn practice-turn is-learner practice-pending-transcript'},
      p('你刚才说的 · 自动识别，可能有误','eyebrow'),p(pendingTranscript.text,'partner-text'),p('已识别，正在准备回应。','form-note')));
    const yourTurn=hint&&response.text?.trim()==='Your turn.';
    if(!turns.length)thread.append(el('section',{class:'practice-opening'},
      el('div',{class:'practice-opening-heading'},p('进入情境','eyebrow'),yourTurn?p('由你先开口','practice-opening-badge'):null),
      el('h2',{},view.activityTitle??view.courseTitle??'准备好，开始这次交流'),
      view.taskView?.contextZh?p(view.taskView.contextZh,'practice-opening-context'):null,
      el('div',{class:'practice-opening-action'},p('你的任务','practice-opening-label'),
        p(view.instruction||'试着完成当前目标。','practice-opening-task')),
      p('准备好后，点击“开始说话”。需要帮助可点“问问老师”。','practice-opening-help')));
    const content=el('div',{class:'partner-copy'},p('最近对话','partner-label'),thread);
    if(hint&&response.text&&!(yourTurn&&!turns.length))content.append(el('aside',{class:'practice-hint','aria-label':'本轮提示'},p('本轮提示','eyebrow'),p(yourTurn?'轮到你啦，试着完成当前目标。':response.text,'practice-hint-text')));
    return el('div',{class:'partner-scene practice-conversation'},content);
  };
}
