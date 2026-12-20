#!/usr/bin/env node
// Deploy diretto su GitHub: verifica, commit e push; GitHub Actions pubblica immagine, Pages e release.
//
//   npm run github                          → stato: repository, ultimo deploy, indirizzi
//   npm run github:publish                  → test, commit di tutto, push sul ramo corrente
//   npm run github:publish -- -m "feat(web): palette"
//   npm run github:release -- patch         → come sopra + versione 0.1.1 e tag v0.1.1 (release su GitHub)
//   npm run github:release -- 1.2.0
//
// Opzioni: --remote <url>   collega il repository (prima volta)
//          --skip-checks    niente typecheck e test locali (li rifà comunque GitHub Actions)
//          --watch          segue il workflow di deploy fino alla fine (serve la CLI gh)
//          --dry-run        mostra cosa farebbe, senza commit né push
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fail, npm, ok, ROOT, step, warn } from './lib.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, short) => {
  const i = args.findIndex((a) => a === name || (short && a === short));
  return i >= 0 ? args[i + 1] : undefined;
};
const command = args[0] && !args[0].startsWith('-') ? args[0] : 'status';
const dryRun = flag('--dry-run');

function run(cmd, cmdArgs, { capture = true, allowFail = false } = {}) {
  const r = spawnSync(cmd, cmdArgs, { cwd: ROOT, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit', shell: process.platform === 'win32' && cmd !== 'git' });
  const res = { code: r.status ?? 1, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
  if (res.code !== 0 && !allowFail) {
    fail(`${cmd} ${cmdArgs.join(' ')}\n${res.err || res.out}`);
    process.exit(1);
  }
  return res;
}
const git = (a, o) => run('git', a, o);
const hasGh = () => spawnSync('gh', ['--version'], { stdio: 'ignore', shell: process.platform === 'win32' }).status === 0;

/** owner/repo da un URL https o ssh di GitHub. */
function slugOf(url) {
  const m = /github\.com[:/]([^/]+)\/([^/.]+?)(\.git)?$/.exec(url ?? '');
  return m ? { owner: m[1], repo: m[2] } : null;
}

function links(slug) {
  const lower = `${slug.owner}/${slug.repo}`.toLowerCase();
  return {
    repo: `https://github.com/${slug.owner}/${slug.repo}`,
    actions: `https://github.com/${slug.owner}/${slug.repo}/actions/workflows/deploy.yml`,
    image: `ghcr.io/${lower}`,
    packages: `https://github.com/${slug.owner}/${slug.repo}/pkgs/container/${slug.repo.toLowerCase()}`,
    pages: `https://${slug.owner.toLowerCase()}.github.io/${slug.repo}/`,
    releases: `https://github.com/${slug.owner}/${slug.repo}/releases`,
  };
}

function printLinks(slug) {
  const l = links(slug);
  console.log(`
  Workflow     ${l.actions}
  Immagine     docker run --rm -p 8080:8080 ${l.image}:latest
               (podman run --rm -p 8080:8080 ${l.image}:latest)
  Pacchetto    ${l.packages}
  Demo         ${l.pages}
  Release      ${l.releases}`);
}

// ── repository ──────────────────────────────────────────────────────────────────────
if (spawnSync('git', ['--version'], { stdio: 'ignore' }).status !== 0) {
  fail('git non trovato: installalo (https://git-scm.com) e riprova.');
  process.exit(1);
}
if (!existsSync(join(ROOT, '.git'))) {
  if (command === 'status' || dryRun) {
    warn('la cartella non è ancora un repository git: usa npm run github:publish -- --remote https://github.com/<utente>/<repo>.git');
    process.exit(0);
  }
  step('Repository');
  git(['init', '-b', 'main']);
  ok('repository git creato (ramo main)');
}

let remote = git(['remote', 'get-url', 'origin'], { allowFail: true }).out;
const newRemote = option('--remote');
if (newRemote && newRemote !== remote) {
  if (!dryRun) git(remote ? ['remote', 'set-url', 'origin', newRemote] : ['remote', 'add', 'origin', newRemote]);
  remote = newRemote;
  ok(`origin → ${remote}`);
}
const slug = slugOf(remote);
if (!remote) {
  fail(`nessun repository remoto. Crealo su GitHub (vuoto, senza README) e collegalo:
    npm run github:publish -- --remote https://github.com/<utente>/mapping-lab-app.git
  oppure, con la CLI gh:  gh repo create mapping-lab-app --private --source . --remote origin`);
  process.exit(1);
}
if (!slug) warn(`origin (${remote}) non è su github.com: il push funziona, ma GitHub Actions no.`);

const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true }).out || 'main';

// ── stato ───────────────────────────────────────────────────────────────────────────
if (command === 'status') {
  step('GitHub');
  ok(`origin: ${remote} · ramo ${branch}`);
  const dirty = git(['status', '--porcelain']).out;
  dirty ? warn(`${dirty.split('\n').length} file modificati non ancora pubblicati`) : ok('nessuna modifica locale');
  if (slug && hasGh()) {
    const r = run('gh', ['run', 'list', '--workflow', 'deploy.yml', '--limit', '3', '--json', 'displayTitle,status,conclusion,headBranch,createdAt', '--template', '{{range .}}{{.createdAt}}  {{.status}} {{.conclusion}}  {{.headBranch}}  {{.displayTitle}}{{"\\n"}}{{end}}'], { allowFail: true });
    if (r.code === 0 && r.out) console.log(`\nUltimi deploy:\n${r.out}`);
  }
  if (slug) printLinks(slug);
  process.exit(0);
}

if (command !== 'publish' && command !== 'release') {
  fail(`comando sconosciuto "${command}": usa status, publish o release`);
  process.exit(1);
}

// ── versione (solo release) ─────────────────────────────────────────────────────────
const pkgPath = join(ROOT, 'package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
let version;
if (command === 'release') {
  const what = args[1] && !args[1].startsWith('-') ? args[1] : 'patch';
  const [ma, mi, pa] = pkg.version.split('-')[0].split('.').map(Number);
  version =
    what === 'major' ? `${ma + 1}.0.0` : what === 'minor' ? `${ma}.${mi + 1}.0` : what === 'patch' ? `${ma}.${mi}.${pa + 1}` : what.replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) {
    fail(`versione non valida: ${what} (usa patch, minor, major o x.y.z)`);
    process.exit(1);
  }
  if (git(['tag', '--list', `v${version}`]).out) {
    fail(`il tag v${version} esiste già`);
    process.exit(1);
  }
  step(`Release v${version} (da ${pkg.version})`);
}

// ── verifiche locali ────────────────────────────────────────────────────────────────
if (!flag('--skip-checks')) {
  step('Verifiche (salta con --skip-checks)');
  if (!existsSync(join(ROOT, 'node_modules'))) {
    fail('dipendenze assenti: esegui prima npm run setup');
    process.exit(1);
  }
  for (const s of ['typecheck', 'test']) {
    if (npm(['run', s]).code !== 0) {
      fail(`npm run ${s} non passa: correggi prima di pubblicare (GitHub Actions lo bloccherebbe comunque).`);
      process.exit(1);
    }
    ok(`npm run ${s}`);
  }
}

// Il lockfile rende uguali le installazioni locali, in CI e nell'immagine.
if (!existsSync(join(ROOT, 'package-lock.json'))) {
  // Al massimo un minuto: senza registry raggiungibile si prosegue senza.
  const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', '--fetch-retries=0'], {
    cwd: ROOT,
    stdio: 'ignore',
    timeout: 60_000,
    shell: process.platform === 'win32',
  });
  r.status === 0 ? ok('package-lock.json creato') : warn('package-lock.json non creato (registry non raggiungibile?): GitHub Actions userà npm install');
}

