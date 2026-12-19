import { spawnSync } from 'node:child_process';
import { join, dirname, posix, resolve } from 'node:path';
import { globSync, lstatSync, realpathSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { digest, entries, infrastructure, need } from '../deploy/archive.mjs';

const root=realpathSync(join(import.meta.dirname,'..'));
const patterns=[
  '.dockerignore','.env.example','.gitignore','package.json','package-lock.json',
  'server/*.mjs','db/migrations/*.sql','public/**/*','fixtures/oral-authoring-example.json',
  'fixtures/scene-authoring-example.mjs','deploy/Dockerfile','deploy/compose.env.example',
  ...infrastructure.map(name=>'deploy/'+name),
  'deploy/backup.env.example',
  ...['DEPLOYMENT','COURSE_STORAGE_OPERATIONS','STORAGE_PLAN','COURSE_PACKAGE_TRANSFER','CLASSROOM_OPERATIONS'].map(name=>'doc/'+name+'.md'),
  ...['accounts','backup','check-cos','cos-probe','configure-recording-oss','course-backup-bucket','course-resource-operations',
    'course-storage','database','pg-operations','preflight','retention','scheduled-backup','speech-settings'].map(name=>'scripts/'+name+'.mjs')
];
const files=new Map();
for (const pattern of patterns) {
  const paths=globSync(pattern,{cwd:root});
  need(paths.length,pattern);
  for (const path of paths) {
    const file=join(root,path);
    const name=path.replaceAll('\\','/');
    const info=lstatSync(file);
    need(!info.isSymbolicLink() && realpathSync(file)===file,'存在链接 '+name);
    if(info.isDirectory())continue;
    need(info.isFile() && Buffer.byteLength('speaking/'+name)<100 &&
      !/(^|\/)(\.git|node_modules|data|backups|artifacts|output|\.env(?!\.example$)[^/]*)(\/|$)|\.(key|pem|dump|log)$/.test(name),name);
    files.set(name,readFileSync(file));
  }
}
for(const [name,data] of files) if(/\.(mjs|js)$/.test(name)) {
  for(const [,ref] of data.toString().matchAll(/(?:from\s*|import\s*\(\s*|import\s*)['"](\.[^'"]+\.(?:mjs|js))['"]/g))
    need(files.has(posix.join(posix.dirname(name),ref)),name+' 缺少 '+ref);
}
const dest=resolve(process.argv[2]);
const tmp=mkdtempSync(join(tmpdir(),'speaking-package-'));
try {
  const names=[...files.keys()].sort();
  for(const name of names) {
    const path=join(tmp,'speaking',name);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,files.get(name),{flag:'wx'});
  }
  const tar=spawnSync('tar',['--format=ustar','-czf','release.tar.gz','-T','-'],{
    cwd:tmp,input:names.map(n=>'speaking/'+n+'\n').join(''),windowsHide:true
  });
  need(tar.status===0,'tar 归档失败，请检查系统 tar 工具。');
  const bytes=readFileSync(join(tmp,'release.tar.gz'));
  const checked=entries(bytes);
  need(checked.size===files.size && names.every(n=>checked.get(n)?.equals(files.get(n))),'部署包回读不一致。');
  mkdirSync(dirname(dest),{recursive:true});
  writeFileSync(dest,bytes,{flag:'wx',mode:0o600});
  console.log(dest,files.size,'SHA256',digest(bytes));
} finally { rmSync(tmp,{recursive:true,force:true}); }
