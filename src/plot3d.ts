// 3D plots: a fenced ```plot3d block in a reply holds a JSON description of what to draw (surfaces,
// curves, vector fields, planes, ...), and the app draws it in place with three.js (plotview.ts).
// This file is the pure part: the formula reader, the checks on the JSON, and the geometry (points,
// triangles, line pieces, arrows) in the plot's own coordinates. Plain script: loaded by index.html
// (globals) and by the tests through require().
//
// Safety: the JSON is data. Formulas are read by the small parser below into a tree of known
// operators, functions and names, and turned into closures; nothing is ever run as code. Anything
// unknown is an error for that item only; the rest of the plot is still drawn.

const PLOT_MAX_CHARS = 40_000;
const PLOT_MAX_ITEMS = 40;
const PLOT_MAX_PARAMS = 8;
const PLOT_MAX_EXPR = 600;

/** Colors an item may name: the drawing colors (draw.ts), so plots follow light and dark mode. */
const PLOT_COLOR_NAMES = ['text', 'muted', 'accent', 'good', 'warn', 'bad', 'blue', 'green', 'orange', 'purple', 'pink', 'teal'];
const PLOT_CYCLE = ['blue', 'orange', 'green', 'purple', 'teal', 'pink'];

// ---------------------------------------------------------------------------------------------------
// Formulas
// ---------------------------------------------------------------------------------------------------

type PlotFn = (s: Float64Array) => number;
type PlotTok = { t: 'num'; v: number } | { t: 'id'; v: string } | { t: 'op'; v: string };
type PlotNode =
  | { k: 'num'; v: number }
  | { k: 'var'; i: number }
  | { k: 'neg'; a: PlotNode }
  | { k: 'bin'; op: string; a: PlotNode; b: PlotNode }
  | { k: 'fn'; f: string; args: PlotNode[] }
  | { k: 'if'; c: PlotNode; a: PlotNode; b: PlotNode };

const PLOT_GREEK: Record<string, string> = { 'π': 'pi', 'θ': 'theta', 'φ': 'phi', 'ϕ': 'phi', 'ρ': 'rho', 'τ': 'tau' };
const PLOT_CONSTS: Record<string, number> = { pi: Math.PI, tau: 2 * Math.PI, e: Math.E };

const plotF1 = (f: (a: number) => number) => ({ min: 1, max: 1, f: f as (...a: number[]) => number });
const PLOT_FNS: Record<string, { min: number; max: number; f: (...a: number[]) => number }> = {
  sin: plotF1(Math.sin), cos: plotF1(Math.cos), tan: plotF1(Math.tan),
  sec: plotF1((a) => 1 / Math.cos(a)), csc: plotF1((a) => 1 / Math.sin(a)), cot: plotF1((a) => 1 / Math.tan(a)),
  asin: plotF1(Math.asin), acos: plotF1(Math.acos), atan: plotF1(Math.atan),
  arcsin: plotF1(Math.asin), arccos: plotF1(Math.acos), arctan: plotF1(Math.atan),
  sinh: plotF1(Math.sinh), cosh: plotF1(Math.cosh), tanh: plotF1(Math.tanh),
  asinh: plotF1(Math.asinh), acosh: plotF1(Math.acosh), atanh: plotF1(Math.atanh),
  sech: plotF1((a) => 1 / Math.cosh(a)), csch: plotF1((a) => 1 / Math.sinh(a)), coth: plotF1((a) => 1 / Math.tanh(a)),
  exp: plotF1(Math.exp), ln: plotF1(Math.log), log: plotF1(Math.log), log10: plotF1(Math.log10), log2: plotF1(Math.log2),
  sqrt: plotF1(Math.sqrt), cbrt: plotF1(Math.cbrt), abs: plotF1(Math.abs), sign: plotF1(Math.sign),
  floor: plotF1(Math.floor), ceil: plotF1(Math.ceil), round: plotF1(Math.round),
  atan2: { min: 2, max: 2, f: Math.atan2 },
  pow: { min: 2, max: 2, f: Math.pow },
  mod: { min: 2, max: 2, f: (a, b) => a - b * Math.floor(a / b) },
  min: { min: 1, max: 8, f: Math.min },
  max: { min: 1, max: 8, f: Math.max },
  hypot: { min: 1, max: 8, f: Math.hypot },
};
/** Names that may not be used for a slider: they mean something in a formula already. */
const PLOT_RESERVED = ['x', 'y', 'z', 't', 'u', 'v', 'r', 'theta', 'phi', 'rho', ...Object.keys(PLOT_CONSTS), ...Object.keys(PLOT_FNS)];

function plotTokens(src: string): PlotTok[] {
  const out: PlotTok[] = [];
  const re = /\s+|(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?|([A-Za-z_][A-Za-z0-9_]*)|(\*\*|<=|>=|==|!=|[-+*/^(),<>?:·×−])|([πθφϕρτ])/y;
  let i = 0;
  while (i < src.length) {
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m || m[0].length === 0) throw new Error(`cannot read "${src[i]}"`);
    i = re.lastIndex;
    if (m[1] !== undefined) out.push({ t: 'num', v: Number(m[1] + (m[2] ?? '')) });
    else if (m[3] !== undefined) out.push({ t: 'id', v: m[3] });
    else if (m[4] !== undefined) {
      const v = m[4] === '**' ? '^' : m[4] === '·' || m[4] === '×' ? '*' : m[4] === '−' ? '-' : m[4];
      out.push({ t: 'op', v });
    } else if (m[5] !== undefined) out.push({ t: 'id', v: PLOT_GREEK[m[5]] });
  }
  return out;
}

/** Read a formula. vars: the names it may use, in slot order. Throws an Error with a short message. */
function plotParse(src: string, vars: string[]): PlotNode {
  if (src.length > PLOT_MAX_EXPR) throw new Error('formula too long');
  const toks = plotTokens(src);
  let p = 0;
  const isOp = (v: string) => toks[p]?.t === 'op' && toks[p].v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new Error(p < toks.length ? `expected "${v}" before "${String(toks[p].v)}"` : `expected "${v}" at the end`);
    p++;
  };
  const startsFactor = () => {
    const t = toks[p];
    return !!t && (t.t === 'num' || t.t === 'id' || (t.t === 'op' && t.v === '('));
  };
  let depth = 0;
  function ternary(): PlotNode {
    if (++depth > 60) throw new Error('formula nested too deep');
    const c = compare();
    let out = c;
    if (isOp('?')) {
      p++;
      const a = ternary();
      expect(':');
      out = { k: 'if', c, a, b: ternary() };
    }
    depth--;
    return out;
  }
  function compare(): PlotNode {
    const a = additive();
    const t = toks[p];
    if (t?.t === 'op' && ['<', '>', '<=', '>=', '==', '!='].includes(t.v)) {
      p++;
      return { k: 'bin', op: t.v, a, b: additive() };
    }
    return a;
  }
  function additive(): PlotNode {
    let a = term();
    while (isOp('+') || isOp('-')) {
      const op = toks[p++].v as string;
      a = { k: 'bin', op, a, b: term() };
    }
    return a;
  }
  function term(): PlotNode {
    let a = unary();
    for (;;) {
      if (isOp('*') || isOp('/')) {
        const op = toks[p++].v as string;
        a = { k: 'bin', op, a, b: unary() };
      } else if (startsFactor()) a = { k: 'bin', op: '*', a, b: power() }; // 2x, 3(x+1), x sin(y)
      else return a;
    }
  }
  function unary(): PlotNode {
    if (isOp('-')) {
      p++;
      return { k: 'neg', a: unary() };
    }
    if (isOp('+')) {
      p++;
      return unary();
    }
    return power();
  }
  function power(): PlotNode {
    const base = primary();
    if (isOp('^')) {
      p++;
      return { k: 'bin', op: '^', a: base, b: unary() };
    }
    return base;
  }
  function primary(): PlotNode {
    const t = toks[p++];
    if (!t) throw new Error('the formula ends too early');
    if (t.t === 'num') return { k: 'num', v: t.v };
    if (t.t === 'op' && t.v === '(') {
      const e = ternary();
      expect(')');
      return e;
    }
    if (t.t === 'id') {
      const name = t.v;
      if (Object.hasOwn(PLOT_FNS, name)) {
        if (!isOp('(')) throw new Error(`write ${name}(...) with brackets`);
        p++;
        const args = [ternary()];
        while (isOp(',')) {
          p++;
          args.push(ternary());
        }
        expect(')');
        const fn = PLOT_FNS[name];
        if (args.length < fn.min || args.length > fn.max) throw new Error(`${name} takes ${fn.min === fn.max ? fn.min : `${fn.min} to ${fn.max}`} value(s)`);
        return { k: 'fn', f: name, args };
      }
      const i = vars.indexOf(name);
      if (i >= 0) return { k: 'var', i };
      if (Object.hasOwn(PLOT_CONSTS, name)) return { k: 'num', v: PLOT_CONSTS[name] };
      // "xy" or "xyz" written for a product of single-letter names
      if (/^[a-z]{2,4}$/.test(name) && [...name].every((ch) => vars.includes(ch))) {
        return [...name].map((ch): PlotNode => ({ k: 'var', i: vars.indexOf(ch) })).reduce((a, b) => ({ k: 'bin', op: '*', a, b }));
      }
      throw new Error(`unknown name "${name}" (can use: ${[...vars, 'pi', 'e'].join(', ')})`);
    }
    throw new Error(`unexpected "${t.v}"`);
  }
  if (!toks.length) throw new Error('empty formula');
  const node = ternary();
  if (p < toks.length) throw new Error(`unexpected "${String(toks[p].v)}"`);
  return node;
}

