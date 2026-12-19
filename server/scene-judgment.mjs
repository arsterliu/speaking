import {requireOralContract} from './oral-model-contract.mjs';
import {followUpGuide} from './scene-follow-up.mjs';
import {isDeepStrictEqual} from 'node:util';

// Scene tasks have their own roles and goal checks. The shared communication
// policy is still appended by textCall, just as for other course types.
const meaning = `Judge only this learner turn against each goal's minimum meaning and actual speech act. learnerDialogue names the current speaker and addressee. Check rolePlan and recentDialogue for ownership and speaker changes.
Resolve pronouns and ellipsis only with a single clear antecedent in the exchange BEFORE considering the goal. "Borrow it" after a pencil and a ruler is ambiguous even if the goal names a pencil. Previous turns cannot perform a new act. "And on weekends?" can ask about timing, not also express a reaction. "Okay" may accept one concrete offer, not choose between drinks or make a new promise.
Accept paraphrases, combined meanings and ASR punctuation errors. A learner may ask their partner for advice in the scene without requesting app help. Inability may express a difficulty. Denying the difficulty does not. "Why not ...?" may be a suggestion. Self-statements and reported speech cannot replace a required question or request.
intent=answer/question/uncertain/out_of_scope summarizes the turn, not every goal. help/stop/safety are controls with no completed goals or follow-up. Only list completed current goal IDs. Set clarifyGoalId to null unless the goal explicitly defines clarification. Evaluate sentence form independently: complete relevant questions, statements or imperatives true, fragments false. Output one compact JSON object, no commentary or extra fields.
For targetExpression, a complete relevant clause remains a sentence when preceded or followed by a greeting, thanks or another courtesy formula. ASR may join them with a comma or omit punctuation. "Hi! The bus is here." has sentence form. "Hi! The bus." is a fragment. Determine goal completion separately, including missing points, negation and final corrections.
`;

// Specify field types without seeding an empty goal list or a negative form
// judgment. An acknowledgement can stand next to a complete sentence.
const initial = `Required JSON fields: intent (string), goalIds (array of current completed IDs), targetExpression (boolean), meaningUnderstood (boolean), clarifyGoalId (ID or null). Decide all fields from text.
`;

function verification(context,hasPoints) {
  const goal=context.goals[0];
  const intent=goal?.expectedIntent==='question'?'question':'answer';
  const act=goal?.completionCheck?.speechAct??(intent==='question'?'question':'description');
  const concepts=goal?.requiredPoints??goal?.completionCheck?.concepts;
  const item={id:'当前目标编号',form:false,quote:'覆盖整个目标的本轮连续原话',act,meaningComplete:false,rolesConsistent:false,
    ...(hasPoints?{points:Array.from({length:Math.max(1,concepts?.length??0)},(_,i)=>[`要点编号${i+1}`,`对应原话${i+1}`])}:{})};
  const example={intent,goalEvidence:[item],meaningUnderstood:true,clarifyGoalId:null};
  return `Independently verify learnerText, not the proposal. For each goal check meaningComplete (ALL required meanings) and rolesConsistent (speaker, addressee, ownership) separately, even for greetings. Both and form (targetExpression) must be JSON booleans. act=request/proposal/question/description by actual speech act. An interrogative suggestion can be a proposal, a polite request may be a request or question. Quote ONE continuous verbatim span covering the whole goal including subject and negation, after any explicit correction. Keep pronouns, ellipsis and errors verbatim.
Use only the four act values above. Greetings, thanks, acknowledgements and farewells on their own use act="description", even when form=false. For simple answers and granting permission use intent="answer" with act="description". Never use act="answer".
Each goal ID occurs at most ONCE in goalEvidence. Never split one goal by sentence, act or concept. Put ALL its citations in the same points array. A courtesy followed by a request uses one quote covering both and act="request".
Use the short keys ONLY inside goalEvidence: id=goalId, form=targetExpression, quote=evidenceText, act=speechAct, points=conceptEvidence. Omit points for goals without concepts.
${hasPoints?'points lists [conceptId, exact words inside quote] for each concept. For "Could I borrow it?" with one clear referent cite "Could I borrow" and "it", not the object name or the whole sentence twice. Never stitch separate words.\n':''}情境复核的完整输出格式如下：${JSON.stringify(example)}。以上值仅示意，按实际表达判断。未完成时 goalEvidence 为 []。\n`;
}

export function sceneJudgmentGuide(context,proposal) {
  if(!context.sceneMode)return '';
  const hasPoints=context.goals.some(g=>g.requiredPoints||g.completionCheck);
  const requirements=hasPoints?'Each requiredPoints item and completionCheck concept is required. Terms are examples, not scripts. A different object or related topic alone is insufficient.\n':'';
  // The verifier cannot originate a follow-up. In particular a positive
  // proposal needs an independent evidence check, not the entire cue menu.
  const cues=proposal?.goalIds?.length&&!proposal.followUp?'':followUpGuide(context,!!proposal);
  return meaning+requirements+(proposal?verification(context,hasPoints):initial)+cues;
}

// Some verifiers repeat the answer intent in the act field. Accept that
// alias only for plain replies without a required act or point checks.
// Do not infer missing fields or relax evidence and role checks.
export function expandSceneEvidence(result,context) {
  if(!Array.isArray(result.goalEvidence))return;
  for(const [index,item] of result.goalEvidence.entries()){
    if(!item||typeof item!=='object')continue;
    const compact=['id','form','quote','act','points'].some(k=>Object.hasOwn(item,k));
    const key=compact?'act':'speechAct';
    if(item[key]==='answer'&&result.intent==='answer'){
      const goal=context.goals.find(g=>g.id===(compact?item.id:item.goalId));
      if(goal?.expectedIntent==='answer'&&!goal.completionCheck&&!goal.requiredPoints)item[key]='description';
    }
    if(!compact)continue;
    const {id,form,quote,act,meaningComplete,rolesConsistent,points}=item;
    requireOralContract(Object.keys(item).every(k=>['id','form','quote','act','meaningComplete','rolesConsistent','points'].includes(k))
      &&typeof quote==='string'&&typeof act==='string'
      &&(points===undefined||Array.isArray(points)&&points.length<=10&&points.every(p=>Array.isArray(p)&&p.length===2)),
    'oral-verify',result,context);
    result.goalEvidence[index]={goalId:id,targetExpression:form,evidenceText:quote,speechAct:act,meaningComplete,rolesConsistent,
      ...(points?{conceptEvidence:points.map(([conceptId,evidenceText])=>({conceptId,evidenceText}))}:{})};
  }
}

// The verifier can repeat a complete judgment once per cited point.
// After schema validation, combine citations only for an identical judgment
// and verbatim span. Never splice utterances or pick a winning verdict.
export function coalesceSceneEvidence(result,context) {
  const items=result.goalEvidence;
  if(!context.sceneMode||context.goals.length!==1||items.length<2||items.length>10)return;
  const {conceptEvidence,...first}=items[0];
  const citations=new Map();
  for(const {conceptEvidence:points,...judgment} of items){
    if(!isDeepStrictEqual(first,judgment))return;
    for(const point of points??[]){
      const prior=citations.get(point.conceptId);
      if(prior&&!isDeepStrictEqual(prior,point))return;
      citations.set(point.conceptId,point);
    }
  }
  if(citations.size>10)return;
  result.goalEvidence=[citations.size?{...first,conceptEvidence:[...citations.values()]}:items[0]];
}
