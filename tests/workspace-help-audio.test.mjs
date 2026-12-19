import test from 'node:test';
import assert from 'node:assert/strict';
import {createLearningViews} from '../public/workspace-learning.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {teachingProgress} from '../public/course-structure.js';
import {practiceSessionView} from '../server/practice-session-view.mjs';

function fixture(t,{simulation=true,media,play,respond,access,realtime,waitFeedback}={}){
  let views,defaultRecorders;
  const previous=new Map(['document','window','location','Audio','setInterval','clearInterval'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  t.after(()=>{views?.clear();for(const [key,descriptor]of previous)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];});
  const ticks=[],calls=[],players=[];
  globalThis.document={hidden:false,body:new ViewNode('body'),addEventListener(){},removeEventListener(){}};
  globalThis.window={addEventListener(){}};globalThis.location={pathname:simulation?'/admin':'/learn',search:''};
  globalThis.setInterval=fn=>{ticks.push(fn);return ticks.length;};globalThis.clearInterval=()=>{};
  globalThis.Audio=class{constructor(src){this.src=src;this.plays=0;this.pauses=0;this.paused=true;this.currentTime=0;players.push(this);}async play(){this.plays++;await play?.(this);this.paused=false;}pause(){this.pauses++;this.paused=true;}};
  const el=(...args)=>new ViewNode(...args),main=el('main');
  const ui={el,p:(text,className)=>el('p',{class:className},text),button:(label,work,style)=>el('button',{work,class:style},label),
    field:(label,name,attrs)=>el('label',{},label,el('input',{name,...attrs})),form:(label,fields,work)=>el('form',{work},...fields,el('button',{type:'submit'},label)),
    current:()=>({}),api:async()=>({}),notice:()=>assert.fail('播放错误应在练习内显示')};
  let state={status:'active',revision:1,title:'语音提示验证',progress:{current:1,total:1},response:{text:'Hi!'},feedback:[]};
  const request=async(path,options={})=>{calls.push({path,options});
    if(options.waitForFeedback&&waitFeedback)return waitFeedback(options,structuredClone(state));
    if(path.endsWith('/realtime'))return realtime(options.body);
    if(options.binary)return media?media(path,options):new Blob(['audio'],{type:'audio/wav'});
    if(path.endsWith('/help')){state={...state,tutoring:true,focusHintShown:options.body.kind==='focus',practiceResponse:state.practiceResponse??state.response,revision:state.revision+1,response:{text:options.body.kind,audioUrl:`sessions/test/media/${options.body.kind}`},conversation:[...(state.conversation??[]),{role:'assistant',kind:'help',text:options.body.kind}]};return state;}
    if(options.method==='POST'){
      state=respond?await respond(path,options,state):{...state,revision:state.revision+1,response:{text:'What would you like?',audioUrl:`sessions/test/media/reply-${state.revision+1}`},...(options.body.audio?{latestRecording:{attemptId:`attempt-${state.revision+1}`}}:{})};
      return structuredClone(state);
    }
    if(path.endsWith('/access'))return access?.()??{};return structuredClone(state);
  };
  views=createLearningViews(ui);
  return{main,calls,players,ticks,views,start:()=>{if(!globalThis.MediaRecorder)defaultRecorders=installRecording(t);return views.practice(main,request,'test',false,false,{simulation});},
    button:key=>{if(key.startsWith('help-')&&!walkView(main).some(n=>n.dataset.focus===key))walkView(main).find(n=>n.dataset.focus==='tutor-mode').work();return walkView(main).find(n=>n.tagName==='BUTTON'&&n.dataset.focus===key);},
    recordReply:async()=>{const record=()=>walkView(main).find(n=>n.dataset.focus==='record');await record().work();await record().work();await defaultRecorders?.at(-1)?.stopped;await new Promise(resolve=>setImmediate(resolve));},
    setState:value=>{state=value;},getState:()=>state};
}

test('上次最后一次操作是求助时，继续练习保留求助历史，首次录音仍作为作答提交',async t=>{
  const f=fixture(t,{simulation:false});
  f.setState({...f.getState(),tutoring:true,practiceResponse:{text:'Hi!'},
    response:{text:'示范内容',audioUrl:'sessions/test/media/example'},
    conversation:[{role:'assistant',text:'Hi!'},{role:'assistant',kind:'help',text:'示范内容'}]});
  await f.start();
  assert.match(f.main.textContent,/点击开始说话/);
  assert.doesNotMatch(f.main.textContent,/示范内容/);
  assert.equal(f.players.length,0);
  await f.recordReply();
  assert.deepEqual(f.calls.filter(c=>c.options.method==='POST').map(c=>c.path),['sessions/test/submit']);
  f.button('tutor-mode').work();
  assert.match(f.main.textContent,/示范内容/);
});

test('短句的关键词或开头等同于完整答案时，仍可查看任务和完整示范',async t=>{
  const f=fixture(t,{simulation:false});
  f.setState({...f.getState(),redundantHints:['starter','keyword']});
  await f.start();
  f.button('tutor-mode').work();
  assert.deepEqual(walkView(f.main).filter(n=>n.dataset.focus?.startsWith('help-')).map(n=>n.dataset.focus),['help-instruction','help-example']);
  assert.equal(f.calls.some(c=>c.options.method==='POST'),false);
  await f.button('help-example').work();
  assert.equal(f.calls.find(c=>c.path.endsWith('/help')).options.body.kind,'example');
});

test('伙伴追问后只提示接着说，按需求助再回来保留原目标和追问，补答后恢复新目标',async t=>{
  const f=fixture(t,{simulation:false,respond:(_,__,state)=>({...state,revision:state.revision+1,
    tutoring:false,canFocusHint:false,focusHintShown:false,canContinueAnswer:false,instruction:'回应伙伴的邀请',
    response:{text:'Shall we go inside?'}})});
  const prompt='And how did that make you feel?';
  const state={...f.getState(),canContinueAnswer:true,canFocusHint:true,instruction:'说出拼写困难和自己的感受',
    response:{text:prompt,speaker:'partner',recovery:{kind:'scene_follow_up'}},
    conversation:[{role:'user',kind:'submit',text:'I often spell words wrong.'},{role:'assistant',kind:'submit',text:prompt}]};
  const view=practiceSessionView(state,{id:'test'},null);
  assert.equal(view.canContinueAnswer,true);
  assert.equal(view.response.recovery,undefined);
  assert.equal(practiceSessionView({...state,status:'completed'},{id:'test'},null).canContinueAnswer,undefined);
  f.setState({...view,feedback:[]});await f.start();
  const goal=()=>f.main.querySelector('.practice-current-goal').textContent;
  assert.match(goal(),/接着回答伙伴，不用从头说。/);
  assert.ok(goal().includes(state.instruction));
  assert.equal(f.main.querySelector('.is-current-response').querySelector('.partner-text').textContent,prompt);
  assert.equal(f.main.querySelector('.practice-tutor'),null);
  assert.equal(f.calls.some(c=>c.options.method==='POST'),false);
  await f.button('help-focus').work();
  assert.doesNotMatch(goal(),/接着回答伙伴/);
  assert.equal(f.button('focus-return').textContent,'回到练习，接着说');
  f.button('focus-return').work();
  assert.match(goal(),/接着回答伙伴/);
  assert.equal(f.main.querySelector('.is-current-response').querySelector('.partner-text').textContent,prompt);
  await f.recordReply();
  assert.deepEqual(f.calls.filter(c=>c.options.method==='POST').map(c=>c.path.split('/').at(-1)),['help','submit']);
  assert.doesNotMatch(goal(),/接着回答伙伴/);
  assert.match(goal(),/回应伙伴的邀请/);
});

test('学生可以先自己重试，仅点击补充提示才进入老师对话并记录求助',async t=>{
  const f=fixture(t,{simulation:false});
  f.setState({...f.getState(),canFocusHint:true,response:{text:'还差一点。',speaker:'system'}});
  await f.start();
  const asked=()=>f.calls.filter(c=>c.path.endsWith('/help'));
  assert.equal(f.button('help-focus').textContent,'看看还差什么');
  assert.equal(asked().length,0);
  f.main.querySelector('.practice-conversation').scrollTop=137;
  await f.button('help-focus').work();
  assert.deepEqual(asked().map(c=>c.options.body.kind),['focus']);
  assert.ok(f.main.querySelector('.practice-tutor'));
  assert.equal(f.button('focus-return').textContent,'回到练习，再说一次');
  f.button('focus-return').work();
  await Promise.resolve();
  assert.equal(f.main.querySelector('.practice-tutor'),null);
  assert.equal(f.main.querySelector('.practice-conversation').scrollTop,137);
  assert.ok(f.button('record'));
  assert.equal(f.button('help-focus').textContent,'再看刚才的提示');
  await f.button('help-focus').work();
  assert.ok(f.main.querySelector('.practice-tutor'));
  f.button('focus-return').work();
  assert.equal(asked().length,1);
});

for(const simulation of [true,false])test(`${simulation?'演练':'学生'}求助保留完整记录与任务，往返恢复各自滚动位置`,async t=>{
  const f=fixture(t,{simulation});
  f.setState({...f.getState(),instruction:'向 Aiwen 打招呼',conversation:[
    {role:'assistant',kind:'submit',text:'Welcome!'},
    ...Array.from({length:12},(_,i)=>({role:i%2?'assistant':'system',kind:'help',text:i%2?`老师回答 ${i}`:`查看帮助：问题 ${i}`}))]});
  await f.start();await Promise.resolve();
  assert.ok(f.main.querySelector('.practice-session-menu').contains(f.button('skip')),'跳过收进练习选项，不能持续挤占对话高度');
  const practice=f.main.querySelector('.practice-conversation');practice.scrollTop=137;
  f.button('tutor-mode').work();await Promise.resolve();
  assert.equal(f.main.querySelector('.practice-tutor-header').querySelector('.practice-current-goal').textContent.includes('向 Aiwen 打招呼'),true);
  assert.equal(f.main.querySelector('.tutor-thread').querySelectorAll('.practice-turn').length,12);
  assert.doesNotMatch(f.main.querySelector('.tutor-thread').textContent,/查看帮助：/);
  assert.equal(f.main.querySelector('.practice-tools').querySelector('[data-key=session]'),null);
  f.main.querySelector('.practice-conversation').scrollTop=51;
  f.button('tutor-mode').work();await Promise.resolve();
  assert.equal(f.main.querySelector('.practice-conversation').scrollTop,137);
  assert.match(f.main.querySelector('.practice-thread').textContent,/Welcome!/);
  assert.doesNotMatch(f.main.querySelector('.practice-thread').textContent,/老师回答/);
  f.button('tutor-mode').work();await Promise.resolve();
  assert.equal(f.main.querySelector('.practice-conversation').scrollTop,51);
});

for(const simulation of [true,false])test(`${simulation?'演练':'学生'}只有语音入口，求助和返回不发请求，快捷面板互斥`,async t=>{
  const f=fixture(t,{simulation});await f.start();
  assert.equal(f.main.querySelector('input[name=text]'),null);assert.equal(f.button('Apples'),undefined);
  assert.equal(f.main.querySelector('.practice-tutor'),null);
  const before=f.calls.length,panel=key=>f.main.querySelector(`.practice-option-panel[data-key=${key}]`);
  const thread=f.main.querySelector('.practice-conversation');
  f.button('audio').click();assert.equal(panel('audio').hidden,false);
  f.button('session').click();assert.equal(panel('audio').hidden,true);assert.equal(panel('session').hidden,false);
  assert.equal(f.main.querySelector('.practice-conversation'),thread,'展开选项保留主对话');
  f.button('tutor-mode').work();assert.ok(f.main.querySelector('.practice-tutor'));assert.equal(f.calls.length,before);
  f.button('audio').click();assert.equal(panel('audio').hidden,false);
  await f.button('help-keyword').work();assert.ok(f.main.querySelector('.practice-tutor'));assert.equal(panel('audio').hidden,true);
  const after=f.calls.length;f.button('tutor-mode').work();assert.equal(f.main.querySelector('.practice-tutor'),null);assert.equal(f.calls.length,after);
  assert.doesNotMatch(f.main.querySelector('.practice-conversation').textContent,/keyword/);
});

test('提前结束需确认，只停止当前练习，回顾先展示结果且不冒充目标完成',async t=>{
  const f=fixture(t,{simulation:false,respond:(_,__,state)=>({...state,status:'stopped',revision:2})});
  f.setState({...f.getState(),completionEvidence:[{id:'one',title:'欢迎客人',completed:false,evidence:[]}],outcome:{spoken:0,written:0}});await f.start();
  let ending=f.button('stop').work();
  walkView(document.body).find(n=>n.tagName==='BUTTON'&&n.textContent==='取消').click();await ending;
  assert.equal(f.calls.some(c=>c.path.endsWith('/stop')),false);
  ending=f.button('stop').work();
  walkView(document.body).find(n=>n.tagName==='BUTTON'&&n.textContent==='确认').click();await ending;
  assert.equal(f.calls.filter(c=>c.path.endsWith('/stop')).length,1);
  const panel=f.main.querySelector('.practice-panel'),stage=panel.querySelector('.practice-stage');
  assert.equal(panel.children.length,1);assert.ok(stage.children[0].classList.contains('practice-outcome'));
  assert.match(stage.children[0].textContent,/这次先练到这里/);assert.doesNotMatch(stage.children[0].textContent,/完成了，来看看/);
  assert.equal(f.getState().completionEvidence[0].completed,false);
  assert.equal(panel.querySelector('.practice-rail').closest('details').open,false);
});

for(const simulation of [true,false])test(`${simulation?'预演':'学生'}：活动分组只读，连续台词显示对应活动，展开与换语速不重建会话`,async t=>{
  const f=fixture(t,{simulation}),pkg=visitingScene(),own=pkg.turns.filter(turn=>turn.speakerRoleId==='guest');
  const other=pkg.turns.find(turn=>turn.stageId===pkg.stages[1].id&&turn.speakerRoleId!=='guest');
  const state={...f.getState(),learnerRoleId:'guest',step:own[2].id,completedGoals:[own[0].id],progress:{current:1,total:own.length},currentStep:3,
    stepLabels:own.map(t=>t.goal.labelZh),completionEvidence:own.map(t=>({id:t.id,title:t.goal.labelZh,completed:t.id===own[0].id})),
    response:{text:'连续交流',dialogueTurns:[{turnId:pkg.turns[0].id,text:pkg.turns[0].text},{turnId:other.id,text:other.text}]}};
  Object.assign(state,teachingProgress(pkg,state));f.setState(state);await f.start();
  assert.match(f.main.querySelector('.practice-current-activity').textContent,new RegExp(pkg.stages[0].titleZh));
  const nextGroup=f.main.querySelectorAll('.practice-activity-group')[1];nextGroup.querySelector('summary').click();
  await f.button('rate-1').work();assert.equal(f.main.querySelectorAll('.practice-activity-group')[1].open,true);
  await f.button('next-dialogue').work();assert.match(f.main.querySelector('.practice-current-activity').textContent,new RegExp(pkg.stages[1].titleZh));
  assert.equal(f.main.querySelectorAll('.completed-step').length,1);assert.equal(f.calls.filter(c=>c.options.method==='POST').length,0);
  assert.equal(f.main.querySelectorAll('.practice-activity-group').length,pkg.stages.length);
});

for(const simulation of [true,false])test(`${simulation?'预演':'学生'}：操作重画保留完整主对话，展开任务不提交；结束后切回回顾`,async t=>{
  const f=fixture(t,{simulation,respond:(_,__,state)=>({...state,status:'completed',revision:state.revision+1,outcome:{written:1,spoken:0},response:{text:'Goodbye!'}})});
  const conversation=Array.from({length:12},(_,i)=>({id:`turn-${i}`,role:i%2?'user':'assistant',text:`Line ${i+1}.`}));
  f.setState({...f.getState(),canRequestLanguageReview:false,conversation});await f.start();
  const scene=f.main.querySelector('.practice-conversation');assert.equal(scene.querySelectorAll('.practice-turn').length,12);
  assert.equal(f.main.querySelector('.conversation'),null,'练习中由主对话区回看，不重复放置历史面板');
  assert.ok(f.main.querySelector('.practice-tools').contains(f.button('record')));
  assert.equal(f.main.querySelector('input[name=text]'),null);
  await f.button('rate-1').work();assert.equal(f.main.querySelector('.practice-conversation'),scene);assert.equal(scene.querySelectorAll('.practice-turn').length,12);
  await f.button('toggle-tasks').work();assert.ok(f.main.querySelector('.practice-panel').classList.contains('tasks-expanded'));
  assert.equal(f.button('toggle-tasks').getAttribute('aria-expanded'),'true');assert.equal(f.calls.some(c=>c.options.method==='POST'),false);
  await f.recordReply();assert.equal(f.main.querySelector('.practice-tools'),null);assert.equal(f.main.querySelector('.practice-conversation'),null);
  assert.match(f.main.textContent,simulation?/预演|结果|本次/:/这次|练习/);
});

for(const simulation of [true,false])test(`${simulation?'预演':'学生'}：发音反馈弹窗只读打开，结果轮询不关闭，关闭恢复焦点，退出清理`,async t=>{
  const f=fixture(t,{simulation});
  const pending={attemptId:'speech-1',status:'pending',referenceText:'Hi, Aiwen.',message:'反馈处理中。',words:[]};
  const ready={...pending,attemptId:'speech-2',status:'succeeded',accuracy:80,fluency:85};
  f.setState({...f.getState(),instruction:'问候伙伴',feedback:[pending,ready]});await f.start();
  const modal=f.main.querySelector('.practice-feedback-modal'),launch=f.button('feedback');
  assert.ok(f.main.querySelector('.practice-goal-heading').contains(launch));
  assert.equal(f.main.querySelector('.practice-session-menu').contains(launch),false);
  assert.ok(modal);assert.equal(modal.open,false);assert.equal(f.main.querySelector('.practice-tools .practice-feedback'),null,'侧栏只留入口，评分不占主界面');
  launch.click();assert.equal(modal.open,true);assert.match(modal.textContent,/Hi, Aiwen\./);
  modal.querySelector('.feedback-card details').open=true;
  assert.equal(f.calls.some(c=>c.options.method==='POST'),false,'查看反馈不得重新提交或评测');
  f.setState({...f.getState(),revision:2,feedback:[{...pending,status:'succeeded',accuracy:88,fluency:90,message:'反馈已返回。'},ready]});await f.ticks[0]();
  assert.equal(f.main.querySelector('.practice-feedback-modal'),modal);assert.equal(modal.open,true);assert.match(modal.textContent,/88\.0/);
  assert.equal(walkView(modal).find(n=>n.dataset.attemptId==='speech-2').querySelector('details').open,true,'其他结果返回时保留已展开的词语反馈');
  walkView(modal).find(n=>n.getAttribute('aria-label')==='关闭发音反馈').click();assert.equal(modal.open,false);assert.equal(document.activeElement,f.button('feedback'));
  f.button('feedback').click();assert.equal(modal.open,true);f.views.clear();assert.equal(modal.open,false);assert.equal(modal.isConnected,false);
});

test('发音反馈完成即显示，等待期间授权检查照常进行，结果到达不重播伙伴语音',async t=>{
  const gate=Promise.withResolvers();
  const attempt={attemptId:crypto.randomUUID(),status:'pending',referenceText:'Hello.',words:[]};
  const f=fixture(t,{simulation:false,respond:(_,__,state)=>({...state,revision:2,
    response:{text:'Nice to meet you!',audioUrl:'sessions/test/media/reply'},
    latestRecording:{attemptId:attempt.attemptId,text:'Hello.'},feedback:[attempt]}),
    waitFeedback:async(options,state)=>{
      assert.equal(options.waitForFeedback,attempt.attemptId);
      await gate.promise;
      return {...state,feedback:[{...attempt,status:'succeeded',accuracy:89,fluency:84}]};
    }});
  await f.start();await f.recordReply();
  const modal=f.main.querySelector('.practice-feedback-modal');
  f.button('feedback').click();
  assert.equal(f.players.length,1);
  assert.equal(f.calls.filter(c=>c.options.waitForFeedback).length,1);
  const count=f.calls.length;await f.ticks[0]();
  assert.deepEqual(f.calls.slice(count).map(c=>c.path),['sessions/test/access']);
  gate.resolve();await new Promise(resolve=>setImmediate(resolve));
  assert.match(modal.textContent,/89\.0/);
  assert.equal(modal.open,true);
  assert.equal(f.players.length,1);
  assert.equal(f.calls.filter(c=>c.options.method==='POST').length,1);
});

test('连续作答时取消上次反馈读取，迟到的上一轮数据不能覆盖成绩',async t=>{
  const gates=[Promise.withResolvers(),Promise.withResolvers()],reads=[];
  const old={attemptId:crypto.randomUUID(),status:'pending',referenceText:'Hello.',words:[]};
  const current={...old,attemptId:crypto.randomUUID(),referenceText:'Fine.'};
  const f=fixture(t,{simulation:false,waitFeedback:async(options,state)=>{
    const gate=gates[reads.length];reads.push(options);
    return {...state,feedback:await gate.promise};
  },respond:(_,__,state)=>({...state,revision:state.revision+1,feedback:[old,current],
    latestRecording:{attemptId:current.attemptId,text:'Fine.'}})});
  f.setState({...f.getState(),feedback:[old]});await f.start();
  await f.recordReply();
  assert.equal(reads[0].signal.aborted,true);
  assert.equal(reads[1].waitForFeedback,current.attemptId);
  gates[1].resolve([old,{...current,status:'succeeded',accuracy:93,fluency:77}]);
  await new Promise(resolve=>setImmediate(resolve));
  gates[0].resolve([old]);await new Promise(resolve=>setImmediate(resolve));
  assert.match(f.main.querySelector('.practice-feedback-modal').textContent,/93\.0/);
  f.setState({...f.getState(),feedback:[{...old,status:'succeeded',accuracy:84,fluency:91},{...current,status:'succeeded',accuracy:93,fluency:77}]});
  await f.ticks[0]();
  assert.match(f.main.querySelector('.practice-feedback-modal').textContent,/84\.0/);
  assert.equal(f.calls.filter(c=>c.options.method==='POST').length,1);
});

test('等待反馈的请求断开时，定时刷新仍能读到成绩，不重发评测',async t=>{
  const item={attemptId:crypto.randomUUID(),status:'pending',referenceText:'Hello.',words:[]};
  const f=fixture(t,{simulation:false,waitFeedback:async()=>{throw new Error('offline');}});
  f.setState({...f.getState(),feedback:[item]});await f.start();
  await new Promise(resolve=>setImmediate(resolve));
  f.setState({...f.getState(),feedback:[{...item,status:'succeeded',accuracy:87,fluency:95}]});
  await f.ticks[0]();
  assert.match(f.main.querySelector('.practice-feedback-modal').textContent,/87\.0/);
  assert.equal(f.calls.filter(c=>c.options.waitForFeedback).length,1);
  assert.equal(f.calls.some(c=>c.options.method==='POST'),false);
});

for(const simulation of [true,false])test(`${simulation?'预演':'学生'}：多角色按播放定位逐句显示，暂停与手动推进不重发请求`,async t=>{
  const f=fixture(t,{simulation});
  const turns=[{text:'First line.',dialogue:{speakerRoleId:'host',speakerRoleZh:'主人'}},{text:'Second line.',dialogue:{speakerRoleId:'mum',speakerRoleZh:'妈妈'}}];
  f.setState({...f.getState(),conversation:turns.map((turn,i)=>({...turn,id:`1-assistant-${i}`,role:'assistant'})),response:{text:'First line.\nSecond line.',dialogueTurns:turns,audioUrl:'sessions/test/media/batch'},responseTiming:[{index:0,start:0,end:1},{index:1,start:1.8,end:3}]});
  await f.start();assert.match(f.main.textContent,/First line/);assert.doesNotMatch(f.main.querySelector('.practice-thread').textContent,/Second line/);assert.equal(f.button('record').disabled,true);
  f.views.pause();assert.equal(f.players[0].paused,true);assert.match(f.main.textContent,/已暂停/);await f.button('pause-dialogue').work();
  await f.button('pause-dialogue').work();assert.equal(f.players[0].paused,true);assert.match(f.main.textContent,/已暂停/);
  await f.button('pause-dialogue').work();assert.equal(f.players[0].plays,3);assert.equal(f.players.length,1);
  f.players[0].currentTime=1.9;f.players[0].ontimeupdate();assert.match(f.main.querySelector('.practice-thread').textContent,/Second line/);assert.match(f.main.querySelector('.is-speaking').textContent,/妈妈/);assert.equal(f.button('record').disabled,true);
  f.players[0].onended();assert.equal(f.button('record').disabled,false);assert.match(f.main.textContent,/轮到你啦/);
  assert.equal(f.calls.some(c=>c.options.method==='POST'),false);
});

test('自动播放被拒绝时仍可逐句查看，最后显式开始回应；旧媒体没有定位不假装逐句播放',async t=>{
  const f=fixture(t,{play:()=>{throw new DOMException('blocked','NotAllowedError');}}),turns=[{text:'First.'},{text:'Second.'}];
  f.setState({...f.getState(),response:{text:'First.\nSecond.',dialogueTurns:turns,audioUrl:'sessions/test/media/batch'},responseTiming:[{index:0,start:0,end:1},{index:1,start:1.8,end:2.8}]});
  await f.start();assert.match(f.main.textContent,/浏览器/);assert.doesNotMatch(f.main.querySelector('.practice-thread').textContent,/Second/);
  await f.button('next-dialogue').work();assert.match(f.main.querySelector('.practice-thread').textContent,/Second/);assert.equal(f.button('record').disabled,true);
  await f.button('next-dialogue').work();assert.equal(f.button('record').disabled,false);assert.equal(f.calls.some(c=>c.options.method==='POST'),false);
});

for(const simulation of [true,false])test(`${simulation?'预演':'学生'}：逐句停在本句末尾，重听和下一句不请求音频，最后由学习者确认回应`,async t=>{
  const f=fixture(t,{simulation});
  const turns=['First.','Second.','Third.'].map(text=>({text,dialogue:{speakerRoleId:'host',speakerRoleZh:'主人'}}));
  f.setState({...f.getState(),response:{text:'First. Second. Third.',dialogueTurns:turns,audioUrl:'sessions/test/media/three'},
    responseTiming:turns.map((_,index)=>({index,start:index*2,end:index*2+1}))});
  await f.start();const player=f.players[0];
  await f.button('line-mode').work();
  player.currentTime=1.1;player.ontimeupdate();
  assert.ok(player.paused);assert.match(f.main.textContent,/等你继续/);
  assert.doesNotMatch(f.main.querySelector('.practice-thread').textContent,/Second/);
  await f.button('replay-line').work();assert.equal(player.currentTime,0);assert.equal(player.paused,false);
  player.currentTime=1.05;player.ontimeupdate();
  await f.button('next-dialogue').work();assert.equal(player.currentTime,2);
  await f.button('rate-1').work();assert.equal(player.playbackRate,1);
  player.currentTime=3;player.ontimeupdate();assert.equal(player.paused,true);
  await f.button('continuous-mode').work();assert.equal(player.currentTime,4);assert.equal(player.paused,false);
  await f.button('line-mode').work();
  player.currentTime=5;player.onended();assert.equal(f.button('record').disabled,true);
  await f.button('replay-line').work();assert.equal(player.currentTime,4);
  player.onended();await f.button('next-dialogue').work();
  assert.equal(f.button('record').disabled,false);
  assert.equal(f.calls.filter(c=>c.options.binary).length,1);
  assert.equal(f.calls.some(c=>c.options.method==='POST'),false);
});

test('连续听时重听只播放当前一句，旧播放器回调不能改变新播放器的进度',async t=>{
  const f=fixture(t),turns=[{text:'First.'},{text:'Next.'}];
  f.setState({...f.getState(),response:{text:'First. Next.',dialogueTurns:turns,audioUrl:'sessions/test/media/batch'},
    responseTiming:[{index:0,start:0,end:1},{index:1,start:1.8,end:3}]});
  await f.start();const player=f.players[0];
  await f.button('replay-line').work();
  player.currentTime=1.2;player.ontimeupdate();assert.equal(player.paused,true);
  await f.button('continuous-mode').work();assert.equal(player.currentTime,1.8);
  await f.button('replay-dialogue').work();player.onended();
  assert.equal(f.button('record').disabled,true);assert.match(f.main.textContent,/1 \/ 2/);
  f.players[1].onended();assert.equal(f.button('record').disabled,false);
});

test('最后一批伙伴道别播放完再展示预演报告，不能被已完成状态提前截断',async t=>{
  const turns=[{text:'Goodbye!',dialogue:{speakerRoleId:'host',speakerRoleZh:'主人'}},{text:'See you!',dialogue:{speakerRoleId:'guest',speakerRoleZh:'客人'}}];
  const f=fixture(t,{respond:(_,__,state)=>({...state,status:'completed',revision:2,outcome:{spoken:0,written:1},conversation:turns.map((turn,i)=>({...turn,id:`2-assistant-${i}`,role:'assistant'})),response:{text:'Goodbye! See you!',dialogueTurns:turns,audioUrl:'sessions/test/media/closing'},responseTiming:[{index:0,start:0,end:1},{index:1,start:1.8,end:3}]})});
  await f.start();await f.recordReply();assert.equal(f.main.querySelector('.preview-report'),null);assert.doesNotMatch(f.main.querySelector('.practice-thread').textContent,/See you/);
  f.players[0].currentTime=1.9;f.players[0].ontimeupdate();assert.match(f.main.querySelector('.practice-thread').textContent,/See you/);
  f.players[0].onended();assert.ok(f.main.querySelector('.preview-report'));
});

test('新预演结束后自动生成一次表达建议，重画和切换报告不重复调用；历史预演只显式生成',async t=>{
  for(const historical of [false,true])await t.test(historical?'历史手动':'新预演自动',async t=>{
    const review={status:'ready',reviewedAttempts:1,items:[{id:'r',attemptId:'a',kind:'correction',original:'I likes apples.',better:'I like apples.',explanationZh:'主语 I 后使用动词原形。',inputMode:'text'}]};
    const f=fixture(t,{respond:(path,_,state)=>path.endsWith('/review')?{...state,languageReview:review}:{...state,status:'completed',revision:2,outcome:{spoken:0,written:1},response:{text:'Well done!'}}});
    if(historical)f.setState({...f.getState(),status:'completed',outcome:{spoken:0,written:1},response:{text:'Well done!'}});
    await f.start();assert.equal(f.calls.filter(c=>c.path.endsWith('/review')).length,0);
    if(historical){await f.button('report-expression').work();assert.match(f.main.textContent,/历史预演不会自动调用/);await walkView(f.main).find(n=>n.tagName==='BUTTON'&&n.textContent==='生成本次表达建议').work();}
    else{await f.recordReply();await new Promise(resolve=>setImmediate(resolve));await f.button('report-expression').work();}
    assert.match(f.main.textContent,/推荐表达.*I like apples/);assert.equal(f.calls.filter(c=>c.path.endsWith('/review')).length,1);
    await f.button('report-overview').work();await f.button('report-expression').work();await f.ticks[0]();assert.equal(f.calls.filter(c=>c.path.endsWith('/review')).length,1);
  });
});

test('进入预演和学生练习会自动朗读当前开场白一次，状态轮询不重复播放',async t=>{
  for(const simulation of [true,false])await t.test(simulation?'预演':'学生练习',async t=>{
    const f=fixture(t,{simulation});f.setState({...f.getState(),feedback:[{status:'pending',message:'准备中'}],response:{text:'Welcome!',audioUrl:'sessions/test/media/opening'}});
    await f.start();assert.equal(f.players.length,1);assert.equal(f.players[0].plays,1);
    assert.equal(f.calls.filter(c=>c.options.binary)[0].path,'sessions/test/media/opening');
    await f.ticks[0]();await f.ticks[0]();assert.equal(f.players.length,1);
    await f.button('replay-partner').work();assert.equal(f.players.length,2);
    assert.equal(f.calls.some(c=>c.options.method==='POST'),false,'自动朗读和重播不应重新提交练习');
  });
});

test('开场白被浏览器阻止时显示手动重播提示，轮询不自动重试',async t=>{
  let deny=true;
  const f=fixture(t,{play:()=>{if(deny)throw new DOMException('blocked','NotAllowedError');}});
  f.setState({...f.getState(),response:{text:'Welcome!',audioUrl:'sessions/test/media/opening'}});
  await f.start();assert.match(f.main.textContent,/Welcome!/);assert.match(f.main.textContent,/浏览器.*再听一次/);
  await f.ticks[0]();assert.equal(f.players.length,1);
  deny=false;await f.button('replay-partner').work();assert.equal(f.players.length,2);assert.doesNotMatch(f.main.textContent,/浏览器.*再听一次/);
});

test('离开预演后迟到的开场音频不再播放',async t=>{
  let finish;
  const f=fixture(t,{media:()=>new Promise(resolve=>{finish=resolve;})});
  f.setState({...f.getState(),response:{text:'Welcome!',audioUrl:'sessions/test/media/opening'}});
  const loading=f.start();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(typeof finish,'function');f.views.clear();
  finish(new Blob(['late']));await loading;assert.equal(f.players.length,0);
});

test('不限时的管理演练报告按音频自身有效期提供重听，过期音频不显示重听',async t=>{
  for(const expired of [false,true])await t.test(expired?'音频过期':'音频有效',async t=>{
    const f=fixture(t);f.setState({...f.getState(),status:'completed',expiresAt:null,outcome:{spoken:1,written:0},response:{text:'Well done!',audioUrl:'sessions/test/media/ending',audioExpiresAt:Date.now()+(expired?-60000:60000)}});
    await f.start();await f.button('report-dialogue').work();
    const replay=walkView(f.main).find(n=>n.tagName==='BUTTON'&&n.textContent==='重听当前伙伴语音');
    assert.equal(!!replay,!expired);
    if(replay){await replay.work();assert.equal(f.players.length,1);assert.equal(f.calls.filter(c=>c.options.method==='POST').length,0);}
  });
});

test('没有开场音频或查看已结束的练习时不自动播放',async t=>{
  for(const ended of [false,true])await t.test(ended?'已结束的练习':'没有音频',async t=>{
    const f=fixture(t);
    if(ended)f.setState({...f.getState(),status:'completed',outcome:{spoken:1,written:0},response:{text:'Well done!',audioUrl:'sessions/test/media/ending'}});
    await f.start();assert.equal(f.players.length,0);assert.equal(f.calls.filter(c=>c.options.binary).length,0);
    assert.doesNotMatch(f.main.textContent,/语音.*未能播放|暂时没有语音/);
  });
});

test('预演与学生练习的四级帮助点击后朗读一次，再听一次只重播而不重复提交帮助',async t=>{
  for(const simulation of [true,false])await t.test(simulation?'预演':'学生练习',async t=>{
    const f=fixture(t,{simulation});await f.start();
    for(const kind of ['instruction','keyword','starter','example']){
      await f.button(`help-${kind}`).work();
      assert.equal(f.players.length,['instruction','keyword','starter','example'].indexOf(kind)+1);
      assert.equal(f.players.at(-1).plays,1);
      assert.equal(f.calls.filter(c=>c.options.binary).at(-1).path,`sessions/test/media/${kind}`);
    }
    assert.equal(f.players[0].pauses,1);
    await f.button('replay-partner').work();assert.equal(f.players.length,5);
    assert.equal(f.calls.filter(c=>c.path.endsWith('/help')).length,4);
    await f.ticks[0]();assert.equal(f.players.length,5);
  });
});

test('浏览器拒绝提示播放时保留文字并提示手动重播，重播失败不伪装成提交失败',async t=>{
  let deny=true;
  const f=fixture(t,{play:()=>{if(deny)throw new DOMException('blocked','NotAllowedError');}});await f.start();
  await f.button('help-keyword').work();
  assert.match(f.main.textContent,/浏览器.*再听一次/);assert.match(f.main.textContent,/keyword/);
  assert.doesNotMatch(f.main.textContent,/本次操作没有自动重发/);
  deny=false;await f.button('replay-partner').work();assert.doesNotMatch(f.main.textContent,/浏览器.*再听一次/);
  assert.equal(f.calls.filter(c=>c.path.endsWith('/help')).length,1);
});

test('提示音频读取失败有说明，新的提示和退出能取消迟到音频',async t=>{
  let finishOld,fail=true;
  const f=fixture(t,{media:path=>{
    if(path.endsWith('/keyword'))return new Promise(resolve=>{finishOld=resolve;});
    if(fail)throw Error('network');return new Blob(['audio']);
  }});await f.start();await f.button('help-instruction').work();assert.match(f.main.textContent,/语音.*未能播放/);
  fail=false;const old=f.button('help-keyword').work();await new Promise(resolve=>setImmediate(resolve));
  await f.button('help-example').work();assert.equal(f.players.length,1);
  finishOld(new Blob(['old']));await old;assert.equal(f.players.length,1);
  const leaving=f.button('help-keyword').work();await new Promise(resolve=>setImmediate(resolve));
  f.views.clear();finishOld(new Blob(['late']));await leaving;assert.equal(f.players.length,1);assert.equal(f.players[0].pauses,1);
});

test('帮助未返回音频时显示文字与语音不可用说明，不发起空音频请求',async t=>{
  const f=fixture(t);const state=f.getState();let helps=0;
  await f.views.practice(f.main,async(path,options={})=>{
    if(path.endsWith('/help')){helps++;return{...state,revision:2,response:{text:'请先说一句问候',audioUrl:null}};}
    assert.equal(options.binary,undefined);return state;
  },'test',false,false,{simulation:true});
  await f.button('help-instruction').work();assert.match(f.main.textContent,/这条提示暂时没有语音/);assert.equal(f.players.length,0);assert.equal(helps,1);
});

test('开始录音会取消仍在加载的提示音频，不把提示混进录音',async t=>{
  let finish;
  const f=fixture(t,{media:()=>new Promise(resolve=>{finish=resolve;})});
  const descriptors=new Map(['navigator','MediaRecorder','isSecureContext'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  t.after(()=>{for(const [key,descriptor]of descriptors)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];});
  const track=new EventTarget();track.stop=()=>{};
  class Recorder{static isTypeSupported(){return true;}constructor(_,options){this.mimeType=options.mimeType;this.state='inactive';}start(){this.state='recording';}stop(){this.state='inactive';this.onstop?.();}}
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[track]})}}});
  Object.defineProperty(globalThis,'MediaRecorder',{configurable:true,value:Recorder});Object.defineProperty(globalThis,'isSecureContext',{configurable:true,value:true});
  await f.start();const pending=f.button('help-keyword').work();await new Promise(resolve=>setImmediate(resolve));
  await f.button('record').work();assert.match(f.main.textContent,/正在听你的问题/);
  assert.equal(f.calls.find(c=>c.options.binary).options.signal.aborted,true);
  finish(new Blob(['late']));await pending;assert.equal(f.players.length,0);
  await f.button('cancel-record').work();
});

