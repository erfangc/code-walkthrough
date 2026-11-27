#!/usr/bin/env node
// The code walkthrough's one script. A walkthrough is a folder holding trace.json; everything else is built from it.
// Run it from anywhere inside the repository being walked through. Options for every command:
//   --root <dir>        the repository the trace's refs are relative to (default: the git top level of the cwd)
//   --dir <dir>         where walkthroughs live, relative to the root (default: docs/walkthroughs)
//   --migrations <dir>  the SQL migrations that create the schema, relative to the root (default: the first of
//                       db/migration, src/main/resources/db/migration, migrations, db/migrations that exists)
// Commands:
//   new "<Title>" [--keep]       create the folder and an empty trace.json: under <dir>/scratch/ (ignored by git)
//                                for a quick question, under <dir>/ with --keep for one to commit
//   check <trace.json>           the trace against its format, its own stacks and transactions, the code and the schema
//   build <trace.json>           check, then write walkthrough.html beside the trace: one file with three.js, the trace,
//                                the theme and the fonts inlined, which opens from disk on any machine with WebGL
//   keep <slug>                  move a scratch walkthrough to docs/walkthroughs/<slug>/ so it can be committed
//   diff <old.json> <new.json>   what changed in a flow between two traces of the same scenario
//   stills <walkthrough.html> [--theme dark|light|both] [--steps 1,5,9]
//                                screenshots of chosen steps from three camera poses, and the label report: overlaps
//                                (must be 0), coverage of the top-ranked labels, and flicker during a slow orbit
import {existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync} from 'node:fs';
import {dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const skill = resolve(here, '..');
const [cmd, ...args] = process.argv.slice(2);
const flag = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const gitTop = dir => { try { return execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], {stdio: ['ignore', 'pipe', 'ignore']}).toString().trim(); } catch { return null; } };
const root = resolve(flag('root') || gitTop(process.cwd()) || process.cwd());
const WALKS = join(root, flag('dir') || process.env.WALKTHROUGH_DIR || 'docs/walkthroughs');
const SCRATCH = join(WALKS, 'scratch');
const MIGRATIONS = (() => {
  const given = flag('migrations') || process.env.WALKTHROUGH_MIGRATIONS;
  if (given) return join(root, given);
  return ['db/migration', 'src/main/resources/db/migration', 'migrations', 'db/migrations'].map(d => join(root, d)).find(existsSync) || null;
})();
const headCommit = () => { try { return execFileSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], {stdio: ['ignore', 'pipe', 'ignore']}).toString().trim(); } catch { return ''; } };
const requireFromSkill = createRequire(join(skill, 'package.json'));
// a folder whose contents git should never see: scratch walkthroughs, stills
const ignoredDir = dir => { mkdirSync(dir, {recursive: true}); const g = join(dir, '.gitignore'); if (!existsSync(g)) writeFileSync(g, '*\n'); };

function loadModel(){
  const ctx = {}; vm.createContext(ctx);
  vm.runInContext(readFileSync(join(skill, 'engine/trace-model.js'), 'utf8'), ctx);
  return ctx;
}
const slugOf = t => t.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const readTrace = p => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch (e) { throw new Error(`${p} is not valid JSON: ${e.message}`); } };