function plotCompile(n: PlotNode): PlotFn {
  switch (n.k) {
    case 'num': {
      const v = n.v;
      return () => v;
    }
    case 'var': {
      const i = n.i;
      return (s) => s[i];
    }
    case 'neg': {
      const a = plotCompile(n.a);
      return (s) => -a(s);
    }
    case 'if': {
      const c = plotCompile(n.c), a = plotCompile(n.a), b = plotCompile(n.b);
      return (s) => {
        const v = c(s);
        return v !== v ? NaN : v !== 0 ? a(s) : b(s);
      };
    }
    case 'bin': {
      const a = plotCompile(n.a), b = plotCompile(n.b);
      switch (n.op) {
        case '+': return (s) => a(s) + b(s);
        case '-': return (s) => a(s) - b(s);
        case '*': return (s) => a(s) * b(s);
        case '/': return (s) => a(s) / b(s);
        case '^': return (s) => Math.pow(a(s), b(s));
        case '<': return (s) => +(a(s) < b(s));
        case '>': return (s) => +(a(s) > b(s));
        case '<=': return (s) => +(a(s) <= b(s));
        case '>=': return (s) => +(a(s) >= b(s));
        case '==': return (s) => +(a(s) === b(s));
        default: return (s) => +(a(s) !== b(s));
      }
    }
    case 'fn': {
      const f = PLOT_FNS[n.f].f;
      const args = n.args.map(plotCompile);
      if (args.length === 1) {
        const a = args[0];
        return (s) => f(a(s));
      }
      if (args.length === 2) {
        const [a, b] = args;
        return (s) => f(a(s), b(s));
      }
      return (s) => f(...args.map((g) => g(s)));
    }
  }
}

/** A formula as a plain function of up to 4 numbers (the vars, in order); the slider values are bound. */
type PlotF = (a?: number, b?: number, c?: number, d?: number) => number;
interface PlotExpr {
  fn: PlotFn;
  nv: number;
}
function plotBind(e: PlotExpr, pv: number[]): PlotF {
  const s = new Float64Array(e.nv + pv.length);
  s.set(pv, e.nv);
  const fn = e.fn;
  // only the item's own slots are written: the slider values sit right after them
  switch (e.nv) {
    case 0: return () => fn(s);
    case 1: return (a = 0) => ((s[0] = a), fn(s));
    case 2: return (a = 0, b = 0) => ((s[0] = a), (s[1] = b), fn(s));
    case 3: return (a = 0, b = 0, c = 0) => ((s[0] = a), (s[1] = b), (s[2] = c), fn(s));
    default: return (a = 0, b = 0, c = 0, d = 0) => ((s[0] = a), (s[1] = b), (s[2] = c), (s[3] = d), fn(s));
  }
}

// ---------------------------------------------------------------------------------------------------
// The JSON
// ---------------------------------------------------------------------------------------------------

type PlotRange = [number, number];
interface PlotBox {
  x: PlotRange;
  y: PlotRange;
  z: PlotRange;
}
type PlotPartBox = Partial<PlotBox>;
type PlotObj =
  | { kind: 'mesh'; pos: number[]; idx: number[]; color: string; opacity: number; height?: boolean; wire?: number[] }
  | { kind: 'segs'; pos: number[]; color: string; width: number; values?: number[] } // pairs of points; values: per piece, for coloring
  | { kind: 'strip'; pos: number[]; color: string; width: number; dashed?: boolean }
  | { kind: 'arrows'; pos: number[]; color: string; mags?: number[]; thin?: boolean } // from, to (6 numbers each)
  | { kind: 'points'; pos: number[]; color: string }
  | { kind: 'label'; at: number[]; text: string; color: string };

interface PlotCtx {
  params: string[];
  hint: PlotBox; // the view box if given, else a default: for ranges an item leaves out, before the box is known
}
interface PlotItem {
  type: string;
  label: string | null;
  color: string;
  /** What the item covers on its own (no box yet). */
  extent(pv: number[]): PlotPartBox;
  build(pv: number[], box: PlotBox): PlotObj[];
}
interface PlotParam {
  name: string;
  min: number;
  max: number;
  value: number;
  step: number;
}
interface ParsedPlot {
  title: string;
  view: PlotPartBox;
  aspect: 'auto' | 'equal' | 'cube';
  axes: 'both' | 'box' | 'origin' | 'none';
  params: PlotParam[];
  items: PlotItem[];
  errors: string[];
}

const plotIsObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function plotExprOf(raw: unknown, vars: string[], ctx: PlotCtx, what: string): PlotExpr {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) throw new Error(`${what}: not a finite number`);
    return { fn: () => raw, nv: vars.length };
  }
  if (typeof raw !== 'string') throw new Error(`${what}: expected a number or a formula`);
  try {
    return { fn: plotCompile(plotParse(raw, [...vars, ...ctx.params])), nv: vars.length };
  } catch (e) {
    throw new Error(`${what}: ${(e as Error).message}`);
  }
}
/** A constant (number or a formula of the sliders only), evaluated later with the slider values. */
function plotNumOf(raw: unknown, ctx: PlotCtx, what: string): (pv: number[]) => number {
  const e = plotExprOf(raw, [], ctx, what);
  return (pv) => plotBind(e, pv)();
}
function plotVecOf(raw: unknown, ctx: PlotCtx, what: string, dims = [2, 3]): (pv: number[]) => number[] {
  if (!Array.isArray(raw) || !dims.includes(raw.length)) throw new Error(`${what}: expected [x, y${dims.includes(3) ? ', z' : ''}]`);
  const parts = raw.map((r, i) => plotNumOf(r, ctx, `${what}[${i}]`));
  return (pv) => {
    const v = parts.map((f) => f(pv));
    while (v.length < 3) v.push(0);
    return v;
  };
}
/** [from, to]: each end a number or a formula of vars (bounds that move, like y from 0 to x). */
function plotRangeOf(raw: unknown, vars: string[], ctx: PlotCtx, what: string): [PlotExpr, PlotExpr] {
  if (!Array.isArray(raw) || raw.length !== 2) throw new Error(`${what}: expected [from, to]`);
  return [plotExprOf(raw[0], vars, ctx, `${what}[0]`), plotExprOf(raw[1], vars, ctx, `${what}[1]`)];
}
function plotFixedRange(raw: unknown, ctx: PlotCtx, what: string, def?: PlotRange | (() => PlotRange)): (pv: number[]) => PlotRange {
  if (raw === undefined) {
    if (!def) throw new Error(`${what}: missing (give [from, to])`);
    return () => (typeof def === 'function' ? def() : def);
  }
  const [a, b] = plotRangeOf(raw, [], ctx, what);
  return (pv) => [plotBind(a, pv)(), plotBind(b, pv)()];
}
function plotFormulas(raw: unknown, vars: string[], ctx: PlotCtx, what: string, dims = [3]): PlotExpr[] {
  if (!Array.isArray(raw) || !dims.includes(raw.length)) throw new Error(`${what}: expected a list of ${dims.join(' or ')} formulas`);
  return raw.map((r, i) => plotExprOf(r, vars, ctx, `${what}[${i}]`));
}
/** "lhs = rhs" (or one side, meaning = 0) as lhs - rhs. */
function plotEquation(raw: unknown, vars: string[], ctx: PlotCtx, what: string): PlotExpr {
  if (typeof raw !== 'string') throw new Error(`${what}: expected an equation like "x^2 + y^2 + z^2 = 4"`);
  const sides = raw.replace(/==/g, '=').split('=');
  if (sides.length > 2) throw new Error(`${what}: more than one "="`);
  const l = plotExprOf(sides[0], vars, ctx, what);
  if (sides.length === 1) return l;
  const r = plotExprOf(sides[1], vars, ctx, what);
  return { fn: (s) => l.fn(s) - r.fn(s), nv: vars.length };
}
function plotInt(raw: unknown, def: number, lo: number, hi: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(lo, Math.min(hi, Math.round(raw))) : def;
}