// ── commit, tag, push ──────────────────────────────────────────────────────────────
step('Commit');
if (version && !dryRun) {
  pkg.version = version;
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
}
const changes = git(['status', '--porcelain']).out;
if (!changes) ok('niente da salvare: si pubblica l’ultimo commit');
else {
  console.log(changes.split('\n').slice(0, 15).join('\n') + (changes.split('\n').length > 15 ? '\n…' : ''));
  const message = option('--message', '-m') ?? (version ? `chore(release): v${version}` : `chore: aggiornamento ${new Date().toISOString().slice(0, 10)}`);
  if (dryRun) ok(`(prova) commit "${message}"`);
  else {
    git(['add', '-A']);
    // Il controllo dei messaggi (commitlint) resta attivo: un messaggio non convenzionale viene rifiutato.
    run('git', ['commit', '-m', message], { capture: false });
    ok(`commit "${message}"`);
  }
}
if (version && !dryRun) {
  git(['tag', '-a', `v${version}`, '-m', `Mapping Lab ${version}`]);
  ok(`tag v${version}`);
}

step('Push');
if (dryRun) ok(`(prova) git push origin ${branch}${version ? ` e tag v${version}` : ''}`);
else {
  const p = run('git', ['push', '-u', 'origin', branch, ...(version ? ['--follow-tags'] : [])], { capture: false, allowFail: true });
  if (p.code !== 0) {
    fail(`push rifiutato. Cause frequenti:
    · credenziali: accedi con "gh auth login" oppure usa un token (Settings → Developer settings → Personal access tokens)
    · il remoto ha commit che non hai: git pull --rebase origin ${branch}, poi riprova
    · rete aziendale: imposta il proxy (git config --global http.proxy http://proxy:porta)${
      version ? `\n  Commit e tag v${version} sono già pronti in locale: risolto il problema, git push -u origin ${branch} --follow-tags` : ''
    }`);
    process.exit(1);
  }
  ok(`pubblicato su ${remote}`);
}

if (slug) {
  if (branch !== 'main' && branch !== 'master' && !version) warn(`ramo ${branch}: GitHub Actions esegue i controlli, il deploy parte solo da main/master o da un tag.`);
  printLinks(slug);
  if (flag('--watch') && !dryRun) {
    if (!hasGh()) warn('per --watch serve la CLI gh (https://cli.github.com)');
    else {
      step('Deploy in corso');
      // Il run compare qualche secondo dopo il push.
      spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},5000)']);
      const id = run('gh', ['run', 'list', '--workflow', 'deploy.yml', '--limit', '1', '--json', 'databaseId', '--jq', '.[0].databaseId'], { allowFail: true }).out;
      if (id) process.exit(run('gh', ['run', 'watch', id, '--exit-status'], { capture: false, allowFail: true }).code);
    }
  }
}
