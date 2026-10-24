export function withInvitation(source) {
  const data = structuredClone(source);
  const template = data.tasks[0];
  const invite = { ...structuredClone(template.goals[0]), id: 'invite-home', labelZh: '邀请到家', meaningZh: '邀请朋友来家里',
    completionCheck: { speechAct: 'request', concepts: [
      { id: 'action', terms: ['invite', 'bring', 'ask', 'come', 'join', 'welcome', 'let', 'have', 'get'] },
      { id: 'guests', terms: ['friend', 'friends', 'them', 'they', 'colleagues', 'coworkers', 'pals', 'everyone'] },
      { id: 'destination', terms: ['home', 'house', 'place', 'here', 'over', 'flat', 'apartment'] }
    ] },
    demoRules: [{ all: ['invite', 'friends', 'home'] }], demoFullRules: [{ all: ['invite', 'your', 'friends', 'home'] }],
    help: { instruction: '邀请朋友到家。', keyword: 'home', starter: 'Invite...', example: 'Invite your friends home.' },
    clarification: { prompt: 'Home or work?', meaningZh: '邀请未指明地点', continuationMeaningZh: '补全来家里',
      demoRules: [{ exact: 'invite your friends' }], continuationRules: [{ exact: 'home' }] } };
  const together = { ...structuredClone(invite), id: 'together', labelZh: '一起办派对', meaningZh: '一起办一个派对', clarification: undefined,
    completionCheck: { speechAct: 'proposal', concepts: [
      { id: 'activity', terms: ['party', 'parties', 'celebrate', 'celebrating', 'celebration', 'get-together', 'gathering'] },
      { id: 'shared', terms: ['we', 'us', 'our', "let's", 'together', 'all', 'everyone', 'everybody', 'one', 'single'] }
    ] },
    demoRules: [{ all: ['one', 'big', 'party'] }], demoFullRules: [{ all: ['we', 'can', 'have', 'one', 'big', 'party'] }],
    help: { instruction: '一起办派对。', keyword: 'party', starter: 'We can...', example: 'We can have one big party.' } };
  data.tasks.push({ ...structuredClone(template), id: 'invite', type: 'invite', titleZh: '邀请任务', phase: 'invitation', entryText: 'Okay.', goals: [invite, together] });
  data.outputVocabulary.push('home', 'or', 'work', 'invite', 'your', 'friends', 'we', 'can', 'have', 'one', 'big', 'party');
  return data;
}
