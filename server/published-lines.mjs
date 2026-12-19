import {fixedSpeechIdentity,publicationScope} from './fixed-speech-cache.mjs';
import {speechForActivity,speechRuntime} from './speech-profile.mjs';
import {createOralCourse} from './oral-course.mjs';

// Only script lines which can be spoken by a partner. Never pass a preview
// conversation, student answer or generated recovery message to this queue.
export function partnerLines(adapter,config){
  const inputs=new Map();
  function add(text,role){
    const voice=config.speechProfile?.roles?.[role]??config.ttsVoice;
    if(text)inputs.set(JSON.stringify([text,voice]),{text,voice});
  }
  if(adapter.sceneMode){
    const {turns,fixed}=adapter.sceneDefinition;
    for(const [index,turn] of turns.entries()){
      if(adapter.availableRoles.some(r=>r.id!==turn.speakerRoleId))add(turn.text,turn.speakerRoleId);
      if((!index||turns[index-1].speakerRoleId===turn.speakerRoleId)&&adapter.availableRoles.some(r=>r.id===turn.speakerRoleId))add('Your turn.');
    }
    add(fixed.complete);
  }else{
    for(const task of adapter.definition.tasks)add(task.entryText,task.partnerRoleId);
  }
  return [...inputs.values()];
}

export function publishedLines(id,activity,adapter,runtime){
  const scope=publicationScope(id,activity);
  return partnerLines(adapter,runtime).map(input=>({
    input,key:fixedSpeechIdentity(scope,adapter.course,runtime,input)
  }));
}

// A published course key differs from the original draft. Only the exact
// tenant, draft revision, role voice and service can supply a preview copy.
export function* publicationInputs(id,activities,speech,config,draft){
  for(const {id:activity,adapter} of activities){
    const runtime=speechRuntime(config,speechForActivity(speech.profile,activity));
    const original=draft&&createOralCourse(draft.snapshot.proposal.activities.find(a=>a.id===activity).package);
    for(const {key,input} of publishedLines(id,activity,adapter,runtime)){
      const previewKey=draft&&fixedSpeechIdentity(`${draft.owner_tenant_id}:${draft.draft_id}:${draft.revision}`,original.course,runtime,input);
      yield {input,key,previewKey};
    }
  }
}

// Internal plan only. Do not return the cache keys or the lines to the client.
export async function planPublishedSpeech(id,activities,speech,config,cache,draft){
  if(!speech?.profile)return {cache:{status:'unconfigured'}};
  let total=0,ready=0;
  const missing=[];
  const signal=AbortSignal.timeout(10000);
  try {
    for(const line of publicationInputs(id,activities,speech,config,draft)){
      total++;
      if(await cache.hasReady(line.key,signal))ready++;
      else missing.push({...line,reusable:!!line.previewKey&&await cache.hasReady(line.previewKey,signal)});
    }
    return {cache:{status:'checked',ready,total},missing};
  }catch(error){
    return {cache:{status:error.code==='SPEECH_PROFILE_MISMATCH'?'mismatch':'unavailable'}};
  }
}

export async function inspectPublishedSpeech(id,activities,speech,config,cache){
  return (await planPublishedSpeech(id,activities,speech,config,cache)).cache;
}
