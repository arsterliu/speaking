import {randomUUID} from 'node:crypto';
import {requireValue} from './errors.mjs';
import {uuid,shape} from './authoring-contract.mjs';
import {createCourseArtStore,compressCourseArt,validateArtLimits} from './course-art-files.mjs';
import {courseArtSlots,courseArtManifest} from './course-art-manifest.mjs';
import {generateCodexArt} from './course-art-codex.mjs';
import {courseArtStyles,resolveArtStyle,matchesArtSlot,artBindingStyle,artGroupState} from './course-art-description.mjs';
import {effectiveDraftArtSettings,frozenArtStates} from './curriculum-art-settings.mjs';
import {assessReview} from './authoring-review-evidence.mjs';
import {courseArtPreparation} from './course-art-preparation.mjs';

export function createCourseArt(database,{publication,models,store=createCourseArtStore(),generate=generateCodexArt,autoRun=true}={}){
  let working=null,closed=false;const controls=new Map();
  const access=async(tx,actor,tenant,id,write=false)=>{
    const d=await publication.artAccess(tx,actor,tenant,id,write);
    const settings=await effectiveDraftArtSettings(tx,d,{lock:write});
    if(settings.curriculum)settings.curriculum.canConfigure=!!d.canEdit&&(d.artManager||!!(await tx.query('SELECT 1 FROM speaking.authoring_plans WHERE id=$1 AND created_by=$2',[settings.curriculum.planId,actor])).rows.length);
    if(write&&settings.curriculum)requireValue(!frozenArtStates.includes(d.approval),'COURSE_UNDER_REVIEW','本修订已进入审核或发布流程，请先回到工作稿再修改图片。',409);
    return{...d,artStyleId:settings.styleId,artCurriculum:settings.curriculum};
  };
  const current=(d,input)=>requireValue(d.revision===input.revision,'ART_CHANGED','课程已变化，请刷新后操作。',409);
  const slotFor=(d,key)=>{const slot=courseArtSlots(d.proposal,d.artStyleId).find(s=>s.key===key);requireValue(slot,'ART_CHANGED','图片对应的场景或角色已变化，请刷新。',409);return slot;};
  async function view(tx,d){
    const manifest=await courseArtManifest(tx,d),slots=courseArtSlots(d.proposal,d.artStyleId),{prompt,...style}=resolveArtStyle(d.artStyleId);
    const rows=(await tx.query('SELECT * FROM speaking.course_art_slots WHERE draft_id=$1',[d.id])).rows;
    const assets=(await tx.query('SELECT id,slot_key,fingerprint,bytes,width,height,origin FROM speaking.course_art_assets WHERE draft_id=$1 ORDER BY created_at DESC LIMIT 300',[d.id])).rows;
    const jobs=(await tx.query('SELECT id,slot_key,fingerprint,status,message,asset_id FROM speaking.course_art_jobs WHERE draft_id=$1 ORDER BY created_at DESC LIMIT 100',[d.id])).rows;
    return{revision:d.revision,preparation:await courseArtPreparation(tx,d,{manifest}),editable:d.canEdit&&!(d.artCurriculum?frozenArtStates:['pending','published']).includes(d.approval),curriculum:d.artCurriculum,style,styles:courseArtStyles.map(({prompt,...style})=>style),limits:manifest.limits,manifest,slots:slots.map(({description,generationContext,legacyFingerprint,styleFingerprints,...s})=>{
      const original=slots.find(slot=>slot.key===s.key);
      const row=rows.find(r=>r.slot_key===s.key&&artBindingStyle(original,r));
      const activity=manifest.activities[s.activityId];
      return{...s,groupState:artGroupState(original,rows),adoptedId:row?.asset_id??null,adopted:s.kind==='avatar'?activity?.avatars[s.roleId]??null:activity?.background??null,needsStyleUpdate:!!row?.asset_id&&artBindingStyle(original,row)!==d.artStyleId,skipped:row?.skipped??false,candidates:assets.filter(a=>matchesArtSlot(original,a,slots)).slice(0,6),jobs:jobs.filter(j=>matchesArtSlot(original,j,slots)).slice(0,3)};
    })};
  }
  async function dirty(tx,d){await tx.query("UPDATE speaking.authoring_reviews SET state='invalidated' WHERE draft_id=$1 AND state='approved'",[d.id]);await tx.query("UPDATE speaking.authoring_drafts SET approval='unreviewed',updated_at=now() WHERE id=$1",[d.id]);}
  async function persist(tx,d,slot,image,origin){
    const key=await store.put(image.bytes),id=randomUUID();
    try{await tx.query('INSERT INTO speaking.course_art_assets(id,draft_id,slot_key,fingerprint,storage_key,bytes,width,height,kind,origin) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[id,d.id,slot.key,slot.fingerprint,key,image.bytes.length,image.width,image.height,slot.kind,origin]);}catch(e){await store.remove(key);throw e;}
    return id;
  }
  async function get(actor,tenant,id){return database.transaction(async tx=>view(tx,await access(tx,actor,tenant,id)));}
  async function action(actor,tenant,id,input){
    const fields={style:['styleId'],settings:['limits'],generate:['slotKey','requestId'],upload:['slotKey','base64'],adopt:['slotKey','assetId','expectedAssetId','groupState'],skip:['slotKey','expectedAssetId','groupState'],cancel:['slotKey'],confirm:['decisions']}[input?.action];
    requireValue(fields,'ART_INVALID','图片操作无效。');shape(input,['action','revision','expectedStyleId',...fields]);
    const result=await database.transaction(async tx=>{
      const d=await access(tx,actor,tenant,id,true);current(d,input);
      if(['style','settings'].includes(input.action))requireValue(!d.artCurriculum,'ART_INHERITED','本小节继承整门课程的图片设置，请到课程设置统一调整。',409);
      if(input.expectedStyleId!==undefined||input.action==='style')requireValue(input.expectedStyleId===d.artStyleId,'ART_CHANGED','课程画风已变化，请刷新后再操作。',409);
      if(input.action==='confirm'){
        const slots=courseArtSlots(d.proposal,d.artStyleId),groups=new Map(slots.map(s=>[s.fingerprint,s]));
        requireValue(Array.isArray(input.decisions)&&input.decisions.length===groups.size,'ART_INVALID','请为每张配图选择图片或明确暂不配图。');
        const rows=(await tx.query('SELECT * FROM speaking.course_art_slots WHERE draft_id=$1',[id])).rows,seen=new Set(),changes=[];
        const {limits}=await courseArtManifest(tx,d);
        for(const decision of input.decisions){
          shape(decision,['slotKey','assetId','expectedAssetId','groupState']);
          const slot=slotFor(d,decision.slotKey);
          requireValue(!seen.has(slot.fingerprint),'ART_INVALID','共用图片只需确认一次。');seen.add(slot.fingerprint);
          requireValue(decision.groupState===artGroupState(slot,rows),'ART_CHANGED','配图选择已变化，请刷新后重新确认。',409);
          const row=rows.find(r=>r.slot_key===slot.key&&artBindingStyle(slot,r));
          requireValue((row?.asset_id??null)===(decision.expectedAssetId??null),'ART_CHANGED','已采用图片发生变化，请刷新后重新确认。',409);
          let asset=null;
          if(decision.assetId!==null){
            asset=(await tx.query('SELECT * FROM speaking.course_art_assets WHERE id=$1 AND draft_id=$2',[uuid(decision.assetId),id])).rows[0];
            // Current adopted art may deliberately retain an older course style.
            const retained=asset&&row?.asset_id===asset.id&&artBindingStyle(slot,row);
            requireValue(asset&&asset.kind===slot.kind&&(retained||matchesArtSlot(slot,asset,slots))&&asset.bytes<=limits[slot.kind==='avatar'?'avatarKB':'backgroundKB']*1024,'ART_CHANGED','所选图片已失效或超出大小限制，请重新选择。',409);
          }
          changes.push({slot,asset});
        }
        for(const {slot,asset}of changes)for(const use of slot.uses)await tx.query('INSERT INTO speaking.course_art_slots(draft_id,slot_key,fingerprint,asset_id,skipped) VALUES($1,$2,$3,$4,$5) ON CONFLICT(draft_id,slot_key) DO UPDATE SET fingerprint=$3,asset_id=$4,skipped=$5',[id,use.key,asset?.fingerprint??slot.fingerprint,asset?.id??null,!asset]);
        const skipped=changes.filter(c=>!c.asset).map(c=>c.slot.fingerprint);
        if(skipped.length)await tx.query("UPDATE speaking.course_art_jobs SET status='failed',automatic_disabled=true,message='已选择暂不配图，未发送生成请求。',updated_at=now() WHERE draft_id=$1 AND automatic AND status='queued' AND fingerprint=ANY($2::text[])",[id,skipped]);
        await dirty(tx,d);
      }else if(input.action==='style'){
        requireValue(typeof input.styleId==='string','ART_STYLE_INVALID','请选择有效的配图画风。');
        const style=resolveArtStyle(input.styleId);
        if(style.id===d.artStyleId)return view(tx,d);
        requireValue(!(await tx.query("SELECT 1 FROM speaking.course_art_jobs WHERE draft_id=$1 AND status IN ('queued','running') LIMIT 1",[id])).rows.length,'ART_BUSY','请先等待或停止本课生图，再切换画风。',409);
        await tx.query('INSERT INTO speaking.course_art_settings(draft_id,style_id) VALUES($1,$2) ON CONFLICT(draft_id) DO UPDATE SET style_id=$2',[id,style.id]);
        d.artStyleId=style.id;await dirty(tx,d);
      }else if(input.action==='settings'){
        const limits=validateArtLimits(input.limits),manifest=await courseArtManifest(tx,d);
        const tooLarge=Object.values(manifest.activities).some(a=>a.background?.bytes>limits.backgroundKB*1024||Object.values(a.avatars).some(x=>x.bytes>limits.avatarKB*1024));
        requireValue(!tooLarge,'ART_LIMIT_CONFLICT','已有采用的图片超过新上限，请先移除或替换这些图片。',409);
        await tx.query('INSERT INTO speaking.course_art_settings(draft_id,avatar_kb,background_kb) VALUES($1,$2,$3) ON CONFLICT(draft_id) DO UPDATE SET avatar_kb=$2,background_kb=$3',[id,limits.avatarKB,limits.backgroundKB]);await dirty(tx,d);
      }else{
        const slot=slotFor(d,input.slotKey);
        if(input.action==='generate'){
          const jobId=uuid(input.requestId),existing=(await tx.query('SELECT * FROM speaking.course_art_jobs WHERE id=$1',[jobId])).rows[0];
          if(existing){requireValue(existing.draft_id===id&&existing.slot_key===slot.key&&existing.actor_id===actor&&existing.revision===d.revision,'ART_CHANGED','操作编号已用于其他请求。',409);return view(tx,d);}
          requireValue(!(await tx.query("SELECT id FROM speaking.course_art_jobs WHERE draft_id=$1 AND (slot_key=$2 OR fingerprint=$3) AND status IN ('queued','running')",[id,slot.key,slot.fingerprint])).rows.length,'ART_BUSY','这张共用图片正在生成，请等待结果或先停止。',409);
          await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`course-art-queue:${actor}`]);
          requireValue((await tx.query("SELECT count(*)::int n FROM speaking.course_art_jobs WHERE actor_id=$1 AND status IN ('queued','running')",[actor])).rows[0].n<80,'ART_QUEUE_FULL','待生成图片较多，请等待现有任务完成后再添加。',429);
          const service=await models?.imageConnection(tx);
          await tx.query("INSERT INTO speaking.course_art_jobs(id,draft_id,actor_id,tenant_id,revision,slot_key,fingerprint,status,connection_id) VALUES($1,$2,$3,$4,$5,$6,$7,'queued',$8)",[jobId,id,actor,tenant,d.revision,slot.key,slot.fingerprint,service?.id??null]);
        }else if(input.action==='upload'){
          requireValue(typeof input.base64==='string'&&input.base64.length<=28_000_000&&/^[A-Za-z0-9+/]+={0,2}$/u.test(input.base64),'ART_FILE_INVALID','上传图片无效或过大。');
          const {limits}=await courseArtManifest(tx,d),image=await compressCourseArt(Buffer.from(input.base64,'base64'),slot.kind,limits);
          await persist(tx,d,slot,image,'upload');
        }else if(input.action==='adopt'||input.action==='skip'){
          const slots=courseArtSlots(d.proposal,d.artStyleId),rows=(await tx.query('SELECT * FROM speaking.course_art_slots WHERE draft_id=$1',[id])).rows;
          const row=rows.find(r=>r.slot_key===slot.key),adopted=row&&artBindingStyle(slot,row)?row.asset_id:null;
          requireValue((adopted??null)===(input.expectedAssetId??null),'ART_CHANGED','已采用图片发生变化，请刷新后再确认。',409);
          if(slot.reuseCount>1)requireValue(input.groupState===artGroupState(slot,rows),'ART_CHANGED','共用图片已变化，请刷新后再确认。',409);
          let asset=null;
          if(input.action==='adopt'){
            asset=(await tx.query('SELECT * FROM speaking.course_art_assets WHERE id=$1 AND draft_id=$2',[uuid(input.assetId),id])).rows[0];
            const {limits}=await courseArtManifest(tx,d);
            requireValue(asset&&asset.kind===slot.kind&&matchesArtSlot(slot,asset,slots)&&asset.bytes<=limits[slot.kind==='avatar'?'avatarKB':'backgroundKB']*1024,'ART_LIMIT_CONFLICT','图片不存在、内容已变化或超出当前大小限制，请重新准备。',409);
          }
          for(const use of slot.uses)await tx.query('INSERT INTO speaking.course_art_slots(draft_id,slot_key,fingerprint,asset_id,skipped) VALUES($1,$2,$3,$4,$5) ON CONFLICT(draft_id,slot_key) DO UPDATE SET fingerprint=$3,asset_id=$4,skipped=$5',[id,use.key,slot.fingerprint,asset?.id??null,input.action==='skip']);await dirty(tx,d);
        }else if(input.action==='cancel'){
          const jobs=(await tx.query("UPDATE speaking.course_art_jobs SET status='unknown',message='已停止；若请求已发送，可能已产生用量。可明确重试。',updated_at=now() WHERE draft_id=$1 AND (slot_key=$2 OR fingerprint=$3) AND status IN ('queued','running') RETURNING id",[id,slot.key,slot.fingerprint])).rows;
          for(const job of jobs)controls.get(job.id)?.abort();
        }else requireValue(false,'ART_INVALID','图片操作无效。');
      }
      return view(tx,d);
    });
    if(autoRun)void tick();return result;
  }
  async function scheduleAutomatic(){
    const candidates=(await database.query(`SELECT d.id,s.actor_id,d.owner_tenant_id FROM speaking.authoring_drafts d
      JOIN speaking.curriculum_art_settings s ON s.curriculum_id=d.curriculum_id AND s.enabled
      WHERE d.approval IN ('unreviewed','returned') AND EXISTS(SELECT 1 FROM speaking.authoring_plans p WHERE p.curriculum_id=d.curriculum_id)
      ORDER BY d.art_checked_at NULLS FIRST,d.id LIMIT 4`)).rows;
    for(const item of candidates){
      try{await database.transaction(async tx=>{
        const d=await access(tx,item.actor_id,item.owner_tenant_id,item.id,true);
        if(!d.artCurriculum?.enabled)return;
        await tx.query('UPDATE speaking.authoring_drafts SET art_checked_at=now() WHERE id=$1',[d.id]);
        if(!assessReview(d.review,d.proposal).ready)return;
        await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`course-art-queue:${item.actor_id}`]);
        let capacity=80-(await tx.query("SELECT count(*)::int n FROM speaking.course_art_jobs WHERE actor_id=$1 AND status IN ('queued','running')",[item.actor_id])).rows[0].n;
        if(capacity<=0)return;
        const slots=courseArtSlots(d.proposal,d.artStyleId),rows=(await tx.query('SELECT * FROM speaking.course_art_slots WHERE draft_id=$1',[d.id])).rows;
        const assets=(await tx.query('SELECT * FROM speaking.course_art_assets WHERE draft_id=$1',[d.id])).rows;
        const jobs=(await tx.query('SELECT * FROM speaking.course_art_jobs WHERE draft_id=$1',[d.id])).rows,seen=new Set();
        for(const slot of slots){
          if(capacity<=0)break;
          if(seen.has(slot.fingerprint))continue;seen.add(slot.fingerprint);
          const row=rows.find(r=>r.slot_key===slot.key&&artBindingStyle(slot,r));
          if(row?.skipped||row?.asset_id&&artBindingStyle(slot,row)===d.artStyleId)continue;
          const related=assets.filter(a=>matchesArtSlot(slot,a,slots)),limits=(await effectiveDraftArtSettings(tx,d)).limits,cap=limits[slot.kind==='avatar'?'avatarKB':'backgroundKB']*1024;
          if(related.some(a=>a.bytes<=cap))continue;
          if(related.length){const bytes=await store.read(related[0].storage_key),image=await compressCourseArt(bytes,slot.kind,limits);await persist(tx,d,slot,image,related[0].origin);continue;}
          const matching=jobs.filter(j=>matchesArtSlot(slot,j,slots));
          // Recover only confirmed, unsent failures. Unknown or already sent calls
          // must never be replayed automatically, even after a text-only revision.
          const resumable=j=>j.automatic&&j.status==='failed'&&!j.provider_started_at;
          if(matching.some(j=>!resumable(j)))continue;
          const failed=matching.find(resumable);
          if(failed){const restored=await tx.query("UPDATE speaking.course_art_jobs SET status='queued',automatic_disabled=false,revision=$2,slot_key=$3,fingerprint=$4,message=NULL,updated_at=now() WHERE id=$1 AND status='failed' AND provider_started_at IS NULL RETURNING id",[failed.id,d.revision,slot.key,slot.fingerprint]);if(restored.rows.length)capacity--;continue;}
          const service=await models?.imageConnection(tx);
          await tx.query("INSERT INTO speaking.course_art_jobs(id,draft_id,actor_id,tenant_id,revision,slot_key,fingerprint,status,automatic,connection_id) VALUES($1,$2,$3,$4,$5,$6,$7,'queued',true,$8) ON CONFLICT DO NOTHING",[randomUUID(),d.id,item.actor_id,item.owner_tenant_id,d.revision,slot.key,slot.fingerprint,service?.id??null]);capacity--;
        }
      });}catch(e){
        // Permission/source checks still apply to unattended work. Rotate past
        // an inaccessible draft without retrying any image provider request.
        await database.query('UPDATE speaking.authoring_drafts SET art_checked_at=now() WHERE id=$1',[item.id]);
      }
    }
  }
  async function run(){
    await scheduleAutomatic();
    await database.query("UPDATE speaking.course_art_jobs SET status='unknown',message='上次生成已中断或超时，未自动重试。请检查后明确重试。',updated_at=now() WHERE status='running' AND lease_until<now()");
    const job=await database.transaction(async tx=>{
      const j=(await tx.query("SELECT * FROM speaking.course_art_jobs WHERE status='queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1")).rows[0];
      if(j)await tx.query("UPDATE speaking.course_art_jobs SET status='running',lease_until=now()+interval '10 minutes',updated_at=now() WHERE id=$1",[j.id]);return j;
    });
    if(!job)return;
    const control=new AbortController();controls.set(job.id,control);
    try{
      const slot=await database.transaction(async tx=>{const d=await access(tx,job.actor_id,job.tenant_id,job.draft_id,true);if(job.automatic)requireValue(d.artCurriculum?.enabled,'ART_DISABLED','整课自动配图已关闭，未发送生成请求。',409);const s=slotFor(d,job.slot_key);requireValue(s.fingerprint===job.fingerprint,'ART_CHANGED','课程已变化。',409);return s;});
      if(job.connection_id){requireValue(models,'AUTHORING_MODEL_UNAVAILABLE','图片服务未配置。');await models.connection(job.connection_id);}
      const sending=await database.query("UPDATE speaking.course_art_jobs SET provider_started_at=now() WHERE id=$1 AND status='running' RETURNING id",[job.id]);
      requireValue(sending.rows.length&&!control.signal.aborted,'ART_INTERRUPTED','图片生成已停止。',409);
      const bytes=job.connection_id?await models.imageBytes(job.connection_id,slot,{signal:control.signal}):await generate(slot,{signal:control.signal});
      if(job.connection_id)await models.connection(job.connection_id);
      await database.transaction(async tx=>{
        const d=await access(tx,job.actor_id,job.tenant_id,job.draft_id,true);
        const s=slotFor(d,job.slot_key);requireValue(s.fingerprint===job.fingerprint,'ART_CHANGED','课程已变化。',409);
        const live=(await tx.query('SELECT status FROM speaking.course_art_jobs WHERE id=$1 FOR UPDATE',[job.id])).rows[0];
        requireValue(live.status==='running'&&!control.signal.aborted,'ART_INTERRUPTED','生成已停止。',409);
        const {limits}=await courseArtManifest(tx,d),image=await compressCourseArt(bytes,slot.kind,limits),assetId=await persist(tx,d,s,image,'codex');
        await tx.query("UPDATE speaking.course_art_jobs SET status='ready',asset_id=$2,message=NULL,updated_at=now() WHERE id=$1",[job.id,assetId]);
      });
    }catch(e){
      const diagnostic=['CODEX_INTERRUPTED','CODEX_FAILED'].includes(e.message)?e.message:['ENOENT','EACCES','EPERM'].includes(e.code)?e.code:'ART_OPERATION_FAILED';
      console.error(JSON.stringify({event:'course-art-failed',jobId:job.id,code:diagnostic}));
      const known=['ART_CHANGED','ART_DISABLED','ART_TOO_LARGE','ART_FILE_INVALID','COURSE_UNDER_REVIEW','COURSE_PUBLISHED'].includes(e.code);
      await database.query("UPDATE speaking.course_art_jobs SET status=$2,message=$3,automatic_disabled=automatic_disabled OR $4,updated_at=now() WHERE id=$1 AND status='running'",[job.id,known?'failed':'unknown',known?e.message:'生图未确认完成，未自动重试。请检查 Codex 登录、额度和客户端配置后重试，也可以上传图片。',!!job.automatic&&e.code==='ART_DISABLED']);
    }finally{controls.delete(job.id);}
  }
  function tick(){if(closed)return Promise.resolve();if(!working)working=run().catch(()=>{}).finally(()=>{working=null;});return working;}
  const timer=autoRun?setInterval(()=>void tick(),3000):null;timer?.unref();
  async function readStoredAsset(id){const a=(await database.query('SELECT storage_key FROM speaking.course_art_assets WHERE id=$1',[uuid(id)])).rows[0];requireValue(a,'ART_NOT_FOUND','图片不存在。',404);return{bytes:await store.read(a.storage_key),mimeType:'image/webp'};}
  return{get,action,tick,readStoredAsset,
    async asset(actor,tenant,draftId,id){await database.transaction(async tx=>{await access(tx,actor,tenant,draftId);requireValue((await tx.query('SELECT id FROM speaking.course_art_assets WHERE id=$1 AND draft_id=$2',[uuid(id),draftId])).rows.length,'ART_NOT_FOUND','图片不存在。',404);});return readStoredAsset(id);},
    async close(){closed=true;clearInterval(timer);for(const c of controls.values())c.abort();await working;},
  };
}
