import { test } from 'node:test';
import * as assert from 'node:assert';
const P = require('./plot3d');

const f = (src: string, vars: string[] = ['x', 'y', 'z']) => {
  const fn = P.plotCompile(P.plotParse(src, vars));
  return (...v: number[]) => fn(Float64Array.from([...v, 0, 0, 0, 0].slice(0, Math.max(4, vars.length))));
};
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('formulas: operators, powers, unary minus, functions, constants', () => {
  near(f('x^2 - y^2')(3, 2), 5);
  near(f('-x^2')(3), -9); // -(x^2), as in math
  near(f('2^-1')(), 0.5);
  near(f('x**3')(2), 8);
  near(f('sin(pi/2) + cos(0) + e^0')(), 3);
  near(f('sqrt(x^2 + y^2)')(3, 4), 5);
  near(f('atan2(y, x)')(0, 1), Math.PI / 2);
  near(f('max(x, y, z)')(1, 5, 3), 5);
  near(f('ln(e) + log(1)')(), 1);
  near(f('x^2^3')(2), 256); // right to left
});

test('formulas: implicit products like 2x, 2pi, 3(x+1), xy, x sin(y)', () => {
  near(f('2x')(4), 8);
  near(f('2pi')(), 2 * Math.PI);
  near(f('3(x+1)')(1), 6);
  near(f('xy')(2, 5), 10);
  near(f('2xyz')(1, 2, 3), 12);
  near(f('x sin(y)')(2, Math.PI / 2), 2);
  near(f('2x^2')(3), 18);
  near(f('π θ', ['theta'])(2), 2 * Math.PI);
});

test('formulas: comparisons and a ? b : c for pieces', () => {
  near(f('x > 0 ? x : -x')(-3), 3);
  near(f('x < 1')(0), 1);
  assert.ok(Number.isNaN(f('sqrt(x)')(-1)));
});

test('formulas: mistakes give a short message, not code', () => {
  assert.throws(() => P.plotParse('x + q', ['x']), /unknown name "q"/);
  assert.throws(() => P.plotParse('sin x', ['x']), /write sin\(\.\.\.\) with brackets/);
  assert.throws(() => P.plotParse('(x + 1', ['x']), /expected "\)"/);
  assert.throws(() => P.plotParse('x +', ['x']), /ends too early/);
  assert.throws(() => P.plotParse('atan2(x)', ['x']), /atan2 takes 2/);
  assert.throws(() => P.plotParse('x; alert(1)', ['x']), /cannot read ";"/);
  assert.throws(() => P.plotParse('constructor', ['x']), /unknown name/);
  assert.throws(() => P.plotParse('__proto__', ['x']), /unknown name/);
  assert.throws(() => P.plotParse('x'.repeat(700), ['x']), /too long/);
  assert.throws(() => P.plotParse('('.repeat(100) + 'x' + ')'.repeat(100), ['x']), /nested too deep/);
});

test('a block that is not JSON, or has no items, is not a plot (shown as code)', () => {
  assert.strictEqual(P.parsePlot('surface z = x^2'), null);
  assert.strictEqual(P.parsePlot('{"title": "nothing"}'), null);
  assert.strictEqual(P.parsePlot('{"items": []}'), null);
  assert.strictEqual(P.parsePlot('x'.repeat(50_000)), null);
});

test('a surface: a mesh on a grid, a box that covers it, height colors when no color is named', () => {
  const p = P.parsePlot(JSON.stringify({ items: [{ type: 'surface', z: 'x^2 - y^2', x: [-2, 2], y: [-2, 2] }] }));
  assert.ok(p);
  assert.deepStrictEqual(p.errors, []);
  const r = P.buildPlot(p, []);
  assert.deepStrictEqual(r.box.x, [-2, 2]);
  assert.deepStrictEqual(r.box.y, [-2, 2]);
  assert.ok(r.box.z[0] < -3 && r.box.z[1] > 3);
  const mesh = r.objs[0];
  assert.strictEqual(mesh.kind, 'mesh');
  assert.strictEqual(mesh.pos.length, 65 * 65 * 3);
  assert.strictEqual(mesh.idx.length, 64 * 64 * 6);
  assert.strictEqual(mesh.height, true);
  assert.ok(mesh.wire.length > 0);
});

test('a surface with a pole leaves the jump out and the box is not blown up', () => {
  const p = P.parsePlot(JSON.stringify({ items: [{ type: 'surface', z: '1/(x^2 + y^2)', x: [-1, 1], y: [-1, 1], color: 'blue' }] }));
  const r = P.buildPlot(p, []);
  assert.ok(r.box.z[1] < 1e4);
  assert.strictEqual(r.objs[0].height, undefined);
});

