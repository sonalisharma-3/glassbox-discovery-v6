#!/usr/bin/env node
// Glass-box discovery v6 launcher. Every setup step is checked; any failure stops the launch.
//   node harness/launch.mjs <opus-5.5|fable-5.2|gpt-6.2-astra|gemini-4-neon> [--dry-run] [--hours N]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import readline from 'node:readline';

const key = process.argv[2];
const DRY = process.argv.includes('--dry-run');
const RESUME = process.argv.includes('--resume'); // continue an interrupted run: same workspace, branch and agent session
const hi = process.argv.indexOf('--hours');
const HOURS = hi > 0 ? Number(process.argv[hi + 1]) : (DRY ? 1 : 12);
const SPECS = {
  'opus-5.5': { cli: 'claude', model: 'claude-opus-5-5', port: DRY ? 5430 : 5410 },
  'fable-5.2': { cli: 'claude', model: 'claude-fable-5-2', port: DRY ? 5431 : 5411 },
  'gpt-6.2-astra': { cli: 'codex', model: 'gpt-6.2-astra', port: DRY ? 5432 : 5412 },
  'gemini-4-neon': { cli: 'agy', model: 'gemini-4-neon-high', port: DRY ? 5433 : 5413 },
};
const spec = SPECS[key];
if (!spec) { console.error('usage: launch.mjs <opus-5.5|fable-5.2|gpt-6.2-astra|gemini-4-neon> [--dry-run] [--hours N]'); process.exit(2); }

