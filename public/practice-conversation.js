import {messageLabel} from './dialogue-label.js';

// The server transcript is authoritative. Hints supplement dialogue, never replace it.
export function createPracticeConversation({el,p,button},images){
  let lastResponse;
  return function conversation(view,load,{onMarkIssue,visibleTurns,playingTurn}={}){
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
    const thread=el('div',{class:'partner-message practice-thread','aria-label':'最近对话','aria-live':'polite'},...turns.map(m=>{
      const label=m.dialogue?messageLabel(m):m.role==='user'?'你':'小伙伴';
      const speaking=Number.isInteger(playingTurn)&&m.id===`${view.revision}-assistant-${playingTurn}`;
      return el('article',{class:`scene-spoken-turn practice-turn ${m.role==='user'?'is-learner':'is-partner'}${speaking?' is-speaking':''}`},
        el('div',{class:'practice-turn-heading'},...(view.art&&m.dialogue?.speakerRoleId?[images.picture(view.art.avatars?.[m.dialogue.speakerRoleId],load,{name:m.dialogue.speakerRoleZh??''})]:[]),p(label,'eyebrow'),
          ...(onMarkIssue?[button('标记问题',()=>onMarkIssue({message:m,goal:view.instruction,step:view.currentStep??view.progress?.current}),'quiet-button practice-mark-issue')]:[])),
        p(m.text,'partner-text'),speaking?p('正在说话','practice-speaking-label'):null);
    }));
    if(!turns.length)thread.append(p('请先听伙伴说话，再按当前目标回应。','form-note'));
    const content=el('div',{class:'partner-copy'},p('最近对话','partner-label'),thread);
    if(hint&&response.text)content.append(el('aside',{class:'practice-hint','aria-label':'本轮提示'},p('本轮提示','eyebrow'),p(response.text,'practice-hint-text')));
    return el('div',{class:'partner-scene practice-conversation'},content);
  };
}