/* ---------- the schema, rebuilt from the SQL migrations ---------- */
// Flyway's V<n>__name.sql in version order; any other naming (001_init.sql, 20260101_x.sql) in natural name order.
function schemaFromMigrations(){
  const dir = MIGRATIONS, tables = new Map();
  if (!dir) return null;
  const version = f => { const m = f.match(/^V(\d+(?:[._]\d+)*)__/); return m ? m[1].split(/[._]/).map(Number) : null; };
  const byVersion = (a, b) => { const A = version(a), B = version(b);
    if (A && B){ for (let k = 0; k < Math.max(A.length, B.length); k++){ const d = (A[k] || 0) - (B[k] || 0); if (d) return d; } return 0; }
    return a.localeCompare(b, undefined, {numeric: true}); };
  const files = readdirSync(dir).filter(f => f.endsWith('.sql') && !/^[UR]\d*__/.test(f)).sort(byVersion);
  for (const f of files){
    const sql = readFileSync(join(dir, f), 'utf8').replace(/--.*$/gm, '');
    // One statement at a time, in the order the file runs them: a migration may drop a table and then rename
    // another to the dropped name, which only reads right in that order.
    const statement = /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?(\w+)"?\s*\(([\s\S]*?)\);|alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:public\.)?"?(\w+)"?\s+([\s\S]*?);|drop\s+table\s+(?:if\s+exists\s+)?(?:public\.)?"?(\w+)"?/gi;
    for (const m of sql.matchAll(statement)){
      if (m[1]){
        const cols = new Set();
        m[2].split(/,(?![^(]*\))/).forEach(line => { const c = line.trim().match(/^"?(\w+)"?\s+\w/); if (c && !/^(constraint|primary|foreign|unique|check|exclude)$/i.test(c[1])) cols.add(c[1].toLowerCase()); });
        tables.set(m[1].toLowerCase(), cols);
      } else if (m[3]){
        const name = m[3].toLowerCase(), body = m[4];
        const ren = body.match(/^rename\s+to\s+"?(\w+)"?/i);
        if (ren){ tables.set(ren[1].toLowerCase(), tables.get(name) || new Set()); tables.delete(name); continue; }
        const cols = tables.get(name); if (!cols) continue;
        for (const a of body.matchAll(/add\s+column\s+(?:if\s+not\s+exists\s+)?"?(\w+)"?/gi)) cols.add(a[1].toLowerCase());
        for (const a of body.matchAll(/drop\s+column\s+(?:if\s+exists\s+)?"?(\w+)"?/gi)) cols.delete(a[1].toLowerCase());
        for (const a of body.matchAll(/rename\s+column\s+"?(\w+)"?\s+to\s+"?(\w+)"?/gi)){ cols.delete(a[1].toLowerCase()); cols.add(a[2].toLowerCase()); }
      } else {
        tables.delete(m[5].toLowerCase());
      }
    }
  }
  return tables;
}

/* ---------- check ---------- */
function checkRef(ref, symbol, problems, where){
  if (!ref) return;
  const m = ref.match(/^(.+?)(?::(\d+))?$/);
  const file = join(root, m[1]);
  if (!existsSync(file)){ problems.errors.push(`${where}: ${ref} — no such file`); return; }
  if (!m[2]) return;
  const lines = readFileSync(file, 'utf8').split('\n'), line = +m[2];
  if (line < 1 || line > lines.length){ problems.errors.push(`${where}: ${ref} — the file has ${lines.length} lines`); return; }
  if (!symbol) return;
  const has = l => new RegExp(`\\b${symbol.replace(/[$]/g, '\\$')}\\b`).test(l);
  if (has(lines[line - 1])) return;
  for (let d = 1; d <= 15; d++){
    for (const at of [line - d, line + d]) if (at >= 1 && at <= lines.length && has(lines[at - 1])){
      problems.warnings.push(`${where}: ${ref} — "${symbol}" is at line ${at} now`); return;
    }
  }
  const anywhere = lines.findIndex(l => new RegExp(`(fun|function|def|const|let|async)\\s+${symbol}\\b|\\b${symbol}\\s*[(=:]`).test(l));
  if (anywhere >= 0) problems.warnings.push(`${where}: ${ref} — "${symbol}" is at line ${anywhere + 1} now`);
  else problems.errors.push(`${where}: ${ref} — "${symbol}" is not in that file`);
}

