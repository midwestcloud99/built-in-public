// Compares two versions of an OpenAPI 3.1 contract and says what would break the people calling it.
// A request may start to accept more, and a response may not start to promise less. So each check asks one question:
// does everything the first schema allows also fit the second? For a request the first is the old one; for a response, the new one.
// Anything this file does not understand is reported as not checked. It is never counted as compatible.
import { isDeepStrictEqual as same } from 'node:util';

export type Level = 'breaking' | 'not_checked' | 'compatible';
export type Finding = { level: Level; /** The route, or the part of the file. */ where: string; /** Which part of it. */ at: string; message: string; /** For a list of values: those that stay, and those that are new in an answer or gone from a request. */ values?: { kept: string[]; changed: string[] } };
/** Every route of either contract, with the worst that was found about it. */
export type RouteResult = { where: string; result: Level | 'same' | 'added' };
export type Comparison = { findings: Finding[]; routes: RouteResult[]; breaking: number; notChecked: number; compatible: number; /** The limit that was reached. The counts are then too low, and after "ms" they may differ the next time. */ stopped: keyof Limits | null };

type Obj = Record<string, unknown>;
type Direction = 'request' | 'response';
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
// A field may be called "constructor", so nothing is looked up through the prototype.
const get = (o: Obj, k: string): unknown => Object.hasOwn(o, k) ? o[k] : undefined;
/** What one object refers to by itself. Only text that starts with "#/" can be followed, and only if it leads somewhere. All else counts as moved, so anything new here is "not checked" unless it is followed. */
function linksOf(o: Obj): string[] {
  const out: string[] = [], d = get(o, 'discriminator'), schemas = '#/components/schemas';
  // An object under one of these names is a field that happens to be called that.
  for (const k of ['$ref', 'operationRef']) { const v = get(o, k); if (typeof v === 'string') out.push(v); }
  // What these mean depends on where the reader came from.
  for (const k of ['$dynamicRef', '$recursiveRef']) if (typeof get(o, k) === 'string') out.push(k);
  // Rules for reading a schema can be in another file too. The published ones do not change.
  for (const k of ['$schema', 'jsonSchemaDialect']) { const v = get(o, k); if (typeof v === 'string' && !/^https?:\/\/(json-schema\.org|spec\.openapis\.org)\//.test(v)) out.push(k); }
  // An ID gives every reference inside it another starting point.
  if (typeof get(o, '$id') === 'string' && Object.values(o).some(hasLink)) out.push('$id');
  // A value may name any schema of the file, also one that nothing else refers to. What a mapping names must be one of them, or a place in this file.
  if (typeof d === 'string') out.push(schemas);
  if (isObj(d) && (Object.hasOwn(d, 'propertyName') || Object.hasOwn(d, 'mapping'))) out.push(schemas, ...(isObj(d.mapping) ? Object.values(d.mapping).map(v => typeof v === 'string' && v.startsWith('#/') ? v : `${schemas}/${String(v).replaceAll('%', '%25').replaceAll('~', '~0').replaceAll('/', '~1')}`) : []));
  return out;
}
const hasLink = (v: unknown): boolean => Array.isArray(v) ? v.some(hasLink) : isObj(v) && (linksOf(v).length > 0 || Object.values(v).some(hasLink));
const show = (v: unknown) => typeof v === 'string' ? v : JSON.stringify(v);

/** Text for people. It changes nothing about what is sent. */
const NOTES = ['title', 'description', 'summary', 'example', 'examples', 'externalDocs', 'deprecated', '$comment'];
/** Handled by itself, because its effect depends on the direction. */
const DEFAULT = 'default';
const KNOWN = ['type', 'enum', 'const', 'anyOf', 'properties', 'required', 'additionalProperties', 'propertyNames', 'minProperties', 'maxProperties', 'items', 'minItems', 'maxItems', 'uniqueItems',
  'minLength', 'maxLength', 'pattern', 'format', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'];
const TYPES = ['null', 'boolean', 'number', 'string', 'array', 'object'];
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

/** Work for one whole comparison. Our own contract needs a small part of it. The steps give the same answer each time; the time is for whatever costs more than its steps say. */
export type Limits = { steps: number; ms: number };
const LIMITS: Limits = { steps: 200_000, ms: 2000 };
const OUT = { steps: 'This is too large to compare.', ms: 'There was not enough time to compare this.' };

export function compareContracts(oldDoc: unknown, newDoc: unknown, limits: Limits = LIMITS): Comparison {
  const findings: Finding[] = [];
  const add: Add = (level, where, at, message, values) => { findings.push({ level, where, at, message, ...(values ? { values } : {}) }); };
  const routes: { where: string; added: boolean }[] = [];
  const done = (stopped: Comparison['stopped'] = null): Comparison => {
    const seen = new Set<string>(), unique = findings.filter(f => { const k = JSON.stringify(f); return !seen.has(k) && !!seen.add(k); });
    const count = (l: Level) => unique.filter(f => f.level === l).length, order: Level[] = ['breaking', 'not_checked', 'compatible'];
    const levels = new Map<string, Set<Level>>(); for (const f of unique) levels.set(f.where, (levels.get(f.where) ?? new Set()).add(f.level));
    // What was found about a path counts for each of its routes.
    const worst = (where: string) => order.find(l => levels.get(where)?.has(l) || levels.get(where.slice(where.indexOf(' ') + 1))?.has(l)) ?? 'same';
    return { routes: routes.map(x => ({ where: x.where, result: x.added ? 'added' : worst(x.where) })), findings: unique.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level)), breaking: count('breaking'), notChecked: count('not_checked'), compatible: count('compatible'), stopped };
  };
  if (!isObj(oldDoc) || !isObj(newDoc) || [oldDoc, newDoc].some(d => !/^3\.1\.\d+$/.test(String(d.openapi)) || !isObj(d.paths))) {
    add('not_checked', 'Whole file', '', 'Only OpenAPI 3.1 files with paths can be compared.');
    return done();
  }
  const check = new Check(oldDoc, newDoc, add, (where, added) => routes.push({ where, added }), limits); check.file();
  return done(check.out);
}

type Add = (level: Level, where: string, at: string, message: string, values?: Finding['values']) => void;
type Side = 'old' | 'new';
/** One schema with a single type, or `any` when it allows everything. */
type Shape = { type: string; s: Obj };

class Check {
  steps: number;
  /** Measured with a clock that cannot step back. */
  readonly until: number;
  out: keyof Limits | null = null;
  /** How often a schema that contains itself was taken to fit, because it was already being compared. */
  assumed = 0;
  /** Answers already found for a pair of schemas: whether one fits the other without a remark. */
  readonly known = { request: new WeakMap<Obj, WeakMap<Obj, boolean>>(), response: new WeakMap<Obj, WeakMap<Obj, boolean>>() };
  /** The references that lead to something else than before, or to something this file cannot follow. */
  readonly moved: Set<string>;
  private readonly settled_ = new WeakMap<object, boolean>();
  private readonly rules_ = { old: new WeakMap<object, unknown>(), new: new WeakMap<object, unknown>() };
  constructor(readonly old: Obj, readonly next: Obj, readonly add: Add, readonly route_: (where: string, added: boolean) => void, limits: Limits) { this.steps = limits.steps; this.until = performance.now() + limits.ms; this.moved = this.findMoved(); }
  /** Counts one step. True once there is no time or there are no steps left, and from then on. */
  spent() { this.out ??= this.steps-- <= 0 ? 'steps' : performance.now() > this.until ? 'ms' : null; return this.out !== null; }
  /** Why it stopped. Nothing that is only assumed after that may be reported as a change. */
  get reason() { return OUT[this.out!]; }
  doc(side: Side) { return side === 'old' ? this.old : this.next; }

  /** Follows references inside the file. Undefined when one cannot be followed. */
  resolve(side: Side, v: unknown): Obj | undefined {
    for (let i = 0; i < 20; i++) {
      if (!isObj(v)) return undefined;
      const ref = get(v, '$ref');
      if (ref === undefined) return v;
      if (typeof ref !== 'string' || Object.keys(v).some(k => k !== '$ref' && !NOTES.includes(k))) return undefined;
      v = this.at(side, ref);
    }
    return undefined;
  }
  /** What a reference points to, anywhere in the file. Undefined for another file or an anchor. */
  at(side: Side, ref: string): unknown {
    if (!ref.startsWith('#/')) return undefined;
    let keys: string[]; try { keys = ref.slice(2).split('/').map(k => decodeURIComponent(k).replaceAll('~1', '/').replaceAll('~0', '~')); } catch { return undefined; }
    // Inside a schema with an ID of its own, references start somewhere else, so a part of it cannot be reached from outside.
    return keys.reduce<unknown>((o, k) => isObj(o) ? typeof get(o, '$id') === 'string' ? undefined : get(o, k) : Array.isArray(o) && /^\d+$/.test(k) ? o[Number(k)] : undefined, this.doc(side));
  }
  /** A reference is as before only if everything behind it is, however far away. */
  private findMoved(): Set<string> {
    const links = (v: unknown, into = new Set<string>()) => { if (isObj(v)) for (const l of linksOf(v)) into.add(l); if (typeof v === 'object' && v !== null) for (const x of Object.values(v)) links(x, into); return into; };
    const usedBy = new Map<string, string[]>(), moved: string[] = [];
    for (const ref of links(this.old)) {
      const x = this.at('old', ref), y = this.at('new', ref);
      if (x === undefined || this.spent() || !same(x, y)) moved.push(ref);
      else for (const l of links(x)) { const list = usedBy.get(l); if (list) list.push(ref); else usedBy.set(l, [ref]); }
    }
    const all = new Set(moved);
    for (const ref of all) for (const user of usedBy.get(ref) ?? []) all.add(user);
    return all;
  }
  /** Whether everything this refers to is as it was. */
  private settled(v: unknown): boolean {
    if (typeof v !== 'object' || v === null) return true;
    let known = this.settled_.get(v);
    if (known === undefined) this.settled_.set(v, known = (!isObj(v) || !linksOf(v).some(l => this.moved.has(l))) && Object.values(v).every(x => this.settled(x)));
    return known;
  }
  /** True only if both are written the same and mean the same. A reference can lead to something that changed. After a limit was reached, only what takes no work is compared, so false may then mean "not known". */
  unchanged(a: unknown, b: unknown) { return this.out ? a === b && typeof a !== 'object' : same(a, b) && this.settled(a); }
  /** The same for one keyword. Its name is kept, because some keywords refer to something without a "$ref". */
  sameKey(a: Obj, b: Obj, k: string) { return this.unchanged(Object.hasOwn(a, k) ? { [k]: a[k] } : {}, Object.hasOwn(b, k) ? { [k]: b[k] } : {}); }
  /** Reports every key outside `known` that is not identical on both sides. */
  others(a: Obj, b: Obj, known: string[], where: string, at: string) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!known.includes(k) && !NOTES.includes(k)) {
      if (this.spent()) { this.add('not_checked', where, at, this.reason); return; }
      if (!this.sameKey(a, b, k)) this.add('not_checked', where, at, same(get(a, k), get(b, k)) ? `"${k}" refers to something that changed or that cannot be followed, and this check does not understand it.` : `"${k}" changed, and this check does not understand it.`);
    }
  }

  file() {
    // `components` counts only where something refers to it. `security` is checked on each route.
    this.others(this.old, this.next, ['openapi', 'info', 'paths', 'components', 'security', 'tags'], 'Whole file', '');
    const by = (paths: Obj) => { const m = new Map<string, [string, unknown][]>(); for (const [p, item] of Object.entries(paths)) { const k = p.replace(/\{[^}]*\}/g, '{}'); m.set(k, [...m.get(k) ?? [], [p, item]]); } return m; };
    const a = by(this.old.paths as Obj), b = by(this.next.paths as Obj);
    for (const k of new Set([...a.keys(), ...b.keys()])) {
      const from = a.get(k) ?? [], to = b.get(k) ?? [], path = (from[0] ?? to[0])![0];
      if (from.length > 1 || to.length > 1) { this.route_(path, false); this.add('not_checked', path, '', 'Two paths in one file differ only in the name of a parameter.'); continue; }
      const x = from[0] ? from[0][1] : {}, y = to[0] ? to[0][1] : {};
      if (!isObj(x) || !isObj(y) || hasOwnRef(x) || hasOwnRef(y)) { this.route_(path, false); this.add('not_checked', path, '', 'This path is not written in a form this check understands.'); continue; }
      this.others(x, y, [...METHODS, 'parameters'], path, '');
      for (const m of METHODS) {
        const p = get(x, m), q = get(y, m), where = `${m.toUpperCase()} ${path}`;
        if (p === undefined && q === undefined) continue;
        this.route_(where, p === undefined);
        if (q === undefined) this.add('breaking', where, '', 'This route was removed.');
        else if (p === undefined) this.add('compatible', where, '', 'This route was added.');
        else if (!isObj(p) || !isObj(q)) this.add('not_checked', where, '', 'This route is not written in a form this check understands.');
        else if (this.spent()) this.add('not_checked', where, '', this.reason);
        else this.route(where, p, q, x, y, [from[0]![0], to[0]![0]]);
      }
    }
  }

  route(where: string, a: Obj, b: Obj, itemA: Obj, itemB: Obj, paths: [string, string]) {
    this.others(a, b, ['parameters', 'security', 'requestBody', 'responses', 'tags', 'operationId'], where, '');
    if (get(a, 'operationId') !== get(b, 'operationId')) this.add('not_checked', where, '', 'The operation ID changed. Generated clients may use it as a function name.');
    const rule = (side: Side, op: Obj) => this.signIn(side, op), ra = rule('old', a), rb = rule('new', b);
    if (ra === undefined || rb === undefined) this.add('not_checked', where, 'Sign-in', 'The sign-in rule refers to something this check cannot find.');
    else if (!same(ra, rb)) this.add('breaking', where, 'Sign-in', 'The sign-in rule changed.');
    this.parameters(where, [get(itemA, 'parameters'), get(a, 'parameters')], [get(itemB, 'parameters'), get(b, 'parameters')], paths);
    this.requestBody(where, get(a, 'requestBody'), get(b, 'requestBody'));
    this.responses(where, get(a, 'responses'), get(b, 'responses'));
  }

  signIn(side: Side, op: Obj): unknown {
    const rules = get(op, 'security') ?? get(this.doc(side), 'security') ?? [];
    if (!Array.isArray(rules) || !rules.every(isObj)) return undefined;
    // Most routes share one list.
    const kept = this.rules_[side]; if (!kept.has(rules)) kept.set(rules, this.signInRules(side, rules));
    return kept.get(rules);
  }
  private signInRules(side: Side, rules: Obj[]): unknown {
    const schemes = get(this.resolve(side, get(this.doc(side), 'components')) ?? {}, 'securitySchemes'), out: string[] = [];
    // No rules and one empty rule both mean that anyone may call.
    for (const r of rules.length ? rules : [{}]) {
      const parts: string[] = [];
      for (const [name, scopes] of Object.entries(r)) {
        const scheme = this.resolve(side, isObj(schemes) ? get(schemes, name) : undefined);
        if (!scheme || !Array.isArray(scopes)) return undefined;
        parts.push(JSON.stringify([Object.entries(scheme).filter(([k]) => !NOTES.includes(k)).sort(([x], [y]) => x < y ? -1 : 1), [...scopes].sort()]));
      }
      out.push(parts.sort().join('&'));
    }
    return [...new Set(out)].sort();
  }

  parameters(where: string, a: unknown[], b: unknown[], paths: [string, string]) {
    const read = (side: Side, lists: unknown[], path: string) => {
      const m = new Map<string, Obj>(), order = [...path.matchAll(/\{([^}]*)\}/g)].map(x => x[1]);
      for (const list of lists) for (const raw of list === undefined ? [] : Array.isArray(list) ? list : [null]) {
        const p = this.resolve(side, raw), place = p && get(p, 'in'), name = p && get(p, 'name');
        if (!p || typeof place !== 'string' || typeof name !== 'string' || (place === 'path' && !order.includes(name))) { this.add('not_checked', where, 'Parameters', 'A parameter is not written in a form this check understands.'); continue; }
        // A caller fills path parameters by position, and header names ignore case.
        m.set(place === 'path' ? `path ${order.indexOf(name)}` : `${place} ${place === 'header' ? name.toLowerCase() : name}`, p);
      }
      return m;
    };
    const x = read('old', a, paths[0]), y = read('new', b, paths[1]);
    for (const k of new Set([...x.keys(), ...y.keys()])) {
      const p = x.get(k), q = y.get(k), one = (p ?? q)!, at = `${String(one.in)[0]!.toUpperCase()}${String(one.in).slice(1)} parameter ${String(one.name)}`;
      if (!q) { this.add(one.in === 'query' || one.in === 'path' ? 'breaking' : 'not_checked', where, at, 'This parameter was removed.'); continue; }
      if (!p) { this.add(q.required === true ? 'breaking' : 'compatible', where, at, q.required === true ? 'This new parameter is required.' : 'This optional parameter was added.'); continue; }
      if (this.unchanged(p, q)) continue;
      if (q.required === true && p.required !== true) this.add('breaking', where, at, 'This parameter is now required.');
      this.others(p, q, ['name', 'in', 'required', 'schema'], where, at);
      this.schemas(where, at, 'request', get(p, 'schema'), get(q, 'schema'));
    }
  }

  requestBody(where: string, a: unknown, b: unknown) {
    const at = 'Request';
    if (this.unchanged(a, b)) return;
    const x = a === undefined ? undefined : this.resolve('old', a), y = b === undefined ? undefined : this.resolve('new', b);
    if ((a !== undefined && !x) || (b !== undefined && !y)) { this.add('not_checked', where, at, 'The request body is not written in a form this check understands.'); return; }
    if (!y) { this.add('breaking', where, at, 'The request body was removed.'); return; }
    if (!x) { this.add(y.required === true ? 'breaking' : 'compatible', where, at, y.required === true ? 'A request body is now required.' : 'An optional request body was added.'); return; }
    if (y.required === true && x.required !== true) this.add('breaking', where, at, 'The request body is now required.');
    this.others(x, y, ['content', 'required'], where, at);
    this.content(where, at, 'request', get(x, 'content'), get(y, 'content'));
  }

  responses(where: string, a: unknown, b: unknown) {
    if (this.unchanged(a, b)) return;
    if (!isObj(a) || !isObj(b)) { this.add('not_checked', where, 'Responses', 'The responses are not written in a form this check understands.'); return; }
    // A code without an entry of its own falls under its range, then under "default".
    const covering = (o: Obj, code: string) => [`${code[0]}XX`, 'default'].find(k => k !== code && Object.hasOwn(o, k));
    for (const code of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const at = code === 'default' ? 'Other responses' : `Response ${code}`, p = get(a, code), q = get(b, code);
      if (!/^([1-5](\d\d|XX)|default)$/.test(code)) { if (!this.unchanged(p, q)) this.add('not_checked', where, at, this.out ? this.reason : 'This is not a status code this check understands.'); continue; }
      const success = /^[123]/.test(code), from = p === undefined ? covering(a, code) : code, to = q === undefined ? covering(b, code) : code;
      if (q === undefined && success && (!to || to === 'default')) { this.add('breaking', where, at, 'This answer was removed.'); continue; }
      if (p === undefined && success && (!from || from === 'default')) { this.add('breaking', where, at, 'This is a new successful answer. A caller may not expect it.'); continue; }
      if (code === 'default' && (!from || !to)) { this.add('not_checked', where, at, p === undefined ? 'The contract now describes any other answer.' : 'The contract no longer describes any other answer.'); continue; }
      if (!from) { this.add('not_checked', where, at, 'This is a new error answer. Check that callers can handle it.'); continue; }
      if (!to) { this.add('compatible', where, at, 'This error answer is no longer given.'); continue; }
      const x = this.resolve('old', get(a, from)), y = this.resolve('new', get(b, to));
      if (!x || !y) { this.add('not_checked', where, at, 'This answer is not written in a form this check understands.'); continue; }
      if (from !== code || to !== code) this.add('compatible', where, at, p === undefined ? `This error answer now has an entry of its own. It is compared with "${from}".` : `This error answer now falls under "${to}".`);
      this.others(x, y, ['content'], where, at);
      this.content(where, at, 'response', get(x, 'content'), get(y, 'content'));
    }
  }

  content(where: string, at: string, dir: Direction, a: unknown, b: unknown) {
    if (this.unchanged(a, b)) return;
    if ((a !== undefined && !isObj(a)) || (b !== undefined && !isObj(b))) { this.add('not_checked', where, at, 'The content is not written in a form this check understands.'); return; }
    const x = (a ?? {}) as Obj, y = (b ?? {}) as Obj, range = (o: Obj) => Object.keys(o).some(k => k.includes('*'));
    for (const type of new Set([...Object.keys(x), ...Object.keys(y)])) {
      const p = get(x, type), q = get(y, type);
      if (q === undefined) { this.add(range(y) ? 'not_checked' : 'breaking', where, at, `The format ${type} is no longer ${dir === 'request' ? 'accepted' : 'sent'}.`); continue; }
      if (p === undefined) { this.add(dir === 'request' || !Object.keys(x).length ? 'compatible' : 'not_checked', where, at, `The format ${type} was added.`); continue; }
      if (this.unchanged(p, q)) continue;
      if (!isObj(p) || !isObj(q) || !/^application\/([\w.-]+\+)?json$/.test(type)) { this.add('not_checked', where, at, this.out ? this.reason : `The content of ${type} changed. Only JSON can be compared.`); continue; }
      this.others(p, q, ['schema'], where, at);
      this.schemas(where, at, dir, get(p, 'schema'), get(q, 'schema'));
    }
  }

  /** Compares two schemas, and says so when they differ without breaking anyone. */
  schemas(where: string, at: string, dir: Direction, a: unknown, b: unknown) {
    if (this.unchanged(a, b)) return;
    if (this.spent()) { this.add('not_checked', where, at, this.reason); return; }
    let found = 0;
    const s = new Schemas(this, dir, (level, place, message, values) => { found++; this.add(level, where, place, message, values); });
    s.fits(a ?? {}, b ?? {}, at);
    if (!found) this.add('compatible', where, at, dir === 'request' ? 'The rules changed. Every request that was accepted still is.' : 'The rules changed. Every answer still fits what callers were told.');
  }
}
const hasOwnRef = (o: Obj) => Object.hasOwn(o, '$ref');

