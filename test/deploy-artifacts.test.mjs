import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, posix } from 'node:path';
import { ROOT, read } from './lib/source.mjs';
import { GUIDES } from '../src/handbook.js';

const DOCKERFILE = read('Dockerfile');
const DEV_WORKFLOW = read('.github/workflows/dev.yml');
const NODE_VERSION = read('.node-version').trim();
const COMPOSE = read('compose.yaml');
const RAILWAY = read('railway.json');
const FLY = read('fly.toml');
const IGNORE = read('.dockerignore');
const README = read('README.md');

const SPEC_VARS = ['PORT', 'WEAVE_HOST', 'WEAVE_DATA', 'WEAVE_ORIGIN', 'WEAVE_KEYSTORE_PASSPHRASE', 'WEAVE_BACKUP_DEST'];
const varsIn = (text) => new Set([...text.matchAll(/\b(PORT|WEAVE_[A-Z_]+)\b/g)].map((m) => m[1]));

const GUIDE_TITLES = [
  'Self-host weave: choose your door',
  'Door A: an edge gate',
  'Door C: sign in with a provider',
  'Deploy: Railway',
  'Deploy: Fly.io, Render, a VPS, Docker',
  'Backup and restore',
  'Environment reference',
];
const guide = (name) => GUIDES.find((g) => g.name === name);

test('the Dockerfile pins a node 22.x-slim tag at or above 22.16 by digest and runs the serve verb as a non-root user', () => {
  const from = DOCKERFILE.match(/^FROM node:(\d+)\.(\d+)\.(\d+)-slim@sha256:[0-9a-f]{64}$/m);
  assert.ok(from, 'FROM pins an exact node:<major>.<minor>.<patch>-slim tag and its sha256 digest');
  assert.equal(Number(from[1]), 22);
  assert.equal(`${from[1]}.${from[2]}.${from[3]}`, NODE_VERSION, `.node-version names the image's Node, so a gate can run it: ${NODE_VERSION}`);
  assert.ok(Number(from[2]) >= 16, `node 22.${from[2]} is below 22.16, the floor package.json declares`);
  assert.match(DOCKERFILE, /^WORKDIR \/opt\/weave$/m);
  assert.match(DOCKERFILE, /^USER node$/m, 'the process runs as the image\'s unprivileged node user');
  assert.doesNotMatch(DOCKERFILE, /^VOLUME\b/m, 'no VOLUME instruction: Railway refuses a Dockerfile that carries one, and every manifest (railway.json, fly.toml, compose.yaml) mounts /data itself');
  assert.match(DOCKERFILE, /^RUN mkdir -p \/data && chown node:node \/data$/m, '/data exists and is owned by the node user before a volume mounts over it');
  assert.match(DOCKERFILE, /^EXPOSE 4400$/m);
  assert.match(DOCKERFILE, /^HEALTHCHECK [\s\S]*?\/api\/health/m, 'the health check probes /api/health');
  assert.match(DOCKERFILE, /^CMD \["node", ?"bin\/weave\.js", ?"serve"\]$/m, 'CMD is the serve verb, port/host/data from the environment');
  assert.doesNotMatch(DOCKERFILE, /^RUN .*(npm|build)/m, 'weave has no dependencies and no build step');
});

test('the image\'s Node is declared in .node-version, satisfies the engines floor, and a required gate runs it (Issue #1653)', () => {
  assert.match(NODE_VERSION, /^\d+\.\d+\.\d+$/, '.node-version holds one exact version and nothing else');
  const [major, minor] = NODE_VERSION.split('.').map(Number);
  const floor = JSON.parse(read('package.json')).engines.node.match(/^>=(\d+)\.(\d+)$/);
  assert.ok(floor, 'engines.node is a >=<major>.<minor> floor');
  assert.ok(major > Number(floor[1]) || (major === Number(floor[1]) && minor >= Number(floor[2])), `the image's Node ${NODE_VERSION} is at or above the engines floor ${floor[0]}`);
  const gate = DEV_WORKFLOW.slice(DEV_WORKFLOW.indexOf('  gate:'), DEV_WORKFLOW.indexOf('  deploy:'));
  assert.match(gate, /node-version-file: \.node-version\n/, 'the Dev gate boots on the image\'s Node, so a release that needs a newer one fails a required check instead of production');
  assert.doesNotMatch(gate, /node-version: /, 'no second version is pinned beside the file');
});

