// Prints the gate's numbers side by side (median over runs): node scripts/gate/summary.mjs
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.scratch', 'gate');
const load = (f) => (fs.existsSync(path.join(dir, f)) ? JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).runs : []);
const med = (a) => {
  const s = a.filter((x) => typeof x === 'number').sort((x, y) => x - y);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};
const get = (runs, step, key) => runs.map((r) => {
  const o = r.reports.find((x) => x.step === step);
  return o ? key.split('.').reduce((v, k) => v?.[k], o) : undefined;
});
const rows = [
  ['launch: usable window, ms', 'launch', 'launch', 'usableMs'],
  ['launch: claude answered, ms', 'launch', 'launch', 'claudeMs'],
  ['video: page fps', 'full', 'video', 'page.fps'],
  ['video: page frame p95, ms', 'full', 'video', 'page.p95'],
  ['video: frames shown/s', 'full', 'video', 'presentedFps'],
  ['video: dropped frames', 'full', 'video', 'dropped'],
  ['dive: fps', 'full', 'dive', 'fps'],
  ['dive: frame p95, ms', 'full', 'dive', 'p95'],
  ['dive: worst frame, ms', 'full', 'dive', 'max'],
  ['dive: frames over 25 ms', 'full', 'dive', 'over25ms'],
  ['memory, 3 chats: footprint MB', 'full', 'mem', 'memory.footprintMB'],
  ['memory, 3 chats: rss MB', 'full', 'mem', 'memory.rssMB'],
  ['memory, video playing: footprint MB', 'full', 'mem-video', 'memory.footprintMB'],
  ['memory: processes', 'full', 'mem', 'memory.count'],
  ['memory: page content processes', 'full', 'mem', 'memory.webContent'],
  ['preview, front: lag median ms', 'full', 'preview-front', 'previewLagMedianMs'],
  ['preview, front: lag max ms', 'full', 'preview-front', 'previewLagMaxMs'],
  ['preview, front: reply after last byte ms', 'full', 'preview-front', 'replyAfterLastByteMs'],
  ['preview, hidden: lag median ms', 'full', 'preview-back', 'previewLagMedianMs'],
  ['preview, hidden: lag max ms', 'full', 'preview-back', 'previewLagMaxMs'],
  ['preview, hidden: updates', 'full', 'preview-back', 'previewUpdates'],
  ['preview, hidden: reply after last byte ms', 'full', 'preview-back', 'replyAfterLastByteMs'],
  ['mode: to Plan ms', 'full', 'mode', 'to.ms'],
  ['mode: back ms', 'full', 'mode', 'back.ms'],
  ['retry: click to working ms', 'full', 'retry', 'toWorkingMs'],
  ['retry: click to reply done ms', 'full', 'retry', 'totalMs'],
  ['stop: click to idle ms', 'full', 'stop', 'stopToIdleMs'],
];
const data = { electron: { launch: load('electron-launch.json'), full: load('electron-full.json') }, clade: { launch: load('clade-launch.json'), full: load('clade-full.json') } };
console.log(`${'measure'.padEnd(44)} ${'today'.padStart(9)} ${'new'.padStart(9)}   runs`);
for (const [label, plan, step, key] of rows) {
  // launch numbers: from the launch runs and the full runs together
  const pick = (s) => data[s][plan];
  const a = get(pick('electron'), step, key);
  const b = get(pick('clade'), step, key);
  console.log(`${label.padEnd(44)} ${String(med(a)).padStart(9)} ${String(med(b)).padStart(9)}   ${a.length}/${b.length}`);
}
for (const s of ['electron', 'clade']) {
  const br = data[s].full.map((r) => JSON.stringify(r.reports.find((x) => x.step === 'branches')?.countPromptInSession));
  const st = data[s].full.map((r) => r.reports.find((x) => x.step === 'stop')).map((x) => x && `${x.maxPreviewChars}->${x.lastReplyChars}`);
  const errs = data[s].full.flatMap((r) => r.reports.find((x) => x.step === 'done')?.errs ?? []);
  console.log(`${s}: retry branch message count ${br.join(' ')}; stop preview->reply chars ${st.join(' ')}; page errors ${errs.length}`);
}
