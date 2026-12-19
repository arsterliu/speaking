// Only Qwen3 defaults receive Qwen voices; custom models retain their voice.
export function roleVoices(roles=[],config={}) {
  const result=new Map();
  if(!/^qwen3-tts-flash(?:-|$)/u.test(config.ttsModel??''))return result;
  const used=new Set();
  for(const role of [...roles].sort((a,b)=>a.id.localeCompare(b.id))){
    const description=`${role.nameZh} ${role.relationshipZh}`;
    const preferred=/妈妈|母亲|mother|\bmum\b|\bmom\b/iu.test(role.nameZh)?['Serena','Maia','Jennifer']
      :/爸爸|父亲|father|\bdad\b/iu.test(role.nameZh)?['Ethan','Ryan','Aiden']
      :/女孩|女儿|女生|姐姐|妹妹|\bgirl\b|daughter/iu.test(description)?['Bunny','Momo','Bella']
      :['Pip','Mochi','Ethan','Ryan','Aiden','Kai','Moon','Cherry'];
    const voice=preferred.find(v=>!used.has(v))??['Serena','Maia','Jennifer','Bella','Momo'].find(v=>!used.has(v))??config.ttsVoice;
    used.add(voice);result.set(role.id,voice);
  }
  return result;
}

function pcmWave(bytes){
  if(!Buffer.isBuffer(bytes)||bytes.length<44||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE')throw Error('Invalid dialogue audio');
  let format,data;
  for(let offset=12;offset+8<=bytes.length;){
    const size=bytes.readUInt32LE(offset+4),end=offset+8+size;
    if(end>bytes.length)throw Error('Truncated dialogue audio');
    const kind=bytes.toString('ascii',offset,offset+4);
    if(kind==='fmt ')format=bytes.subarray(offset+8,end);
    if(kind==='data')data=bytes.subarray(offset+8,end);
    offset=end+size%2;
  }
  if(!format||format.length<16||format.readUInt16LE(0)!==1||format.readUInt16LE(2)!==1||format.readUInt16LE(14)!==16||!data?.length||data.length%2)throw Error('Unsupported dialogue audio');
  const rate=format.readUInt32LE(4);
  if(![8000,16000,24000,48000].includes(rate)||format.readUInt32LE(8)!==rate*2)throw Error('Invalid dialogue sample rate');
  return {format:format.subarray(0,16),data,rate};
}

// Seconds in the source WAV. At the default 0.75x, a handoff takes 1.2s
// and a stage transition takes 2s. Individual cached lines stay untouched.
function dialogueGap(previous,next,stages){
  const before=stages.get(previous.turnId),after=stages.get(next.turnId);
  if(before&&after&&before!==after)return 1.5;
  const speaker=previous.dialogue?.speakerRoleId,other=next.dialogue?.speakerRoleId;
  if(!speaker||!other)return 0.8;
  if(/[?？]["'”’]?\s*$/u.test(previous.text))return 1.125;
  if(speaker!==other)return 0.9;
  if(/[.!?]\s+\S/u.test(previous.text))return 1.5;
  return previous.text.trim().split(/\s+/u).length>=8?0.825:0.6;
}

// One bounded WAV preserves the authenticated media contract. Timings come
// from the waveform itself, including the pauses between individual voices.
export async function synthesizeRoleSpeech(provider,response,roles,config,signal,script=[]){
  const turns=response.dialogueTurns?.length?response.dialogueTurns:[{text:response.text,dialogue:response.dialogue}];
  const stages=new Map(script.map(turn=>[turn.id,turn.stageId]));
  const voices=config.speechProfile?new Map(Object.entries(config.speechProfile.roles)):roleVoices(roles,config),chunks=[],segments=[];let format,rate,length=0;
  async function synthesize(turn){
    const voice=voices.get(turn.dialogue?.speakerRoleId)??config.ttsVoice;
    const audio=await provider.synthesize({text:turn.text,voice},signal);
    signal.throwIfAborted();
    if(!audio?.bytes?.length)throw Error('Missing dialogue audio');
    return {voice,wav:pcmWave(audio.bytes)};
  }
  function append(index,{voice,wav}){
    const turn=turns[index];
    if(format&&!format.equals(wav.format))throw Error('Mismatched dialogue audio');
    format=wav.format;rate=wav.rate;
    if(index){const pause=Buffer.alloc(Math.round(rate*dialogueGap(turns[index-1],turn,stages))*2);chunks.push(pause);length+=pause.length;}
    const start=length/(rate*2);chunks.push(wav.data);length+=wav.data.length;
    segments.push({index,start,end:length/(rate*2),speakerRoleId:turn.dialogue?.speakerRoleId,voice});
    if(length>8*1024*1024-44)throw Error('Dialogue audio limit');
  }
  // Keep at most two calls in flight per turn. Await both reservations and
  // validate in script order before starting another pair or releasing a lease.
  for(let start=0;start<turns.length;start+=2){
    signal.throwIfAborted();
    const pair=await Promise.allSettled(turns.slice(start,start+2).map(synthesize));
    signal.throwIfAborted();
    for(const [offset,item] of pair.entries()){
      if(item.status==='rejected')throw item.reason;
      append(start+offset,item.value);
    }
  }
  const header=Buffer.alloc(44);header.write('RIFF');header.writeUInt32LE(length+36,4);header.write('WAVEfmt ',8);header.writeUInt32LE(16,16);format.copy(header,20);header.write('data',36);header.writeUInt32LE(length,40);
  return {bytes:Buffer.concat([header,...chunks]),mimeType:'audio/wav',segments};
}
