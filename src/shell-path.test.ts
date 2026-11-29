import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { findOnPath, loginShellPath, mergePaths, parsePathOutput } from './shell-path';

test('the PATH is read between the marks, other start-up output is ignored', () => {
  assert.strictEqual(parsePathOutput('Welcome!\n__CLADE_PATH__/a/bin:/usr/bin__CLADE_PATH__\nbye'), '/a/bin:/usr/bin');
  assert.strictEqual(parsePathOutput('no marks here'), null);
  assert.strictEqual(parsePathOutput('__CLADE_PATH____CLADE_PATH__'), null);
});

test('login entries come first, each entry once, empty ones dropped', () => {
  assert.strictEqual(mergePaths('/home/u/.local/bin:/usr/bin', '/usr/bin:/bin::'), '/home/u/.local/bin:/usr/bin:/bin');
  assert.strictEqual(mergePaths(null, '/usr/bin:/bin'), '/usr/bin:/bin');
  assert.strictEqual(mergePaths(null, undefined), '');
});

test('a shell that does not exist gives null', () => {
  assert.strictEqual(loginShellPath('/no/such/shell'), null);
});

test('a real shell gives a PATH', () => {
  const p = loginShellPath('/bin/sh');
  assert.ok(p && p.includes('/'));
});

test('findOnPath: the first executable file with that name, or null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clade-path-'));
  const a = path.join(dir, 'a');
  const b = path.join(dir, 'b');
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  fs.writeFileSync(path.join(a, 'claude'), 'not executable', { mode: 0o644 });
  fs.mkdirSync(path.join(a, 'tool')); // a folder is not a program
  fs.writeFileSync(path.join(b, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
  try {
    assert.strictEqual(findOnPath('claude', `${a}:${b}`), path.join(b, 'claude'));
    assert.strictEqual(findOnPath('claude', `${a}:`), null);
    assert.strictEqual(findOnPath('tool', a), null);
    assert.strictEqual(findOnPath('claude', undefined), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