// ---------------------------------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------------------------------

const plotLerp = (a: number, b: number, t: number) => a + (b - a) * t;
const plotFinite = (...v: number[]) => v.every(Number.isFinite);

/** The range of a list of numbers; when a few far values (a pole, as in 1/x) would stretch it a lot,
 *  only the middle part (2% to 98%). */
function plotSpread(vals: number[]): PlotRange | null {
  const f = vals.filter(Number.isFinite).sort((a, b) => a - b);
  if (!f.length) return null;
  const lo = f[Math.floor(f.length * 0.02)];
  const hi = f[Math.min(f.length - 1, Math.ceil(f.length * 0.98) - 1)];
  const full: PlotRange = [f[0], f[f.length - 1]];
  return full[1] - full[0] > 4 * (hi - lo) + 1e-9 ? [lo, hi] : full;
}
function plotExtentOf(pos: number[]): PlotPartBox {
  const xs: number[] = [], ys: number[] = [], zs: number[] = [];
  for (let i = 0; i + 2 < pos.length; i += 3) {
    xs.push(pos[i]);
    ys.push(pos[i + 1]);
    zs.push(pos[i + 2]);
  }
  const out: PlotPartBox = {};
  const x = plotSpread(xs), y = plotSpread(ys), z = plotSpread(zs);
  if (x) out.x = x;
  if (y) out.y = y;
  if (z) out.z = z;
  return out;
}

/**
 * A grid of (n+1) x (m+1) points (row-major, i along n) into triangles. Triangles with a missing point,
 * or that jump across more than `jump` in z (a pole, as in tan), are left out. wireEvery: also the grid
 * lines every so many rows and columns (thin lines on the surface).
 */
function plotGrid(P: number[], n: number, m: number, color: string, opacity: number, jump: number, wireEvery = 0): PlotObj & { kind: 'mesh' } {
  const idx: number[] = [];
  const at = (i: number, j: number) => i * (m + 1) + j;
  const ok = (k: number) => Number.isFinite(P[3 * k]) && Number.isFinite(P[3 * k + 1]) && Number.isFinite(P[3 * k + 2]);
  const tri = (a: number, b: number, c: number) => {
    if (!ok(a) || !ok(b) || !ok(c)) return;
    const za = P[3 * a + 2], zb = P[3 * b + 2], zc = P[3 * c + 2];
    if (Math.max(za, zb, zc) - Math.min(za, zb, zc) > jump) return;
    idx.push(a, b, c);
  };
  for (let i = 0; i < n; i++)
    for (let j = 0; j < m; j++) {
      tri(at(i, j), at(i + 1, j), at(i + 1, j + 1));
      tri(at(i, j), at(i + 1, j + 1), at(i, j + 1));
    }
  const wire: number[] = [];
  if (wireEvery > 0) {
    const seg = (a: number, b: number) => {
      if (!ok(a) || !ok(b) || Math.abs(P[3 * a + 2] - P[3 * b + 2]) > jump / 4) return;
      wire.push(P[3 * a], P[3 * a + 1], P[3 * a + 2], P[3 * b], P[3 * b + 1], P[3 * b + 2]);
    };
    const rows = (k: number, count: number) => k % wireEvery === 0 || k === count;
    for (let i = 0; i <= n; i++) if (rows(i, n)) for (let j = 0; j < m; j++) seg(at(i, j), at(i, j + 1));
    for (let j = 0; j <= m; j++) if (rows(j, m)) for (let i = 0; i < n; i++) seg(at(i, j), at(i + 1, j));
  }
  // positions as plain numbers; non-finite points become 0 (no triangle uses them)
  const pos = P.map((v) => (Number.isFinite(v) ? v : 0));
  return { kind: 'mesh', pos, idx, color, opacity, wire };
}

/**
 * Level lines of the grid values V ((n+1) x (m+1)) at each level, by marching squares. Each crossing is
 * placed on the 3D grid P by the same interpolation, so this works on any grid: a flat domain, a
 * surface, a parametric patch. Out: pairs of points, and the level of each piece.
 */
function plotLevels(P: number[], V: number[], n: number, m: number, levels: number[]): { pos: number[]; values: number[] } {
  const pos: number[] = [];
  const values: number[] = [];
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (const L of levels) {
    for (let i = 0; i < n; i++)
      for (let j = 0; j < m; j++) {
        const c = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
        const v = c.map((k) => V[k]);
        if (!v.every(Number.isFinite)) continue;
        const up = v.map((x) => x > L);
        const cross: (number[] | null)[] = [0, 1, 2, 3].map((e) => {
          const a = e, b = (e + 1) % 4;
          if (up[a] === up[b]) return null;
          const t = (L - v[a]) / (v[b] - v[a]);
          const pa = c[a] * 3, pb = c[b] * 3;
          return [plotLerp(P[pa], P[pb], t), plotLerp(P[pa + 1], P[pb + 1], t), plotLerp(P[pa + 2], P[pb + 2], t)];
        });
        const hits = cross.map((h, e) => (h ? e : -1)).filter((e) => e >= 0);
        const seg = (a: number, b: number) => {
          pos.push(...cross[a]!, ...cross[b]!);
          values.push(L);
        };
        if (hits.length === 2) seg(hits[0], hits[1]);
        else if (hits.length === 4) {
          // a saddle: the middle decides which corners join
          const mid = (v[0] + v[1] + v[2] + v[3]) / 4 > L;
          if (mid === up[0]) {
            seg(0, 1);
            seg(2, 3);
          } else {
            seg(3, 0);
            seg(1, 2);
          }
        }
      }
  }
  return { pos, values };
}

/** Evenly spaced levels inside the spread of the values (or the given ones). */
function plotLevelValues(V: number[], raw: unknown): number[] {
  if (Array.isArray(raw)) return raw.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)).slice(0, 60);
  const n = plotInt(raw, 10, 1, 40);
  const s = plotSpread(V);
  if (!s || s[0] === s[1]) return s ? [s[0]] : [];
  return Array.from({ length: n }, (_, k) => plotLerp(s[0], s[1], (k + 1) / (n + 1)));
}

/**
 * The surface F = 0 inside the box, by surface nets: one point per grid cell the surface passes
 * through (the mean of its edge crossings), and a four-sided face across every grid edge it cuts.
 */