type Tell = (level: Level, at: string, message: string, values?: Finding['values']) => void;
class Schemas {
  readonly inside: string[] = [];
  /** Remarks made so far, other than that something is compatible. */
  bad = 0;
  readonly tell: Tell;
  constructor(readonly file: Check, readonly dir: Direction, tell: Tell, readonly quiet = false) { this.tell = (level, at, message, values) => { if (level !== 'compatible') this.bad++; tell(level, at, message, values); }; }
  get request() { return this.dir === 'request'; }

  /** `a` is the old schema and `b` the new one. Reports whatever stops the giver's values from fitting what the taker accepts. */
  fits(a: unknown, b: unknown, at: string) {
    if (this.file.unchanged(a, b)) return;
    if (this.file.spent()) { this.tell('not_checked', at, this.file.reason); return; }
    // Alternatives are tried quietly before their differences are reported. Without a memory, each level of nesting would double the work.
    const seen = this.quiet && isObj(a) && isObj(b) ? this.file.known[this.dir] : undefined, before = seen?.get(a as Obj)?.get(b as Obj);
    if (before !== undefined) { if (!before) this.tell('not_checked', at, 'Compared before.'); return; }
    const pair = JSON.stringify([isObj(a) && a.$ref, isObj(b) && b.$ref]);
    // Already being compared further up: a schema that contains itself.
    if (isObj(a) && isObj(b) && hasOwnRef(a) && hasOwnRef(b) && this.inside.includes(pair)) { this.file.assumed++; return; }
    if (this.inside.length > 60) { this.tell('not_checked', at, 'This is nested too deeply to compare.'); return; }
    const x = this.open('old', a), y = this.open('new', b);
    if (!x || !y) { this.tell('not_checked', at, 'This refers to a schema this check cannot follow.'); return; }
    const { bad } = this, { assumed } = this.file;
    this.inside.push(pair);
    try { this.compare(x, y, at); } finally { this.inside.pop(); }
    // "It fits" is kept only if it did not rest on something still being compared.
    if (seen && (this.bad > bad || this.file.assumed === assumed)) { if (!seen.has(a as Obj)) seen.set(a as Obj, new WeakMap()); seen.get(a as Obj)!.set(b as Obj, this.bad === bad); }
  }
  open(side: Side, v: unknown): Obj | undefined { return v === true ? {} : v === false ? { enum: [] } : this.file.resolve(side, v); }

