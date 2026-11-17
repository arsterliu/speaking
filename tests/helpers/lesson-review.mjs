export function lessonReviewFixture(){
  const specs=[['welcome','打招呼','Hi, Tom.','audio',true,true,[]],['gift','送礼物','This is for you.','audio',true,true,[]],['drink','要一杯水','Water, please.','audio',true,true,[]],['hobby','聊爱好','I like play football.','audio',true,false,['h1']],['invite','邀请一起玩',"Let’s play together.",'text',true,true,[]],['bye','感谢并道别','I have to go.','audio',false,true,[]]];
  const attempts=specs.map(([target,,transcript,inputMode,done,unprompted,helpIds],i)=>({id:`a${i}`,target,transcript,inputMode,informationComplete:done,technicalError:null,
    inputAudioHash:'PRIVATE_HASH',understanding:{private:'PRIVATE_UNDERSTANDING'},goalEvidence:done?[{goalId:target,informationComplete:true,oralEvidence:inputMode==='audio',unprompted,helpIds}]:[]}));
  const state={resultVersion:1,completedGoals:specs.filter(s=>s[4]).map(s=>s[0]),skipped:[],attempts,helpHistory:[{id:'h1',target:'hobby',kind:'starter'},{id:'h2',target:'welcome',kind:'example'}],privateAudits:['PRIVATE_AUDIT'],
    languageReview:{status:'ready',partial:false,items:[{attemptId:'a3',kind:'correction',original:'I like play football.',better:'I like playing football.',explanationZh:'这里可以用 like playing。'}]}};
  const public_view={status:'stopped',title:'到朋友家做客',activityTitle:'到朋友家做客',resultVersion:1,completionEvidence:specs.map(([id,title])=>({id,title})),outcome:{spoken:5,written:1}};
  const feedback=[{attemptId:'a0',status:'succeeded',accuracy:91,fluency:86,referenceText:'Hi, Tom.',scoreVersion:'v1',words:[{word:'Tom',accuracy:82,review:false}]},
    {attemptId:'a1',status:'unknown'},{attemptId:'a2',status:'pending'},{attemptId:'a3',status:'succeeded',accuracy:85,fluency:76,words:[{word:'football',accuracy:54,review:true}]}];
  return {row:{state,public_view},feedback};
}
