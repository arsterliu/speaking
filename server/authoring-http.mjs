import { assessReview } from './authoring-review-evidence.mjs';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { requireValue, fault } from './errors.mjs';
import { validateProposal, validateUnderstanding, validateReview } from './authoring-contract.mjs';
import { prepareGeneratedPackage } from './platform-practice-texts.mjs';

const packageExample = JSON.parse(await readFile(new URL('../fixtures/oral-authoring-example.json', import.meta.url), 'utf8'));
export async function authoringValidationSample(vision) {
  const sources = [{ id: 'page-1', kind: 'self-authored', page: 1 }];
  const pkg = prepareGeneratedPackage(JSON.parse(JSON.stringify(packageExample).replaceAll('self-1', 'page-1')));
  const assumptions=['电话伙伴在教室里阅读是明确的教学模拟，不作为教材插图事实。'];
  const understanding={summary:'自编材料给出机器人画画的事实，并用电话情境模拟询问伙伴的位置与动作。',facts:pkg.facts.map(f=>({text:f.textEn,sourceId:'page-1',certainty:f.certainty})),questions:[],assumptions};
  const proposal = { schemaVersion: 'course-proposal-v1', title: '自编教室验证', description: '独立平台样本，不含机构内容', objectives: pkg.tasks.flatMap(t=>t.goals.map(g=>g.labelZh)), learnerNotes: '小学三至四年级，能理解简单现在进行时，练习描述动作和主动提问。', assumptions, activities: [{ id: 'classroom', title: '教室电话', type: 'dialogue', minutes: 10, prerequisites: [], package: pkg }], samples: [
    { activityId: 'classroom', kind: 'normal', inputs: ['The robot is drawing.','Where are you?','What are you doing?'], expected: '描述机器人动作，并主动询问伙伴位置和动作；问句得到对应伙伴回答。' },
    { activityId: 'classroom', kind: 'negative', inputs: ['I like bananas.'], expected: '偏离本课目标，保持当前目标并提供澄清或范围引导，不计为完成。' },
    { activityId: 'classroom', kind: 'help', inputs: ['请给我完整示范。'], expected: '提供当前目标的学生表达范本，不代替学生完成目标。' },
  ] };
  const input = { sources, pages: [{ sourceId: 'page-1', text: 'Self-authored source fact: The robot is drawing. Explicit teaching simulation for the phone dialogue: The partner is in the classroom. The partner is reading. These partner details are simulated teaching information, not facts inferred from the attached independent vision-test colour card.', hasImage: vision }], requirements: { ageNotes:'小学三至四年级',abilityNotes:'能理解简单现在进行时，需要练习主动提问。',goal: '描述机器人动作，主动询问电话伙伴在哪里和在做什么。', minutes: 10 }, understanding, proposal };
  const images = vision ? [{ sourceId: 'page-1', bytes: await sharp({ create: { width: 128, height: 128, channels: 3, background: '#ff0000' } }).png().toBuffer() }] : [];
  const checkVision=(use,result)=>{ if (vision) requireValue(/\bred\b|红/iu.test(use==='generate'?result.assumptions.join(' '):result.summary), 'AUTHORING_VALIDATION_VISION', '图像验证未得到预期颜色。'); };
  return { kind:'platform-self-authored-v2',input, images, visionProbe:vision, checkVision, validator: use => result => {
    if (use === 'understand') validateUnderstanding(result, sources);
    else if (use === 'generate') validateProposal(result, sources, { generated: true });
    else { const review=assessReview(validateReview(result),proposal); if(!review.ready)throw Object.assign(fault('AUTHORING_VALIDATION_REVIEW','平台样本未通过复核。'),{validationReviewIssues:review.issues}); }
    checkVision(use,result);
    return{hasQuestions:use==='understand'&&result.questions.length>0};
  } };
}
// The course workflow validates course content. The legacy visual probe is a
// separate diagnostic and must not supply a colour card or canned stage outputs.
export async function authoringWorkflowSample() {
  const { input } = await authoringValidationSample(false);
  const { sources, requirements } = input;
  return {
    kind:'platform-course-workflow-v3',
    input:{ sources, requirements, pages:[{
      sourceId:'page-1',
      text:'Self-authored source fact: The robot is drawing. Explicit teaching simulation for the phone dialogue: The partner is in the classroom. The partner is reading. These partner details are simulated teaching information, not source facts.',
      hasImage:false,
    }] },
    images:[],
  };
}
export async function authoringHttp({ req, res, path, login, service, art, models, tenants, selected, json, bodyOf, rate }) {
  if (/^\/api\/platform\/authoring-models(?:\/|$)/u.test(path)) {
    const suffix = path.slice('/api/platform/authoring-models'.length).replace(/^\//u, '');
    // Models service independently checks platform access for every operation.
    const respond = async promise => { json(res, await promise); return true; };
    if (!['GET','HEAD'].includes(req.method)) await rate(req, 'authoring-config', 30, login.actorId);
    if (!suffix && req.method === 'GET') return respond(models.list(login.actorId));
    if (!suffix && req.method === 'POST') return respond(models.save(login.actorId, await bodyOf(req)));
    if (/^[0-9a-f-]{36}$/iu.test(suffix) && req.method === 'PUT') return respond(models.edit(login.actorId,suffix,await bodyOf(req)));
    if (suffix === 'policy' && req.method === 'PUT') return respond(models.updatePolicy(login.actorId, await bodyOf(req)));
    if (suffix === 'usage' && req.method === 'GET') return respond(models.usage(login.actorId));
    const timeout=/^([^/]+)\/timeout$/u.exec(suffix);
    if(timeout&&req.method==='PUT')return respond(models.setTimeoutSeconds(login.actorId,timeout[1],await bodyOf(req)));
    const imageTest=/^image-tests\/([^/]+)$/u.exec(suffix);
    if(imageTest&&req.method==='GET')return respond(models.imageTestStatus(login.actorId,imageTest[1]));
    const imageStart=/^([^/]+)\/validate-image$/u.exec(suffix);
    if(imageStart&&req.method==='POST')return respond(models.validateImage(login.actorId,imageStart[1],await bodyOf(req)));
    const workflow=/^workflow-tests\/([^/]+)$/u.exec(suffix);
    if(workflow&&req.method==='GET')return respond(models.workflowStatus(login.actorId,workflow[1]));
    const workflowStart=/^([^/]+)\/validate-workflow$/u.exec(suffix);
    if(workflowStart&&req.method==='POST'){
      await models.list(login.actorId);
      const input=await bodyOf(req),sample=await authoringWorkflowSample();
      return respond(models.validateWorkflow(login.actorId,workflowStart[1],input,sample));
    }
    const reconcile = /^usage\/([^/]+)\/reconcile$/u.exec(suffix);
    if(reconcile && req.method==='POST') return respond(models.reconcile(login.actorId,reconcile[1],await bodyOf(req)));
    const item = /^([^/]+)\/(validate|activate|revoke)$/u.exec(suffix);
    if (item && req.method === 'POST') {
      const input = await bodyOf(req);
      if (item[2] === 'revoke') return respond(models.revoke(login.actorId, item[1]));
      if (item[2] === 'activate') return respond(models.activate(login.actorId, item[1], input.purpose));
      // Check authorization before preparing a validation sample or resolving keys.
      await models.list(login.actorId); const c = await models.connection(item[1]), sample = await authoringValidationSample(c.vision);
      return respond(models.validate(login.actorId, item[1], input.purpose, input, sample, sample.validator(input.purpose)));
    }
    throw fault('NOT_FOUND', '没有这个模型配置入口。', 404);
  }
  const match = /^\/api\/(platform|org\/([^/]+)|teach\/([^/]+))\/authoring(?:\/(.*))?$/u.exec(path); if (!match) return false;
  const tenant = match[2] ?? match[3] ?? null, actor = login.actorId, suffix = match[4] ?? '';
  if (tenant) {
    requireValue(await selected(login) === tenant && req.headers['x-tenant-id'] === tenant, 'TENANT_SELECTION_CHANGED', '当前机构已切换，请刷新页面。', 409);
    const ctx = await tenants.getAccess(actor, tenant);
    requireValue((match[2] ? ['org_owner','org_admin'] : ['teacher']).some(role => ctx.membership.roles.includes(role)), 'AUTHORING_FORBIDDEN', '当前身份不能进入这个工作台。', 403);
  }
  const d = /^drafts\/([^/]+)(?:\/(preview))?$/u.exec(suffix);
  let previewInput;
  if(d?.[2]&&req.method==='POST') {
    previewInput=await bodyOf(req,12*1024*1024);
    // The simulation transports status/access reads through POST. Background
    // polling must not exhaust the budget used by creation and student turns.
    const reading=Boolean(previewInput?.previewId)&&['get','access'].includes(previewInput.action??'get');
    await rate(req,reading?'authoring-preview-read':'authoring-write',reading?180:40,actor);
  }else if (!['GET','HEAD'].includes(req.method)) await rate(req, suffix.includes('/art')?'authoring-art-write':'authoring-write', suffix.includes('/art')?120:40, actor);
  const respond = async (promise, status = 200) => { json(res, await promise, status); return true; };
  const artRoute=/^drafts\/([^/]+)\/art(?:\/assets\/([^/]+))?$/u.exec(suffix);
  if(artRoute){
    if(artRoute[2]&&req.method==='GET'){const value=await art.asset(actor,tenant,artRoute[1],artRoute[2]);res.writeHead(200,{'Content-Type':value.mimeType,'Content-Length':value.bytes.length,'Cache-Control':'no-store'});res.end(value.bytes);return true;}
    if(!artRoute[2]&&req.method==='GET')return respond(art.get(actor,tenant,artRoute[1]));
    if(!artRoute[2]&&req.method==='POST')return respond(art.action(actor,tenant,artRoute[1],await bodyOf(req,28*1024*1024)));
  }
  if (!suffix && req.method === 'GET') return respond(service.list(actor, tenant));
  if (!suffix && req.method === 'POST') return respond(service.create(actor, tenant, await bodyOf(req, 16384)), 202);
  const item = /^([^/]+)(?:\/(resume|cancel|adopt|budget))?$/u.exec(suffix);
  if (item) {
    if (!item[2] && req.method === 'GET') return respond(service.get(actor, tenant, item[1]));
    if (item[2]==='budget' && req.method==='PUT') return respond(service.updateBudget(actor,tenant,item[1],await bodyOf(req)));
    if (item[2] && item[2]!=='budget' && req.method === 'POST') return respond(service[item[2]](actor, tenant, item[1], await bodyOf(req)));
  }
  if (d && !d[2] && req.method === 'GET') return respond(service.getDraft(actor, tenant, d[1]));
  if (d && d[2] && req.method === 'GET') return respond(service.previewStatus(actor, tenant, d[1]));
  if (d && d[2] && req.method === 'POST') return respond(service.preview(actor, tenant, d[1], previewInput));
  const media=/^drafts\/([^/]+)\/previews\/([^/]+)\/media\/([^/]+)$/u.exec(suffix);
  if(media&&req.method==='GET'){
    const value=await service.previewMedia(actor,tenant,media[1],media[2],media[3]);
    res.writeHead(200,{'Content-Type':value.mimeType,'Content-Length':value.bytes.length,'Cache-Control':'no-store'});res.end(value.bytes);return true;
  }
  throw fault('NOT_FOUND', '没有这个课程制作入口。', 404);
}