  compare(x: Obj, y: Obj, at: string) {
    const known = [...KNOWN, ...NOTES, DEFAULT], keys = new Set([...Object.keys(x), ...Object.keys(y)]);
    const moved = KNOWN.some(k => !this.file.unchanged(get(x, k), get(y, k)));
    for (const k of keys) if (!known.includes(k) && (moved || !this.file.sameKey(x, y, k))) this.tell('not_checked', at, `This uses "${k}", which this check does not understand.`);
    if ([x, y].some(s => linksOf(s).includes('$id'))) this.tell('not_checked', at, 'This has an ID of its own, so the references inside it start somewhere else.');
    if (this.request && !same(get(x, DEFAULT), get(y, DEFAULT))) this.tell('not_checked', at, 'The value used when a caller leaves this out changed.');
    const from = this.shapes('old', x), to = this.shapes('new', y);
    if (!from || !to) { this.tell('not_checked', at, this.file.out ? this.file.reason : 'This is not written in a form this check understands.'); return; }
    const [give, take] = this.request ? [from, to] : [to, from];
    if (!give.length) return;
    const rest = give.filter(g => !take.some(t => !this.file.out && this.quietly(g, t)));
    if (!rest.length) return;
    if (this.file.out) { this.tell('not_checked', at, this.file.reason); return; }
    // Null is by far the most common alternative, so it is named instead of being called a change of type.
    const unmatched = rest.filter(g => {
      if (g.type !== 'null' || take.some(t => t.type === 'null' || t.type === 'any')) return true;
      this.tell('breaking', at, this.request ? 'Null is no longer accepted.' : 'This may now be null.');
      return false;
    });
    const targets = take.filter(t => t.type !== 'null');
    for (const g of unmatched) {
      const near = targets.filter(t => this.related(g.type, t.type));
      if (near.length === 1) this.shape(g, near[0]!, at);
      else if (near.length > 1) this.tell('not_checked', at, 'The set of alternatives changed.');
      else if (!take.length) this.tell('breaking', at, 'Nothing is accepted here any more.');
      else this.tell('breaking', at, this.request ? `A value of type ${g.type} is no longer accepted.` : `This may now be of type ${g.type}.`);
    }
  }
  related = (a: string, b: string) => a === b || a === 'any' || b === 'any' || (['integer', 'number'].includes(a) && ['integer', 'number'].includes(b));
  /** Whether one alternative fits another with nothing to report. */
  quietly(g: Shape, t: Shape) {
    const quiet = new Schemas(this.file, this.dir, () => {}, true);
    quiet.inside.push(...this.inside);
    quiet.shape(g, t, '');
    return !quiet.bad;
  }

