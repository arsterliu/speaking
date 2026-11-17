// A tentative transcript is never a completed attempt or goal evidence.
export function pendingTranscript(row,now=Date.now()){
  const item=row.public_view?.pendingTranscript;
  return row.lease_id&&new Date(row.lease_until).getTime()>now&&row.state?.status==='active'
    &&item?.revision===row.state.revision&&typeof item.requestId==='string'&&typeof item.text==='string'&&item.text.length<=2000?item:null;
}
export function createTranscriptProgress(database,kind){
  const table=kind==='preview'?'authoring_previews':kind==='learning'?'learning_sessions':null;
  if(!table)throw Error('Invalid transcript scope');
  return async(id,lease,value)=>{
    if(typeof value.text!=='string'||!value.text.trim()||value.text.length>2000)return;
    await database.query(`UPDATE speaking.${table} SET public_view=jsonb_set(COALESCE(public_view,'{}'::jsonb),'{pendingTranscript}',$3::jsonb)
      WHERE id=$1 AND lease_id=$2 AND lease_until>now() AND state->>'status'='active' AND (state->>'revision')::int=$4`,
    [id,lease,JSON.stringify({requestId:value.requestId,revision:value.revision,text:value.text}),value.revision]);
  };
}
