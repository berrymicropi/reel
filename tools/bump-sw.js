// Stamps sw.js with a version made from the app's files, so every release reaches installed copies.
// node tools/bump-sw.js          write it
// node tools/bump-sw.js --check  exit 1 if it's out of date
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const root = path.join(__dirname, '..'), sw = path.join(root, 'sw.js');
const src = fs.readFileSync(sw, 'utf8');
const LINE = /const VERSION = '[^']*';/;
const files = [...src.matchAll(/'([\w./-]+\.(?:html|css|js|webmanifest|png))'/g)].map((m) => m[1]).filter((f) => fs.existsSync(path.join(root, f)));
const h = crypto.createHash('sha256').update(src.replace(LINE, ''));
for (const f of [...new Set(files)].sort()) h.update(f).update(fs.readFileSync(path.join(root, f)));
const line = `const VERSION = 'reel-${h.digest('hex').slice(0, 10)}';`;
if (process.argv.includes('--check')) {
  if (!src.includes(line)) { console.error('sw.js version is out of date: run node tools/bump-sw.js'); process.exit(1); }
} else fs.writeFileSync(sw, src.replace(LINE, line));
