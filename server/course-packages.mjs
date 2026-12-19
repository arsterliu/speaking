import {randomUUID} from 'node:crypto';
import {shape,text,uuid,validateProposal,stableJson} from './authoring-contract.mjs';
import {requireValue,fault} from './errors.mjs';
import {loadConfig} from './providers.mjs';
import {createCourseArtStore} from './course-art-files.mjs';
import {createTokenBudget} from './authoring-token-budget.mjs';
import {invalidateDraftReview} from './course-publication.mjs';
import {archive,unpack,take,check,digest,packageLimit} from './course-package-archive.mjs';
import {exportBook,resolveBook,writeBook,snapshot} from './course-package-materials.mjs';
import {exportArt,inspectArt,writeArt,exportSpeech,targetSpeech,mapSpeech} from './course-package-assets.mjs';

const format='speaking-course-v1';
const hash=value=>digest(stableJson(value));
const lessonPath=id=>'lessons/'+uuid(id)+'.json';
function encode(value){
  const bytes=Buffer.from(stableJson(value));
  check(bytes.length<=4*1024*1024,'课程包清单或单课内容超过 4 MB，请改用教材索引或缩小课稿。');
  return bytes;
}
function changesOf(lesson,material,previous){
  const parts={课稿:hash([lesson.proposal,lesson.unit,lesson.minutes]),教材:hash(material),
    配图设置:hash(lesson.art.settings),角色声音:hash(lesson.speech)};
  for(const binding of lesson.art.bindings)parts['配图 '+binding.key]=hash(binding);
  const changes=previous?Array.from(new Set([...Object.keys(previous),...Object.keys(parts)]))
    .filter(k=>previous[k]!==parts[k]):[];
  return {parts,changes};
}
const canEdit=(ctx,row)=>row.owner_tenant_id===ctx.tenant&&(ctx.canManage||row.created_by===ctx.actor);
const allowed=row=>requireValue(row,'COURSE_PACKAGE_FORBIDDEN','无权操作这门课程或其中的课时。',403);
const validCount=items=>check(Array.isArray(items)&&items.length>0&&items.length<=200,'一份课程包需要 1–200 个已有工作稿的课时。');

async function exportCourse(tx,ctx,id,include,store,config){
  const course=(await tx.query('SELECT * FROM speaking.authoring_curricula WHERE id=$1',[uuid(id)])).rows[0];
  allowed(course&&canEdit(ctx,course));
  const drafts=(await tx.query(`SELECT d.*,r.proposal,j.requirements,s.page_numbers,s.material_id,s.revision AS book_revision,
    bc.lesson->>'unit' AS unit,bc.lesson_id
    FROM speaking.authoring_drafts d JOIN speaking.authoring_revisions r ON r.draft_id=d.id AND r.revision=d.revision
    JOIN speaking.authoring_jobs j ON j.id=r.job_id JOIN speaking.material_selections s ON s.id=d.selection_id
    JOIN speaking.authoring_revisions first ON first.draft_id=d.id AND first.revision=1
    JOIN speaking.authoring_jobs origin ON origin.id=first.job_id
    LEFT JOIN speaking.authoring_batch_courses bc ON bc.job_id=origin.id AND bc.batch_id=origin.batch_id
    WHERE d.curriculum_id=$1 ORDER BY d.created_at,d.id`,[id])).rows;
  validCount(drafts);
  allowed(drafts.every(d=>canEdit(ctx,d)));
  const plan=(await tx.query(`SELECT r.proposal FROM speaking.authoring_plans p JOIN speaking.authoring_plan_revisions r
    ON r.plan_id=p.id AND r.revision=p.revision WHERE p.curriculum_id=$1 ORDER BY p.created_at DESC,p.id DESC LIMIT 1`,[id])).rows[0]?.proposal;
  const mapping=new Map(Object.entries(course.package_state??{}).map(([key,m])=>[m.draftId,{...m,key}]));
  const order=d=>mapping.get(d.id)?.order??plan?.lessons?.findIndex(l=>l.id===d.lesson_id);
  const rank=d=>order(d)>=0?order(d):Infinity;
  drafts.sort((a,b)=>rank(a)-rank(b));
  const files=new Map(),books=[],lessons=[];
  let total=0;
  function add(bytes,ext){
    const key=digest(bytes),path='assets/'+key+'.'+ext;
    if(!files.has(path)){
      total+=bytes.length;
      check(total<=packageLimit,'课程包过大，请改用教材索引。');
      files.set(path,bytes);
    }
    return key;
  }
  for(const d of drafts){
    let ref=books.find(b=>b.id===d.material_id&&b.revision===d.book_revision);
    if(!ref){ref={id:d.material_id,revision:d.book_revision,numbers:new Set()};books.push(ref);}
    for(const n of d.page_numbers)ref.numbers.add(n);
    const previous=mapping.get(d.id),key=previous?.key??d.id;
    const lesson={unit:d.unit??previous?.unit??'',minutes:d.requirements.minutes??10,book:books.indexOf(ref),pages:d.page_numbers,
      proposal:d.proposal,art:await exportArt(tx,d,store,add),speech:await exportSpeech(tx,d,config)};
    const bytes=encode(lesson);
    files.set(lessonPath(key),bytes);
    lessons.push({id:key,revision:d.revision,hash:digest(bytes)});
  }
  const materials=[];
  for(const ref of books)materials.push(await exportBook(tx,ctx,ref,ref.numbers,include,add));
  const manifest={format,id:course.package_source??id,title:course.title,include,materials,lessons};
  files.set('manifest.json',encode({...manifest,hash:hash(manifest)}));
  return archive(files);
}

