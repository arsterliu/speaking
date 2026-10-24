import {createProvider,loadConfig} from '../../server/providers.mjs';
import {syntheticAudio,syntheticConfig,syntheticResult} from './feedback.mjs';
export {syntheticAudio};
// Synthetic transport only. The real provider contract and engine execute, but
// these answers prove integration behavior, never external model quality.
export function previewRuntimeOptions({pronunciation=false,onCall=()=>{},beforeCall=async()=>{},asrText='The robot is drawing.'}={}){
  const config=loadConfig({SPEAKING_TEXT_API_KEY:'synthetic',SPEAKING_SPEECH_API_KEY:'synthetic'});
  config.textKey='synthetic';config.speechKey='synthetic';config.audioHosts=['audio.example.com'];
  const fetchImpl=async(url,options)=>{
    if(!options.body)return new Response(Buffer.from(syntheticAudio.base64,'base64'),{headers:{'content-type':'audio/wav'}});
    const body=JSON.parse(options.body);await beforeCall(body,options.signal);onCall(body);
    if(body.input?.text)return Response.json({output:{audio:{url:'https://audio.example.com/test.wav'}}});
    if(body.asr_options)return Response.json({choices:[{message:{content:asrText}}],usage:{input_tokens:1,output_tokens:1}});
    const input=JSON.parse(body.messages.at(-1).content),text=input.learnerText??input.text??'',context=input.context??{};
    const id=/robot.*(drawing|sketch)/i.test(text)?'draw':/where/i.test(text)?'ask-location':/what.*doing/i.test(text)?'ask-action':null;
    const goal=context.goals?.find(g=>g.id===id),intent=goal?.expectedIntent??'uncertain';
    let result;
    if(input.learnerText!==undefined)result={intent,goalEvidence:goal?[{goalId:id,targetExpression:true,evidenceText:text,speechAct:goal.completionCheck?.speechAct??(intent==='question'?'question':'description')}]:[],clarifyGoalId:null,meaningUnderstood:!!goal};
    else if(context.goals)result={intent,goalIds:goal?[id]:[],targetExpression:!!goal,clarifyGoalId:null,meaningUnderstood:!!goal};
    else if(input.candidate)result={ok:true,reason:'synthetic'};
    else result={text:input.action?.baseline??input.baseline??'Okay.'};
    return Response.json({choices:[{message:{content:JSON.stringify(result)}}],usage:{prompt_tokens:10,completion_tokens:10}});
  };
  return {config,providerFactory:({mode,usageHooks})=>createProvider({mode,config,usageHooks,fetchImpl}),
    assessmentConfig:pronunciation?syntheticConfig:()=>({}),normalize:async audio=>audio,assessorFactory:async()=>({assess:async()=>syntheticResult()})};
}
