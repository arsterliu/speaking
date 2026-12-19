// Synthetic revision of the first guest response in visitingScene. The goal
// remains thanking a host and paying a compliment, but the subject changes.
export function arrivalPractice() {
  const thanks = {
    id:'thanks',labelZh:'道谢',terms:['thank you','thanks'],
    hintZh:'别忘了先感谢主人的热情迎接。'
  };
  return {
    points:[thanks,{
      id:'compliment',labelZh:'称赞主人的家',terms:['your home looks lovely','what a beautiful house'],
      hintZh:'想想刚进门看到了什么，再夸一夸主人的家。'
    }],
    alternatives:['Thanks! What a beautiful house!'],
    variation:{
      id:'garden-flowers',titleZh:'主人展示鲜花',contextZh:'主人在门口迎接你，给你看刚采的花。',
      prompt:'Welcome! Look at the flowers I picked today.',
      meaningZh:'谢谢主人的欢迎，再称赞这些花。',example:'Thank you! Your flowers are beautiful.',
      help:{keyword:'thanks; flowers',starter:'Thank you! Your'},
      points:[{...thanks},{
        id:'compliment',labelZh:'称赞鲜花',terms:['your flowers are beautiful','these flowers are gorgeous'],
        hintZh:'主人给你看了什么？再夸夸这些花。'
      }],
      alternatives:['Thanks! These flowers are gorgeous.']
    }
  };
}