async function localState(tx,id){
  const row=(await tx.query(`SELECT d.*,r.proposal,s.signature FROM speaking.authoring_drafts d
    JOIN speaking.authoring_revisions r ON r.draft_id=d.id AND r.revision=d.revision
    LEFT JOIN speaking.authoring_revision_speech s ON s.draft_id=d.id AND s.revision=d.revision
    WHERE d.id=$1 FOR UPDATE OF d`,[id])).rows[0];
  check(row,'目标课时已不存在');
  const bindings=(await tx.query('SELECT * FROM speaking.course_art_slots WHERE draft_id=$1 ORDER BY slot_key',[id])).rows;
  const settings=(await tx.query('SELECT * FROM speaking.course_art_settings WHERE draft_id=$1',[id])).rows;
  const images=(await tx.query('SELECT id FROM speaking.course_art_assets WHERE draft_id=$1 AND NOT archived ORDER BY id',[id])).rows;
  const busy=(await tx.query(`SELECT id FROM speaking.authoring_jobs WHERE target_draft_id=$1 AND operation='revise'
    AND base_revision=$2 AND status NOT IN ('adopted','canceled') LIMIT 1`,[id,row.revision])).rows.length>0;
  return {...row,busy,hash:hash([row.proposal,row.selection_id,row.signature,bindings,settings,images])};
}

async function saveLesson(tx,ctx,curriculumId,item,assets,store,written,staged){
  const {lesson,source,proposal,art,speech,current}=item;
  const {actor,tenant}=ctx,id=current?.id??randomUUID(),revision=(current?.revision??0)+1;
  const budget=current?.budget_id??await createTokenBudget(tx,{actor,tenant});
  await tx.query(`INSERT INTO speaking.material_selections(id,owner_tenant_id,actor_id,material_id,revision,page_numbers,request_id)
    VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)`,[source.selectionId,tenant,actor,source.materialId,source.revision,JSON.stringify(lesson.pages),randomUUID()]);
  if(current){
    if(current.approval==='approved')await invalidateDraftReview(tx,id);
    await tx.query(`UPDATE speaking.authoring_drafts SET selection_id=$2,revision=$3,approval='unreviewed',updated_at=now() WHERE id=$1`,[id,source.selectionId,revision]);
  }else await tx.query(`INSERT INTO speaking.authoring_drafts(id,owner_tenant_id,created_by,selection_id,budget_id,curriculum_id)
    VALUES($1,$2,$3,$4,$5,$6)`,[id,tenant,actor,source.selectionId,budget,curriculumId]);
  const job=randomUUID(),requirements={minutes:lesson.minutes,courseFormat:proposal.activities[0].package.schemaVersion==='oral-scene-package-v1'?'complete-scene-v1':'task-package-v2'};
  await tx.query(`INSERT INTO speaking.authoring_jobs(id,owner_tenant_id,created_by,request_id,fingerprint,selection_id,source_snapshot,
    requirements,config_snapshot,operation,target_draft_id,status,stage,budget_id,curriculum_id)
    VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,'{}','import',$9,'adopted','imported',$10,$11)`,
    [job,tenant,actor,randomUUID(),item.incoming,source.selectionId,JSON.stringify(source),JSON.stringify(requirements),id,budget,curriculumId]);
  const review={ready:false,importPending:true,issues:['导入原稿待本地机器复核'],summary:'课程包导入后还未复核。'};
  await tx.query('INSERT INTO speaking.authoring_revisions(draft_id,revision,job_id,proposal,review) VALUES($1,$2,$3,$4::jsonb,$5::jsonb)',
    [id,revision,job,JSON.stringify(proposal),JSON.stringify(review)]);
  await tx.query(`INSERT INTO speaking.authoring_revision_speech(draft_id,revision,profile,settings,signature,change_kind,created_by)
    VALUES($1,$2,$3::jsonb,$4::jsonb,$5,'initial',$6)`,[id,revision,JSON.stringify(speech.profile),JSON.stringify(speech.settings),speech.signature,actor]);
  await writeArt(tx,id,art,assets,store,written,staged);
  return {draftId:id,incoming:item.incoming,baseline:(await localState(tx,id)).hash,unit:lesson.unit,revision:item.entry.revision,parts:item.parts};
}