test('y bounds that move with x, and a polar domain', () => {
  const p = P.parsePlot(JSON.stringify({ items: [
    { type: 'surface', z: 'x + y', x: [0, 1], y: [0, 'x'], color: 'green' },
    { type: 'surface', z: 'r^2', r: [0, 2], theta: [0, '2pi'], color: 'blue' },
  ] }));
  assert.deepStrictEqual(p.errors, []);
  const r = P.buildPlot(p, []);
  const tri = r.objs.find((o: any) => o.kind === 'mesh' && o.color === 'green');
  for (let i = 0; i < tri.pos.length; i += 3) assert.ok(tri.pos[i + 1] <= tri.pos[i] + 1e-9); // y <= x
  const disk = r.objs.find((o: any) => o.kind === 'mesh' && o.color === 'blue');
  for (let i = 0; i < disk.pos.length; i += 3) near(disk.pos[i + 2], disk.pos[i] ** 2 + disk.pos[i + 1] ** 2, 1e-9);
});

test('an implicit sphere: every point on it is near radius 2', () => {
  const p = P.parsePlot(JSON.stringify({ view: { x: [-3, 3], y: [-3, 3], z: [-3, 3] }, items: [{ type: 'implicit', eq: 'x^2 + y^2 + z^2 = 4' }] }));
  const r = P.buildPlot(p, []);
  const m = r.objs[0];
  assert.ok(m.idx.length > 1000);
  for (let i = 0; i < m.pos.length; i += 3) assert.ok(Math.abs(Math.hypot(m.pos[i], m.pos[i + 1], m.pos[i + 2]) - 2) < 0.12);
});

test('an implicit surface with no view finds its own box', () => {
  const p = P.parsePlot(JSON.stringify({ items: [{ type: 'implicit', eq: 'x^2/4 + y^2 + z^2 = 1' }] }));
  const r = P.buildPlot(p, []);
  assert.ok(r.box.x[1] >= 1.8 && r.box.x[1] < 3.5, String(r.box.x));
  assert.ok(r.box.y[1] >= 0.9 && r.box.y[1] < 2, String(r.box.y));
});

test('level curves: x^2 + y^2 at level 1 is the unit circle, on the floor of the box', () => {
  const p = P.parsePlot(JSON.stringify({ view: { z: [-1, 5] }, items: [{ type: 'contour', f: 'x^2 + y^2', x: [-2, 2], y: [-2, 2], levels: [1] }] }));
  const r = P.buildPlot(p, []);
  const s = r.objs[0];
  assert.strictEqual(s.kind, 'segs');
  assert.ok(s.pos.length > 60);
  for (let i = 0; i < s.pos.length; i += 3) {
    near(Math.hypot(s.pos[i], s.pos[i + 1]), 1, 0.01);
    near(s.pos[i + 2], -1);
  }
});

test('curves, vectors, points, lines, planes, tangent planes, gradients, fields, solids all build', () => {
  const p = P.parsePlot(JSON.stringify({
    params: { a: [0, 6.28, 1] },
    items: [
      { type: 'curve', r: ['cos(t)', 'sin(t)', 't/4'], t: [0, '4pi'], arrows: 2 },
      { type: 'point', at: ['cos(a)', 'sin(a)', 'a/4'], label: 'P' },
      { type: 'vector', v: [1, 2, 2], label: '$\\vec v$' },
      { type: 'line', through: [0, 0, 0], dir: [1, 1, 1] },
      { type: 'plane', eq: '2x + y - z = 1' },
      { type: 'plane', normal: [0, 0, 1], through: [0, 0, 1] },
      { type: 'tangentPlane', f: 'x^2 + y^2', at: [1, 1], normal: true },
      { type: 'gradient', f: 'x^2 + y^2', at: [1, 1] },
      { type: 'vectorField', F: ['-y', 'x'] },
      { type: 'vector field', F: ['x', 'y', 'z'], x: [-1, 1], y: [-1, 1], z: [-1, 1], n: 3 },
      { type: 'solid', x: [0, 1], y: [0, 'x'], z: [0, 'x + y'] },
      { type: 'region', r: [0, 1], theta: [0, 'pi'] },
      { type: 'parametric', r: ['cos(u) sin(v)', 'sin(u) sin(v)', 'cos(v)'], u: [0, '2pi'], v: [0, 'pi'] },
      { type: 'cylindrical', r: '1', z: [0, 2] },
      { type: 'spherical', rho: '2' },
      { type: 'text', at: [0, 0, 2], text: 'top' },
    ],
  }));
  assert.ok(p);
  assert.deepStrictEqual(p.errors, []);
  assert.strictEqual(p.items.length, 16);
  const r = P.buildPlot(p, [1]);
  assert.deepStrictEqual(r.errors, []);
  const kinds = new Set(r.objs.map((o: any) => o.kind));
  for (const k of ['mesh', 'strip', 'arrows', 'points', 'label']) assert.ok(kinds.has(k), k);
  // the point follows the slider
  const at = (v: number) => P.buildPlot(p, [v], r.box).objs.find((o: any) => o.kind === 'points').pos;
  near(at(0)[0], 1);
  near(at(Math.PI / 2)[1], 1);
  // the tangent plane of x^2 + y^2 at (1, 1) has slope 2 in x and y
  const tp = r.objs.filter((o: any) => o.kind === 'mesh' && o.color === p.items[6].color)[0];
  for (let i = 0; i < tp.pos.length; i += 3) near(tp.pos[i + 2], 2 + 2 * (tp.pos[i] - 1) + 2 * (tp.pos[i + 1] - 1), 1e-4);
});

