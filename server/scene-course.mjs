import {createHash} from 'node:crypto';
import {requireValue} from './errors.mjs';
import {platformTextVersion} from './platform-practice-texts.mjs';

export const sceneSchema='oral-scene-package-v1';
const id=v=>typeof v==='string'&&/^[a-z0-9-]{1,60}$/u.test(v);
const text=v=>typeof v==='string'&&v.trim().length>0&&v.length<=500;
const keys=(value,allowed)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(k=>allowed.includes(k));

export function validateScenePackage(input){
  const issues=[],add=(path,summary)=>issues.push({path,rule:summary,summary});
  const check=(valid,path,summary)=>{if(!valid)add(path,summary);return valid;};
  if(!check(keys(input,['schemaVersion','id','sceneId','title','description','versionLabel','published','reviewStatus','prerequisiteNoteZh','sources','facts','roles','stages','turns','outputVocabulary','fixed','platformTextVersion']), 'structure','情境课程包含不支持的字段。'))return issues;
  check(input.schemaVersion===sceneSchema&&id(input.id)&&id(input.sceneId)&&text(input.title)&&input.published===false&&input.reviewStatus==='development-unreviewed','structure','情境课程需要有效标识、名称和未审核状态。');
  const sourceList=Array.isArray(input.sources)?input.sources:[];
  check(text(input.prerequisiteNoteZh)&&sourceList.length>0&&sourceList.every(s=>s&&id(s.id)),'sources','情境课程需要先备说明和有效来源。');
  const sources=new Set(sourceList.filter(s=>s&&id(s.id)).map(s=>s.id)),sourced=refs=>Array.isArray(refs)&&refs.length>0&&refs.every(x=>sources.has(x));
  if(!check(Array.isArray(input.roles)&&input.roles.length>=2&&input.roles.length<=8,'roles','完整情境需要2至8个人物。'))return issues;
  const roles=new Map();
  for(const [i,r]of input.roles.entries()){
    if(check(keys(r,['id','nameZh','relationshipZh','playable'])&&id(r.id)&&r.id!=='platform'&&!roles.has(r.id)&&text(r.nameZh)&&r.nameZh.length<=60&&text(r.relationshipZh)&&typeof r.playable==='boolean',`roles.${i}`,'人物需要唯一编号、简短名称、关系说明和是否可选。'))roles.set(r.id,r);
  }
  check([...roles.values()].filter(r=>r.playable).length>=2,'roles','至少提供两个有完整练习内容的可选角色。');
  if(!check(Array.isArray(input.stages)&&input.stages.length>=3&&input.stages.length<=8,'stages','一个完整情境需要3至8个连续阶段，不能把两三句问答独立成课。'))return issues;
  const stages=new Map();for(const [i,s]of input.stages.entries()){
    if(check(keys(s,['id','titleZh','contextZh','sourceIds'])&&id(s.id)&&!stages.has(s.id)&&text(s.titleZh)&&text(s.contextZh)&&sourced(s.sourceIds),`stages.${i}`,'阶段需要唯一编号、情境说明和材料依据。'))stages.set(s.id,s);
  }
  if(!check(Array.isArray(input.turns)&&input.turns.length>=12&&input.turns.length<=60,'turns','完整情境需要12至60条有明确人物归属的示例话轮。'))return issues;
  const turns=new Set(),counts=new Map(),stageCounts=new Map();let stageIndex=-1;
  for(const [i,t]of input.turns.entries()){
    if(!check(keys(t,['id','stageId','speakerRoleId','addresseeRoleId','text','sourceIds','goal'])&&id(t.id)&&!turns.has(t.id)&&stages.has(t.stageId)&&roles.has(t.speakerRoleId)&&roles.has(t.addresseeRoleId)&&t.speakerRoleId!==t.addresseeRoleId&&text(t.text)&&sourced(t.sourceIds),`turns.${i}`,'每条话轮必须明确阶段、说话人、接收人、台词及来源。'))continue;
    turns.add(t.id);
    const nextStage=input.stages.findIndex(s=>s?.id===t.stageId);check(nextStage>=stageIndex,`turns.${i}.stageId`,'情境阶段必须按顺序推进。');stageIndex=nextStage;stageCounts.set(t.stageId,(stageCounts.get(t.stageId)??0)+1);
    const role=roles.get(t.speakerRoleId);
    if(role?.playable){
      counts.set(role.id,(counts.get(role.id)??0)+1);
      check(keys(t.goal,['labelZh','meaningZh','expectedIntent','help','completionCheck'])&&text(t.goal.labelZh)&&text(t.goal.meaningZh)&&['answer','question'].includes(t.goal.expectedIntent)&&keys(t.goal.help,['keyword','starter'])&&text(t.goal.help.keyword)&&text(t.goal.help.starter),`turns.${i}.goal`,'可选人物的每条表达需要沟通目标、对话类型和关键词、开头帮助。');
    }else check(t.goal===undefined,`turns.${i}.goal`,'不可选人物的台词不应配置学生目标。');
  }
  for(const [i,r]of input.roles.entries())if(r?.playable)check((counts.get(r.id)??0)>=4&&(counts.get(r.id)??0)<=20,`roles.${i}`,'每个可选角色需要4至20次有意义的表达机会；不能只有两三句话或用重复问候凑数。');
  for(const [i,s]of input.stages.entries())if(s)check((stageCounts.get(s.id)??0)>=2,`stages.${i}`,'每个阶段必须包含实际交流。');
  check(input.platformTextVersion===platformTextVersion,'platformTextVersion','情境课程须引用当前平台通用提示。');
  check(keys(input.fixed,['complete','skipped','range'])&&['complete','skipped','range'].every(k=>text(input.fixed[k])),'fixed','需要完成、跳过和练习范围反馈。');
  check(Array.isArray(input.facts)&&input.facts.length<=60&&input.facts.every(f=>keys(f,['id','phase','textEn','certainty','sourceIds'])&&id(f.id)&&stages.has(f.phase)&&text(f.textEn)&&['explicit','qualified','simulation'].includes(f.certainty)&&sourced(f.sourceIds)),'facts','材料事实需要有效阶段、来源和明确程度，新增交流应声明为教学模拟。');
  check(Array.isArray(input.outputVocabulary)&&input.outputVocabulary.length>0&&input.outputVocabulary.length<=300&&input.outputVocabulary.every(v=>typeof v==='string'&&v.trim()&&v.length<=100),'outputVocabulary','需要不超过300项的有效练习词表。');
  return issues;
}