function installRecording(t){
  const descriptors=new Map(['navigator','MediaRecorder','isSecureContext','FileReader'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  t.after(()=>{for(const [key,descriptor]of descriptors)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];});
  const recorders=[],track=new EventTarget();let requests=0;track.readyState='live';track.enabled=true;track.stop=()=>{track.readyState='ended';};
  recorders.track=track;Object.defineProperty(recorders,'requests',{get:()=>requests});
  class Recorder{
    static isTypeSupported(){return true;}
    constructor(_,options){this.mimeType=options.mimeType;this.state='inactive';recorders.push(this);}
    start(){this.state='recording';}
    stop(){this.state='inactive';this.ondataavailable?.({data:new Blob(['recorded'],{type:this.mimeType})});this.stopped=this.onstop?.();}
  }
  class Reader{readAsDataURL(){this.result='data:audio/webm;base64,YXVkaW8=';queueMicrotask(()=>this.onload?.());}}
  for(const [key,value]of Object.entries({navigator:{mediaDevices:{getUserMedia:async()=>{requests++;return{getTracks:()=>[track]};}}},MediaRecorder:Recorder,isSecureContext:true,FileReader:Reader}))Object.defineProperty(globalThis,key,{configurable:true,value});
  return recorders;
}

async function startRealtime(t,f){
  const ordinary=installRecording(t);
  globalThis.window=new EventTarget();
  let port;
  const audio={
    AudioContext:class{
      sampleRate=16000;state='running';audioWorklet={addModule:async()=>{}};
      async resume(){}async close(){}
      createMediaStreamSource(){return {connect(){},disconnect(){}};}
    },
    AudioWorkletNode:class{
      constructor(){this.port=port={postMessage(){queueMicrotask(()=>this.onmessage?.({data:'done'}));},close(){}};}
      connect(){}disconnect(){}
    }
  };
  for(const [key,value] of Object.entries(audio)){
    const previous=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>previous?Object.defineProperty(globalThis,key,previous):delete globalThis[key]);
  }
  f.setState({...f.getState(),realtimeAvailable:true});
  await f.start();
  const toggle=f.main.querySelector('.practice-realtime input');
  toggle.checked=true;
  const enabled=toggle.onchange({currentTarget:toggle});
  document.body.querySelectorAll('.confirm-dialog button').find(b=>b.textContent==='同意并开启').click();
  await enabled;
  await f.button('record').work();
  assert.equal(ordinary.length,0);
  port.onmessage({data:new ArrayBuffer(6400)});
  await new Promise(resolve=>setImmediate(resolve));
}