test('.dockerignore keeps workspace state, the browser install and the suite out of the image', () => {
  for (const pattern of ['**/*.db', '**/*.db-wal', '**/*.db-shm', '**/files/', '**/node_modules', '.jj', 'test/', 'docs/screenshots']) {
    assert.ok(IGNORE.split('\n').map((l) => l.trim()).includes(pattern), `.dockerignore lists ${pattern}`);
  }
});

test('compose.yaml mounts /data, probes /api/health, and is a compose file Docker accepts', () => {
  assert.match(COMPOSE, /:\/data\b/, 'a volume is mounted at /data');
  assert.match(COMPOSE, /\/api\/health/, 'the health check probes /api/health');
  assert.match(COMPOSE, /WEAVE_DATA: \/data\/workspace\.db/, 'the workspace lives on the volume');
  assert.match(COMPOSE, /"4400:4400"/, 'the port is published');
  if (!dockerReady()) return;
  execFileSync('docker', ['compose', '-f', join(ROOT, 'compose.yaml'), 'config', '-q'], { stdio: 'pipe' });
});

test('railway.json is valid config-as-code: /api/health, restart on failure, one replica, the serve verb', () => {
  const cfg = JSON.parse(RAILWAY);
  assert.equal(cfg.$schema, 'https://railway.com/railway.schema.json');
  assert.equal(cfg.build.builder, 'DOCKERFILE');
  assert.equal(cfg.deploy.healthcheckPath, '/api/health');
  assert.equal(cfg.deploy.restartPolicyType, 'ON_FAILURE');
  assert.equal(cfg.deploy.numReplicas, 1, 'a volume attaches to one service; replicas stay at 1');
  assert.equal(cfg.deploy.requiredMountPath, '/data');
  assert.match(cfg.deploy.startCommand, /node bin\/weave\.js serve/);
});

const IMPORT = /^\s*(?:import|export)\b[^'"();]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm;
function importClosure(entry, source = read) {
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const m of source(file).matchAll(IMPORT)) {
      const target = m[1] ?? m[2] ?? m[3];
      if (target.startsWith('.')) walk(posix.join(posix.dirname(file), target));
    }
  };
  walk(entry);
  return [...seen].sort();
}

test('the import walk follows static, side-effect, re-exported, multi-line and dynamic imports, through every level', () => {
  const tree = {
    'src/a.js': "import {\n  b,\n} from './b.js';\nimport './c.js';\nimport { join } from 'node:path';",
    'src/b.js': "export { d } from './deep/d.mjs';",
    'src/c.js': "const e = await import('./e.js');",
    'src/deep/d.mjs': "import a from '../a.js';",
    'src/e.js': '',
  };
  assert.deepEqual(importClosure('src/a.js', (file) => tree[file]), Object.keys(tree).sort());
});

test('railway.json watches exactly the files the supervisor process runs from the image, never every push to main (Issue #548, Issue #1648)', () => {
  const branch = read('bin/weave.js').split("if (command === 'supervise') {")[1]?.split("if (command === 'serve'")[0] ?? '';
  const entries = [...branch.matchAll(IMPORT)].map((m) => posix.join('bin', m[3] ?? ''));
  assert.deepEqual(entries, ['src/supervisor.js'], 'the supervise branch of bin/weave.js loads the supervisor and nothing else');
  const files = importClosure('src/supervisor.js');
  assert.ok(files.includes('src/backup.js') && files.includes('src/update-check.js'), 'the walk reaches the supervisor\'s own imports');
  const { watchPatterns } = JSON.parse(RAILWAY).build;
  assert.deepEqual([...watchPatterns].sort(), ['Dockerfile', 'railway.json', 'bin/weave.js', ...files].map((file) => `/${file}`).sort(), 'workers reach production through the supervisor swap; only the image, its manifest and the files the supervisor runs redeploy the one-volume container');
});

test('the Railway guide has the operator set the health check on the service, since Railway recorded null for the railway.json deploy section (Issue #473)', () => {
  const rw = guide('Deploy: Railway').doc;
  const intro = rw.split('\n## ')[0];
  assert.doesNotMatch(intro, /railway\.json[^.]*health check/, 'the intro no longer promises that railway.json alone sets the health check');
  const step5 = rw.split('\n## 5. ')[1]?.split('\n## ')[0] ?? '';
  assert.match(step5, /Healthcheck Path/, 'step 5 names the dashboard field');
  assert.match(step5, /\/api\/health/);
  assert.match(step5, /\b120\b/, 'step 5 gives the timeout');
  assert.match(step5, /null/, 'step 5 says what Railway recorded for the file values');
  assert.match(step5, /Deployments/, 'step 5 says where to read the check back');
  assert.match(rw, /Settings → Deploy → Healthcheck Path/);
});

