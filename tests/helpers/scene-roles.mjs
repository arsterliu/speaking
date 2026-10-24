import { syntheticProposal } from './authoring-fixture.mjs';

export function visitingFamilyProposal() {
  const proposal = syntheticProposal(), pkg = proposal.activities[0].package;
  proposal.title = '到朋友家做客'; proposal.objectives = ['向主人问好','向主人介绍的妈妈问好','询问妈妈的位置'];
  pkg.rolePlan = {version:'scene-roles-v1',learnerRoleId:'guest',roles:[
    {id:'guest',nameZh:'客人',kind:'learner',relationshipZh:'来朋友家做客的学生。'},
    {id:'host',nameZh:'主人',kind:'partner',relationshipZh:'学生的朋友，接待客人并介绍妈妈。'},
    {id:'mum',nameZh:'妈妈',kind:'partner',relationshipZh:'主人的妈妈，向客人问好。'},
    {id:'dad',nameZh:'爸爸',kind:'background',relationshipZh:'主人的爸爸，此次不参与交流。'},
  ]};
  const template = structuredClone(pkg.tasks[0]), goal = structuredClone(template.goals[0]);
  const makeGoal = (id, label, expression, reply, question = false) => ({...structuredClone(goal), id,
    labelZh:label,meaningZh:label,expectedIntent:question?'question':'answer',partnerReply:reply,
    help:{instruction:label,keyword:expression.split(' ')[0],starter:expression.split(' ').slice(0,2).join(' '),example:expression},
    demoRules:[{exact:expression}],demoFullRules:[{exact:expression}]});
  pkg.tasks = [
    {...structuredClone(template),id:'meet-host',type:'information_gap',titleZh:'和主人问好',phase:'visit',learnerRoleZh:'客人',partnerRoleZh:'主人',partnerRoleId:'host',roleTransitionZh:'',
      contextZh:'你到朋友家做客，主人为你开门。',instructionZh:'向主人问好。',entryText:'Hello! Welcome!',continueText:'Hello!',
      goals:[makeGoal('hello-host','向主人问好','Hello!','This is my mum.')]},
    {...structuredClone(template),id:'meet-mum',type:'information_gap',titleZh:'认识妈妈',phase:'visit',learnerRoleZh:'客人',partnerRoleZh:'妈妈',partnerRoleId:'mum',roleTransitionZh:'主人介绍了妈妈，现在轮到你和妈妈说话。',
      contextZh:'你仍是客人，妈妈来到门口。',instructionZh:'向妈妈问好，并询问她在哪里。',entryText:'Hello!',continueText:'Hello!',
      goals:[makeGoal('hello-mum','向妈妈问好','Nice to meet you.','Nice to meet you, too.'),makeGoal('ask-mum','询问妈妈在哪里','Where are you?',"I'm at home.",true)]},
  ];
  pkg.facts = [{id:'mum-home',phase:'visit',textEn:'Mum is at home.',certainty:'simulation',sourceIds:[pkg.sources[0].id]}];
  pkg.outputVocabulary.push('Hello Welcome This is my mum Nice to meet you too Where are I am at home');
  proposal.samples = [{activityId:'first',kind:'normal',inputs:['Hello!','Nice to meet you.','Where are you?'],expected:'学生始终是客人；主人介绍妈妈后，妈妈回应问候与询问。'}];
  return proposal;
}