function plotImplicit(F: PlotF, box: PlotBox, res: number): { pos: number[]; idx: number[] } {
  const N = res;
  const [x0, x1] = box.x, [y0, y1] = box.y, [z0, z1] = box.z;
  const dx = (x1 - x0) / N, dy = (y1 - y0) / N, dz = (z1 - z0) / N;
  const S = N + 1;
  const val = new Float64Array(S * S * S);
  const vi = (i: number, j: number, k: number) => (k * S + j) * S + i;
  for (let k = 0; k <= N; k++) for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) val[vi(i, j, k)] = F(x0 + i * dx, y0 + j * dy, z0 + k * dz);
  const cellVert = new Int32Array(N * N * N).fill(-1);
  const ci = (i: number, j: number, k: number) => (k * N + j) * N + i;
  const pos: number[] = [];
  const corners = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  for (let k = 0; k < N; k++)
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const v = corners.map(([a, b, c]) => val[vi(i + a, j + b, k + c)]);
        if (!v.every(Number.isFinite)) continue;
        let sx = 0, sy = 0, sz = 0, cnt = 0;
        for (const [a, b] of edges) {
          if (v[a] > 0 === v[b] > 0) continue;
          const t = v[a] / (v[a] - v[b]);
          const A = corners[a], B = corners[b];
          sx += plotLerp(A[0], B[0], t);
          sy += plotLerp(A[1], B[1], t);
          sz += plotLerp(A[2], B[2], t);
          cnt++;
        }
        if (!cnt) continue;
        cellVert[ci(i, j, k)] = pos.length / 3;
        pos.push(x0 + (i + sx / cnt) * dx, y0 + (j + sy / cnt) * dy, z0 + (k + sz / cnt) * dz);
      }
  const idx: number[] = [];
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) idx.push(a, c, b, a, d, c);
    else idx.push(a, b, c, a, c, d);
  };
  for (let k = 0; k <= N; k++)
    for (let j = 0; j <= N; j++)
      for (let i = 0; i <= N; i++) {
        const v0 = val[vi(i, j, k)];
        if (!Number.isFinite(v0)) continue;
        // edge along x: cells around it share (j, k) corners
        if (i < N && j > 0 && k > 0 && j < N && k < N) {
          const v1 = val[vi(i + 1, j, k)];
          if (Number.isFinite(v1) && v0 > 0 !== v1 > 0)
            quad(cellVert[ci(i, j - 1, k - 1)], cellVert[ci(i, j, k - 1)], cellVert[ci(i, j, k)], cellVert[ci(i, j - 1, k)], v0 > 0);
        }
        if (j < N && i > 0 && k > 0 && i < N && k < N) {
          const v1 = val[vi(i, j + 1, k)];
          if (Number.isFinite(v1) && v0 > 0 !== v1 > 0)
            quad(cellVert[ci(i - 1, j, k - 1)], cellVert[ci(i - 1, j, k)], cellVert[ci(i, j, k)], cellVert[ci(i, j, k - 1)], v0 > 0);
        }
        if (k < N && i > 0 && j > 0 && i < N && j < N) {
          const v1 = val[vi(i, j, k + 1)];
          if (Number.isFinite(v1) && v0 > 0 !== v1 > 0)
            quad(cellVert[ci(i - 1, j - 1, k)], cellVert[ci(i, j - 1, k)], cellVert[ci(i, j, k)], cellVert[ci(i - 1, j, k)], v0 > 0);
        }
      }
  return { pos, idx };
}

/** The part of the line p + t d inside the box, or null. */
function plotClipLine(p: number[], d: number[], box: PlotBox): [number[], number[]] | null {
  let lo = -Infinity, hi = Infinity;
  const r = [box.x, box.y, box.z];
  for (let a = 0; a < 3; a++) {
    if (Math.abs(d[a]) < 1e-12) {
      if (p[a] < r[a][0] || p[a] > r[a][1]) return null;
      continue;
    }
    let t0 = (r[a][0] - p[a]) / d[a], t1 = (r[a][1] - p[a]) / d[a];
    if (t0 > t1) [t0, t1] = [t1, t0];
    lo = Math.max(lo, t0);
    hi = Math.min(hi, t1);
  }
  if (!(hi > lo)) return null;
  return [p.map((v, a) => v + lo * d[a]), p.map((v, a) => v + hi * d[a])];
}

/** A flat four-sided patch through `p` with normal `nrm`, big enough to cover the box (the view clips it). */
function plotPlanePatch(p: number[], nrm: number[], box: PlotBox, color: string, opacity: number): PlotObj {
  const len = Math.hypot(nrm[0], nrm[1], nrm[2]);
  const n = nrm.map((v) => v / len);
  const c = [box.x, box.y, box.z].map((r) => (r[0] + r[1]) / 2);
  const dist = (c[0] - p[0]) * n[0] + (c[1] - p[1]) * n[1] + (c[2] - p[2]) * n[2];
  const o = c.map((v, a) => v - dist * n[a]); // the box middle, moved onto the plane
  const helper = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = [n[1] * helper[2] - n[2] * helper[1], n[2] * helper[0] - n[0] * helper[2], n[0] * helper[1] - n[1] * helper[0]];
  const ul = Math.hypot(u[0], u[1], u[2]);
  const U = u.map((v) => v / ul);
  const V = [n[1] * U[2] - n[2] * U[1], n[2] * U[0] - n[0] * U[2], n[0] * U[1] - n[1] * U[0]];
  const R = Math.hypot(box.x[1] - box.x[0], box.y[1] - box.y[0], box.z[1] - box.z[0]);
  const P: number[] = [];
  const steps = 16;
  for (let i = 0; i <= steps; i++)
    for (let j = 0; j <= steps; j++) {
      const s = plotLerp(-R, R, i / steps), t = plotLerp(-R, R, j / steps);
      P.push(o[0] + s * U[0] + t * V[0], o[1] + s * U[1] + t * V[1], o[2] + s * U[2] + t * V[2]);
    }
  return plotGrid(P, steps, steps, color, opacity, Infinity, 0);
}

// ---------------------------------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------------------------------

type PlotMaker = (o: Record<string, unknown>, ctx: PlotCtx, base: { color: string; opacity: number; label: string | null }) => Omit<PlotItem, 'type' | 'label' | 'color'>;

const plotJump = (box: PlotBox) => box.z[1] - box.z[0];

/** z = f(x, y), on a rectangle (y bounds may move with x) or a polar domain (r bounds may move with theta). */
const plotSurface: PlotMaker = (o, ctx, base) => {
  const vars = ['x', 'y', 'r', 'theta'];
  const f = plotExprOf(o.z ?? o.f, vars, ctx, 'z');
  const polar = o.r !== undefined || o.theta !== undefined;
  const res = plotInt(o.res, 64, 8, 160);
  const colorBy = o.colorBy === 'height' || o.color === undefined && o.colorBy !== 'none' ? 'height' : 'none';
  const contours = o.contours === true ? 10 : typeof o.contours === 'number' || Array.isArray(o.contours) ? o.contours : 0;
  let sample: (pv: number[]) => { P: number[]; Z: number[] };
  if (polar) {
    const th = plotFixedRange(o.theta, ctx, 'theta', [0, 2 * Math.PI]);
    const r = plotRangeOf(o.r ?? [0, 1], ['theta'], ctx, 'r');
    sample = (pv) => {
      const F = plotBind(f, pv), r0 = plotBind(r[0], pv), r1 = plotBind(r[1], pv);
      const [t0, t1] = th(pv);
      const P: number[] = [], Z: number[] = [];
      for (let i = 0; i <= res; i++) {
        const t = plotLerp(t0, t1, i / res);
        const a = r0(t), b = r1(t);
        for (let j = 0; j <= res; j++) {
          const rr = plotLerp(a, b, j / res);
          const x = rr * Math.cos(t), y = rr * Math.sin(t);
          const z = F(x, y, rr, t);
          P.push(x, y, z);
          Z.push(z);
        }
      }
      return { P, Z };
    };
  } else {
    const xr = plotFixedRange(o.x, ctx, 'x', () => ctx.hint.x);
    const yr = o.y === undefined ? null : plotRangeOf(o.y, ['x'], ctx, 'y');
    sample = (pv) => {
      const F = plotBind(f, pv);
      const [x0, x1] = xr(pv);
      const ya = yr ? plotBind(yr[0], pv) : () => ctx.hint.y[0];
      const yb = yr ? plotBind(yr[1], pv) : () => ctx.hint.y[1];
      const P: number[] = [], Z: number[] = [];
      for (let i = 0; i <= res; i++) {
        const x = plotLerp(x0, x1, i / res);
        const a = ya(x), b = yb(x);
        for (let j = 0; j <= res; j++) {
          const y = plotLerp(a, b, j / res);
          const z = F(x, y, Math.hypot(x, y), Math.atan2(y, x));
          P.push(x, y, z);
          Z.push(z);
        }
      }
      return { P, Z };
    };
  }
  return {
    extent: (pv) => plotExtentOf(sample(pv).P),
    build(pv, box) {
      const { P, Z } = sample(pv);
      const mesh = plotGrid(P, res, res, base.color, base.opacity, plotJump(box), Math.max(1, Math.round(res / 12)));
      if (colorBy === 'height') mesh.height = true;
      const out: PlotObj[] = [mesh];
      if (contours) {
        const lv = plotLevels(P, Z, res, res, plotLevelValues(Z, contours));
        out.push({ kind: 'segs', pos: lv.pos, color: 'text', width: 1.4 });
      }
      return out;
    },
  };
};

