import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {createPostgresDatabase} from '../server/database.mjs';
import {courseDialogueIssues} from '../server/course-dialogue-checks.mjs';

// Read-only audit of current drafts and immutable publications. No provider
// calls, automatic rewriting, approval or publication changes.
const output=resolve(process.argv[2]??'artifacts/course-dialogue-audit.json');
const db=createPostgresDatabase({connectionString:process.env.SPEAKING_DATABASE_URL,max:1});
try{
  const report=await db.transaction(async tx=>{
    await tx.query('SET TRANSACTION READ ONLY');
    const drafts=(await tx.query('SELECT d.id,d.revision,d.approval,r.proposal FROM speaking.authoring_drafts d JOIN speaking.authoring_revisions r ON r.draft_id=d.id AND r.revision=d.revision')).rows;
    const publications=(await tx.query('SELECT p.id,p.draft_id,p.revision,p.snapshot FROM speaking.course_publications p')).rows;
    const legacyVersions=(await tx.query("SELECT id,engine_version,metadata,definition FROM speaking.course_versions WHERE definition->>'kind'='oral'")).rows;
    const inspect=(kind,row,proposal)=>({kind,id:row.id,draftId:row.draft_id??row.id,revision:row.revision,title:proposal.title,issues:courseDialogueIssues(proposal)});
    const records=[...drafts.map(r=>inspect('draft',r,r.proposal)),...publications.map(r=>inspect('publication',r,r.snapshot.proposal)),...legacyVersions.map(r=>inspect('legacy-version',{...r,revision:r.engine_version},{title:r.metadata.title,activities:[{package:JSON.parse(r.definition.packageSource)}]}))];
    return{checkedAt:new Date().toISOString(),readOnly:true,counts:{drafts:drafts.length,publications:publications.length,legacyVersions:legacyVersions.length,affected:records.filter(r=>r.issues.length).length},affected:records.filter(r=>r.issues.length)};
  });
  await mkdir(dirname(output),{recursive:true});await writeFile(output,JSON.stringify(report,null,2));
  console.log(JSON.stringify({...report.counts,report:output}));
}catch(error){console.error(error.code??'AUDIT_FAILED',error.message);process.exitCode=1;}finally{await db.close();}
