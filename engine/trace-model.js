// The trace model: turns a trace's event list into frames, stacks and per-step state, and measures the flow for the
// review panel. One file, used by the page (inlined by walkthrough.mjs build) and by the scripts (check, diff), so the
// page, the checker and the diff can never disagree about what a trace means. Plain script, no imports: it defines
// the globals compileTrace and auditTrace, and the scripts load it into a vm context.
/* eslint-disable no-unused-vars */

const TRACE_OPS = {
  call:     ['proc', 'class', 'method'],
  return:   ['proc'],
  send:     ['from', 'to', 'kind'],
  publish:  ['proc', 'channel'],
  consume:  ['proc', 'channel'],
  tx:       ['proc', 'id', 'action'],
  sql:      ['proc', 'table', 'kind'],
  external: ['proc', 'store'],
  branch:   ['proc', 'condition', 'taken'],
  finding:  ['proc', 'kind', 'text'],
};
const PROCESS_KINDS = ['browser', 'jvm', 'node', 'microvm', 'lambda', 'python', 'phone'];
const STORE_KINDS = ['postgres', 'redis', 'external'];
const LAYERS = ['ui', 'controller', 'service', 'repository', 'tool', 'client', 'worker', 'engine', 'framework'];
const SQL_KINDS = ['select', 'insert', 'update', 'delete'];
const SEND_KINDS = ['http', 'sse', 'invoke', 'stdio', 'spawn', 'websocket'];