/** Any surface given by a point for each (a, b): parametric, cylindrical, spherical. */
function plotPatch(sampleAt: (pv: number[]) => (a: number, b: number) => number[], ar: (pv: number[]) => PlotRange, br: (pv: number[]) => PlotRange, res: number, base: { color: string; opacity: number }, colorBy: boolean): Omit<PlotItem, 'type' | 'label' | 'color'> {
  const sample = (pv: number[]) => {
    const at = sampleAt(pv);
    const [a0, a1] = ar(pv), [b0, b1] = br(pv);
    const P: number[] = [];
    for (let i = 0; i <= res; i++) for (let j = 0; j <= res; j++) P.push(...at(plotLerp(a0, a1, i / res), plotLerp(b0, b1, j / res)));
    return P;
  };
  return {
    extent: (pv) => plotExtentOf(sample(pv)),
    build(pv, box) {
      const mesh = plotGrid(sample(pv), res, res, base.color, base.opacity, plotJump(box) * 2, Math.max(1, Math.round(res / 12)));
      if (colorBy) mesh.height = true;
      return [mesh];
    },
  };
}

const plotParametric: PlotMaker = (o, ctx, base) => {
  const r = plotFormulas(o.r, ['u', 'v'], ctx, 'r');
  const res = plotInt(o.res, 64, 8, 160);
  return plotPatch(
    (pv) => {
      const f = r.map((e) => plotBind(e, pv));
      return (u, v) => f.map((g) => g(u, v));
    },
    plotFixedRange(o.u, ctx, 'u'),
    plotFixedRange(o.v, ctx, 'v'),
    res,
    base,
    o.colorBy === 'height',
  );
};

/** r = f(theta, z). */
const plotCylindrical: PlotMaker = (o, ctx, base) => {
  const r = plotExprOf(o.r, ['theta', 'z'], ctx, 'r');
  const res = plotInt(o.res, 64, 8, 160);
  return plotPatch(
    (pv) => {
      const f = plotBind(r, pv);
      return (t, z) => {
        const rr = f(t, z);
        return [rr * Math.cos(t), rr * Math.sin(t), z];
      };
    },
    plotFixedRange(o.theta, ctx, 'theta', [0, 2 * Math.PI]),
    plotFixedRange(o.z, ctx, 'z', () => ctx.hint.z),
    res,
    base,
    o.colorBy === 'height',
  );
};

/** rho = f(theta, phi), phi measured down from the +z axis. */
const plotSpherical: PlotMaker = (o, ctx, base) => {
  const rho = plotExprOf(o.rho ?? o.r, ['theta', 'phi'], ctx, 'rho');
  const res = plotInt(o.res, 64, 8, 160);
  return plotPatch(
    (pv) => {
      const f = plotBind(rho, pv);
      return (t, ph) => {
        const p = f(t, ph);
        return [p * Math.sin(ph) * Math.cos(t), p * Math.sin(ph) * Math.sin(t), p * Math.cos(ph)];
      };
    },
    plotFixedRange(o.theta, ctx, 'theta', [0, 2 * Math.PI]),
    plotFixedRange(o.phi, ctx, 'phi', [0, Math.PI]),
    res,
    base,
    o.colorBy === 'height',
  );
};

/** A space curve r(t) (2 formulas: in the plane z = 0). */
const plotCurve: PlotMaker = (o, ctx, base) => {
  const r = plotFormulas(o.r, ['t'], ctx, 'r', [2, 3]);
  const tr = plotFixedRange(o.t, ctx, 't');
  const n = plotInt(o.samples, 600, 20, 4000);
  const arrows = o.arrows === true ? 3 : plotInt(o.arrows, 0, 0, 12);
  const width = typeof o.width === 'number' ? Math.max(1, Math.min(8, o.width)) : 3;
  const sample = (pv: number[]) => {
    const f = r.map((e) => plotBind(e, pv));
    const [t0, t1] = tr(pv);
    const P: number[] = [];
    for (let i = 0; i <= n; i++) {
      const t = plotLerp(t0, t1, i / n);
      P.push(f[0](t), f[1](t), f[2] ? f[2](t) : 0);
    }
    return P;
  };
  return {
    extent: (pv) => plotExtentOf(sample(pv)),
    build(pv) {
      const P = sample(pv);
      const out: PlotObj[] = [{ kind: 'strip', pos: P, color: base.color, width, dashed: o.dashed === true }];
      // direction arrows: short arrows along the curve, pointing the way t grows
      const heads: number[] = [];
      for (let a = 1; a <= arrows; a++) {
        const i = Math.round((a / (arrows + 1)) * n);
        const A = P.slice(3 * i, 3 * i + 3), B = P.slice(3 * (i + 2), 3 * (i + 2) + 3);
        if (B.length === 3 && plotFinite(...A, ...B)) heads.push(...A, ...B);
      }
      if (heads.length) out.push({ kind: 'arrows', pos: heads, color: base.color, thin: true });
      return out;
    },
  };
};

/** Level curves of f(x, y): on the floor of the box (default), at a height, or on the surface z = f. */
const plotContour: PlotMaker = (o, ctx, base) => {
  const f = plotExprOf(o.f ?? o.z, ['x', 'y'], ctx, 'f');
  const xr = plotFixedRange(o.x, ctx, 'x', () => ctx.hint.x);
  const yr = plotFixedRange(o.y, ctx, 'y', () => ctx.hint.y);
  const res = plotInt(o.res, 90, 10, 200);
  const where = o.z ?? o.at ?? 'floor';
  const sample = (pv: number[]) => {
    const F = plotBind(f, pv);
    const [x0, x1] = xr(pv), [y0, y1] = yr(pv);
    const P: number[] = [], V: number[] = [];
    for (let i = 0; i <= res; i++)
      for (let j = 0; j <= res; j++) {
        const x = plotLerp(x0, x1, i / res), y = plotLerp(y0, y1, j / res);
        const v = F(x, y);
        P.push(x, y, v);
        V.push(v);
      }
    return { P, V };
  };
  return {
    extent(pv) {
      const { P } = sample(pv);
      const e = plotExtentOf(P);
      return where === 'surface' ? e : { x: e.x, y: e.y };
    },
    build(pv, box) {
      const { P, V } = sample(pv);
      const z = where === 'surface' ? null : where === 'floor' ? box.z[0] : typeof where === 'number' ? where : box.z[0];
      if (z !== null) for (let k = 2; k < P.length; k += 3) P[k] = z;
      const lv = plotLevels(P, V, res, res, plotLevelValues(V, o.levels));
      return [{ kind: 'segs', pos: lv.pos, color: base.color, width: typeof o.width === 'number' ? o.width : 2, values: o.color === undefined ? lv.values : undefined }];
    },
  };
};

/** F(x, y, z) = c, by surface nets over the box (or the item's own x, y, z ranges). */
const plotImplicitItem: PlotMaker = (o, ctx, base) => {
  const F = plotEquation(o.eq ?? o.f, ['x', 'y', 'z'], ctx, 'eq');
  const res = plotInt(o.res, 44, 8, 80);
  const own = { x: o.x, y: o.y, z: o.z };
  const ranges = (['x', 'y', 'z'] as const).map((a) => (own[a] === undefined ? null : plotFixedRange(own[a], ctx, a)));
  const boxOf = (pv: number[], box: PlotBox): PlotBox => {
    const b = { x: ranges[0]?.(pv) ?? box.x, y: ranges[1]?.(pv) ?? box.y, z: ranges[2]?.(pv) ?? box.z };
    // one cell more on each side: the surface then reaches the box walls, and the view cuts it there
    const grow = (r: PlotRange): PlotRange => {
      const d = (r[1] - r[0]) / res;
      return [r[0] - d, r[1] + d];
    };
    return { x: grow(b.x), y: grow(b.y), z: grow(b.z) };
  };
  return {
    extent(pv) {
      const e: PlotPartBox = {};
      if (ranges[0]) e.x = ranges[0](pv);
      if (ranges[1]) e.y = ranges[1](pv);
      if (ranges[2]) e.z = ranges[2](pv);
      if (ranges.every(Boolean)) return e;
      // no box of its own: find where the surface is inside a generous default box
      const m = plotImplicit(plotBind(F, pv), boxOf(pv, { x: e.x ?? [-6, 6], y: e.y ?? [-6, 6], z: e.z ?? [-6, 6] }), 24);
      // the coarse points sit inside their cells: widen by one cell, then keep within the search box
      const found = plotExtentOf(m.pos);
      for (const a of ['x', 'y', 'z'] as const) if (found[a]) found[a] = [Math.max(-6, found[a]![0] - 0.5), Math.min(6, found[a]![1] + 0.5)];
      return { ...found, ...e };
    },
    build(pv, box) {
      const m = plotImplicit(plotBind(F, pv), boxOf(pv, box), res);
      return [{ kind: 'mesh', pos: m.pos, idx: m.idx, color: base.color, opacity: base.opacity, height: o.colorBy === 'height' }];
    },
  };
};