test('实时上传失败后告知已发出的部分可能已处理，不误报尚未录音或麦克风故障',async t=>{
  const f=fixture(t,{simulation:false,realtime:body=>{if(body.action==='append')throw Error('SECRET');}});
  await startRealtime(t,f);
  assert.match(f.main.querySelector('.speaking-cue').textContent,/实时识别中断/);
  assert.match(f.main.querySelector('.recording-error').textContent,/已上传.*可能.*不计入练习/);
  assert.doesNotMatch(f.main.textContent,/录音还没开始|检查设备连接|检查麦克风与声音|SECRET/);
  assert.deepEqual(f.calls.filter(c=>c.options.body).map(c=>c.options.body.action),['append','cancel']);
  const toggle=f.main.querySelector('.practice-realtime input');
  toggle.checked=false;await toggle.onchange({currentTarget:toggle});
  assert.equal(f.main.querySelector('.recording-error'),null);
});

for(const failed of [false,true])test('实时语音提交期间收到离线事件，'+(failed?'按提交失败提示更新进度':'成功返回时不残留录音错误'),async t=>{
  const submitted=Promise.withResolvers();
  const f=fixture(t,{simulation:false,
    realtime:body=>body.action==='append'?{partial:'Hello'}:{text:'Hello!'},
    respond:async(_,__,state)=>{await submitted.promise;return {...state,revision:2,latestRecording:{attemptId:'a',text:'Hello!'}};}
  });
  await startRealtime(t,f);
  await f.button('record').work();await new Promise(resolve=>setImmediate(resolve));
  assert.ok(f.calls.some(c=>c.path.endsWith('/submit')));
  window.dispatchEvent(new Event('offline'));
  if(failed)submitted.reject(new Error('offline'));else submitted.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.doesNotMatch(f.main.textContent,/录音还没开始|检查设备连接|检查麦克风与声音|实时识别中断/);
  assert.equal(f.main.querySelectorAll('.recording-error').length,failed?1:0);
  assert.equal(Boolean(f.button('update-progress')),failed);
  assert.equal(f.calls.filter(c=>c.path.endsWith('/submit')).length,1);
  assert.equal(f.calls.filter(c=>c.options.body?.action==='cancel').length,0);
});

