// highlights.json: text the user highlighted, by the chat's root session id, so every branch of a chat
// shares one list. A highlight points at one message (its session-line uuid, which a branch keeps when
// it is cut from its parent) and at the text inside it. Data only. Pure functions.
import { UUID } from './branches';

export interface Highlight {
  id: string; // the highlight's own id (UUID)
  msg: string; // uuid of the message it is in
  start: number; // where the text starts in the message's drawn text
  text: string; // the text as drawn (what is painted)
  quote: string; // the text as it is sent (formulas as TeX)
  created: string; // ISO time
}

export const TEXT_MAX = 4000;
export const HL_QUOTE_MAX = 8000;
export const PER_CHAT_MAX = 500;

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() && v.length <= max ? v : '');

/** One highlight as it is stored, or null if anything in it is wrong. */
export function cleanHighlight(h: unknown): Highlight | null {
  if (!h || typeof h !== 'object' || Array.isArray(h)) return null;
  const o = h as Record<string, unknown>;
  const text = str(o.text, TEXT_MAX);
  const quote = str(o.quote, HL_QUOTE_MAX);
  const start = o.start;
  if (typeof o.id !== 'string' || !UUID.test(o.id) || typeof o.msg !== 'string' || !UUID.test(o.msg)) return null;
  if (typeof start !== 'number' || !Number.isInteger(start) || start < 0 || start > 10_000_000) return null;
  if (!text || !quote || typeof o.created !== 'string' || o.created.length > 40) return null;
  return { id: o.id, msg: o.msg, start, text, quote, created: o.created };
}

/** Read the file. Anything broken or unknown is left out; never throws. */
export function parseHighlights(text: string | null): Record<string, Highlight[]> {
  let raw: any;
  try {
    raw = text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
  const out: Record<string, Highlight[]> = {};
  const chats = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.chats : null;
  if (!chats || typeof chats !== 'object' || Array.isArray(chats)) return out;
  for (const [root, list] of Object.entries(chats)) {
    if (!UUID.test(root) || !Array.isArray(list)) continue;
    const seen = new Set<string>();
    const ok = list.map(cleanHighlight).filter((h): h is Highlight => !!h && !seen.has(h.id) && !!seen.add(h.id)).slice(0, PER_CHAT_MAX);
    if (ok.length) out[root] = ok;
  }
  return out;
}

const write = (chats: Record<string, Highlight[]>) => JSON.stringify({ chats }, null, 2) + '\n';

/** The file with one highlight added to a chat. Throws if the highlight or the chat id is not valid. */
export function addHighlight(text: string | null, root: string, h: unknown): string {
  if (!UUID.test(root)) throw new Error('not a session id');
  const clean = cleanHighlight(h);
  if (!clean) throw new Error('not a valid highlight');
  const chats = parseHighlights(text);
  const list = (chats[root] ?? []).filter((k) => k.id !== clean.id);
  if (list.length >= PER_CHAT_MAX) throw new Error(`a chat keeps at most ${PER_CHAT_MAX} highlights`);
  chats[root] = [...list, clean];
  return write(chats);
}

/** The file without the given highlights of a chat (all of them when `ids` is omitted). */
export function removeHighlights(text: string | null, root: string, ids?: string[]): string {
  const chats = parseHighlights(text);
  const left = ids ? (chats[root] ?? []).filter((k) => !ids.includes(k.id)) : [];
  if (left.length) chats[root] = left;
  else delete chats[root];
  return write(chats);
}