async function inspect(tx,ctx,bytes,config){
  const files=unpack(bytes),assets=new Map();
  const manifest=take(files,'manifest.json');
  check(manifest&&typeof manifest==='object');
  const {hash:expected,...m}=manifest;
  shape(m,['format','id','title','include','lessons','materials']);
  check(m.format===format&&typeof m.include==='boolean','不支持这个课程包版本');
  check(hash(m)===expected,'课程包清单摘要不匹配');
  uuid(m.id);text(m.title,300);validCount(m.lessons);validCount(m.materials);
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['course-import:'+ctx.tenant+':'+m.id]);
  const existing=(await tx.query('SELECT * FROM speaking.authoring_curricula WHERE package_source=$1 AND owner_tenant_id IS NOT DISTINCT FROM $2::uuid FOR UPDATE',[m.id,ctx.tenant])).rows[0];
  if(existing)allowed(canEdit(ctx,existing));
  const state=existing?.package_state??{},base=await targetSpeech(tx,config);
  const books=[],items=[],seen=new Set(),rows=[],versions=[];
  for(const book of m.materials)books.push(await resolveBook(tx,ctx,book,m.include,files,assets));
  for(const [order,entry] of m.lessons.entries()){
    let title='';
    try{
      shape(entry,['id','hash','revision']);
      check(Number.isSafeInteger(entry.revision)&&entry.revision>0&&!seen.has(entry.id),'课时标识重复或修订无效');
      seen.add(entry.id);
      const path=lessonPath(entry.id);
      check(files.has(path)&&digest(files.get(path))===entry.hash,'缺少课稿或摘要不匹配');
      const lesson=take(files,path);
      shape(lesson,['unit','minutes','book','pages','proposal','art','speech']);
      title=text(lesson.proposal.title,120);
      text(lesson.unit,300,true);
      check(Number.isInteger(lesson.minutes)&&lesson.minutes>=3&&lesson.minutes<=30&&Number.isInteger(lesson.book)&&books[lesson.book],'教材或时长无效');
      const row=books[lesson.book],book=m.materials[lesson.book];
      const source=snapshot(row,lesson.pages);
      for(const a of lesson.proposal.activities)for(const p of a.package.sources){
        shape(p,['id','kind','materialId','revision','page']);
        check(p.kind==='material-page'&&p.materialId===book.id&&p.revision===book.revision&&lesson.pages.includes(p.page)&&p.id==='page-'+p.page,'教材页引用不匹配');
      }
      const proposal=validateProposal(lesson.proposal,source.sources);
      const art=await inspectArt(lesson,files,assets),speech=mapSpeech(lesson,base,config);
      const material=lesson.pages.map(n=>{
        const p=book.pages.find(p=>p.number===n);
        check(p,'课时引用了索引以外的教材页');
        return [p.number,p.hash,p.preview];
      });
      const old=state[entry.id],{parts,changes}=changesOf(lesson,material,old?.parts);
      const incoming=hash(parts);
      const current=old?await localState(tx,old.draftId):null;
      if(current)allowed(current.curriculum_id===existing.id&&canEdit(ctx,current));
      const changed=old&&old.incoming!==incoming,local=old&&old.baseline!==current.hash;
      const locked=current&&(current.approval==='pending'||current.busy);
      const status=!old?'new':!changed?(local?'local':'same'):locked?'locked':local||entry.revision<old.revision?'conflict':'update';
      versions.push([current?.id,current?.hash,current?.revision,current?.approval,current?.busy,speech.signature]);
      items.push({lesson,entry,parts,source,proposal,speech,art,order,current,status,incoming});
      rows.push({id:entry.id,changes,title,revision:entry.revision,unit:lesson.unit,status,adopted:art.bindings.filter(b=>b.adopted).length,
        skipped:art.bindings.filter(b=>b.skipped).length,pending:art.bindings.filter(b=>!b.adopted&&!b.skipped).length,fallbacks:speech.fallbacks});
    }catch(e){
      if(e.status===403||e.severity)throw e;
      throw fault('COURSE_PACKAGE_INVALID',`第 ${order+1} 课 ${title}：${e instanceof TypeError?'课稿字段不完整':e.message}`);
    }
  }
  check(!files.size,'课程包含有未引用的文件');
  for(const [i,book] of m.materials.entries())check(book.pages.every(p=>items.some(({lesson:l})=>l.book===i&&l.pages.includes(p.number))),'存在未引用的教材页');
  const materials=books.map(b=>({title:b.title,create:!!b.create,revision:b.revision}));
  const token=hash([digest(bytes),ctx.actor,ctx.tenant,existing?.id,state,versions,base,books.map(b=>b.create?null:[b.id,b.revision])]);
  return {m,existing,state,items,books,assets,report:{token,title:m.title,rows,materials,voiceMissing:!base.defaultVoice}};
}