test('学生录音按停止时间测量首次转写、伙伴自动首音和可查看的成绩，跨回合按录音匹配',async t=>{
  const initial=Object.getOwnPropertyDescriptor(globalThis,'performance'),schedule=globalThis.setTimeout;
  t.after(()=>{Object.defineProperty(globalThis,'performance',initial);globalThis.setTimeout=schedule;});
  let now=0,progress,access;
  const entries=[];
  Object.defineProperty(globalThis,'performance',{configurable:true,value:{
    now:()=>now,getEntriesByName:name=>entries.filter(e=>e.name===name),
    measure:(name,options)=>entries.push({name,options,at:now})
  }});
  globalThis.setTimeout=(callback,ms,...args)=>{
    if(ms===200){progress=callback;return;}
    return schedule(callback,ms,...args);
  };
  const f=fixture(t,{simulation:false,access:()=>access,respond:async(_,options,state)=>{
    const revision=state.revision+1,attemptId='private-'+revision,text='Test speech';
    if(revision===2){
      access={pendingTranscript:{revision:state.revision,requestId:options.body.requestId,text}};
      now=900;await progress();access=null;
      assert.equal(f.calls.filter(c=>c.path.endsWith('/access') && c.options.waitForTranscript).length,1);
      assert.match(f.main.querySelector('.practice-pending-transcript').textContent,/Test speech/);
    }
    now+=100;
    return {...state,revision,latestRecording:{attemptId,text},response:{text:'Hello',audioUrl:'sessions/test/media/'+revision},
      conversation:[{text,role:'user',kind:'submit'}],feedback:[...state.feedback,{attemptId,status:'pending',referenceText:text,words:[]}]};
  }});
  await f.start();
  await f.button('record').work();now=300;await f.button('record').work();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(entries,[{name:'speaking.send-to-transcript',options:{start:300},at:900}]);
  const first=f.players.at(-1);
  now=1200;first.onplaying();first.onplaying?.();
  assert.deepEqual(entries.at(-1),{name:'speaking.send-to-partner',options:{start:300},at:1200});
  now=2000;await f.recordReply();
  assert.deepEqual(entries.at(-1),{name:'speaking.send-to-transcript',options:{start:2000},at:2100});
  const second=f.players.at(-1);
  await f.button('replay-partner').work();
  second.onplaying?.();f.players.at(-1).onplaying?.();
  assert.equal(entries.length,3,'已取消的自动播放和手动重听不能当作自动首音');
  const succeed=f=>({...f,status:'succeeded',accuracy:80,fluency:90});
  const [one,two]=f.getState().feedback;
  now=3100;f.setState({...f.getState(),feedback:[one,succeed(two)]});await f.ticks[0]();
  now=3400;f.setState({...f.getState(),feedback:[succeed(one),succeed(two)]});await f.ticks[0]();
  await f.ticks[0]();
  assert.deepEqual(entries.slice(3),[
    {name:'speaking.send-to-assessment',options:{start:2000},at:3100},
    {name:'speaking.send-to-assessment',options:{start:300},at:3400}
  ]);
  assert.equal(f.calls.filter(c=>c.path.endsWith('/submit')).length,2);
});