function check(tracePath, {quiet = false} = {}){
  const trace = readTrace(tracePath);
  const {compileTrace} = loadModel();
  const model = compileTrace(trace);
  const problems = {errors: [...model.errors], warnings: [...model.warnings]};
  ['title', 'question', 'scenario', 'processes', 'events'].forEach(k => trace[k] || problems.errors.push(`the trace has no "${k}"`));
  if (trace.scenario && !trace.scenario.input) problems.errors.push('scenario has no "input": the exact request the walkthrough follows');

  (trace.events || []).forEach((e, i) => {
    const where = `event ${i} (${e.op}${e.class ? ' ' + e.class + '.' + e.method : ''})`;
    if (e.op === 'call'){
      if (!e.ref) problems.warnings.push(`${where}: no ref`);
      // A proposed call is one the code does not have yet: its ref is today's nearest code, checked as a line only.
      checkRef(e.ref, e.proposed ? null : e.method, problems, where);
    } else checkRef(e.ref, null, problems, where);
    if (e.op === 'sql' && (e.kind === 'insert' || e.kind === 'update') && !(e.columns && e.columns.length))
      problems.warnings.push(`${where}: an ${e.kind} on ${e.table} names no columns`);
    (e.notTaken || []).forEach(n => checkRef(n.ref, null, problems, `${where} not taken`));
  });

  const schema = schemaFromMigrations();
  if (!schema && (trace.tables || []).some(t => !t.proposed)) problems.warnings.push('no migrations found (pass --migrations <dir>): the tables are not checked against the schema');
  if (schema) (trace.tables || []).forEach(t => {
    const pg = (trace.stores || []).find(s => s.id === t.store)?.kind === 'postgres';
    if (!pg) return;
    if (t.proposed) return;   // a table no migration creates yet, in a walkthrough of a design
    const cols = schema.get(t.id.toLowerCase());
    if (!cols){ problems.errors.push(`table "${t.id}" is not created by any migration in ${relative(root, MIGRATIONS)}`); return; }
    (t.columns || []).forEach(c => cols.has(c.toLowerCase()) || problems.warnings.push(`table "${t.id}": column "${c}" is not in the migrations`));
  });

  if (!quiet){
    problems.errors.forEach(e => console.log('error   ' + e));
    problems.warnings.forEach(w => console.log('warning ' + w));
    const calls = (trace.events || []).filter(e => e.op === 'call').length;
    console.log(`${problems.errors.length} error(s), ${problems.warnings.length} warning(s) · ${(trace.events || []).length} events, ${calls} frames, ${(trace.processes || []).length} processes`);
  }
  return {trace, problems};
}

/* ---------- build ---------- */
function threeSource(){
  try { return readFileSync(requireFromSkill.resolve('three/build/three.min.js'), 'utf8'); }
  catch { throw new Error(`three.js is not installed: run npm install in ${skill}`); }
}
async function build(tracePath){
  const {trace, problems} = check(tracePath);
  if (problems.errors.length){ console.log('Not built: fix the errors above first.'); process.exit(1); }
  const theme = readFileSync(join(skill, 'engine/theme.css'), 'utf8');
  const three = threeSource();
  const commit = trace.commit || headCommit();
  const out = join(dirname(resolve(tracePath)), 'walkthrough.html');
  // file links are relative to the page, so they open in this checkout: from disk, from any server, in a host app
  const sourceRoot = relative(dirname(out), root) || '.';
  const json = s => JSON.stringify(s).replace(/</g, '\\u003c');
  const html = readFileSync(join(skill, 'engine/template.html'), 'utf8')
    .replace('__TITLE__', () => trace.title.replace(/[<&]/g, ''))
    .replace('/*__THEME_TOKENS__*/\n', () => theme)
    .replace('/*__THREE__*/', () => three.replace(/<\/script/gi, '<\\/script'))
    .replace('/*__TRACE_MODEL__*/', () => readFileSync(join(skill, 'engine/trace-model.js'), 'utf8'))
    .replace('/*__TRACE__*/null', () => json(trace))
    .replace('/*__SOURCE__*/null', () => json({commit, root: sourceRoot, page: relative(root, out)}));
  writeFileSync(out, html);
  console.log(`built ${relative(root, out)} (${Math.round(html.length / 1024)} KB)`);
  return out;
}

