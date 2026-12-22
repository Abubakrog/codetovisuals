// Loaded into the user's Node process before their code. Captures output and serialises state for the debugger.
'use strict';
const ids = new WeakMap();
let next = 1;
let out = '';
for (const s of [process.stdout, process.stderr]) {
  s.write = (chunk, enc, cb) => {
    out += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    const done = typeof enc === 'function' ? enc : cb;
    if (typeof done === 'function') process.nextTick(done);
    return true;
  };
}
const { writeSync } = require('node:fs');
process.on('exit', () => { if (out) writeSync(1, out); });
const { getPrototypeOf, getOwnPropertyDescriptors, prototype: { hasOwnProperty } } = Object;
const MapEntries = Map.prototype.entries, SetValues = Set.prototype.values;
const MAX_ITEMS = 120, MAX_OBJS = 500;
const HIDE = new Set(['exports', 'require', 'module', '__filename', '__dirname', 'arguments', 'this']);

function typeName(o) {
  const p = getPrototypeOf(o);
  if (!p) return 'Object';
  const c = Object.getOwnPropertyDescriptor(p, 'constructor');
  return (c && typeof c.value === 'function' && c.value.name) || 'Object';
}

// scopes: [[frameIndex, scopeObject], ...] flattened; last arg is the return value when hasRet.
function snap(spec, ...objs) {
  const heap = {};
  let count = 0;
  const prim = (k, v) => ({ k, v });
  function enc(v, depth) {
    switch (typeof v) {
      case 'undefined': return prim('0', 'undefined');
      case 'boolean': return prim('b', String(v));
      case 'number': return prim('n', Object.is(v, -0) ? '-0' : String(v));
      case 'bigint': return prim('n', v + 'n');
      case 'string': return prim('s', v.length > 200 ? v.slice(0, 200) + '…' : v);
      case 'symbol': return prim('f', v.toString());
      case 'function': return prim('f', (v.name || 'function') + '()');
    }
    if (v === null) return prim('0', 'null');
    if (!ids.has(v)) ids.set(v, String(next++));
    const id = ids.get(v);
    if (hasOwnProperty.call(heap, id)) return { r: id };
    const type = typeName(v);
    if (v instanceof Date || v instanceof RegExp || v instanceof Promise || v instanceof WeakMap || v instanceof WeakSet) return prim('f', '<' + type + '>');
    if (count >= MAX_OBJS || depth > 200) return prim('f', '…');
    count++;
    const o = heap[id] = { type };
    if (Array.isArray(v) || ArrayBuffer.isView(v) && !(v instanceof DataView)) {
      o.kind = 'list'; o.size = v.length; o.items = [];
      for (let i = 0; i < Math.min(v.length, MAX_ITEMS); i++) o.items.push(enc(v[i], depth + 1));
    } else if (v instanceof Map) {
      o.kind = 'map'; o.size = v.size; o.items = [];
      for (const [k, x] of MapEntries.call(v)) { if (o.items.length >= MAX_ITEMS) break; o.items.push([enc(k, depth + 1), enc(x, depth + 1)]); }
    } else if (v instanceof Set) {
      o.kind = 'set'; o.size = v.size; o.items = [];
      for (const x of SetValues.call(v)) { if (o.items.length >= MAX_ITEMS) break; o.items.push(enc(x, depth + 1)); }
    } else {
      o.kind = 'obj'; o.items = [];
      const d = getOwnPropertyDescriptors(v);
      for (const k of Object.keys(d)) {
        if (o.items.length >= MAX_ITEMS) break;
        if ('value' in d[k] && typeof d[k].value !== 'function') o.items.push([k, enc(d[k].value, depth + 1)]);
      }
      if (type === 'Object') o.plain = true;
    }
    return { r: id };
  }
  const frames = [];
  for (let i = 0; i < spec.length; i++) {
    const [frame, role] = spec[i];
    const vars = frames[frame] || (frames[frame] = []);
    if (role === 'ret') continue;
    if (role === 'this') { if (objs[i] !== globalThis) vars.push(['this', enc(objs[i], 0)]); continue; }
    const d = getOwnPropertyDescriptors(objs[i]);
    for (const k of Object.keys(d)) {
      if (HIDE.has(k) || !('value' in d[k])) continue;
      const v = d[k].value;
      if (typeof v === 'function' || (v === undefined)) continue;
      const old = vars.findIndex(x => x[0] === k); // an inner scope shadows an outer one
      if (old >= 0) vars.splice(old, 1);
      vars.push([k, enc(v, 0)]);
    }
  }
  const r = spec.findIndex(s => s[1] === 'ret');
  const res = { frames, ret: r >= 0 ? enc(objs[r], 0) : undefined, heap, out };
  out = '';
  return JSON.stringify(res);
}
Object.defineProperty(globalThis, '__ctv', { value: { snap }, enumerable: false });