  /** Splits a schema into alternatives of one type each. Undefined when it is not well formed. */
  shapes(side: Side, s: Obj, depth = 0): Shape[] | undefined {
    if (depth > 20 || this.file.spent()) return undefined;
    const rules = Object.keys(s).filter(k => !NOTES.includes(k) && k !== DEFAULT);
    if (Object.hasOwn(s, 'anyOf')) {
      if (!Array.isArray(s.anyOf) || rules.length > 1) return undefined;
      const all: Shape[] = [];
      for (const part of s.anyOf) {
        const open = this.open(side, part), inner = open && this.shapes(side, open, depth + 1);
        // An unknown keyword inside an alternative is caught here, because shapes are compared only by what they know.
        if (!inner || Object.keys(open).some(k => ![...KNOWN, ...NOTES].includes(k))) return undefined;
        for (const x of inner) all.push(x);
      }
      return all;
    }
    if (!wellFormed(s)) return undefined;
    if (Object.hasOwn(s, 'enum') || Object.hasOwn(s, 'const')) {
      const values = Object.hasOwn(s, 'const') ? [s.const].filter(v => !Array.isArray(s.enum) || s.enum.some(x => same(x, v))) : s.enum as unknown[], types = s.type === undefined ? undefined : [s.type].flat() as string[], byType = new Map<string, unknown[]>();
      for (const v of values) { const t = typeOf(v); if (!types || types.includes(t) || (t === 'integer' && types.includes('number'))) { const list = byType.get(t); if (list) list.push(v); else byType.set(t, [v]); } }
      const { const: _, enum: __, ...others } = s;
      return [...byType].map(([type, list]) => ({ type, s: { ...others, enum: list } }));
    }
    if (!rules.length) return [{ type: 'any', s: {} }];
    // Without a type, a rule such as "minimum" applies only to values of its own type, and every other type is allowed.
    const types = s.type === undefined ? TYPES : [s.type].flat() as string[];
    return types.filter(t => t !== 'integer' || !types.includes('number')).map(type => ({ type, s: type === 'boolean' ? { ...s, enum: [true, false] } : s }));
  }

