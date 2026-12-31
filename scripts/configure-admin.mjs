#!/usr/bin/env node
// Point the admin UI in a build workspace at the deployed CMS API.
// Usage: CMS_WORKER_URL=https://name.sub.workers.dev node scripts/configure-admin.mjs <siteDir>
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] || '_build_src');
const raw = (process.env.CMS_WORKER_URL || '').trim().replace(/\/+$/, '');
if (raw && !/^(https:\/\/[a-z0-9.-]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/i.test(raw)) {
  console.error(`::error::CMS_WORKER_URL must be an https origin, got: ${raw}`);
  process.exit(1);
}
if (!raw) console.log('::warning::CMS_WORKER_URL is not set; /admin/ will show the setup notice.');

const edit = (file, from, to) => {
  const target = path.join(dir, 'admin', file);
  const text = fs.readFileSync(target, 'utf8');
  if (!text.includes(from)) {
    console.error(`::error::${file}: placeholder not found`);
    process.exit(1);
  }
  fs.writeFileSync(target, text.replace(from, () => to));
};
edit('config.js', "apiUrl: ''", `apiUrl: ${JSON.stringify(raw)}`);
edit('index.html', ' __CMS_API__', raw ? ` ${raw}` : '');
console.log(`Admin configured for ${raw || '(no API)'}`);