/** Arrows of F on a grid: 2 formulas (a field in the plane z = 0) or 3. */
const plotField: PlotMaker = (o, ctx, base) => {
  const F = plotFormulas(o.F ?? o.f, ['x', 'y', 'z'], ctx, 'F', [2, 3]);
  const flat = F.length === 2;
  const xr = plotFixedRange(o.x, ctx, 'x', () => ctx.hint.x);
  const yr = plotFixedRange(o.y, ctx, 'y', () => ctx.hint.y);
  const zr = flat ? null : plotFixedRange(o.z, ctx, 'z', () => ctx.hint.z);
  const zFlat = flat ? plotNumOf(o.z ?? 0, ctx, 'z') : null;
  const n = plotInt(o.n, flat ? 13 : 6, 2, flat ? 30 : 12);
  const normalize = o.normalize === true;
  const scaleRaw = typeof o.scale === 'number' && o.scale > 0 ? o.scale : null;
  return {
    extent(pv) {
      const e: PlotPartBox = { x: xr(pv), y: yr(pv) };
      if (zr) e.z = zr(pv);
      return e;
    },
    build(pv) {
      const f = F.map((e) => plotBind(e, pv));
      const [x0, x1] = xr(pv), [y0, y1] = yr(pv);
      const [z0, z1] = zr ? zr(pv) : [zFlat!(pv), zFlat!(pv)];
      const nz = zr ? n : 0;
      const pts: number[][] = [];
      for (let i = 0; i <= n; i++)
        for (let j = 0; j <= n; j++)
          for (let k = 0; k <= nz; k++) {
            const x = plotLerp(x0, x1, i / n), y = plotLerp(y0, y1, j / n), z = nz ? plotLerp(z0, z1, k / nz) : z0;
            const v = [f[0](x, y, z), f[1](x, y, z), f[2] ? f[2](x, y, z) : 0];
            if (plotFinite(...v)) pts.push([x, y, z, ...v]);
          }
      const mags = pts.map((p) => Math.hypot(p[3], p[4], p[5]));
      const maxMag = Math.max(1e-12, ...mags);
      const spacing = Math.min((x1 - x0) / n, (y1 - y0) / n, nz ? (z1 - z0) / nz : Infinity);
      const pos: number[] = [], kept: number[] = [];
      pts.forEach((p, i) => {
        const m = mags[i];
        if (m < 1e-12) return;
        const s = normalize ? (0.8 * spacing) / m : scaleRaw ?? (0.9 * spacing) / maxMag;
        pos.push(p[0], p[1], p[2], p[0] + p[3] * s, p[1] + p[4] * s, p[2] + p[5] * s);
        kept.push(m);
      });
      return [{ kind: 'arrows', pos, color: base.color, mags: o.color === undefined ? kept : undefined, thin: true }];
    },
  };
};

const plotPoint: PlotMaker = (o, ctx, base) => {
  const at = plotVecOf(o.at ?? o.p, ctx, 'at');
  return {
    extent: (pv) => {
      const p = at(pv);
      return { x: [p[0], p[0]], y: [p[1], p[1]], z: [p[2], p[2]] };
    },
    build(pv) {
      const p = at(pv);
      const out: PlotObj[] = [{ kind: 'points', pos: p, color: base.color }];
      if (base.label) out.push({ kind: 'label', at: p, text: base.label, color: base.color });
      return out;
    },
  };
};

const plotVector: PlotMaker = (o, ctx, base) => {
  const v = plotVecOf(o.v ?? o.to, ctx, 'v');
  const from = o.from === undefined ? () => [0, 0, 0] : plotVecOf(o.from, ctx, 'from');
  return {
    extent(pv) {
      const a = from(pv), d = v(pv), b = a.map((x, i) => x + d[i]);
      return { x: [Math.min(a[0], b[0]), Math.max(a[0], b[0])], y: [Math.min(a[1], b[1]), Math.max(a[1], b[1])], z: [Math.min(a[2], b[2]), Math.max(a[2], b[2])] };
    },
    build(pv) {
      const a = from(pv), d = v(pv), b = a.map((x, i) => x + d[i]);
      const out: PlotObj[] = [{ kind: 'arrows', pos: [...a, ...b], color: base.color }];
      if (base.label) out.push({ kind: 'label', at: b, text: base.label, color: base.color });
      return out;
    },
  };
};

/** A line through a point with a direction (across the box), or a segment from-to. */
const plotLine: PlotMaker = (o, ctx, base) => {
  const seg = o.from !== undefined && o.to !== undefined;
  const p = plotVecOf(seg ? o.from : (o.through ?? o.point ?? o.p), ctx, seg ? 'from' : 'through');
  const d = plotVecOf(seg ? o.to : (o.dir ?? o.direction ?? o.d), ctx, seg ? 'to' : 'dir');
  return {
    extent(pv) {
      const a = p(pv);
      const b = seg ? d(pv) : a;
      return { x: [Math.min(a[0], b[0]), Math.max(a[0], b[0])], y: [Math.min(a[1], b[1]), Math.max(a[1], b[1])], z: [Math.min(a[2], b[2]), Math.max(a[2], b[2])] };
    },
    build(pv, box) {
      const a = p(pv);
      const ends = seg ? [a, d(pv)] : plotClipLine(a, d(pv), box);
      if (!ends) return [];
      const out: PlotObj[] = [{ kind: 'strip', pos: [...ends[0], ...ends[1]], color: base.color, width: typeof o.width === 'number' ? o.width : 3, dashed: o.dashed === true }];
      if (base.label) out.push({ kind: 'label', at: ends[1], text: base.label, color: base.color });
      return out;
    },
  };
};

/** A plane: "eq" (a linear equation) or a normal and a point on it. */
const plotPlane: PlotMaker = (o, ctx, base) => {
  let pn: (pv: number[]) => { p: number[]; n: number[] };
  if (o.eq !== undefined) {
    const F = plotEquation(o.eq, ['x', 'y', 'z'], ctx, 'eq');
    pn = (pv) => {
      const f = plotBind(F, pv);
      const c = f(0, 0, 0);
      const n = [f(1, 0, 0) - c, f(0, 1, 0) - c, f(0, 0, 1) - c];
      const nn = n[0] * n[0] + n[1] * n[1] + n[2] * n[2];
      return { p: n.map((v) => (-c * v) / nn), n }; // the point of the plane nearest the origin
    };
  } else {
    const n = plotVecOf(o.normal, ctx, 'normal', [3]);
    const p = o.through === undefined ? () => [0, 0, 0] : plotVecOf(o.through ?? o.point, ctx, 'through', [3]);
    pn = (pv) => ({ p: p(pv), n: n(pv) });
  }
  return {
    extent: () => ({}),
    build(pv, box) {
      const { p, n } = pn(pv);
      if (!plotFinite(...p, ...n) || Math.hypot(n[0], n[1], n[2]) < 1e-12) return [];
      return [plotPlanePatch(p, n, box, base.color, base.opacity)];
    },
  };
};

const plotPartials = (F: PlotF, x: number, y: number) => {
  const h = 1e-5 * Math.max(1, Math.abs(x), Math.abs(y));
  return [(F(x + h, y) - F(x - h, y)) / (2 * h), (F(x, y + h) - F(x, y - h)) / (2 * h)];
};