  /** `g` is what one side may send, `t` is what the other side is ready for. */
  shape(g: Shape, t: Shape, at: string) {
    if (t.type === 'any') return;
    if (this.file.spent()) { this.tell('not_checked', at, this.file.reason); return; }
    const gives = get(g.s, 'enum') as unknown[] | undefined, takes = get(t.s, 'enum') as unknown[] | undefined;
    if (g.type === 'any') { this.tell('breaking', at, this.request ? `Any value was accepted. Now it must be of type ${t.type}.` : `This was always of type ${t.type}. Now it may be anything.`); return; }
    if (g.type !== t.type && !(t.type === 'number' && g.type === 'integer') && !(gives && t.type === 'integer' && g.type === 'number')) {
      this.tell('breaking', at, this.request ? `This must now be of type ${t.type}, not ${g.type}.` : `The type changed from ${t.type} to ${g.type}.`); return;
    }
    if (g.type === 'null') return;
    // A format says something about numbers too, such as how many bits they have.
    if (!gives && t.s.format !== undefined && t.s.format !== g.s.format) this.tell('not_checked', at, 'The format changed. Two of them cannot be compared safely.');
    if (gives) {
      const plain = new Set(takes), added = KNOWN.some(k => !['type', 'enum', 'const'].includes(k) && t.s[k] !== undefined && !this.file.unchanged(g.s[k], t.s[k]));
      const listed = (v: unknown) => !takes || plain.has(v) || (typeof v === 'object' && v !== null && takes.some(x => !this.file.spent() && same(x, v)));
      const answers = gives.map(v => [v, listed(v) ? this.allows(t, v, g.s, added) : 'no'] as const);
      if (this.file.out) { this.tell('not_checked', at, this.file.reason); return; }
      const no = answers.filter(([, a]) => a === 'no').map(([v]) => show(v)), unsure = answers.filter(([, a]) => a === 'unsure').map(([v]) => show(v));
      const gone = new Set(no);
      if (no.length) this.tell('breaking', at, this.request ? `No longer accepted: ${no.join(', ')}.` : `Possible new values: ${no.join(', ')}.`, { kept: gives.map(show).filter(v => !gone.has(v)), changed: no });
      if (unsure.length) this.tell('not_checked', at, `These values are now limited by a rule this check cannot apply: ${unsure.join(', ')}.`);
      return;
    }
    if (takes) { this.tell('breaking', at, this.request ? `Only these values are accepted now: ${takes.map(show).join(', ')}.` : 'This was one of a fixed list of values. Now it may be any.'); return; }
    const limit = (low: string | null, high: string | null, what: string, floor: number) => {
      const num = (s: Obj, k: string | null, otherwise: number) => k && typeof s[k] === 'number' ? s[k] as number : otherwise;
      if (low && num(g.s, low, floor) < num(t.s, low, floor)) this.tell('breaking', at, this.request ? `The smallest ${what} accepted rose from ${num(g.s, low, floor)} to ${num(t.s, low, floor)}.` : `The smallest ${what} sent fell from ${num(t.s, low, floor)} to ${num(g.s, low, floor)}.`);
      if (high && num(g.s, high, Infinity) > num(t.s, high, Infinity)) this.tell('breaking', at, this.request ? `The largest ${what} accepted fell from ${words(num(g.s, high, Infinity))} to ${num(t.s, high, Infinity)}.` : `The largest ${what} sent rose from ${num(t.s, high, Infinity)} to ${words(num(g.s, high, Infinity))}.`);
    };
    if (g.type === 'string') {
      limit('minLength', 'maxLength', 'length', 0);
      if (t.s.pattern !== undefined && t.s.pattern !== g.s.pattern) this.tell('not_checked', at, 'The pattern changed. Two of them cannot be compared safely.');
    } else if (g.type === 'number' || g.type === 'integer') this.numbers(g, t, at);
    else if (g.type === 'array') {
      limit('minItems', 'maxItems', 'number of items', 0);
      if (t.s.uniqueItems === true && g.s.uniqueItems !== true) this.tell('breaking', at, this.request ? 'Repeated items are no longer accepted.' : 'Items may now repeat.');
      this.pair(g.s.items ?? {}, t.s.items ?? {}, `${at}[]`);
    } else if (g.type === 'object') { limit('minProperties', 'maxProperties', 'number of fields', 0); this.object(g.s, t.s, at); }
  }
  /** Whether one fixed value passes the other rules of a schema. A rule both sides have was already in force. */
  allows(t: Shape, v: unknown, g: Obj, added: boolean): 'yes' | 'no' | 'unsure' {
    const rules = (...names: string[]) => names.some(k => t.s[k] !== undefined && t.s[k] !== g[k]);
    if (typeof v === 'string') {
      const length = [...v].length;
      return length < ((t.s.minLength as number) ?? 0) || length > ((t.s.maxLength as number) ?? Infinity) ? 'no' : rules('pattern', 'format') ? 'unsure' : 'yes';
    }
    if (typeof v === 'number') {
      if (t.type === 'integer' && !Number.isInteger(v)) return 'no';
      const low = bound(t, 'minimum', 'exclusiveMinimum', 1), high = bound(t, 'maximum', 'exclusiveMaximum', -1);
      return v < low.at || (low.open && v === low.at) || v > high.at || (high.open && v === high.at) ? 'no' : rules('multipleOf', 'format') ? 'unsure' : 'yes';
    }
    // A fixed list or object is not checked against the rules one by one.
    return typeof v === 'object' && v !== null && added ? 'unsure' : 'yes';
  }
  /** Compares a giver's part with a taker's part, whichever version each is. */
  pair(give: unknown, take: unknown, at: string) { if (this.request) this.fits(give, take, at); else this.fits(take, give, at); }

