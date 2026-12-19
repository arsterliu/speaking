import test from 'node:test';
import assert from 'node:assert/strict';
import {singleWorkspace,usesLearningShell,pageRecovery} from '../public/workspace-design.js';

test('首次登录和密码重置后先改密码，改完才选择机构',()=>{
  for(const roles of [['student'],['teacher'],['org_owner']]){
    const ctx={memberships:[{tenant:{id:'alpha'},membership:{roles}}],mustChangePassword:true};
    assert.deepEqual(singleWorkspace(ctx),{tenantId:null,path:'/account'});
    assert.equal(singleWorkspace({...ctx,mustChangePassword:false}).tenantId,'alpha');
  }
});

test('login destination only bypasses the picker for an unambiguous institution workspace',()=>{
  const membership=(id,roles)=>({tenant:{id},membership:{roles}});
  assert.deepEqual(singleWorkspace({memberships:[membership('alpha',['student'])]}),{tenantId:'alpha',path:'/learn'});
  assert.deepEqual(singleWorkspace({memberships:[membership('alpha',['teacher'])]}),{tenantId:'alpha',path:'/workspaces?area=teach'});
  assert.deepEqual(singleWorkspace({memberships:[membership('alpha',['org_owner','org_admin'])]}),{tenantId:'alpha',path:'/workspaces?area=org'});
  assert.equal(singleWorkspace({memberships:[membership('alpha',['org_owner','teacher'])]}),null);
  assert.equal(singleWorkspace({memberships:[membership('alpha',['student']),membership('beta',['student'])]}),null);
  assert.equal(singleWorkspace({isPlatformAdmin:true,memberships:[membership('alpha',['student'])]}),null);
  assert.equal(singleWorkspace({memberships:[]}),null);
  assert.deepEqual(singleWorkspace({memberships:[],guardianLinks:[{id:'child'}]}),{tenantId:null,path:'/learn?view=children'});
  assert.equal(singleWorkspace({memberships:[membership('alpha',['student'])],guardianLinks:[{id:'child'}]}),null);
});

test('student settings keep their shell without turning mixed-role accounts into student mode',()=>{
  const membership=roles=>({membership:{roles}});
  const student={memberships:[membership(['student']),membership(['student'])]};
  assert.equal(usesLearningShell(student,'/account'),true);
  assert.equal(usesLearningShell(student,'/workspaces'),true);
  assert.equal(usesLearningShell(student,'/admin'),false);
  assert.equal(usesLearningShell({memberships:[membership(['student']),membership(['teacher'])]},'/account'),false);
  assert.equal(usesLearningShell({...student,isPlatformAdmin:true},'/account'),false);
  assert.equal(usesLearningShell({memberships:[]},'/workspaces'),false);
  assert.equal(usesLearningShell({memberships:[],guardianLinks:[{id:'child'}]},'/account'),true);
});

test('page recovery does not suggest replaying writes or retrying forbidden content',()=>{
  assert.equal(pageRecovery({status:403}).retry,false);
  assert.equal(pageRecovery({status:404}).retry,false);
  assert.equal(pageRecovery({code:'TENANT_SELECTION_CHANGED'}).retry,true);
  assert.equal(pageRecovery({message:'网络暂时无法连接'}).detail,'网络暂时无法连接');
});