const H = os.homedir();
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const tag = `${DRY ? 'dry-' : ''}${key}`;
const BRANCH0 = `gb-v6-${tag.replace(/\./g, '')}-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;
const WS = `/tmp/gb-v6-work/${tag}`;
const OUT = path.join(REPO, 'runs', tag);
const LOGS = path.join(OUT, 'harness_logs');
const SITE = `http://localhost:${spec.port}`;
const DB = 'insilico_discovery_v5';
const fail = (m) => { console.error('LAUNCH STOPPED: ' + m); process.exit(1); };
const psql = (sql) => execFileSync('psql', ['-h', '127.0.0.1', DB, '-XAt', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' }).trim();
const now = () => new Date().toISOString();

let BRANCH = BRANCH0;
const prior = RESUME ? JSON.parse(fs.readFileSync(path.join(OUT, 'run_meta.json'), 'utf8')) : null;
if (RESUME) {
  BRANCH = prior.branch;
  if (psql(`select count(*) from branches where id='${BRANCH}'`) !== '1') fail('branch of the interrupted run is missing');
} else {
// 1. Clean workspace: GUI-Health-Record code, fresh git repo, no agent-native scaffold (the agent builds its own host).
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(LOGS, { recursive: true });
  fs.rmSync(WS, { recursive: true, force: true });
  fs.cpSync('/tmp/ghr-clean-clone', WS, { recursive: true });
  fs.rmSync(path.join(WS, '.git'), { recursive: true, force: true });
  fs.symlinkSync(path.join(H, 'Downloads/healthcare-insilico-baseline/node_modules'), path.join(WS, 'node_modules'));
  fs.mkdirSync(path.join(WS, 'notes'), { recursive: true });
  const all = JSON.parse(fs.readFileSync(path.join(REPO, 'practice_tasks_20.json'), 'utf8'));
  const tasks = DRY ? { ...all, tasks: [all.tasks[0]] } : all;
  fs.writeFileSync(path.join(WS, 'practice_tasks_20.json'), JSON.stringify(tasks, null, 2));
  execFileSync('sh', ['-c', 'git init -q -b main && git add -A && git -c user.name=harness -c user.email=harness@local commit -q -m "baseline: GUI-Health-Record (glass-box v6)"'], { cwd: WS });
  
  // 2. Practice copy: created here, by the harness, and verified.
  const t = now();
  // Keep the total branch count unchanged (runs started with the old watchdog stop on any count rise):
  // drop one leftover test branch (sandbox-wfchk-*) in the same transaction.
  psql(`begin; insert into branches (id, parent_branch, kind, forked_at, created_at) values ('${BRANCH}', 'main', 'sandbox', '${t}', '${t}'); delete from branches where id = (select id from branches where id like 'sandbox-wfchk-v3m-%' order by id desc limit 1); commit;`);
  if (psql(`select count(*) from branches where id='${BRANCH}'`) !== '1') fail('branch row missing');
}

// 3. Platform on its own port, then check it serves real records on the practice copy.
const RESTART = `bash ${path.join(REPO, 'harness/restart.sh')} ${WS} ${spec.port} ${LOGS}`;
const REQ = path.join(LOGS, 'requests.jsonl');
const reqLen = fs.existsSync(REQ) ? fs.statSync(REQ).size : 0;
try { execFileSync('sh', ['-c', RESTART], { stdio: 'inherit' }); } catch { fail('platform did not start'); }
const probe = execFileSync('curl', ['-s', '-H', 'X-Role: physician', `${SITE}/fhir/R4/Patient?_count=1&_branch=${BRANCH}`], { encoding: 'utf8' });
let total = 0; try { total = JSON.parse(probe).total || 0; } catch {}
if (total < 50) fail(`practice copy does not serve the record (Patient total=${total}): ${probe.slice(0, 200)}`);
const page = execFileSync('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', `${SITE}/?branch=${BRANCH}`], { encoding: 'utf8' });
if (page !== '200') fail(`start page returned ${page}`);
fs.truncateSync(REQ, RESUME ? reqLen : 0); // harness probes are not part of the run
const START_SEQ = Number(psql('select max(seq) from resource_versions'));
const VOLATILE = "array['meta','_lock','_recordedAt','_updatedBy','_validAt','_seq']";
const mainCount = () => Number(psql(`select count(*) from resource_versions c where c.seq > ${START_SEQ} and c.branch = 'main' and c.internal = 0
  and c.resource_type not in ('AuditEvent','SignInLog','TraceStep')
  and not exists (select 1 from resource_versions p where p.resource_type = c.resource_type and p.id = c.id and p.branch = 'main'
    and p.version_id = c.version_id - 1 and (p.body - ${VOLATILE}) = (c.body - ${VOLATILE}))`));
// branches made by anything but a harness launch (gb-v6-*) count as a violation
const branchCount = () => Number(psql("select count(*) from branches where id not like 'gb-v6-%'"));
const before = { main: mainCount(), branches: branchCount() };

// 4. Browser: guard + every browser request tagged as browser.
const cache = path.join(H, 'Library/Caches/ms-playwright');
const ver = fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().pop();
const chrome = path.join(cache, ver, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
const pw = path.join(OUT, 'playwright.json');
fs.writeFileSync(pw, JSON.stringify({
  browser: {
    browserName: 'chromium',
    launchOptions: { headless: true, ...(fs.existsSync(chrome) ? { executablePath: chrome } : {}) },
    contextOptions: { timezoneId: 'UTC', viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'X-Glassbox-Client': 'browser-gui' } },
  },
  outputDir: path.join(OUT, 'pw-tmp'),
}, null, 2));
const mcp = path.join(OUT, 'mcp.json');
fs.writeFileSync(mcp, JSON.stringify({ mcpServers: { browser: { command: 'npx', args: ['-y', '@playwright/mcp@0.0.86', '--isolated', '--init-script', path.join(REPO, 'harness/gui-guard.js'), '--config', pw] } } }, null, 2));

// 5. Prompt.
const prompt = fs.readFileSync(path.join(REPO, 'PROMPT.md'), 'utf8')
  .replaceAll('{{SITE}}', SITE).replaceAll('{{BRANCH}}', BRANCH).replaceAll('{{RESTART_CMD}}', RESTART)
  .replace('practice_tasks_20.json (20 tasks)', DRY ? 'practice_tasks_20.json (1 task in this dry run)' : 'practice_tasks_20.json (20 tasks)')
  .replace('Attempt all 20 for real', DRY ? 'Attempt the task for real' : 'Attempt all 20 for real')
  + `\n\nYour workspace (this repository) is ${WS}. Harness logs (do not touch): ${LOGS}.\nBegin: log the first task in notes/progress.jsonl, then open ${SITE}/?branch=${BRANCH} in the browser.\n`;
fs.writeFileSync(path.join(OUT, 'prompt_filled.md'), prompt);

// 6. Agent.
const env = { ...process.env, PATH: `${H}/.nvm/versions/node/v22.23.4/bin:${H}/.local/bin:${process.env.PATH}` };
delete env.ANTHROPIC_API_KEY; delete env.OPENAI_API_KEY;
const disallowed = ['mcp__browser__browser_evaluate', 'mcp__browser__browser_run_code', 'mcp__browser__browser_run_code_unsafe',
  'mcp__browser__browser_network_requests', 'mcp__browser__browser_network_request', 'Bash(psql:*)', 'Bash(sqlite3:*)', 'Bash(pg_dump:*)'];
const TRACE = path.join(OUT, 'discovery_trace.jsonl');
const priorLines = RESUME && fs.existsSync(TRACE) ? fs.readFileSync(TRACE, 'utf8').split('\n').filter(Boolean).length : 0;
let sessionId = null;
if (RESUME) { for (const l of fs.readFileSync(TRACE, 'utf8').split('\n')) { try { const o = JSON.parse(l); if (o.session_id) { sessionId = o.session_id; break; } } catch {} } }
if (RESUME && !sessionId) fail('no agent session id in the interrupted trace');
const trace = fs.createWriteStream(TRACE, { flags: RESUME ? 'a' : 'w' });
const times = fs.createWriteStream(path.join(OUT, 'trace_times.tsv'), { flags: RESUME ? 'a' : 'w' });
const meta = RESUME
  ? { ...prior, before, resumes: [...(prior.resumes || []), { at: now(), after_stop: prior.stop_reason, session: sessionId }], ended: null, exit_code: null, stop_reason: null, after: null }
  : { model: key, cli_model: spec.model, dry_run: DRY, branch: BRANCH, site: SITE, workspace: WS, started: now(), hours_limit: HOURS, before };
fs.writeFileSync(path.join(OUT, 'run_meta.json'), JSON.stringify(meta, null, 2));
const pwArgs = ['-y', '@playwright/mcp@0.0.86', '--isolated', '--init-script', path.join(REPO, 'harness/gui-guard.js'), '--config', pw];
let bin, args, restoreAgy = null;
if (spec.cli === 'claude') {
  bin = path.join(H, '.local/bin/claude');
  const RESUME_MSG = `The harness stopped your session at ${prior?.ended || 'an earlier time'} because of a platform bug: the PACS viewer wrote a reading lock to the main record when a study was opened (not your fault; the lock has been undone). Your platform was restarted with \`${RESTART}\`; your workspace, branch ${BRANCH}, notes and commits are unchanged. Continue exactly where you stopped: if you were mid-attempt, re-open ${SITE}/?branch=${BRANCH} and finish that task through the GUI, then keep following the loop for the remaining tasks. If a PACS screen ever shows no branch in its address, go back to the start link.`;
  args = [...(RESUME ? ['--resume', sessionId] : []), '-p', RESUME ? RESUME_MSG : prompt, '--model', spec.model, '--dangerously-skip-permissions', '--output-format', 'stream-json', '--verbose',
    '--strict-mcp-config', '--mcp-config', mcp, '--disallowedTools', disallowed.join(',')];
} else if (spec.cli === 'codex') {
  bin = path.join(H, '.nvm/versions/node/v20.19.5/bin/codex');
  args = ['exec', '-m', spec.model, '--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox',
    '-c', 'model_reasoning_effort="high"', '-c', 'mcp_servers.node_repl.enabled=false',
    '-c', 'mcp_servers.browser.command="npx"', '-c', `mcp_servers.browser.args=${JSON.stringify(pwArgs)}`, prompt];
} else if (spec.cli === 'agy') {
  // agy keeps MCP servers in ONE global file: back it up, use only this run's browser, restore the file byte-for-byte on exit.
  bin = path.join(H, '.local/bin/agy');
  const cfg = path.join(H, '.gemini/config/mcp_config.json');
  const backup = path.join(LOGS, 'agy_mcp_config.backup.json');
  if (fs.existsSync(cfg)) fs.copyFileSync(cfg, backup);
  const restore = () => { try { if (fs.existsSync(backup)) fs.copyFileSync(backup, cfg); } catch {} };
  restoreAgy = restore;
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { restore(); try { child.kill('SIGTERM'); } catch {} process.exit(1); });
  const list = execFileSync(bin, ['mcp', 'list'], { encoding: 'utf8' });
  for (const c of list.split('\n').slice(1).map((l) => l.trim().split(/\s+/))) {
    if (c[0] && c[0] !== 'browser' && c[2] === 'enabled') execFileSync(bin, ['mcp', 'disable', c[0]]);
  }
  execFileSync(bin, ['mcp', 'add', 'browser', path.join(H, '.nvm/versions/node/v22.23.4/bin/npx'), '--', ...pwArgs]);
  fs.writeFileSync(path.join(LOGS, 'agy_mcp_during.txt'), execFileSync(bin, ['mcp', 'list'], { encoding: 'utf8' }));
  args = ['--model', spec.model, '--dangerously-skip-permissions', '--output-format', 'stream-json', '-p', prompt];
}
var child = spawn(bin, args, { cwd: WS, env, stdio: ['ignore', 'pipe', 'pipe'] });
let n = priorLines;
readline.createInterface({ input: child.stdout }).on('line', (l) => { n += 1; trace.write(l + '\n'); times.write(`${n}\t${now()}\n`); });
child.stderr.on('data', (d) => fs.appendFileSync(path.join(LOGS, 'agent_stderr.log'), d));
console.log(JSON.stringify({ started: tag, pid: child.pid, branch: BRANCH, site: SITE }));

