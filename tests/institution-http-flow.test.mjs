import test from 'node:test';
import { accountFixture } from './helpers/accounts.mjs';
import { seedLearning } from './helpers/learning.mjs';
import { exerciseInstitutionHttp } from './helpers/institution-http-flow.mjs';

test('I6 HTTP 完整流程：布置、录音提交、句子评测、教师报告、重启及隔离（模拟供应商）', async t => {
  const f = await accountFixture(t), l = await seedLearning(f);
  await exerciseInstitutionHttp(f, l);
});