/** The tangent plane of z = f(x, y) at (a, b), as a square patch, with the point (and the normal if asked). */
const plotTangent: PlotMaker = (o, ctx, base) => {
  const f = plotExprOf(o.f ?? o.z, ['x', 'y'], ctx, 'f');
  const at = plotVecOf(o.at, ctx, 'at', [2]);
  const size = o.size === undefined ? null : plotNumOf(o.size, ctx, 'size');
  return {
    extent(pv) {
      const [a, b] = at(pv);
      const z = plotBind(f, pv)(a, b);
      return { x: [a, a], y: [b, b], z: [z, z] };
    },
    build(pv, box) {
      const F = plotBind(f, pv);
      const [a, b] = at(pv);
      const c = F(a, b);
      const [fx, fy] = plotPartials(F, a, b);
      if (!plotFinite(c, fx, fy)) return [];
      const h = size ? size(pv) : 0.2 * Math.min(box.x[1] - box.x[0], box.y[1] - box.y[0]);
      const P: number[] = [];
      const steps = 8;
      for (let i = 0; i <= steps; i++)
        for (let j = 0; j <= steps; j++) {
          const x = a + plotLerp(-h, h, i / steps), y = b + plotLerp(-h, h, j / steps);
          P.push(x, y, c + fx * (x - a) + fy * (y - b));
        }
      const out: PlotObj[] = [plotGrid(P, steps, steps, base.color, base.opacity, Infinity, 4), { kind: 'points', pos: [a, b, c], color: base.color }];
      if (o.normal === true) {
        const n = [-fx, -fy, 1];
        const l = Math.hypot(...n);
        out.push({ kind: 'arrows', pos: [a, b, c, a + (n[0] / l) * h, b + (n[1] / l) * h, c + (n[2] / l) * h], color: base.color });
      }
      return out; // its label goes in the legend
    },
  };
};

/** The gradient of f at a point, as an arrow. f of x, y: the arrow lies flat, on the floor of the box by default. */
const plotGradient: PlotMaker = (o, ctx, base) => {
  const f = plotExprOf(o.f, ['x', 'y', 'z'], ctx, 'f');
  const at = plotVecOf(o.at, ctx, 'at');
  const two = Array.isArray(o.at) && o.at.length === 2;
  const scale = typeof o.scale === 'number' ? o.scale : 1;
  const where = o.z ?? 'floor';
  return {
    extent(pv) {
      const p = at(pv);
      return { x: [p[0], p[0]], y: [p[1], p[1]] };
    },
    build(pv, box) {
      const F = plotBind(f, pv);
      const p = at(pv);
      const h = 1e-5 * Math.max(1, ...p.map(Math.abs));
      const g = [0, 1, 2].map((a) => {
        const q = [...p], r = [...p];
        q[a] += h;
        r[a] -= h;
        return two && a === 2 ? 0 : (F(q[0], q[1], q[2]) - F(r[0], r[1], r[2])) / (2 * h);
      });
      if (!plotFinite(...g)) return [];
      if (two) p[2] = where === 'surface' ? F(p[0], p[1], 0) : typeof where === 'number' ? where : box.z[0];
      const out: PlotObj[] = [
        { kind: 'arrows', pos: [...p, ...p.map((v, a) => v + g[a] * scale)], color: base.color },
        { kind: 'points', pos: p, color: base.color },
      ];
      if (base.label) out.push({ kind: 'label', at: p.map((v, a) => v + g[a] * scale), text: base.label, color: base.color });
      return out;
    },
  };
};

/**
 * A solid between two surfaces over a region: x from a to b, y between two curves of x, z between two
 * surfaces of x and y (or theta, r between curves of theta, z between surfaces). With no z: the flat
 * region itself (for a double integral), at z = 0 or the given height.
 */
const plotSolid: PlotMaker = (o, ctx, base) => {
  const polar = o.theta !== undefined || o.r !== undefined;
  const flat = o.z === undefined || typeof o.z === 'number';
  const res = plotInt(o.res, 40, 6, 100);
  const A = polar ? plotFixedRange(o.theta, ctx, 'theta', [0, 2 * Math.PI]) : plotFixedRange(o.x, ctx, 'x');
  const B = plotRangeOf(polar ? (o.r ?? [0, 1]) : o.y, [polar ? 'theta' : 'x'], ctx, polar ? 'r' : 'y');
  const zVars = ['x', 'y', 'r', 'theta'];
  const Z = flat ? null : plotRangeOf(o.z, zVars, ctx, 'z');
  const zFlat = flat ? plotNumOf(o.z ?? 0, ctx, 'z') : null;
  const sheet = (pv: number[], which: 0 | 1 | null) => {
    // a surface over the whole region (bottom or top), as a grid
    const [a0, a1] = A(pv);
    const b0 = plotBind(B[0], pv), b1 = plotBind(B[1], pv);
    const zf = Z && which !== null ? plotBind(Z[which], pv) : null;
    const P: number[] = [];
    for (let i = 0; i <= res; i++) {
      const a = plotLerp(a0, a1, i / res);
      const lo = b0(a), hi = b1(a);
      for (let j = 0; j <= res; j++) {
        const b = plotLerp(lo, hi, j / res);
        const [x, y] = polar ? [b * Math.cos(a), b * Math.sin(a)] : [a, b];
        const r = polar ? b : Math.hypot(x, y), th = polar ? a : Math.atan2(y, x);
        P.push(x, y, zf ? zf(x, y, r, th) : zFlat!(pv));
      }
    }
    return P;
  };
  const walls = (pv: number[]) => {
    // the four sides: at a = a0 and a = a1 (b runs), and along b = lower and upper curve (a runs); z between the two surfaces
    const [a0, a1] = A(pv);
    const b0 = plotBind(B[0], pv), b1 = plotBind(B[1], pv);
    const zlo = plotBind(Z![0], pv), zhi = plotBind(Z![1], pv);
    const at = (a: number, b: number, t: number) => {
      const [x, y] = polar ? [b * Math.cos(a), b * Math.sin(a)] : [a, b];
      const r = polar ? b : Math.hypot(x, y), th = polar ? a : Math.atan2(y, x);
      return [x, y, plotLerp(zlo(x, y, r, th), zhi(x, y, r, th), t)];
    };
    const n = res, m = Math.max(4, Math.round(res / 4));
    const sides: number[][] = [];
    for (const a of [a0, a1]) {
      const P: number[] = [];
      for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) P.push(...at(a, plotLerp(b0(a), b1(a), i / n), j / m));
      sides.push(P);
    }
    for (const lowerSide of [true, false]) {
      const P: number[] = [];
      for (let i = 0; i <= n; i++) {
        const a = plotLerp(a0, a1, i / n);
        for (let j = 0; j <= m; j++) P.push(...at(a, lowerSide ? b0(a) : b1(a), j / m));
      }
      sides.push(P);
    }
    return { sides, n, m };
  };
  return {
    extent(pv) {
      const pts = flat ? sheet(pv, null) : [...sheet(pv, 0), ...sheet(pv, 1)];
      return plotExtentOf(pts);
    },
    build(pv) {
      const opacity = o.opacity === undefined ? (flat ? 0.6 : 0.55) : base.opacity;
      if (flat) return [plotGrid(sheet(pv, null), res, res, base.color, opacity, Infinity, Math.max(1, Math.round(res / 8)))];
      const out: PlotObj[] = [
        plotGrid(sheet(pv, 0), res, res, base.color, opacity, Infinity, Math.max(1, Math.round(res / 8))),
        plotGrid(sheet(pv, 1), res, res, base.color, opacity, Infinity, Math.max(1, Math.round(res / 8))),
      ];
      const w = walls(pv);
      for (const P of w.sides) out.push(plotGrid(P, w.n, w.m, base.color, opacity * 0.8, Infinity, 0));
      return out;
    },
  };
};

const plotText: PlotMaker = (o, ctx, base) => {
  const at = plotVecOf(o.at, ctx, 'at');
  const text = typeof o.text === 'string' ? o.text.slice(0, 200) : '';
  if (!text) throw new Error('text: missing');
  return {
    extent: () => ({}),
    build: (pv) => [{ kind: 'label', at: at(pv), text, color: base.color }],
  };
};

const PLOT_TYPES: Record<string, PlotMaker> = {
  surface: plotSurface, graph: plotSurface, function: plotSurface,
  parametric: plotParametric, parametricsurface: plotParametric,
  cylindrical: plotCylindrical,
  spherical: plotSpherical,
  curve: plotCurve, spacecurve: plotCurve, parametriccurve: plotCurve,
  contour: plotContour, contours: plotContour, levelcurves: plotContour,
  implicit: plotImplicitItem, implicitsurface: plotImplicitItem,
  vectorfield: plotField, field: plotField,
  point: plotPoint,
  vector: plotVector, arrow: plotVector,
  line: plotLine, segment: plotLine,
  plane: plotPlane,
  tangentplane: plotTangent,
  gradient: plotGradient,
  solid: plotSolid, region: plotSolid,
  text: plotText, label: plotText,
};

