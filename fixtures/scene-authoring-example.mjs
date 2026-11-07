// Self-authored example of one complete scenario; production uses selected sources.
export function visitingScene(sources=[{id:'page-1',kind:'self-authored'}]){
  const sourceIds=[sources[0].id],stages=[
    ['arrival','到达与欢迎','客人来到主人家，双方问候并谈论来访。',[
      ['host','guest','Welcome! Come on in, please.','欢迎客人进入'],['guest','host','Thank you! Your home looks lovely.','回应欢迎并称赞'],
      ['host','guest','How are you today?','询问近况'],['guest','host','I am fine, thank you.','回答近况'],
    ]],
    ['drinks','招待饮料','主人招待客人，客人提出自己的选择。',[
      ['host','guest','Would you like a drink?','询问饮料需求'],['guest','host','A cup of tea, please.','选择饮料'],
      ['host','guest','Here you are.','递上饮料'],['guest','host','Thank you very much.','感谢招待'],
    ]],
    ['family','介绍家人与相识','主人介绍妈妈，妈妈和客人互相认识。',[
      ['host','guest','This is my mum.','介绍家人'],['mum','guest','Nice to meet you!','向新朋友问好'],
      ['guest','mum','Nice to meet you, too.','回应问候'],['mum','guest','What is your name?','询问姓名'],
      ['guest','mum','My name is Alice.','介绍姓名'],['mum','guest','Do you like our home?','询问来访感受'],
      ['guest','mum','Yes, I like it very much.','表达来访感受'],['mum','guest','Thank you, Alice.','回应称赞'],
    ]],
    ['tour','参观与交流','主人带客人参观，妈妈加入交流。',[
      ['host','guest','Let me show you my room.','邀请参观'],['guest','host','May I have a look?','礼貌提出请求'],
      ['host','guest','Sure. Go ahead.','回应参观请求'],['mum','guest','These flowers are from our garden.','介绍家中物品'],
      ['guest','mum','They are beautiful!','表达欣赏'],['mum','guest','I am glad you like them.','回应欣赏'],
    ]],
    ['farewell','结束来访与道别','客人准备离开，大家礼貌结束来访。',[
      ['guest','host','It is time to go. Thank you for having me.','结束来访并道谢'],['host','guest','You are welcome. Please come again.','邀请再次来访'],
      ['mum','guest','Goodbye! Have a nice day.','向客人道别'],['guest','mum','Goodbye! See you soon.','回应道别'],
    ]],
  ];
  return{schemaVersion:'oral-scene-package-v1',id:'visiting-friends',sceneId:'visiting-friends',title:'到朋友家做客',description:'从到达到道别，选择一个人物完成连续交流。',versionLabel:'完整情境',published:false,reviewStatus:'development-unreviewed',prerequisiteNoteZh:'已学问候、介绍、饮料和礼貌请求。',sources,facts:[],
    roles:[{id:'host',nameZh:'主人',relationshipZh:'邀请朋友来家中做客，负责接待和介绍。',playable:true},{id:'guest',nameZh:'客人',relationshipZh:'来朋友家做客，参与交流并表达自己的需要。',playable:true},{id:'mum',nameZh:'妈妈',relationshipZh:'主人的妈妈，与来访朋友问候和交流。',playable:true}],
    stages:stages.map(([id,titleZh,contextZh])=>({id,titleZh,contextZh,sourceIds})),
    turns:stages.flatMap(([stageId,,,turns])=>turns.map(([speakerRoleId,addresseeRoleId,text,labelZh],index)=>({id:`${stageId}-${index+1}`,stageId,speakerRoleId,addresseeRoleId,text,sourceIds,
      goal:{labelZh,meaningZh:labelZh,expectedIntent:/^(?:How|What|Do|Would|May)\b/u.test(text)?'question':'answer',help:{keyword:text.split(' ').slice(0,2).join(' '),starter:text.split(' ').slice(0,3).join(' ')}}}))),
    outputVocabulary:[...new Set(stages.flatMap(s=>s[3].flatMap(t=>t[2].toLowerCase().match(/[a-z]+/gu)??[])))],
    fixed:{range:'请围绕这次做客情境，用你所选人物的身份交流。',complete:'你完成了这个角色的做客交流。',skipped:'本次已结束，跳过的交流还可以再练。'},platformTextVersion:'practice-messages-v1'};
}
