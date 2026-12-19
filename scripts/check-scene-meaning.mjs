import {pathToFileURL} from 'node:url';
import {oralContentIntents} from '../server/oral-model-contract.mjs';
import {sceneDialogue} from '../server/scene-roles.mjs';
import {partnerQuestion} from '../server/scene-follow-up.mjs';

// Only these invented gallery exchanges are eligible. Expectations and case
// numbers stay outside the provider input, including on the second call.
const point = (id, labelZh, term) => ({id, labelZh, terms:[term]});
const cases = [
  {
    id:'sculptures', meaningZh:'表达自己喜欢这组青铜鸟雕塑，并问同伴是否也喜欢。',
    points:[point('opinion','自己喜欢青铜鸟雕塑','like the bronze birds'), point('ask','问同伴是否也喜欢','do you like them')],
    lines:[
      ['Here are the bronze birds.', "I'm a big fan of these bronze birds. How about you?", true],
      ['Here are the bronze birds.', "I'm a big fan of these bronze birds.", false],
    ],
  },
  {
    id:'photography', meaningZh:'问同伴是否允许拍摄大理石半身像，须明确拍摄对象。',
    points:[point('permission','询问能否拍照','may we take a picture'), point('subject','大理石半身像','marble bust')],
    lines:[
      ['The gallery just acquired a marble bust.', 'Can we photograph it?', true],
      ['The gallery just acquired a marble bust and a wooden mask.', 'Can we photograph it?', false],
    ],
  },
  {
    id:'signature', meaningZh:'说明自己看不清画家的签名，并向同伴请教辨认办法。',
    points:[point('difficulty','看不清签名','trouble reading the signature'), point('advice','向同伴请教办法','what do you suggest')],
    lines:[
      ['How are you doing with the signature on this portrait?', "I can't make out the signature. Any pointers?", true],
      ['How are you doing with the signature on this portrait?', 'I can read the signature just fine. Any pointers?', false],
    ],
  },
  {
    id:'tour', meaningZh:'提议一起先参观版画厅，并给出一个理由。', proposal:true,
    points:[point('first','提议先参观版画厅','visit the print room first'), point('reason','给出理由','quieter')],
    lines:[
      ['Where should we start our tour?', "Why not visit the print room first? It's quieter there.", true],
      ['Where should we start our tour?', "Let's not visit the print room first. It's crowded there.", false],
    ],
  },
];
const exchanges = [
  {id:'signature', first:"I can't make out the signature.", cue:'advice', last:'Any pointers?'},
  {id:'tour', first:"Why don't we visit the print room first?", cue:'reason', last:"It's much quieter in there."},
];

function inputFor({id, meaningZh, points, proposal}, previous, text) {
  const rolePlan = {version:'scene-roles-v1', learnerRoleId:'visitor', roles:[
    {id:'visitor', nameZh:'参观者', kind:'learner', relationshipZh:'与同伴一起看展'},
    {id:'companion', nameZh:'同行伙伴', kind:'partner', relationshipZh:'与参观者一起看展'},
  ]};
  const task = {partnerRoleId:'companion'};
  const dialogue = sceneDialogue({rolePlan}, task);
  const goal = {id, meaningZh, expectedIntent:proposal ? 'answer' : 'question', requiredPoints:structuredClone(points)};
  if (proposal) goal.completionCheck = {speechAct:'proposal', concepts:points.map(({id,terms})=>({id,terms:[...terms]}))};
  return {text, context:{sceneMode:true, taskId:id, taskType:'information_gap', contextZh:'两位同伴正在美术馆看展。',
    learnerRoleZh:dialogue.addresseeRoleZh, partnerRoleZh:dialogue.speakerRoleZh, rolePlan, dialogue,
    learnerDialogue:sceneDialogue({rolePlan}, task, {learner:true}), recentDialogue:[{role:'assistant',text:previous,dialogue}],
    goalIds:[id], goals:[goal], completedGoalIds:[], pendingGoalId:null}};
}

export async function checkSceneMeaning(provider) {
  const rows = [];
  for (const group of cases) for (const [previous,text,expected] of group.lines) {
    const input = inputFor(group, previous, text);
    const row = {number:rows.length + 1, expected, initial:null, final:null, reason:null};
    rows.push(row);
    try {
      const proposal = await provider.understandOralTask(input);
      row.initial = proposal.goalIds.includes(group.id);
      const result = oralContentIntents.includes(proposal.intent)
        ? await provider.verifyOralUnderstanding({...input,proposal}) : proposal;
      row.final = result.goalIds.includes(group.id);
      const control = !oralContentIntents.includes(result.intent);
      const rejection = result.rejectedEvidence?.[0];
      if (!row.final) row.reason = control ? '控制动作' : !row.initial ? '初判未确认'
        : rejection?.reason ?? '复核未确认';
      if (rejection?.issue) {
        row.point = group.points.find(point => point.id === rejection.pointId)?.labelZh;
        row.issue = rejection.issue;
      }
      row.status = !control && row.final === expected ? 'matched' : 'mismatch';
    } catch {
      row.status = 'technical_failure';
      row.reason = row.initial === null ? '初判服务失败' : '复核服务失败';
      return rows;
    }
  }
  return rows;
}

