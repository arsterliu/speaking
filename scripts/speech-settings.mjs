import {createPostgresDatabase} from '../server/database.mjs';
import {initializeSpeechSettings} from '../server/speech-settings.mjs';
import {loadConfig} from '../server/providers.mjs';
let db;
try{if(process.argv[2]!=='initialize'||process.argv.length!==3)throw Error('usage');
  db=createPostgresDatabase({connectionString:process.env.SPEAKING_DATABASE_URL});
  await initializeSpeechSettings(db,loadConfig());process.stdout.write('音色设置初始化完成；已有设置保留，未调用语音服务。\n');
}catch{process.stderr.write('音色设置未能初始化，请检查命令、数据库迁移和语音配置。\n');process.exitCode=1;}finally{await db?.close();}