test('fly.toml runs one machine with a /data mount, the internal port from PORT, and a health check', () => {
  assert.match(FLY, /^\[\[?mounts\]?\]\n\s+source = "weave_data"\n\s+destination = "\/data"/m);
  assert.match(FLY, /^\[http_service\]\n(?:.*\n)*?\s+internal_port = 4400/m);
  assert.match(FLY, /min_machines_running = 1/);
  assert.match(FLY, /auto_stop_machines = "off"/, 'one always-on machine: the single writer never sleeps mid-WAL');
  assert.match(FLY, /^\[\[http_service\.checks\]\]\n(?:.*\n)*?\s+path = "\/api\/health"/m);
  const env = FLY.split('\n[env]\n')[1]?.split('\n[')[0] ?? '';
  assert.match(env, /PORT = "4400"/);
  assert.match(env, /WEAVE_HOST = "0\.0\.0\.0"/);
  assert.match(env, /WEAVE_DATA = "\/data\/workspace\.db"/);
});

test('the environment contract cannot drift: the reference guide, the Dockerfile and compose name the same variables', () => {
  const ref = guide('Environment reference');
  assert.ok(ref, 'there is an Environment reference guide');
  const contract = ref.doc.split('\n## ').find((s) => s.startsWith('The deploy contract\n'));
  assert.ok(contract, 'the guide has a section headed The deploy contract');
  const documented = varsIn(contract);
  for (const v of SPEC_VARS) assert.ok(documented.has(v), `the deploy contract documents ${v}`);
  const artifacts = new Set([...varsIn(DOCKERFILE), ...varsIn(COMPOSE)]);
  assert.deepEqual([...documented].sort(), [...artifacts].sort(),
    'every variable the deploy contract documents is in the Dockerfile/compose env block, and nothing undocumented is');
  for (const [file, text] of [['railway.json', RAILWAY], ['fly.toml', FLY]]) {
    for (const v of varsIn(text)) assert.ok(documented.has(v), `${file} names ${v}, which the guide does not document`);
  }
  assert.doesNotMatch(ref.doc, /reserved for phase/i, 'no variable is still a promise');
  assert.match(read('bin/weave.js'), /process\.env\.WEAVE_BACKUP_DEST/, 'serve reads WEAVE_BACKUP_DEST');
  assert.match(read('src/backup.js'), /env\.WEAVE_BACKUP_DEST/, 'backup reads WEAVE_BACKUP_DEST');
  assert.doesNotMatch(ref.doc, /`WEAVE_BACKUP_DEST`[^\n]*reserved/i, 'the reference no longer calls it reserved');
});

test('every variable the CLI help names is in the reference guide, the Dockerfile and compose', () => {
  const help = read('bin/weave.js').split('\nEnv: ')[1]?.split('`')[0] ?? '';
  const named = [...varsIn(help)];
  assert.ok(named.includes('WEAVE_ALLOWED_HOSTS') && named.length >= 10, `the Env: lines of the CLI help were found (${named.length} variables)`);
  for (const [file, text] of [['the Environment reference guide', guide('Environment reference').doc], ['the Dockerfile', DOCKERFILE], ['compose.yaml', COMPOSE]]) {
    const missing = named.filter((v) => !varsIn(text).has(v));
    assert.deepEqual(missing, [], `${file} does not name ${missing.join(', ')}`);
  }
  for (const v of ['WEAVE_ALLOWED_HOSTS', 'WEAVE_FRAME_ANCESTORS', 'WEAVE_INLINE_FILE_TYPES']) {
    assert.match(guide('Environment reference').doc, new RegExp(`^\\| \\x60${v}\\x60 \\|`, 'm'), `the guide has a table row for ${v}`);
  }
});

