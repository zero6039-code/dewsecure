// 训练特征直接用扩展运行时的 JS 提取器，避免 Python/JS 两套实现不一致（training-serving skew）
// 用法: node extract_features.mjs urls.json features.f32
import fs from 'node:fs';
import { extractFeatures } from '../../extensions/chrome/src/phishScoutFeatures.js';
import { modelUrl } from '../../extensions/chrome/src/treeEval.js';

const [input, output] = process.argv.slice(2);
const urls = JSON.parse(fs.readFileSync(input, 'utf8'));
const out = fs.openSync(output, 'w');
for (const u of urls) {
  const f = Float32Array.from(extractFeatures(modelUrl({ canonicalUrl: true }, u)));
  if (f.length !== 579) throw new Error('unexpected feature length ' + f.length);
  fs.writeSync(out, Buffer.from(f.buffer));
}
fs.closeSync(out);
