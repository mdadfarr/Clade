import { test } from 'node:test';
import * as assert from 'node:assert';
import { addHighlight, cleanHighlight, parseHighlights, PER_CHAT_MAX, removeHighlights } from './highlights';
import { rootOf } from './chats';
const M = require('./markup');

const ROOT = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const MSG = '33333333-3333-4333-8333-333333333333';
const id = (n: number) => `44444444-4444-4444-8444-${String(n).padStart(12, '0')}`;
const mark = (n: number, extra: object = {}) => ({ id: id(n), msg: MSG, start: 5, text: 'chain rule', quote: 'chain rule', created: `2026-12-09T10:00:${String(n % 60).padStart(2, '0')}Z`, ...extra });

test('highlights: add, read back, remove one, remove all', () => {
  let f = addHighlight(null, ROOT, mark(1));
  f = addHighlight(f, ROOT, mark(2, { text: 'u-sub', quote: '$u$-sub' }));
  assert.deepStrictEqual(parseHighlights(f)[ROOT].map((h) => h.text), ['chain rule', 'u-sub']);
  f = removeHighlights(f, ROOT, [id(1)]);
  assert.deepStrictEqual(parseHighlights(f)[ROOT].map((h) => h.id), [id(2)]);
  f = removeHighlights(f, ROOT);
  assert.deepStrictEqual(parseHighlights(f), {});
});

test('highlights: a branch shares the list of its chat (stored under the root)', () => {
  const branches = [{ id: BRANCH, parent: ROOT, forkUuid: MSG, forkWords: 'w', created: '' }];
  const f = addHighlight(null, rootOf(BRANCH, branches), mark(1));
  assert.strictEqual(parseHighlights(f)[rootOf(ROOT, branches)].length, 1);
});

test('highlights: anything broken is dropped, never thrown on read', () => {
  assert.deepStrictEqual(parseHighlights('not json'), {});
  assert.deepStrictEqual(parseHighlights(JSON.stringify({ chats: [] })), {});
  const f = JSON.stringify({ chats: { [ROOT]: [mark(1), mark(1), { ...mark(2), msg: '--flag' }, { ...mark(3), start: -1 }, { ...mark(4), text: '  ' }, 'x'], 'not-a-uuid': [mark(5)] } });
  assert.deepStrictEqual(parseHighlights(f), { [ROOT]: [mark(1)] });
  assert.strictEqual(cleanHighlight({ ...mark(1), extra: 'kept out' })?.hasOwnProperty('extra'), false);
});

test('highlights: adding checks the chat id, the highlight and the limit', () => {
  assert.throws(() => addHighlight(null, 'nope', mark(1)), /session id/);
  assert.throws(() => addHighlight(null, ROOT, { ...mark(1), text: '' }), /valid/);
  let f: string | null = null;
  const many = { chats: { [ROOT]: Array.from({ length: PER_CHAT_MAX }, (_, i) => mark(i)) } };
  f = JSON.stringify(many);
  assert.throws(() => addHighlight(f, ROOT, mark(PER_CHAT_MAX + 1)), /at most/);
});

test('findHighlight: at its own place, else the nearest copy, else gone', () => {
  const drawn = 'the chain rule, and again the chain rule';
  assert.deepStrictEqual(M.findHighlight(drawn, { start: 4, text: 'chain rule' }), { start: 4, end: 14 });
  assert.deepStrictEqual(M.findHighlight(drawn, { start: 25, text: 'chain rule' }), { start: 30, end: 40 });
  assert.deepStrictEqual(M.findHighlight(drawn, { start: 0, text: 'product rule' }), null);
});

test('highlightsQuote: oldest first, a rule between them; sent whole, not cut at the Reply limit', () => {
  const q = M.highlightsQuote([mark(2, { quote: 'second' }), mark(1, { quote: '$\\frac{d}{dx}$ first' })]);
  assert.strictEqual(q, '$\\frac{d}{dx}$ first\n\n---\n\nsecond');
  const long = 'x'.repeat(5000);
  assert.ok(M.quoteText(long, M.HIGHLIGHTS_QUOTE_MAX).length > 5000);
  assert.ok(M.quoteText(long).length < 2100);
});