export function createCoursePackages(database,{materials,store=createCourseArtStore(),config=loadConfig()}){
  async function transfer(actor,tenant,bytes,confirmation){
    const written=[];
    let staged;
    try{
      const commit=()=>database.transaction(async tx=>{
        const ctx=await materials.accessInTransaction(tx,actor,tenant,true);
        const {m,existing,state,items,books,assets,report}=await inspect(tx,ctx,bytes,config);
        if(!confirmation)return report;
        check(!confirmation.replace||Array.isArray(confirmation.replace)&&confirmation.replace.every(id=>items.some(item=>item.entry.id===id&&item.status==='conflict')),'冲突选择已变化，请重新检查。');
        requireValue(confirmation.token===report.token,'COURSE_PACKAGE_CHANGED','文件或目标课程已变化，请重新检查。',409);
        const updates=items.filter(i=>['new','update'].includes(i.status)||i.status==='conflict'&&confirmation.replace?.includes(i.entry.id));
        if (updates.length && database.resources && !staged) {
          const plan=new Map();
          for(const {lesson,art} of updates){
            if(books[lesson.book].create)for(const page of m.materials[lesson.book].pages)if(page.preview){
              const file='assets/'+page.preview+'.png';
              plan.set(file,{kind:'preview',file,mime:'image/png'});
            }
            for(const [i,b] of art.bindings.entries()){
              const kind=art.slots[i].kind;
              for(const hash of [...b.candidates,b.adopted].filter(Boolean))
                plan.set(kind+'/'+hash,{kind,file:'assets/'+hash+'.webp',mime:'image/webp'});
            }
          }
          return {plan,assets};
        }
        const curriculumId=existing?.id??randomUUID();
        for(const index of new Set(updates.map(i=>i.lesson.book)))await writeBook(tx,ctx,books[index],m.materials[index],assets,staged);
        if(!existing)await tx.query('INSERT INTO speaking.authoring_curricula(id,owner_tenant_id,created_by,material_id,title,package_source) VALUES($1,$2,$3,$4,$5,$6)',
          [curriculumId,tenant,actor,books[0].id,m.title,m.id]);
        const before=hash(state);
        for(const item of items){
          if(updates.includes(item))state[item.entry.id]=await saveLesson(tx,ctx,curriculumId,item,assets,store,written,staged);
          if(updates.includes(item)||item.status==='same')state[item.entry.id].order=item.order;
        }
        if(before!==hash(state)){
          await tx.query('UPDATE speaking.authoring_curricula SET package_state=$2::jsonb WHERE id=$1',[curriculumId,JSON.stringify(state)]);
          await tx.query(`INSERT INTO speaking.audit_events(id,actor_id,tenant_id,action,target_id,details) VALUES($1,$2,$3,'course.imported',$4,$5::jsonb)`,
            [randomUUID(),actor,tenant,curriculumId,JSON.stringify({format,digest:digest(bytes),count:updates.length})]);
        }
        return {curriculumId,changed:updates.length};
      });
      const checked=await commit();
      if (!checked.plan) return checked;
      staged=new Map();
      for(const [key,{kind,file,mime}] of checked.plan)
        staged.set(key,await database.resources.stage(tenant,kind,checked.assets.get(file).bytes,mime));
      // Revalidate permissions and the package confirmation after network I/O.
      return await commit();
    }catch(e){
      // A lost commit acknowledgement must never remove a referenced file.
      await Promise.allSettled(written.map(async key=>{
        const result=await database.query('SELECT 1 FROM speaking.course_art_assets WHERE storage_key=$1',[key]);
        if(!result.rows.length)await store.remove(key);
      }));
      throw e;
    }
  }
  return {transfer,export:(actor,tenant,id,include=false)=>database.transaction(async tx=>{
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const ctx=await materials.accessInTransaction(tx,actor,tenant,true);
    return exportCourse(tx,ctx,id,include,store,config);
  })};
}
