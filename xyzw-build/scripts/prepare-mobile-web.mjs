import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const target = path.join(root, 'mobile', 'uni-app', 'hybrid', 'html');

function copyDirectory(source, destination) {
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isDirectory()) copyDirectory(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

if (!fs.existsSync(path.join(target, 'console.html'))
  || !fs.existsSync(path.join(target, 'bin-login.html'))
  || !fs.existsSync(path.join(target, 'scheduler.html'))) {
  throw new Error(`移动端 H5 构建产物不完整：${target}`);
}

for (const name of ['icons', 'team']) {
  copyDirectory(path.join(root, 'xyzw-build', name), path.join(target, name));
}

console.log(`Mobile web assets ready: ${target}`);