test('the Dockerfile and compose agree with the code on what each variable does', () => {
  const bin = read('bin/weave.js');
  assert.match(bin, /flags\.port \?\? process\.env\.PORT \?\? 4400/);
  assert.match(bin, /flags\.host \?\? process\.env\.WEAVE_HOST \?\? '127\.0\.0\.1'/);
  assert.match(bin, /flags\.data \?\? process\.env\.WEAVE_DATA/);
  assert.match(read('src/keystore.js'), /env\?\.WEAVE_KEYSTORE_PASSPHRASE/);
  assert.match(read('src/engine.js'), /keystoreFilePath\(process\.env\.WEAVE_KEYSTORE\) \?\?/);
  assert.match(read('src/keystore.js'), /path !== join\(home, '\.weave', 'keystore\.json'\)\) return 'file'/);
  assert.match(read('src/engine.js'), /join\(dirname\(this\.store\.path\), 'files', id\)/);
  assert.match(DOCKERFILE, /WEAVE_KEYSTORE=\/data\/keystore\.json/);
});

test('the self-hosting guides ship in the Handbook seed with their exact titles, each ending on a check', () => {
  for (const title of GUIDE_TITLES) {
    const g = guide(title);
    assert.ok(g, `the seed ships no '${title}' guide`);
    assert.equal(g.audience, 'Human');
    assert.ok(g.doc.startsWith(`# ${title}\n`), `${title} opens on its own heading`);
    assert.match(g.doc, /## How you know it worked/, `${title} ends with a check`);
  }
  const orders = GUIDE_TITLES.map((t) => guide(t).order);
  assert.deepEqual(orders, [...orders].sort((a, b) => a - b), 'the guides read in the order listed');
  assert.equal(guide('Door B: passkeys'), undefined, 'the passkey guide is gone');
  for (const s of ['revoke-session', 'WEAVE_ORIGIN', 'WEAVE_TRUST_PROXY', 'wv_session', 'wv_']) {
    assert.ok(guide('Door C: sign in with a provider').doc.includes(s), `door C covers ${s}`);
  }
  for (const g of GUIDES) {
    const doc = g.doc.replace(/## Door B was removed[\s\S]*?(?=\n## |$)/, '');
    assert.doesNotMatch(doc, /weave account invite|remove-credential|Door B: passkeys|passkey/i, `${g.name} still points at the passkey door`);
  }
  assert.match(guide('Backup and restore').doc, /weave(\.js)? backup --data/, 'phase 3 landed: the guide documents the verb, not a promise');
});

test('the door and deploy guides carry the content the README used to hold, plus one block per gate and target', () => {
  const doors = guide('Self-host weave: choose your door').doc;
  for (const s of ['Edge gate', 'OIDC', 'Tailscale']) assert.ok(doors.includes(s), `the matrix names ${s}`);
  assert.match(doors, /## Door B was removed[\s\S]*0\.4 series[\s\S]*after 0\.4\.52/, 'the door guide says plainly that door B was removed, and in which series');
  const a = guide('Door A: an edge gate').doc;
  for (const s of ['Cloudflare Access', 'tailscale serve', 'basic_auth', 'oauth2-proxy', 'Authelia']) assert.ok(a.includes(s), `door A covers ${s}`);
  const rw = guide('Deploy: Railway').doc;
  for (const s of ['/data', 'WEAVE_DATA=/data/workspace.db', 'CNAME', '/api/health', 'numReplicas', 'RAILWAY_RUN_UID']) {
    assert.ok(rw.includes(s), `the Railway guide states ${s}`);
  }
  assert.match(rw, /cron[^\n]*cannot share the volume/i);
  const rest = guide('Deploy: Fly.io, Render, a VPS, Docker').doc;
  for (const s of ['## Fly.io', '## Render', '## A VPS', '## Docker', 'systemd', 'fly volumes create', 'compose up']) {
    assert.ok(rest.includes(s), `the deploy guide covers ${s}`);
  }
});

test('the README self-hosting section is an index into the guides and the container quick start', () => {
  const section = README.split('\n## Self-hosting\n')[1]?.split('\n## ')[0];
  assert.ok(section, 'README has a Self-hosting section');
  for (const title of GUIDE_TITLES) assert.ok(section.includes(title), `README points at '${title}'`);
  assert.match(section, /docker compose up/);
  assert.match(section, /Dockerfile/);
  assert.ok(section.length < 4000, 'the section is an index, not the guides pasted back in');
  assert.doesNotMatch(section, /systemd|Caddyfile/, 'the systemd and Caddy walkthroughs moved into the guides');
});

function dockerReady() {
  try {
    execFileSync('docker', ['info'], { stdio: 'pipe', timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}
const docker = (...args) => execFileSync('docker', args, { stdio: 'pipe', timeout: 600_000 }).toString().trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitHealthy(base, seconds = 90) {
  const until = Date.now() + seconds * 1000;
  let last = null;
  while (Date.now() < until) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) {
        const j = await r.json();
        if (j.ok) return j;
      }
      last = `HTTP ${r.status}`;
    } catch (err) {
      last = err.message;
    }
    await sleep(1000);
  }
  throw new Error(`/api/health never answered ok within ${seconds}s (last: ${last})`);
}
async function api(base, method, path, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body == null ? undefined : JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(j)}`);
  return j;
}

test('G3: docker build, run with the six variables, health ok, an entity survives a container restart', async (t) => {
  if (!dockerReady()) {
    t.diagnostic('G3 skipped: no Docker daemon answered `docker info` — start Docker (or colima) to run the container gate');
    return;
  }
  assert.ok(existsSync(join(ROOT, 'Dockerfile')));
  const tag = `weave-g3:${process.pid}`;
  const name = `weave-g3-${process.pid}`;
  const volume = `${name}-data`;
  try {
    docker('build', '-q', '-t', tag, ROOT);
    docker('volume', 'create', volume);
    docker('run', '-d', '--name', name, '-p', '127.0.0.1::4400', '-v', `${volume}:/data`,
      '-e', 'PORT=4400', '-e', 'WEAVE_HOST=0.0.0.0', '-e', 'WEAVE_DATA=/data/workspace.db',
      '-e', 'WEAVE_ORIGIN=http://127.0.0.1:4400', '-e', 'WEAVE_KEYSTORE_PASSPHRASE=g3-gate', '-e', 'WEAVE_BACKUP_DEST=', '-e', 'WEAVE_UPDATE_CHECK=off',
      tag);
    const baseNow = () => `http://127.0.0.1:${docker('port', name, '4400').split('\n')[0].split(':').pop()}`;
    let base = baseNow();
    const healthy = async () => {
      base = baseNow();
      try { return await waitHealthy(base); } catch (err) {
        throw new Error(`${err.message}\n--- docker logs ---\n${execFileSync('docker', ['logs', '--tail', '30', name], { stdio: 'pipe' })}`);
      }
    };
    const first = await healthy();
    assert.equal(first.workspace, 'personal-workspace', 'the workspace on the volume is the one the health reports');
    await api(base, 'POST', '/api/spaces', { name: 'G3' });
    const table = await api(base, 'POST', '/api/tables', { space: 'G3', name: 'Note' });
    await api(base, 'POST', `/api/tables/${table.id}/entities`, { name: 'survives a restart' });
    const before = (await api(base, 'POST', `/api/tables/${table.id}/query`, {})).total;
    assert.equal(before, 1);
    docker('restart', name);
    const second = await healthy();
    assert.ok(second.ok && first.ok, 'health ok twice');
    assert.notEqual(second.startedAt, first.startedAt, 'the second health is from the restarted process');
    assert.equal(second.workspace, first.workspace, 'the restart keeps the name the volume was given');
    const after = (await api(base, 'POST', `/api/tables/${table.id}/query`, {})).total;
    assert.equal(after, before, 'entity count unchanged across restart');
    assert.equal(docker('exec', name, 'id', '-u'), '1000');
    t.diagnostic(`G3 ran: ${tag} built, health ok twice, ${after} entity survived the restart`);
  } finally {
    for (const args of [['rm', '-f', name], ['volume', 'rm', '-f', volume], ['rmi', '-f', tag]]) {
      try { docker(...args); } catch {}
    }
  }
});

test('the Door C guide explains the account chip, both sign-out rows and the 30-day idle rule (Issue #718)', () => {
  const doc = guide('Door C: sign in with a provider').doc;
  const app = read('public/app.js');
  for (const label of ['Sign out', 'Sign out everywhere', 'Your menu']) {
    assert.ok(app.includes(`'${label}'`), `the app still labels a control '${label}'`);
    assert.ok(doc.includes(`**${label}**`), `door C names **${label}**`);
  }
  assert.ok(doc.includes('**Sign out of <workspace>**'), 'door C names the Sign out tooltip');
  assert.match(doc, /## Your account and signing out\n/, 'the chip has its own section');
  const section = doc.split('## Your account and signing out\n')[1].split('\n## ')[0];
  for (const s of ['sidebar', '30 days', 'Each workspace checks its own account and session', 'POST /api/auth/logout?everywhere=1']) {
    assert.ok(section.includes(s), `the section covers ${s}`);
  }
});