/** The parameter names of a signature such as `placeOrder(customerId: Long, order: OrderRequest): OrderResponse`. */
function parametersOf(signature){
  if (!signature) return null;
  const open = signature.indexOf('('), close = signature.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const inside = signature.slice(open + 1, close).trim();
  if (!inside) return [];
  // split on commas that are not inside <...> or (...)
  const parts = []; let depth = 0, cur = '';
  for (const ch of inside){
    if ('<(['.includes(ch)) depth++;
    if ('>)]'.includes(ch)) depth--;
    if (ch === ',' && depth === 0){ parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  return parts.map(p => p.trim().replace(/^(private|val|var|vararg|readonly)\s+/, '').split(/[:\s=?]/)[0]).filter(Boolean);
}

/**
 * Walks the events once, in order, and returns:
 *  frames: every call as a frame {id, proc, cls, method, signature, layer, visibility, ref, depth, push, pop, parent, children}
 *  steps:  every event with what the page needs to draw it (its frame, the frame on top of its process, its transaction)
 *  maxDepth per process, firstStep per process, the tables each transaction touches, and errors (an unbalanced
 *  stack, a transaction never closed, an id that names nothing).
 */
function compileTrace(trace){
  const errors = [], warnings = [];
  const procs = new Map((trace.processes || []).map(p => [p.id, p]));
  const stores = new Map((trace.stores || []).map(s => [s.id, s]));
  const tables = new Map((trace.tables || []).map(t => [t.id, t]));
  const channels = new Map((trace.channels || []).map(c => [c.id, c]));
  const stacks = {}; procs.forEach((_, id) => stacks[id] = []);
  const maxDepth = {}, firstStep = {}, frames = [], steps = [];
  const openTx = new Map(), txs = new Map();
  const events = trace.events || [];

  const need = (cond, msg) => { if (!cond) errors.push(msg); return cond; };
  const touch = (proc, i) => { if (proc in stacks && firstStep[proc] === undefined) firstStep[proc] = i; };

  events.forEach((e, i) => {
    const where = `event ${i} (${e.op})`;
    const required = TRACE_OPS[e.op];
    if (!need(required, `${where}: unknown op "${e.op}"`)) { steps.push({i, e}); return; }
    required.forEach(k => need(e[k] !== undefined && e[k] !== '', `${where}: missing "${k}"`));
    const proc = e.proc || e.from;
    if (proc !== undefined) need(procs.has(proc), `${where}: process "${proc}" is not in processes`);
    touch(proc, i);
    const stack = stacks[proc] || [];
    const step = {i, e, proc, top: stack.length ? stack[stack.length - 1] : null};

    if (e.op === 'call'){
      if (e.layer) need(LAYERS.includes(e.layer), `${where}: layer "${e.layer}" is not one of ${LAYERS.join(', ')}`);
      const parent = stack.length ? stack[stack.length - 1] : null;
      const f = {id: frames.length, proc, cls: e.class, method: e.method, signature: e.signature || '', layer: e.layer || 'service',
        visibility: e.visibility || 'public', ref: e.ref || '', note: e.note || '', depth: stack.length, push: i, pop: null,
        parent, children: [], repeat: e.repeat || 1};
      if (parent !== null) frames[parent].children.push(f.id);
      frames.push(f); stack.push(f.id);
      maxDepth[proc] = Math.max(maxDepth[proc] || 0, stack.length);
      step.frame = f.id; step.top = f.id;
    } else if (e.op === 'return'){
      if (need(stack.length, `${where}: return on "${proc}" with an empty stack`)){
        const id = stack.pop(); frames[id].pop = i; frames[id].returns = e.value || ''; step.frame = id;
        step.top = stack.length ? stack[stack.length - 1] : null;
      }
    } else if (e.op === 'send'){
      need(procs.has(e.to), `${where}: process "${e.to}" is not in processes`);
      if (e.kind) need(SEND_KINDS.includes(e.kind), `${where}: kind "${e.kind}" is not one of ${SEND_KINDS.join(', ')}`);
      touch(e.to, i);
      // the frame on the receiving process that this message starts: the next call on that process
      const next = events.findIndex((x, j) => j > i && x.op === 'call' && x.proc === e.to);
      step.receiver = next;
      step.receiverDepth = (stacks[e.to] || []).length;
    } else if (e.op === 'publish' || e.op === 'consume'){
      need(channels.has(e.channel), `${where}: channel "${e.channel}" is not in channels`);
    } else if (e.op === 'tx'){
      need(['begin', 'commit', 'rollback'].includes(e.action), `${where}: action must be begin, commit or rollback`);
      if (e.action === 'begin'){
        need(!openTx.has(e.id), `${where}: transaction "${e.id}" is already open`);
        if (e.store) need(stores.has(e.store), `${where}: store "${e.store}" is not in stores`);
        const tx = {id: e.id, proc, store: e.store, owner: e.owner || '', begin: i, end: null, action: null, tables: new Set(), writes: 0};
        openTx.set(e.id, tx); txs.set(e.id, tx);
      } else if (need(openTx.has(e.id), `${where}: transaction "${e.id}" is not open`)){
        const tx = openTx.get(e.id); tx.end = i; tx.action = e.action; openTx.delete(e.id);
      }
      step.tx = e.id;
    } else if (e.op === 'sql'){
      need(SQL_KINDS.includes(e.kind), `${where}: kind "${e.kind}" is not one of ${SQL_KINDS.join(', ')}`);
      need(tables.has(e.table), `${where}: table "${e.table}" is not in tables`);
      if (e.columns){
        need(Array.isArray(e.columns), `${where}: columns must be a list`);
        const known = tables.has(e.table) ? new Set(tables.get(e.table).columns || []) : null;
        if (known && Array.isArray(e.columns)) e.columns.forEach(c => need(known.has(c), `${where}: column "${c}" is not in table "${e.table}"'s columns`));
      }
      if (e.tx){
        if (need(openTx.has(e.tx), `${where}: runs in transaction "${e.tx}", which is not open`)){
          const tx = openTx.get(e.tx); tx.tables.add(e.table); if (e.kind !== 'select') tx.writes++;
        }
      }
    } else if (e.op === 'external'){
      need(stores.has(e.store), `${where}: store "${e.store}" is not in stores`);
    }
    if (['send', 'external'].includes(e.op)){
      openTx.forEach(tx => { if (tx.proc === proc) (step.txOpen = step.txOpen || []).push(tx.id); });
    }
    steps.push(step);
  });

  Object.entries(stacks).forEach(([proc, s]) => s.length && errors.push(`process "${proc}" ends with ${s.length} frame(s) never returned: ${s.map(id => frames[id].cls + '.' + frames[id].method).join(' › ')}`));
  openTx.forEach(tx => errors.push(`transaction "${tx.id}" opened at event ${tx.begin} is never committed or rolled back`));
  (trace.tables || []).forEach(t => (t.fks || []).forEach(fk => tables.has(fk) || warnings.push(`table "${t.id}" names a foreign key to "${fk}", which is not in tables`)));
  procs.forEach((p, id) => { if (firstStep[id] === undefined) warnings.push(`process "${id}" takes part in no event`); if (p.kind && !PROCESS_KINDS.includes(p.kind)) errors.push(`process "${id}": kind "${p.kind}" is not one of ${PROCESS_KINDS.join(', ')}`); });
  stores.forEach((s, id) => { if (!STORE_KINDS.includes(s.kind)) errors.push(`store "${id}": kind "${s.kind}" is not one of ${STORE_KINDS.join(', ')}`); });
  channels.forEach((c, id) => stores.has(c.store) || errors.push(`channel "${id}": store "${c.store}" is not in stores`));
  tables.forEach((t, id) => stores.has(t.store) || errors.push(`table "${id}": store "${t.store}" is not in stores`));

  return {trace, procs, stores, tables, channels, frames, steps, maxDepth, firstStep,
    txs: [...txs.values()].map(tx => ({...tx, tables: [...tx.tables]})), errors, warnings};
}

/**
 * The review: numbers that show where a flow is inefficient, wraps around itself or has signatures that stopped
 * making sense. Every item names the step it points at, so the page can jump there. The trace's own `finding`
 * events come first: those are what the researcher saw in the code.
 */
function auditTrace(model){
  const {frames, steps, maxDepth, txs} = model;
  const items = [];
  const label = f => `${f.cls}.${f.method}`;

  steps.forEach(s => { if (s.e.op === 'finding') items.push({kind: s.e.kind, step: s.i, text: s.e.text, ref: s.e.ref || '', from: 'research'}); });

  frames.forEach(f => {
    // a pass-through: the frame's only call is to a method with the same parameters, so the frame adds a layer and nothing else
    if (f.children.length === 1){
      const c = frames[f.children[0]], a = parametersOf(f.signature), b = parametersOf(c.signature);
      const sameParams = a && b && a.length > 0 && a.join(',') === b.join(',');
      if (sameParams && (c.method === f.method || a.length > 0) && !items.some(x => x.kind === 'pass-through' && x.step === f.push))
        items.push({kind: 'pass-through', step: f.push, text: `${label(f)} only calls ${label(c)} with the same parameters (${a.join(', ')})`, ref: f.ref, from: 'measured'});
    }
    const params = parametersOf(f.signature);
    if (params && params.length > 5) items.push({kind: 'signature', step: f.push, text: `${label(f)} takes ${params.length} parameters`, ref: f.ref, from: 'measured'});
  });

  // the same query issued again and again from one frame: a loop that reads row by row
  const seen = new Map();
  steps.forEach(s => {
    if (s.e.op !== 'sql') return;
    if ((s.e.repeat || 1) > 1) items.push({kind: 'n-plus-one', step: s.i, text: `${s.e.kind} on ${s.e.table} runs ${s.e.repeat} times in a row`, ref: s.e.ref || '', from: 'measured'});
    const key = `${s.top}|${s.e.kind}|${s.e.table}`;
    seen.set(key, (seen.get(key) || []).concat(s.i));
  });
  seen.forEach((at, key) => { if (at.length >= 3){ const [, kind, table] = key.split('|'); items.push({kind: 'n-plus-one', step: at[0], text: `one frame runs ${kind} on ${table} ${at.length} times`, ref: '', from: 'measured'}); } });

  steps.forEach(s => (s.txOpen || []).forEach(id => items.push({kind: 'long-transaction', step: s.i, text: `transaction ${id} stays open across ${s.e.op === 'send' ? s.e.label || 'a network call' : s.e.label || 'an outside call'}`, ref: s.e.ref || '', from: 'measured'})));

  Object.entries(maxDepth).forEach(([proc, d]) => { if (d > 12){ const f = frames.find(x => x.proc === proc && x.depth === d - 1); items.push({kind: 'deep-stack', step: f ? f.push : 0, text: `${model.procs.get(proc).label} reaches ${d} frames deep`, ref: f ? f.ref : '', from: 'measured'}); } });

  const count = op => steps.filter(s => s.e.op === op).length;
  const hops = steps.filter(s => s.e.op === 'send').length;
  const queries = steps.filter(s => s.e.op === 'sql').reduce((n, s) => n + (s.e.repeat || 1), 0);
  const writes = steps.filter(s => s.e.op === 'sql' && s.e.kind !== 'select').reduce((n, s) => n + (s.e.repeat || 1), 0);
  return {
    items,
    numbers: {
      frames: frames.length, processes: model.procs.size, hops, queries, writes, transactions: txs.length,
      outside: count('external'), branches: count('branch'),
      depth: Object.fromEntries(Object.entries(maxDepth)),
    },
  };
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, {compileTrace, auditTrace, parametersOf, TRACE_OPS, LAYERS});