  numbers(g: Shape, t: Shape, at: string) {
    const low = (x: Shape) => bound(x, 'minimum', 'exclusiveMinimum', 1), high = (x: Shape) => bound(x, 'maximum', 'exclusiveMaximum', -1);
    const [gl, tl, gh, th] = [low(g), low(t), high(g), high(t)];
    if (gl.at < tl.at || (gl.at === tl.at && tl.open && !gl.open)) this.tell('breaking', at, this.request ? `The smallest value accepted is now ${words(tl.at)}. It was ${words(gl.at)}.` : `The smallest value may now be ${words(gl.at)}. It was ${words(tl.at)}.`);
    if (gh.at > th.at || (gh.at === th.at && th.open && !gh.open)) this.tell('breaking', at, this.request ? `The largest value accepted is now ${words(th.at)}. It was ${words(gh.at)}.` : `The largest value may now be ${words(gh.at)}. It was ${words(th.at)}.`);
    if (t.s.multipleOf !== undefined && t.s.multipleOf !== g.s.multipleOf) this.tell('not_checked', at, 'The step between values changed.');
  }

  object(g: Obj, t: Obj, at: string) {
    const gives = (g.properties ?? {}) as Obj, takes = (t.properties ?? {}) as Obj, sent = new Set((g.required ?? []) as string[]), needed = new Set((t.required ?? []) as string[]);
    const extraGiven = g.additionalProperties ?? true, extraTaken = t.additionalProperties ?? true, field = (n: string) => `${at}: ${n}`.replace(/^(.*?): (.*): /, '$1: $2.');
    for (const n of new Set([...Object.keys(gives), ...Object.keys(takes)])) {
      const p = get(gives, n), q = get(takes, n);
      if (p !== undefined && q !== undefined) { this.pair(p, q, field(n)); continue; }
      if (this.request) {
        if (q === undefined) {
          if (extraTaken === false) this.tell('breaking', field(n), 'This field is no longer accepted.');
          else { this.tell('not_checked', field(n), 'This field is no longer described. It may now be ignored.'); this.pair(p, extraTaken, field(n)); }
        } else if (!needed.has(n)) {
          if (extraGiven === false) this.tell('compatible', field(n), 'This optional field was added.');
          else this.tell('not_checked', field(n), 'This optional field was added. Any other field was already accepted, so a caller may be sending this name with another meaning.');
        }
      } else if (p === undefined) this.tell('breaking', field(n), 'This field was removed.');
      else if (isObj(extraTaken) && Object.keys(extraTaken).length) this.pair(p, extraTaken, field(n));
      else this.tell('compatible', field(n), 'This field was added. Callers should ignore fields they do not know.');
    }
    for (const n of needed) if (!sent.has(n)) {
      if (this.request) this.tell('breaking', field(n), get(gives, n) === undefined ? 'This new field is required.' : 'This field is now required.');
      else if (get(gives, n) !== undefined || get(takes, n) === undefined) this.tell('breaking', field(n), 'This field is no longer always sent.');
    }
    const any = `${at}, other fields`;
    if (this.request && extraTaken === false) { if (extraGiven !== false) this.tell('breaking', any, 'Fields that are not described are no longer accepted.'); }
    else if (extraGiven !== false && extraTaken !== false) this.pair(extraGiven, extraTaken, any);
    if (t.propertyNames !== undefined && !this.file.unchanged(g.propertyNames, t.propertyNames)) {
      this.pair(g.propertyNames ?? { type: 'string' }, t.propertyNames, `${at}, field names`);
      if (Object.keys(gives).length && !this.file.out) this.tell('not_checked', `${at}, field names`, 'The rule for field names changed on an object that also names its fields.');
    }
  }
}