function plotParamsOf(raw: unknown, errors: string[]): PlotParam[] {
  if (raw === undefined) return [];
  if (!plotIsObj(raw)) {
    errors.push('params: expected {"a": [min, max, start]}');
    return [];
  }
  const out: PlotParam[] = [];
  for (const [name, v] of Object.entries(raw).slice(0, PLOT_MAX_PARAMS)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,15}$/.test(name) || PLOT_RESERVED.includes(name)) {
      errors.push(`params: "${name}" cannot be a slider name`);
      continue;
    }
    const arr = Array.isArray(v) ? v : plotIsObj(v) ? [v.min, v.max, v.value ?? v.start, v.step] : [];
    const [min, max, value, step] = arr;
    if (typeof min !== 'number' || typeof max !== 'number' || !(max > min)) {
      errors.push(`params: "${name}" needs [min, max] with max > min`);
      continue;
    }
    const val = typeof value === 'number' && value >= min && value <= max ? value : min;
    out.push({ name, min, max, value: val, step: typeof step === 'number' && step > 0 ? step : (max - min) / 200 });
  }
  return out;
}

function plotViewOf(raw: unknown, errors: string[]): PlotPartBox {
  if (raw === undefined) return {};
  if (!plotIsObj(raw)) {
    errors.push('view: expected {"x": [a, b], "y": [a, b], "z": [a, b]}');
    return {};
  }
  const out: PlotPartBox = {};
  for (const a of ['x', 'y', 'z'] as const) {
    const r = raw[a];
    if (r === undefined) continue;
    if (Array.isArray(r) && r.length === 2 && r.every((v) => typeof v === 'number' && Number.isFinite(v)) && r[1] > r[0]) out[a] = [r[0], r[1]];
    else errors.push(`view.${a}: expected [from, to] numbers`);
  }
  return out;
}

/**
 * The block's text -> a plot, or null when it is not one (not JSON, or nothing drawable: shown as code).
 * Items that have a mistake are left out and listed in errors.
 */
function parsePlot(src: string): ParsedPlot | null {
  if (src.length > PLOT_MAX_CHARS) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(src);
  } catch {
    return null;
  }
  if (Array.isArray(raw)) raw = { items: raw };
  if (!plotIsObj(raw)) return null;
  const list = Array.isArray(raw.items) ? raw.items : plotIsObj(raw) && typeof raw.type === 'string' ? [raw] : null;
  if (!list) return null;
  const errors: string[] = [];
  const params = plotParamsOf(raw.params, errors);
  const view = plotViewOf(raw.view, errors);
  const hint: PlotBox = { x: view.x ?? [-3, 3], y: view.y ?? [-3, 3], z: view.z ?? [-3, 3] };
  const ctx: PlotCtx = { params: params.map((p) => p.name), hint };
  const items: PlotItem[] = [];
  let auto = 0;
  list.slice(0, PLOT_MAX_ITEMS).forEach((o, i) => {
    const where = `item ${i + 1}`;
    if (!plotIsObj(o) || typeof o.type !== 'string') return void errors.push(`${where}: needs a "type"`);
    const type = o.type.toLowerCase().replace(/[\s_-]/g, '');
    const make = Object.hasOwn(PLOT_TYPES, type) ? PLOT_TYPES[type] : null;
    if (!make) return void errors.push(`${where}: unknown type "${o.type}"`);
    const color = typeof o.color === 'string' && PLOT_COLOR_NAMES.includes(o.color) ? o.color : PLOT_CYCLE[auto++ % PLOT_CYCLE.length];
    const opacity = typeof o.opacity === 'number' ? Math.max(0.05, Math.min(1, o.opacity)) : type === 'plane' || type === 'tangentplane' ? 0.6 : 0.92;
    const label = typeof o.label === 'string' && o.label.trim() ? o.label.trim().slice(0, 80) : null;
    try {
      const made = make(o, ctx, { color, opacity, label });
      items.push({ type, label, color, ...made });
    } catch (e) {
      errors.push(`${where} (${o.type}): ${(e as Error).message}`);
    }
  });
  if (list.length > PLOT_MAX_ITEMS) errors.push(`only the first ${PLOT_MAX_ITEMS} items are drawn`);
  if (!items.length && !errors.length) return null;
  const aspect = raw.aspect === 'equal' || raw.aspect === 'cube' ? raw.aspect : 'auto';
  const axes = raw.axes === 'box' || raw.axes === 'origin' || raw.axes === 'none' ? raw.axes : 'both';
  return { title: typeof raw.title === 'string' ? raw.title.slice(0, 120) : '', view, aspect, axes, params, items, errors };
}

/** Round a range out to nice numbers. */
function plotNiceRange(r: PlotRange): PlotRange {
  let [a, b] = r;
  if (!(b - a > 1e-9)) {
    const m = Math.max(1, Math.abs(a) * 0.5);
    a -= m;
    b += m;
  }
  return [a, b];
}

/** The box: the view where given, else what the items cover (with a little room, and 0 if it is near). */
function plotBoxOf(p: ParsedPlot, pv: number[]): { box: PlotBox; errors: string[] } {
  const errors: string[] = [];
  const got: Record<'x' | 'y' | 'z', PlotRange | null> = { x: null, y: null, z: null };
  const pad: Record<'x' | 'y' | 'z', boolean> = { x: false, y: false, z: false };
  for (const it of p.items) {
    let e: PlotPartBox = {};
    try {
      e = it.extent(pv);
    } catch {
      continue;
    }
    for (const a of ['x', 'y', 'z'] as const) {
      const r = e[a];
      if (!r || !plotFinite(r[0], r[1])) continue;
      got[a] = got[a] ? [Math.min(got[a]![0], r[0]), Math.max(got[a]![1], r[1])] : [r[0], r[1]];
      if (['point', 'vector', 'arrow', 'line', 'segment', 'gradient', 'tangentplane', 'curve', 'spacecurve', 'parametriccurve'].includes(it.type)) pad[a] = true;
    }
  }
  const spans = (['x', 'y', 'z'] as const).map((a) => (got[a] ? got[a]![1] - got[a]![0] : 0)).filter((s) => s > 0);
  const typical = spans.length ? Math.max(...spans) : 6;
  const out = {} as PlotBox;
  for (const a of ['x', 'y', 'z'] as const) {
    if (p.view[a]) {
      out[a] = p.view[a]!;
      continue;
    }
    let r: PlotRange = got[a] ?? [-typical / 2, typical / 2];
    r = plotNiceRange(r);
    const span = r[1] - r[0];
    if (pad[a]) r = [r[0] - span * 0.08, r[1] + span * 0.08];
    // take in the origin when it is close, so the axes show
    if (r[0] > 0 && r[0] < span * 0.35) r = [0, r[1]];
    if (r[1] < 0 && -r[1] < span * 0.35) r = [r[0], 0];
    out[a] = r;
  }
  return { box: out, errors };
}

/** Everything to draw, for these slider values. box: keep this box (a slider moved); else it is worked out. */
function buildPlot(p: ParsedPlot, pv: number[], keep?: PlotBox): { box: PlotBox; objs: PlotObj[]; legend: { label: string; color: string }[]; errors: string[] } {
  const { box, errors } = keep ? { box: keep, errors: [] as string[] } : plotBoxOf(p, pv);
  const objs: PlotObj[] = [];
  const legend: { label: string; color: string }[] = [];
  p.items.forEach((it, i) => {
    try {
      objs.push(...it.build(pv, box));
      if (it.label && !['point', 'vector', 'arrow', 'text', 'label'].includes(it.type)) legend.push({ label: it.label, color: it.color });
    } catch (e) {
      errors.push(`item ${i + 1}: ${(e as Error).message}`);
    }
  });
  return { box, objs, legend, errors };
}

/** Numbers for the axis ticks: about `count` of them, at 1, 2 or 5 times a power of ten. */
function plotTicks(r: PlotRange, count = 5): number[] {
  const span = r[1] - r[0];
  if (!(span > 0)) return [];
  const raw = span / count;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 5, 10].map((k) => k * p).find((s) => s >= raw) ?? 10 * p;
  const out: number[] = [];
  for (let v = Math.ceil(r[0] / step) * step; v <= r[1] + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : +v.toPrecision(12));
  return out;
}

if (typeof module !== 'undefined')
  module.exports = { plotParse, plotCompile, plotTokens, parsePlot, buildPlot, plotTicks, plotImplicit, plotLevels, plotClipLine, plotBind, PLOT_FNS, PLOT_COLOR_NAMES };
