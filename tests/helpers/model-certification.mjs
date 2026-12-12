import {createAuthoringModels} from '../../server/authoring-models.mjs';
// Test setup only. Production certification runs the complete workflow.
export function createFixtureModels(database,options){
  const models=createAuthoringModels(database,options),results=new Map();
  return Object.assign(models,{async certifyFixture(actor,id,use,request,sample,validator){
    if(results.has(request.requestId))return results.get(request.requestId);
    const c=await database.transaction(tx=>models.beginCall(tx,{id:request.requestId,connectionId:id,purpose:use,actor,validation:true}));
    const r=await models.execute(c,use,sample.input,sample.images??[],undefined,{validation:true});validator(r.data);
    await models.finishCall(request.requestId,'succeeded',r.tokens);
    await database.query('INSERT INTO speaking.authoring_validations(connection_id,purpose,call_id,passed) VALUES($1,$2,$3,true) ON CONFLICT(connection_id,purpose) DO UPDATE SET call_id=$3,passed=true',[id,use,request.requestId]);
    const result={passed:true,status:'succeeded',callId:request.requestId,actualCny:null};results.set(request.requestId,result);return result;
  }});
}