test('a bad item is left out with a reason; the others still draw', () => {
  const p = P.parsePlot(JSON.stringify({ items: [
    { type: 'surface', z: 'x^2 + q' },
    { type: 'teapot' },
    { type: 'curve', r: ['t', 't'] },
    { type: 'surface', z: 'x y', color: 'chartreuse' },
  ] }));
  assert.ok(p);
  assert.strictEqual(p.items.length, 1);
  assert.match(p.errors[0], /item 1 \(surface\): z: unknown name "q"/);
  assert.match(p.errors[1], /item 2: unknown type "teapot"/);
  assert.match(p.errors[2], /item 3 \(curve\): t: missing/);
  assert.notStrictEqual(p.items[0].color, 'chartreuse'); // unknown color names fall back to the cycle
});

test('sliders: names that mean something already are refused; bad ranges too', () => {
  const p = P.parsePlot(JSON.stringify({ params: { x: [0, 1], sin: [0, 1], k: [2, 1], a: { min: 0, max: 2, value: 5 } }, items: [{ type: 'surface', z: 'a x' }] }));
  assert.deepStrictEqual(p.params.map((q: any) => q.name), ['a']);
  assert.strictEqual(p.params[0].value, 0); // a start outside the range starts at min
  assert.strictEqual(p.errors.length, 3);
});

test('a line through the box is cut at its walls', () => {
  const seg = P.plotClipLine([0, 0, 0], [1, 0, 0], { x: [-2, 3], y: [-1, 1], z: [-1, 1] });
  assert.deepStrictEqual(seg, [[-2, 0, 0], [3, 0, 0]]);
  assert.strictEqual(P.plotClipLine([0, 5, 0], [1, 0, 0], { x: [-2, 3], y: [-1, 1], z: [-1, 1] }), null);
});

test('ticks: about five, at 1, 2 or 5 times a power of ten', () => {
  assert.deepStrictEqual(P.plotTicks([-2, 2]), [-2, -1, 0, 1, 2]);
  assert.deepStrictEqual(P.plotTicks([0, 10]), [0, 2, 4, 6, 8, 10]);
  assert.deepStrictEqual(P.plotTicks([0, 0.5]), [0, 0.1, 0.2, 0.3, 0.4, 0.5]);
});

test('CLAUDE.md: the plot3d section is inside Drawing, and its good example is a plot with no mistakes', () => {
  const { CLAUDE_MD } = require('./claude-md');
  assert.match(CLAUDE_MD, /### 3D plots \(`plot3d`\)/);
  const ex = /```plot3d\n([\s\S]*?)\n```/.exec(CLAUDE_MD);
  assert.ok(ex);
  const p = P.parsePlot(ex![1]);
  assert.ok(p);
  assert.deepStrictEqual(p.errors, []);
  assert.deepStrictEqual(P.buildPlot(p, p.params.map((q: any) => q.value)).errors, []);
});

test('live preview: a plot block being written is a quiet box, not its JSON', () => {
  const D = require('./draw');
  const half = 'Here it is:\n\n{"title": "saddle",\n "items": [\n  {"type": "surface", "z": "x^2';
  const parts = D.drawPreviewParts(half);
  assert.deepStrictEqual(parts.map((x: any) => x.kind), ['text', 'draw']);
  assert.strictEqual(parts[1].done, false);
  const whole = 'Look:\n```plot3d\n{"items": [{"type": "surface", "z": "x y"}]}\n```\nAfter.';
  const w = D.drawPreviewParts(whole);
  assert.deepStrictEqual(w.map((x: any) => x.kind), ['text', 'draw', 'text']);
  assert.strictEqual(w[1].done, true);
  assert.strictEqual(w[2].text, 'After.');
  // other JSON stays text
  assert.deepStrictEqual(D.drawPreviewParts('{"name": "clade"}').map((x: any) => x.kind), ['text']);
});
