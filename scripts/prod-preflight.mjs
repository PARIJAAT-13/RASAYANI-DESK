import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const checks = [];

function addCheck(name, ok, detail) {
  checks.push({ name, ok, detail });
}

function walkFiles(dir, ignoreDirs = new Set(['node_modules', '.next', '.open-next', 'dist', '.git', '__pycache__', 'auth_state'])) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!ignoreDirs.has(entry.name)) results.push(...walkFiles(full, ignoreDirs));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

// 1. SQL migrations 001..018 in sequence
const migDir = path.join(ROOT, 'supabase', 'migrations');
const migFiles = fs.existsSync(migDir)
  ? fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()
  : [];
const missingSeq = [];
for (let i = 1; i <= 18; i += 1) {
  const prefix = String(i).padStart(3, '0') + '_';
  if (!migFiles.some((f) => f.startsWith(prefix))) {
    missingSeq.push(prefix);
  }
}
addCheck(
  'SQL migrations 001–018',
  missingSeq.length === 0,
  missingSeq.length === 0 ? `${migFiles.length} SQL files verified` : `Missing: ${missingSeq.join(', ')}`
);

// 2. Required deployment configs
const requiredFiles = [
  'apps/web/wrangler.jsonc',
  'apps/web/open-next.config.ts',
  'apps/web/public/_headers',
  'apps/web/.dev.vars.example',
  'apps/gateway/Dockerfile',
  'docker-compose.gateway.yml',
  'ecosystem.config.cjs',
  '.github/workflows/deploy-cloudflare.yml',
  '.env.production.example',
  'DEPLOYMENT_CLOUDFLARE.md',
];
const missingDeploy = requiredFiles.filter((rel) => !fs.existsSync(path.join(ROOT, rel)));
addCheck(
  'Cloudflare & Gateway deploy files',
  missingDeploy.length === 0,
  missingDeploy.length === 0 ? `${requiredFiles.length}/${requiredFiles.length} present` : `Missing: ${missingDeploy.join(', ')}`
);

// 3. Scan source files for leaked secrets, TODO/FIXME, and runtime="edge"
const codeFiles = [
  ...walkFiles(path.join(ROOT, 'packages')),
  ...walkFiles(path.join(ROOT, 'apps')),
  ...walkFiles(path.join(ROOT, 'scripts')),
  ...walkFiles(path.join(ROOT, '.github')),
].filter((f) => /\.(ts|tsx|js|jsx|mjs|cjs|yml|yaml|jsonc)$/i.test(f) && !f.endsWith('prod-preflight.mjs'));

const secretPatterns = [
  { label: 'Google API key', re: /AIza[0-9A-Za-z\-_]{30,}/ },
  { label: 'GCP SA API key', re: /AQ\.[0-9A-Za-z\-_]{30,}/ },
  { label: 'Supabase secret key', re: /sb_secret_[0-9A-Za-z\-_]{20,}/ },
  { label: 'Supabase publishable key', re: /sb_publishable_[0-9A-Za-z\-_]{20,}/ },
  { label: 'Groq API key', re: /gsk_[0-9A-Za-z]{20,}/ },
  { label: 'JWT/Supabase key', re: /eyJhbGciOi[A-Za-z0-9\-_]{20,}/ },
  { label: 'Meta token', re: /EAAG[0-9A-Za-z]{20,}/ },
  { label: 'Private key block', re: /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/ },
];

const secretHits = [];
const todoHits = [];
const edgeHits = [];

for (const file of codeFiles) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const content = fs.readFileSync(file, 'utf8');
  const isTestFile = /\/__tests__\//.test(rel) || /\.(?:test|spec)\./.test(rel);
  if (!isTestFile) {
    for (const sp of secretPatterns) {
      if (sp.re.test(content)) secretHits.push(`${rel} (${sp.label})`);
    }
  }
  if (/\b(?:TODO|FIXME)\b/.test(content)) {
    todoHits.push(rel);
  }
  if (rel.startsWith('apps/web/src/') && /runtime\s*=\s*['"]edge['"]/.test(content)) {
    edgeHits.push(rel);
  }
}

addCheck(
  'Zero hardcoded secrets',
  secretHits.length === 0,
  secretHits.length === 0 ? 'No secret patterns detected' : secretHits.slice(0, 5).join('; ')
);
addCheck(
  'Zero TODO / FIXME markers',
  todoHits.length === 0,
  todoHits.length === 0 ? 'Clean codebase' : todoHits.slice(0, 5).join('; ')
);
addCheck(
  'Zero runtime="edge" in apps/web',
  edgeHits.length === 0,
  edgeHits.length === 0 ? 'OpenNext nodejs_compat ready' : edgeHits.join('; ')
);

// 4. Print crisp pass/fail table
let failed = 0;
console.log('\n=== Rasayani Desk Production Pre-Flight Audit ===');
for (const c of checks) {
  if (!c.ok) failed += 1;
  console.log(`${c.ok ? '[PASS]' : '[FAIL]'} ${c.name.padEnd(36)} ${c.detail}`);
}
console.log('================================================\n');

process.exit(failed === 0 ? 0 : 1);