for(const simulation of [true,false])test(`${simulation?'预演不计入学生计时':'历史成绩、语音求助、提交失败和系统提示不计入学生计时'}`,async t=>{
  const entries=[];
  t.mock.method(performance,'measure',name=>entries.push(name));
  let fail=true;
  const f=fixture(t,{simulation,respond:(_,__,state)=>{
    if(fail)throw new Error('offline');
    return {...state,revision:state.revision+1,latestRecording:{attemptId:'new'},
      response:{speaker:simulation?'partner':'system',text:'Try again.',audioUrl:'sessions/test/media/latest'}};
  }});
  f.setState({...f.getState(),feedback:[{attemptId:'old',referenceText:'Old',status:'succeeded',accuracy:85,fluency:80,words:[]}]});
  await f.start();
  f.button('tutor-mode').work();await f.recordReply();f.players.at(-1)?.onplaying?.();
  f.button('tutor-mode').work();await f.recordReply();fail=false;
  await f.recordReply();f.players.at(-1)?.onplaying?.();
  assert.equal(f.calls.filter(c=>c.path.endsWith('/submit')).length,2);
  assert.deepEqual(entries,[]);
});

for(const simulation of [true,false])test(`${simulation?'演练':'学生'}录音用途在开始时锁定，求助返回后只提交正式回答`,async t=>{
  const f=fixture(t,{simulation}),recorders=installRecording(t);await f.start();
  f.button('tutor-mode').work();const returnAction=f.button('tutor-mode').work;
  await f.button('record').work();returnAction();assert.ok(f.main.querySelector('.practice-tutor'),'录音时不能切换用途');
  await f.button('record').work();await recorders[0].stopped;await new Promise(resolve=>setImmediate(resolve));
  const help=f.calls.filter(c=>c.path.endsWith('/help'));assert.equal(help.length,1);assert.equal(help[0].options.body.kind,'voice');assert.ok(help[0].options.body.audio);assert.equal(f.calls.some(c=>c.path.endsWith('/submit')),false);
  f.button('tutor-mode').work();const before=f.calls.length;assert.equal(f.main.querySelector('.practice-tutor'),null);
  await f.button('record').work();await f.button('record').work();await recorders[1].stopped;
  assert.equal(f.calls.slice(before).filter(c=>c.path.endsWith('/submit')).length,1);assert.equal(f.calls.filter(c=>c.path.endsWith('/help')).length,1);assert.equal(recorders.requests,1);
});

