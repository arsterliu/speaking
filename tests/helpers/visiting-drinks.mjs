import {visitingScene} from '../../fixtures/scene-authoring-example.mjs';

// Only the relevant four turns from the lesson. The rest is synthetic.
export function visitingDrinks() {
  const scene = visitingScene();
  for (const role of scene.roles) role.nameZh = {host:'Aiwen（主人）', guest:'Nikki（客人）', mum:'Aiwen的妈妈'}[role.id];
  const drinks = [
    ['Can I get you a drink?', '询问饮料需求', '询问Nikki是否需要饮料。', 'drink', 'Can I get'],
    ['Oh, yes, please. Thanks.', '接受招待', '礼貌接受饮料并感谢Aiwen。', 'yes; please; thanks', 'Oh, yes'],
    ['Water or tea?', '询问饮料选择', '请Nikki在水和茶之间选择。', 'water; tea', 'Water or'],
    ['A cup of tea, please. Your home looks nice.', '选择茶并称赞', '礼貌选择一杯茶，并称赞Aiwen的家。', 'tea; please; home', 'A cup of tea']
  ];
  const lines = scene.turns.filter(turn => turn.stageId === 'drinks');
  for (const [i, [text, labelZh, meaningZh, keyword, starter]] of drinks.entries()) {
    lines[i].text = text;
    lines[i].goal = {labelZh, meaningZh, expectedIntent:i % 2 ? 'answer' : 'question', help:{keyword, starter}};
  }
  scene.outputVocabulary.push(...drinks.flatMap(([text]) => text.toLowerCase().match(/[a-z]+/gu)));
  return scene;
}
