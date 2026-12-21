import { readFile, writeFile } from 'node:fs/promises';

const answerFile = new URL('../answer.json', import.meta.url);
const moduleFile = new URL('../answer-bank.js', import.meta.url);

const answers = JSON.parse(await readFile(answerFile, 'utf8'));
if (!Array.isArray(answers)) {
  throw new Error('answer.json 必须是题目数组');
}

const output = [
  '// 由 scripts/sync-answer-bank.mjs 从 answer.json 生成，请勿直接编辑。',
  `export default ${JSON.stringify(answers)};`,
  '',
].join('\n');

if (process.argv.includes('--check')) {
  const current = await readFile(moduleFile, 'utf8').catch(() => '');
  if (current !== output) {
    console.error('answer-bank.js 已过期，请运行 node xyzw-build/scripts/sync-answer-bank.mjs');
    process.exitCode = 1;
  }
} else {
  await writeFile(moduleFile, output, 'utf8');
  console.log(`答题题库模块已同步：${answers.length} 题`);
}