for(const simulation of [true,false])test(`${simulation?'预演':'学生'}：两轮录音复用设备，等待不录音，完成时释放`,async t=>{
  let replies=0;const f=fixture(t,{simulation,respond:(_,__,state)=>({...state,revision:state.revision+1,status:++replies===2?'completed':'active',response:{text:'继续练习'}})}),recorders=installRecording(t);
  await f.start();
  for(let i=0;i<2;i++){
    await f.button('record').work();assert.equal(recorders.track.enabled,true);
    await f.button('record').work();await recorders[i].stopped;await new Promise(resolve=>setImmediate(resolve));
    if(i===0){assert.equal(recorders.track.enabled,false);assert.equal(recorders.track.readyState,'live');assert.match(f.main.textContent,/麦克风已就绪/);}
  }
  assert.equal(recorders.requests,1);assert.equal(f.calls.filter(c=>c.path.endsWith('/access')).length,3);
  assert.equal(f.calls.filter(c=>c.path.endsWith('/submit')).length,2);assert.equal(recorders.track.readyState,'ended');
});

test('离开练习时即使麦克风空闲也释放设备',async t=>{
  const f=fixture(t,{simulation:false}),recorders=installRecording(t);await f.start();
  await f.button('record').work();await f.button('record').work();await recorders[0].stopped;await new Promise(resolve=>setImmediate(resolve));
  assert.equal(recorders.track.readyState,'live');f.views.clear();assert.equal(recorders.track.readyState,'ended');
});

