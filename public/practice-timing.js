// Browser-local User Timing entries. Attempt ids never leave this short-lived
// map: a score can arrive after the learner has already recorded another turn.
const limit=32;
export function createPracticeTiming(clock=globalThis.performance){
  const waiting=new Map();
  function measure(name,start){
    try{
      if(clock.getEntriesByName(name,'measure').length>=limit)clock.clearMeasures(name);
      clock.measure(name,{start});
    }catch{} // Older User Timing APIs must not affect recording or playback.
  }
  function start(){
    const at=clock.now();
    let transcript=false,playing=false;
    return {
      transcript(){
        if(transcript)return;
        transcript=true;
        measure('speaking.send-to-transcript',at);
      },
      playing(){
        if(playing)return;
        playing=true;
        measure('speaking.send-to-partner',at);
      },
      watchAssessment(attemptId){
        if(!attemptId)return;
        if(waiting.size>=limit)waiting.delete(waiting.keys().next().value);
        waiting.set(attemptId,at);
      }
    };
  }
  function rendered(feedback){
    if(!waiting.size)return;
    for(const {attemptId,status} of feedback??[]){
      if(!waiting.has(attemptId)||status==='pending')continue;
      if(status==='succeeded')measure('speaking.send-to-assessment',waiting.get(attemptId));
      waiting.delete(attemptId);
    }
  }
  return {start,rendered};
}
