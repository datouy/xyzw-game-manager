import { copyFile, mkdir, readdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const buildDir = fileURLToPath(new URL('../.vue-dist/', import.meta.url));
const targetDir = fileURLToPath(new URL('../', import.meta.url));
const pages = ['console.html', 'capture.html', 'xyzw-batch.html', 'bin-login.html', 'clean-tokens.html'];

await mkdir(path.join(targetDir, 'assets'), { recursive: true });
await Promise.all(pages.map((page) => copyFile(path.join(buildDir, page), path.join(targetDir, page))));

const assets = await readdir(path.join(buildDir, 'assets'));
const vueAssets = assets.filter((asset) => asset.startsWith('vue-'));
await Promise.all(
  vueAssets.map((asset) => copyFile(path.join(buildDir, 'assets', asset), path.join(targetDir, 'assets', asset))),
);

const currentAssets = new Set(vueAssets);
const deployedAssets = await readdir(path.join(targetDir, 'assets'));
await Promise.all(
  deployedAssets
    .filter((asset) => asset.startsWith('vue-') && !currentAssets.has(asset))
    .map((asset) => rm(path.join(targetDir, 'assets', asset))),
);

console.log(`Vue pages deployed: ${pages.join(', ')}`);