test('预演和学生端完整对话：录音收尾后朗读下一句，三挡语速统一作用于开场、回复、帮助和重播',async t=>{
  for(const simulation of [true,false])await t.test(simulation?'预演':'学生练习',async t=>{
    const f=fixture(t,{simulation}),recorders=installRecording(t);
    f.setState({...f.getState(),response:{text:'Welcome!',audioUrl:'sessions/test/media/opening'}});await f.start();
    assert.equal(f.players[0].playbackRate,0.75);assert.equal(f.players[0].preservesPitch,true);
    const mediaReads=()=>f.calls.filter(c=>c.options.binary).length;
    const before=mediaReads();await f.button('rate-0.5').work();assert.equal(f.players[0].playbackRate,0.5);assert.equal(mediaReads(),before);
    assert.equal(f.button('rate-0.5').getAttribute('aria-pressed'),'true');
    await f.button('record').work();await f.button('record').work();await recorders[0].stopped;await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.players.length,2,'录音仍在收尾时返回的回复须等到空闲后播放');assert.equal(f.players.at(-1).playbackRate,0.5);
    assert.equal(f.calls.filter(c=>c.path.endsWith('/submit')&&c.options.body.audio).length,1);
    await f.button('回听刚才的录音').work();assert.equal(f.players.at(-1).playbackRate,1,'本人录音始终原速');
    await f.button('rate-1').work();await f.button('rate-0.75').work();assert.equal(f.players.at(-1).playbackRate,1,'语速按钮不改变本人录音');
    await f.recordReply();assert.equal(f.players.at(-1).playbackRate,0.75);assert.match(f.main.textContent,/What would you like/);
    await f.button('help-keyword').work();assert.equal(f.players.at(-1).playbackRate,0.75);
    await f.button('replay-partner').work();assert.equal(f.players.at(-1).playbackRate,0.75);
    await f.button('rate-1').work();assert.equal(f.players.at(-1).playbackRate,1);
    const plays=f.players.length;await f.ticks[0]();assert.equal(f.players.length,plays);
    f.views.clear();f.setState({...f.getState(),response:{text:'Hello again!',audioUrl:'sessions/test/media/reopened'}});await f.start();
    assert.equal(f.players.at(-1).playbackRate,1,'同页重新进入活动保留所选语速');
  });
});