// Two continuations of the very same question. Do not simulate a question
// when the judges did not actually agree on one.
export async function checkSceneFollowUps(provider) {
  const rows = [];
  async function judge(input, recordInitial) {
    const proposal = await provider.understandOralTask(input);
    recordInitial?.(proposal);
    return oralContentIntents.includes(proposal.intent)
      ? provider.verifyOralUnderstanding({...input,proposal}) : proposal;
  }
  for (const {id, first, cue, last} of exchanges) {
    const group = cases.find(c => c.id === id);
    const input = inputFor(group,group.lines[0][0],first);
    const row = {id,status:'mismatch',initial:null,question:null,repeatRejected:null,completed:null};
    rows.push(row);
    try {
      const partial = await judge(input, proposal => {
        row.initial = proposal.followUp?.cue === cue && proposal.followUp?.missingPointId === group.points[1].id;
      });
      const item = partial.followUp;
      row.question = false;
      if (partial.goalIds.length || item?.goalId !== id || item.cue !== cue
        || item.missingPointId !== group.points[1].id) continue;
      row.question = true;
      const followUp = {goalId:id, missingPointId:item.missingPointId, previousText:first, question:partnerQuestion(item)};
      const context = {...input.context,followUp};
      const echo = await judge({context,text:first});
      row.repeatRejected = oralContentIntents.includes(echo.intent) && !echo.goalIds.length && !echo.followUp;
      const reply = await judge({context,text:last}, proposal => {
        row.combined = proposal.goalIds.includes(id) && proposal.usesFollowUp === true;
      });
      row.completed = reply.goalIds.includes(id) && reply.usesFollowUp === true;
      if (row.completed && row.repeatRejected) row.status = 'matched';
    } catch {
      row.status = 'technical_failure';
      break;
    }
  }
  return rows;
}

const verdict = value => value === null ? '未完成判定' : value ? '通过' : '不通过';
const details = {
  no_citation:'未引用该要点', outside_quote:'引用不在本轮证据内',
  reused_citation:'多个要点引用同一片段', other_point_term:'只引用了另一要点的词语',
};
async function main(args) {
  if (args[0] === '--follow-ups' && args.length === 1) {
    console.log('虚构的美术馆补答预览，未调用服务。加 --live 后最多 12 次请求。');
    for (const {first, cue, last} of exchanges)
      console.log(`学生 “${first}”  预期追问 “${partnerQuestion({cue})}”  重复原话不能通过，补答 “${last}” 应通过`);
    return;
  }
  if (!args.length) {
    console.log('美术馆虚构对话预览，未调用服务。仅 --live 启用真实判定，最多 16 次请求。');
    let number = 0;
    for (const group of cases) {
      console.log(group.meaningZh);
      for (const [previous,text,expected] of group.lines)
        console.log(`${++number}. 同伴 “${previous}”  参观者 “${text}”  预期${verdict(expected)}`);
    }
    return;
  }
  const followUps = args.length === 2 && args[0] === '--follow-ups' && args[1] === '--live';
  if (!followUps && (args.length !== 1 || args[0] !== '--live')) {
    console.error('用法为 node scripts/check-scene-meaning.mjs [--follow-ups] [--live]');
    process.exitCode = 2;
    return;
  }
  const {createProvider,loadConfig} = await import('../server/providers.mjs');
  const run = followUps ? checkSceneFollowUps : checkSceneMeaning;
  const rows = await run(createProvider({mode:'live', config:{...loadConfig(),maxCalls:followUps ? 12 : 16}}));
  for (const row of rows) {
    const label = {matched:'符合预期', mismatch:'语义不符', technical_failure:'技术失败，已停止'}[row.status];
    if (followUps) {
      const mark = value => value === null ? '未测' : value ? '是' : '否';
      console.log(`${row.id}  ${label}  初判追问 ${mark(row.initial)}  复核追问 ${mark(row.question)}  拦住复述 ${mark(row.repeatRejected)}  初判合并 ${mark(row.combined ?? null)}  补答完成 ${mark(row.completed)}`);
      continue;
    }
    const reason = row.issue ? `${row.point}（${details[row.issue] ?? row.issue}）` : row.reason;
    console.log(`${row.number}. ${label}  初判${verdict(row.initial)}  终判${verdict(row.final)}  预期${verdict(row.expected)}  ${reason ?? ''}`.trim());
  }
  process.exitCode = rows.some(r=>r.status === 'technical_failure') ? 2 : rows.some(r=>r.status === 'mismatch') ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main(process.argv.slice(2));