export function createSceneCourse(input,createLegacy){
  const data=structuredClone(input),issues=validateScenePackage(data);
  if(issues.length)throw Object.assign(new Error('情境课程结构需要修正。'),{code:'INVALID_COURSE',status:503,validationPath:'proposal.package',validationIssues:issues});
  const version=`scene-v1-${createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0,16)}`;
  const availableRoles=data.roles.filter(r=>r.playable).map(r=>({id:r.id,nameZh:r.nameZh,relationshipZh:r.relationshipZh,goals:data.turns.filter(t=>t.speakerRoleId===r.id).map(t=>t.goal.labelZh)}));
  const byRole=new Map(),roles=new Map(data.roles.map(r=>[r.id,r])),stages=new Map(data.stages.map(s=>[s.id,s]));
  const dialogue=t=>({speakerRoleId:t.speakerRoleId,speakerRoleZh:roles.get(t.speakerRoleId).nameZh,addresseeRoleId:t.addresseeRoleId,addresseeRoleZh:roles.get(t.addresseeRoleId).nameZh});
  const platform={speakerRoleId:'platform',speakerRoleZh:'练习提示',addresseeRoleId:'',addresseeRoleZh:''};
  const sequence=list=>list.map(t=>({text:t.text,dialogue:dialogue(t),turnId:t.id}));
  const forRole=roleId=>{
    requireValue(availableRoles.some(r=>r.id===roleId),'SCENE_ROLE_REQUIRED','请先选择本次想扮演的角色。',400);
    if(byRole.has(roleId))return byRole.get(roleId);
    const own=data.turns.map((t,index)=>({...t,index})).filter(t=>t.speakerRoleId===roleId),role=roles.get(roleId);
    const before=sequence(data.turns.slice(0,own[0].index)),following=new Map();
    const tasks=own.map((t,index)=>{
      const stage=stages.get(t.stageId),partner=roles.get(t.addresseeRoleId),after=sequence(data.turns.slice(t.index+1,own[index+1]?.index??data.turns.length));following.set(t.id,after);
      return{id:t.id,type:'information_gap',titleZh:stage.titleZh,phase:t.stageId,learnerRoleZh:role.nameZh,partnerRoleZh:partner.nameZh,partnerRoleId:partner.id,
        roleTransitionZh:index?`现在以${role.nameZh}的身份对${partner.nameZh}说话。`:'',contextZh:stage.contextZh,instructionZh:t.goal.meaningZh,
        sourceIds:t.sourceIds,entryText:index?following.get(own[index-1].id)?.at(-1)?.text??'Your turn.':before.at(-1)?.text??'Your turn.',continueText:'Please try again.',
        goals:[{id:t.id,...t.goal,sourceIds:t.sourceIds,partnerReply:t.goal.expectedIntent==='question'?(after[0]?.text??'Okay.'):null,
          help:{instruction:t.goal.meaningZh,keyword:t.goal.help.keyword,starter:t.goal.help.starter,example:t.text},demoRules:[{exact:t.text}],demoFullRules:[{exact:t.text}]}]};
    });
    const compiled={schemaVersion:'oral-task-package-v2',id:data.id,sceneId:data.sceneId,title:data.title,description:data.description,versionLabel:data.versionLabel,
      published:false,reviewStatus:'development-unreviewed',prerequisiteNoteZh:data.prerequisiteNoteZh,sources:data.sources,facts:data.facts,tasks,outputVocabulary:[...data.outputVocabulary,'Your turn Please try again Okay'],fixed:data.fixed,platformTextVersion:data.platformTextVersion,
      rolePlan:{version:'scene-roles-v1',learnerRoleId:roleId,roles:data.roles.map(r=>({id:r.id,nameZh:r.nameZh,relationshipZh:r.relationshipZh,kind:r.id===roleId?'learner':'partner'}))}};
    let core;
    try{core=createLegacy(compiled);}catch(e){
      const remap=path=>path.replace(/tasks\.(\d+)\.goals\.0/gu,(_,i)=>`turns.${own[Number(i)]?.index??i}.goal`);
      if(e.validationIssues)e.validationIssues=e.validationIssues.map(issue=>({...issue,path:remap(issue.path)}));
      if(e.validationPath)e.validationPath=remap(e.validationPath);throw e;
    }
    const decorate=(decision,state)=>{
      if(!['oral_continue','skip'].includes(decision.action.type)||decision.action.type==='oral_continue'&&!decision.informationComplete)return decision;
      const list=[...(following.get(state.step)??[])];
      if(decision.next.step==='done')list.push({text:decision.next.skipped?.length?data.fixed.skipped:data.fixed.complete,dialogue:{...platform,addresseeRoleId:roleId,addresseeRoleZh:role.nameZh}});
      if(!list.length)list.push({text:'Your turn.',dialogue:{...platform,addresseeRoleId:roleId,addresseeRoleZh:role.nameZh}});
      decision.action.baseline=list.map(t=>t.text).join('\n');decision.action.dialogueTurns=list;decision.action.dialogue=list.at(-1).dialogue;return decision;
    };
    const opening=before.length?before:[{text:'Your turn.',dialogue:{...platform,addresseeRoleId:roleId,addresseeRoleZh:role.nameZh}}];
    const adapter={...core,course:{...core.course,version},availableRoles,sceneDefinition:data,sceneMode:true,selectedRoleId:roleId,
      context:state=>{
        const context=core.context(state),turn=own.find(t=>t.id===state.step);
        // Only actual dialogue supplies reference/role context. Hints, examples,
        // system notices and recovery responses must not become learner evidence.
        const recoveryRevisions=new Set((state.attempts??[]).filter(a=>a.response?.recovery).map(a=>a.response.revision));
        const recentDialogue=(state.conversation??[]).filter(m=>['user','assistant'].includes(m.role)&&['start','submit'].includes(m.kind)&&m.dialogue?.speakerRoleId!=='platform'
          &&!(m.role==='assistant'&&recoveryRevisions.has(m.revision)))
          .slice(-6).map(m=>({role:m.role,text:String(m.text).slice(0,1000),dialogue:m.dialogue}));
        return {...context,sceneMode:true,learnerDialogue:core.learnerDialogue(state),recentDialogue,
          ...(turn?.goal.expectedIntent==='question'?{choiceQuestion:{goalId:turn.id,text:turn.text}}:{})};
      },
      start:opening.map(t=>t.text).join('\n'),initialDialogue:opening.at(-1).dialogue,initialDialogueTurns:opening,
      initialState:()=>({...core.initialState(),learnerRoleId:roleId}),
      actionFor:(understanding,state)=>decorate(core.actionFor(understanding,state),state),skip:state=>decorate(core.skip(state),state),
      responseDialogue:(state,decision)=>decision.action.dialogue??core.responseDialogue(state,decision),forRole};
    byRole.set(roleId,adapter);return adapter;
  };
  for(const role of availableRoles)forRole(role.id);
  const first=forRole(availableRoles[0].id);
  return{...first,definition:data,selectedRoleId:undefined,availableRoles,forRole};
}