/* ---------- diff ---------- */
function diff(a, b){
  const {compileTrace, auditTrace} = loadModel();
  const A = compileTrace(readTrace(a)), B = compileTrace(readTrace(b));
  const key = f => `${A.procs.get(f.proc)?.label || f.proc} ${f.cls}.${f.method}`;
  const keyB = f => `${B.procs.get(f.proc)?.label || f.proc} ${f.cls}.${f.method}`;
  const setA = new Set(A.frames.map(key)), setB = new Set(B.frames.map(keyB));
  const added = [...setB].filter(k => !setA.has(k)), removed = [...setA].filter(k => !setB.has(k));
  const nA = auditTrace(A).numbers, nB = auditTrace(B).numbers;
  console.log(`Frames removed (${removed.length}):`); removed.forEach(k => console.log('  − ' + k));
  console.log(`Frames added (${added.length}):`); added.forEach(k => console.log('  + ' + k));
  console.log('Numbers (old → new):');
  ['frames', 'processes', 'hops', 'queries', 'writes', 'transactions', 'outside', 'branches'].forEach(k => console.log(`  ${k.padEnd(13)} ${nA[k]} → ${nB[k]}${nA[k] !== nB[k] ? '  *' : ''}`));
  const procs = new Set([...Object.keys(nA.depth), ...Object.keys(nB.depth)]);
  procs.forEach(p => console.log(`  depth ${p.padEnd(7)} ${nA.depth[p] ?? '–'} → ${nB.depth[p] ?? '–'}${nA.depth[p] !== nB.depth[p] ? '  *' : ''}`));
}

