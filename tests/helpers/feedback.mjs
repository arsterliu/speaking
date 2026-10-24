import { randomUUID } from 'node:crypto';
import { waveFromPcm } from '../../server/pronunciation-assessment.mjs';
import { inputAudioHash } from '../../server/audio.mjs';
import { loadTencentConfig } from '../../server/pronunciation-tencent.mjs';
export const syntheticAudio={mimeType:'audio/wav',base64:waveFromPcm(Buffer.alloc(3200)).toString('base64')};
export const syntheticConfig=()=>loadTencentConfig({TENCENT_SOE_APP_ID:'100000001',TENCENT_SOE_SECRET_ID:'synthetic-only',TENCENT_SOE_SECRET_KEY:'synthetic-only',TENCENT_SOE_UNIT_PRICE:'0.005'});
export function syntheticResult({apples=86.8,bananas=79.4}={}) {
  return {status:'assessed',issues:[],endReason:'session-stopped',segments:[{text:'I like apples and bananas.',offset:0,duration:1000000,accuracy:80,fluency:88,
    words:[['I',80],['like',85],['apples',apples],['and',80],['bananas',bananas]].map(([word,accuracy])=>({word,accuracy,offset:null,duration:null,errorType:null,phonemes:[]}))}]};
}
// Explicit synthetic fixture: no real microphone, ASR or external request.
export async function insertSyntheticAttempt(database,tenantId,sessionId,{text='I like apples and bananas.',audio=syntheticAudio,attempt={}}={}) {
  const row=(await database.query('SELECT state,public_view FROM speaking.learning_sessions WHERE tenant_id=$1 AND id=$2',[tenantId,sessionId])).rows[0];
  const id=randomUUID();row.state.attempts.push({id,inputMode:'audio',transcript:text,inputAudioHash:inputAudioHash(audio),technicalError:null,informationComplete:true,understanding:{intent:'answer'},response:{source:'fixed',text:'Okay.',fallbackReason:null},...attempt});
  row.public_view.outcome.spoken++;row.public_view.conversation.push({id,role:'user',text,inputMode:'audio'});
  await database.query('UPDATE speaking.learning_sessions SET state=$3::jsonb,public_view=$4::jsonb WHERE tenant_id=$1 AND id=$2',[tenantId,sessionId,JSON.stringify(row.state),JSON.stringify(row.public_view)]);
  return {attemptId:id,audio};
}