const words = (n: number) => Number.isFinite(n) ? String(n) : 'unlimited';
const typeOf = (v: unknown) => v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? Number.isInteger(v) ? 'integer' : 'number' : typeof v;
/** The tightest limit on one side. For whole numbers, "more than 0" is the same as "at least 1". */
function bound(x: Shape, closed: string, open: string, step: 1 | -1) {
  const c = x.s[closed] as number | undefined, o = x.s[open] as number | undefined, none = -step * Infinity, tighter = (a: number, b: number) => step === 1 ? a > b : a < b;
  if (x.type === 'integer') {
    const whole = [c === undefined ? none : step === 1 ? Math.ceil(c) : Math.floor(c), o === undefined ? none : step === 1 ? Math.floor(o) + 1 : Math.ceil(o) - 1] as const;
    return { at: tighter(whole[0], whole[1]) ? whole[0] : whole[1], open: false };
  }
  return o !== undefined && (c === undefined || !tighter(c, o)) ? { at: o, open: true } : { at: c ?? none, open: false };
}
/** Whether each rule this file reads has the form it should have. */
function wellFormed(s: Obj) {
  const number = ['minProperties', 'maxProperties', 'minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'], list = (v: unknown) => Array.isArray(v) && v.every(x => typeof x === 'string');
  return Object.entries(s).every(([k, v]) => number.includes(k) ? typeof v === 'number' : k === 'type' ? [v].flat().length > 0 && [v].flat().every(t => [...TYPES, 'integer'].includes(t as string)) : k === 'enum' ? Array.isArray(v)
    : k === 'required' ? list(v) : k === 'properties' ? isObj(v) : k === 'pattern' || k === 'format' ? typeof v === 'string' : k === 'uniqueItems' ? typeof v === 'boolean' : ['items', 'additionalProperties', 'propertyNames'].includes(k) ? isObj(v) || typeof v === 'boolean' : true);
}