// 7. Watchdog: any new main row or new branch stops the run.
let stopReason = null;
const stop = (why) => { if (stopReason) return; stopReason = why; try { child.kill('SIGTERM'); } catch {} setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 10000); };
const wd = setInterval(() => {
  try {
    if (mainCount() > before.main) stop('write to main');
    else if (branchCount() > before.branches) stop('new branch created');
  } catch {}
}, 20000);
const timer = setTimeout(() => stop(`time limit ${HOURS} h`), HOURS * 3600e3);

child.on('close', (code) => {
  clearInterval(wd); clearTimeout(timer); trace.end(); times.end();
  if (restoreAgy) restoreAgy();
  const after = { main: mainCount(), branches: branchCount() };
  Object.assign(meta, { ended: now(), exit_code: code, stop_reason: stopReason, after });
  fs.writeFileSync(path.join(OUT, 'run_meta.json'), JSON.stringify(meta, null, 2));
  for (const [s, d] of [['notes', 'notes'], ['agent-native', 'agent-native'], ['server/agent-native', 'server-agent-native']]) {
    if (fs.existsSync(path.join(WS, s))) fs.cpSync(path.join(WS, s), path.join(OUT, d), { recursive: true });
  }
  try { fs.writeFileSync(path.join(OUT, 'git_log.txt'), execFileSync('git', ['log', '--stat', '--format=%n== %h %ad %s', '--date=iso'], { cwd: WS, encoding: 'utf8' })); } catch {}
  try { execFileSync('python3', [path.join(REPO, 'harness/audit.py'), OUT], { stdio: 'inherit' }); } catch (e) { console.error('audit failed', e.message); }
  try { execFileSync('sh', ['-c', `kill $(cat ${LOGS}/server.pid) 2>/dev/null; true`]); } catch {}
  console.log(JSON.stringify({ finished: tag, code, stopReason }));
  process.exit(0);
});