test('跳步和语音选择产生的新回复也自动朗读，每条回复只播一次',async t=>{
  const f=fixture(t);f.setState({...f.getState(),step:'choose'});await f.start();
  const skipping=f.button('skip').work();
  const dialog=document.body.querySelector('dialog');assert.match(dialog.textContent,/未完成/);
  walkView(dialog).find(n=>n.tagName==='BUTTON'&&n.textContent==='确认').click();
  await skipping;assert.equal(f.players.length,1);
  assert.equal(f.button('Apples'),undefined);await f.recordReply();assert.equal(f.players.length,2);
  assert.equal(f.players.at(-1).playbackRate,0.75);
});

test('异步回复等准备完成后再播放，反馈刷新不重播，结束语也正常朗读',async t=>{
  const f=fixture(t,{respond:async(_,__,state)=>({...state,busy:true})});
  f.setState({...f.getState(),response:{text:'Welcome!',audioUrl:'sessions/test/media/opening'}});await f.start();
  await f.recordReply();assert.equal(f.players.length,1,'忙碌状态不重播上一句');
  f.setState({...f.getState(),busy:false,revision:2,feedback:[{status:'pending',message:'准备中'}],response:{text:'Nice to meet you!',audioUrl:'sessions/test/media/reply'}});
  await f.ticks[0]();assert.equal(f.players.length,2);await f.ticks[0]();assert.equal(f.players.length,2);
  f.setState({...f.getState(),status:'completed',revision:3,outcome:{spoken:1,written:1},response:{text:'Well done!',audioUrl:'sessions/test/media/ending'}});
  await f.ticks[0]();assert.equal(f.players.length,3);await f.ticks[0]();assert.equal(f.players.length,3);
});

test('预演和学生端共用多人角色区：当前对象切换不改写上句说话者，回顾保留实际交流人物',async t=>{
  for(const simulation of [true,false])await t.test(simulation?'预演':'学生练习',async t=>{
    const host={speakerRoleId:'host',speakerRoleZh:'主人',addresseeRoleId:'guest',addresseeRoleZh:'客人'},mum={...host,speakerRoleId:'mum',speakerRoleZh:'妈妈'};
    const user=role=>({role:'user',dialogue:{speakerRoleId:'guest',speakerRoleZh:'客人',addresseeRoleId:role.speakerRoleId,addresseeRoleZh:role.speakerRoleZh}});
    const f=fixture(t,{simulation,respond:async(_,__,state)=>state.taskView.partnerRoleId==='host'?{...state,revision:2,
      taskView:{...state.taskView,partnerRoleId:'mum',partnerRoleZh:'妈妈',roleTransitionZh:'主人介绍了妈妈，现在和妈妈说话。'},
      response:{text:'This is my mum.',dialogue:host},conversation:[...state.conversation,user(host),{role:'assistant',text:'This is my mum.',dialogue:host}]
    }:{...state,revision:3,status:'completed',taskView:null,outcome:{written:2,spoken:0},response:{text:'Nice to meet you, too.',dialogue:mum},
      conversation:[...state.conversation,user(mum),{role:'assistant',text:'Nice to meet you, too.',dialogue:mum}]}});
    f.setState({...f.getState(),roleCast:{learner:{id:'guest',nameZh:'客人'},partners:[{id:'host',nameZh:'主人'},{id:'mum',nameZh:'妈妈'}]},
      taskView:{learnerRoleZh:'客人',partnerRoleId:'host',partnerRoleZh:'主人'},conversation:[{role:'assistant',text:'Hi!',dialogue:host}]});
    await f.start();assert.equal(f.main.querySelector('.practice-panel').classList.contains('simulation-review-panel'),false);let identity=f.main.querySelector('.practice-identity');assert.equal(identity.querySelectorAll('.practice-role-chip').length,2);assert.match(identity.querySelector('.is-current').textContent,/主人/);
    await f.recordReply();identity=f.main.querySelector('.practice-identity');assert.match(identity.textContent,/你的角色 客人.*现在对谁说 妈妈/);assert.match(identity.querySelector('.is-current').textContent,/妈妈/);assert.match(identity.textContent,/主人介绍了妈妈/);
    assert.match(f.main.querySelector('.practice-turn-heading').textContent,/主人 → 客人/);
    await f.recordReply();identity=f.main.querySelector('.practice-identity');assert.match(identity.textContent,/本次交流对象 主人、妈妈/);assert.equal(identity.querySelectorAll('.practice-role-chip').length,2);assert.equal(identity.querySelector('.is-current'),null);
  });
});