/* ---------- stills ---------- */
async function stills(page, {theme = 'both', steps = null}){
  let chromium;
  try { ({chromium} = requireFromSkill('playwright')); }
  catch { throw new Error(`stills needs Playwright: run npm install in ${skill}, then npx playwright install chromium`); }
  const work = join(dirname(resolve(page)), '.work'); ignoredDir(work);
  const themes = theme === 'both' ? ['dark', 'light'] : [theme];
  const browser = await chromium.launch({args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']});
  const poses = [{name: 'follow', az: -28, el: 24}, {name: 'side', az: 20, el: 14}, {name: 'high', az: -50, el: 48}];
  let totalOverlaps = 0;
  for (const th of themes){
    const ctx = await browser.newContext({viewport: {width: 1600, height: 1000}, deviceScaleFactor: 1, colorScheme: th});
    const tab = await ctx.newPage();
    tab.on('pageerror', e => console.error(`[${th}] page error: ${e.message}`));
    tab.on('console', m => { if (m.type() === 'error') console.error(`[${th}] console: ${m.text()}`); });
    await tab.goto('file://' + resolve(page) + `#theme=${th}`);
    await tab.waitForFunction(() => window.__walk && window.__walk.ready, null, {timeout: 60000});
    const n = await tab.evaluate(() => window.__walk.steps);
    const chosen = steps || [...new Set([0, ...Array.from({length: 7}, (_, j) => Math.round((j + 1) * (n - 1) / 7))])];
    const lines = [], shots = [];
    const ov = await tab.evaluate(() => window.__walk.at(0, {overview: true}));
    await tab.waitForTimeout(80);
    const ovFile = join(work, `still-${th}-overview.jpg`); await tab.screenshot({path: ovFile, type: 'jpeg', quality: 82}); shots.push([ovFile, 'overview']);
    lines.push(`overview: ${ov.shown.length} labels, ${ov.overlaps} overlap(s)`); totalOverlaps += ov.overlaps;
    for (const s of chosen){
      for (const p of poses){
        const r = await tab.evaluate(([s, p]) => window.__walk.at(s, p), [s, p]);
        totalOverlaps += r.overlaps;
        const file = join(work, `still-${th}-${String(s + 1).padStart(3, '0')}-${p.name}.jpg`);
        if (p.name === 'follow'){ await tab.waitForTimeout(60); await tab.screenshot({path: file, type: 'jpeg', quality: 82}); shots.push([file, `step ${s + 1}`]); }
        lines.push(`step ${s + 1} ${p.name}: ${r.shown.length} labels, ${r.overlaps} overlap(s)${r.pairs.length ? ' ' + JSON.stringify(r.pairs) : ''}, coverage ${(r.coverage * 100).toFixed(0)}%`);
      }
      // flicker: a slow orbit in 24 small turns around the same point at the same distance; count labels that switch on
      // or off between neighbouring turns while their anchor stays in view (a label going behind an object is not flicker)
      const flicker = await tab.evaluate(s => {
        let prev = null, toggles = 0;
        window.__walk.at(s, {az: -28, el: 24});
        for (let a = 0; a < 24; a++){
          const r = window.__walk.at(s, {az: -28 + a * 2.5, el: 24, keep: true});
          const now = {shown: new Set(r.shown), visible: new Set(r.visible)};
          if (prev) for (const id of new Set([...now.shown, ...prev.shown]))
            if (now.visible.has(id) && prev.visible.has(id) && now.shown.has(id) !== prev.shown.has(id)) toggles++;
          prev = now;
        }
        return toggles;
      }, s);
      lines.push(`step ${s + 1} orbit: ${flicker} label switch(es) over 60°`);
    }
    // a contact sheet of the follow-pose stills
    const sheet = await ctx.newPage();
    const imgs = shots.map(([f, cap]) => `<figure><img src="data:image/jpeg;base64,${readFileSync(f).toString('base64')}"><figcaption>${cap}</figcaption></figure>`).join('');
    await sheet.setViewportSize({width: 1600, height: 400});
    await sheet.setContent(`<style>body{margin:0;background:#111;display:grid;grid-template-columns:repeat(3,1fr);gap:6px;padding:6px;font:14px sans-serif;color:#ccc}figure{margin:0}img{width:100%;display:block}</style>${imgs}`);
    const sheetFile = join(work, `stills-${th}.jpg`); await sheet.screenshot({path: sheetFile, type: 'jpeg', quality: 80, fullPage: true});
    writeFileSync(join(work, `labels-${th}.txt`), lines.join('\n') + '\n');
    console.log(`[${th}] ${relative(root, sheetFile)}`); lines.forEach(l => console.log('  ' + l));
    await ctx.close();
  }
  await browser.close();
  console.log(totalOverlaps ? `${totalOverlaps} label overlap(s): fix before publishing` : 'no label overlaps');
}

/* ---------- main ---------- */
if (cmd === 'new'){
  const title = args.find(a => !a.startsWith('--'));
  if (!title) throw new Error('Usage: new "<Title>" [--keep]');
  const dir = join(args.includes('--keep') ? WALKS : SCRATCH, slugOf(title));
  if (existsSync(join(dir, 'trace.json'))) throw new Error(`${relative(root, dir)}/trace.json exists`);
  if (!args.includes('--keep')) ignoredDir(SCRATCH);
  mkdirSync(dir, {recursive: true});
  const commit = headCommit();
  writeFileSync(join(dir, 'trace.json'), JSON.stringify({title, question: '', commit, scenario: {who: '', input: ''}, processes: [], stores: [], tables: [], channels: [], events: []}, null, 2) + '\n');
  console.log(`created ${relative(root, dir)}/trace.json`);
} else if (cmd === 'check'){
  const {problems} = check(args[0]); process.exit(problems.errors.length ? 1 : 0);
} else if (cmd === 'build'){
  await build(args[0]);
} else if (cmd === 'keep'){
  const from = join(SCRATCH, args[0]), to = join(WALKS, args[0]);
  if (!existsSync(from)) throw new Error(`${relative(root, from)} does not exist`);
  if (existsSync(to)) throw new Error(`${relative(root, to)} exists`);
  renameSync(from, to); console.log(`moved to ${relative(root, to)}: commit trace.json and walkthrough.html`);
} else if (cmd === 'diff'){
  diff(args[0], args[1]);
} else if (cmd === 'stills'){
  const themeFlag = flag('theme'), stepsFlag = flag('steps');
  await stills(args[0], {theme: themeFlag || 'both', steps: stepsFlag ? stepsFlag.split(',').map(n => +n - 1) : null});
} else {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 22).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
}
