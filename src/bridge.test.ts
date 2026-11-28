// bridge.ts must offer exactly what preload.ts offers, each function on the same channel and of the
// same kind (message, call or listener), so the page works the same in both shells.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as path from 'path';

const src = (f: string) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');

function preloadApi(): Map<string, string> {
  const m = new Map<string, string>();
  // an entry may go on to the next line after its arrow
  for (const line of src('preload.ts').replace(/=>\n\s+/g, '=> ').split('\n')) {
    const name = /^\s+(\w+):/.exec(line)?.[1];
    if (!name) continue;
    const ch = /ipcRenderer\.(invoke|send|on)\('([\w-]+)'/.exec(line);
    m.set(name, ch ? `${ch[1] === 'invoke' ? 'call' : ch[1]} ${ch[2]}` : 'other');
  }
  return m;
}

function bridgeApi(): Map<string, string> {
  const m = new Map<string, string>();
  const body = src('bridge.ts').split('w.api = {')[1];
  for (const line of body.split('\n')) {
    const name = /^\s+(\w+):/.exec(line)?.[1];
    if (!name) continue;
    const ch = /^\s+\w+: (call|send|on)\('([\w-]+)'\)/.exec(line);
    m.set(name, ch ? `${ch[1]} ${ch[2]}` : 'other');
  }
  return m;
}

test('the bridge has every preload function, on the same channel and of the same kind', () => {
  const a = preloadApi();
  const b = bridgeApi();
  assert.ok(a.size >= 70, `preload.ts read: ${a.size} functions`);
  assert.deepStrictEqual([...b.keys()].sort(), [...a.keys()].sort());
  for (const [k, v] of a) assert.strictEqual(b.get(k), v, k);
});
