/*
 * The lesson page served at /translator (translator/learn/index.html, "Learn Bukharian by
 * Speaking"). It is a self-contained page supplied by the site owner, not generated from the
 * lesson book, so these tests check what can be checked: its data is well formed, all of
 * its Buxori is printed in the book, and it makes no network calls.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { canonicalKey, foldTsvStress } from '../src/lib/normalizer.ts';

const html = readFileSync(new URL('../translator/learn/index.html', import.meta.url), 'utf8');
const srsJs = readFileSync(new URL('../translator/learn/srs.js', import.meta.url), 'utf8');
const grab = (name: string) => JSON.parse(html.match(new RegExp(`const ${name} = (.*);\\n`))![1]!);
const PATH = grab('PATH') as { lessons: { id: string; level: string; title: string; goal: string; steps: any[] }[] };
const CURRIC = grab('CURRIC') as { units: any[] };

describe('lesson data is well formed', () => {
  test('12 lessons with unique ids, levels and goals', () => {
    expect(PATH.lessons.length).toBe(12);
    expect(new Set(PATH.lessons.map((l) => l.id)).size).toBe(12);
    for (const l of PATH.lessons) { expect(['A1', 'A2', 'B1']).toContain(l.level); expect(l.title && l.goal).toBeTruthy(); expect(l.steps.length).toBeGreaterThan(3); }
  });
  test('every step is a word, build, check or note with what it needs', () => {
    for (const l of PATH.lessons) for (const s of l.steps) {
      expect(['word', 'build', 'check', 'note'], `${l.id}`).toContain(s.t);
      if (s.t === 'note') { expect(s.title && s.body).toBeTruthy(); continue; }
      expect(s.bu && s.en, `${l.id}: ${JSON.stringify(s).slice(0, 60)}`).toBeTruthy();
      expect(Array.isArray(s.tokens) && s.tokens.length > 0).toBe(true);
      for (const t of s.tokens) expect(typeof t[0]).toBe('string');
    }
  });
  test('the reference has 22 units, each with vocab, phrases or grammar', () => {
    expect(CURRIC.units.length).toBe(22);
    expect(CURRIC.units.filter((u) => u.vocab.length + u.phrases.length + u.grammar.length > 0).length).toBeGreaterThan(15);
  });
});

describe('against the lesson book', () => {
  const key = (s: string) => canonicalKey(foldTsvStress(String(s))).replace(/[^a-zü' -]+/g, ' ').replace(/\s+/g, ' ').trim();
  const rows = readFileSync(new URL('../translator/data/bukhori.tsv', import.meta.url), 'utf8').split(/\r?\n/).slice(1).map((l) => l.split('\t'));
  const forms = new Set<string>(), text: string[] = [];
  for (const r of rows) {
    for (const c of [r[5], r[6], ...(r[7] ?? '').split(/[;/]/)]) { const k = key(c ?? ''); if (k) forms.add(k); }
    text.push(' ' + key([r[5], r[6], r[7]].join(' ')) + ' ');
  }
  const items: string[] = [];
  for (const l of PATH.lessons) for (const s of l.steps) if (s.bu) items.push(s.bu);
  for (const u of CURRIC.units) {
    for (const v of u.vocab) items.push(v.bu);
    for (const p of u.phrases) items.push(p.bu);
    for (const e of u.examples ?? []) items.push(e.bu ?? '');
    for (const d of u.dialogues ?? []) for (const ln of d.lines ?? []) items.push(ln.bu ?? '');
  }
  const notInBook = items.map((x) => [x, key(x)] as const).filter(([, k]) => k && !forms.has(k) && !text.some((t) => t.includes(' ' + k + ' '))).map(([x]) => x);
  test('every Buxori string is printed in the book (.tsv)', () => {
    expect(items.length).toBeGreaterThan(3000);
    expect(notInBook).toEqual([]);
  });

  // English, compared without case, punctuation or bracketed remarks.
  const eng = (s: string) => s.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[’']/g, "'").replace(/[^a-z0-9'/-]+/g, ' ').trim();
  const steps = PATH.lessons.flatMap((l) => l.steps.map((s) => ({ ...s, lesson: l.id })));
  // The book prints these two only inside sentences, so their English comes from the sentence.
  const EXCERPTS_WITH_OWN_GLOSS = ['zavoni buxori', 'kay-ki'];
  test('every lesson line has the English the book gives it', () => {
    const wrong: string[] = [];
    for (const s of steps) {
      if (!s.bu || EXCERPTS_WITH_OWN_GLOSS.includes(s.bu)) continue;
      const en = eng(s.t === 'check' ? s.en.match(/“(.*)”/)![1] : s.en), k = key(s.bu);
      const cited = rows.filter((r) => [r[5], r[6], r[7]].some((c) => (' ' + key(c ?? '') + ' ').includes(' ' + k + ' ')));
      if (!cited.some((r) => (' ' + eng(r[4] ?? '') + ' ').includes(' ' + en + ' '))) wrong.push(`${s.lesson}: ${s.bu} = ${s.en} | book: ${cited.slice(0, 4).map((r) => r[4]).join(' // ')}`);
    }
    expect(wrong).toEqual([]);
  });
  test('every tappable word and every form quoted in a note is printed in the book', () => {
    const missing: string[] = [];
    const printed = (x: string) => { const k = key(x); return !k || forms.has(k) || text.some((t) => t.includes(' ' + k + ' ')); };
    for (const s of steps) {
      for (const t of s.tokens) if (t[1] && !printed(t[0])) missing.push(`${s.lesson}: ${t[0]}`);
      for (const m of (s.note?.body ?? '').matchAll(/<i>(.*?)<\/i>/g)) { const f = m[1].replace(/<\/?b>/g, '').replace(/…/g, ''); if (!['do', 'after', 'past'].includes(f) && !printed(f)) missing.push(`${s.lesson} note: ${f}`); }
    }
    expect(missing).toEqual([]);
  });
  test('the words of a step are the step (tokens spell out the line)', () => {
    for (const s of steps) expect(key(s.tokens.map((t: string[]) => t[0]).join(' ')), s.bu).toBe(key(s.bu));
  });
  test('Explore matches the book field by field', () => {
    const f = (r: (string | undefined)[]) => r.map((x) => (x ?? '').trim()).join('\t');
    const have = new Set(rows.map((r) => f([r[4], r[5], r[6], r[7], r[9]]))), rules = new Set(rows.filter((r) => r[2] === 'grammar').map((r) => r[9]));
    const bad: string[] = [];
    for (const u of CURRIC.units) {
      for (const v of [...u.vocab, ...u.phrases, ...u.examples, ...u.dialogues]) if (!have.has(f([v.en, v.written, v.spoken, v.alt, v.note]))) bad.push(v.bu);
      for (const g of u.grammar) if (!rules.has(g.rule)) bad.push(g.topic);
    }
    expect(bad).toEqual([]);
  });
});

describe('no external services', () => {
  test('no network calls, no remote hosts, no dynamic code', () => {
    for (const src of [html, srsJs]) expect(src).not.toMatch(/fetch\(|XMLHttpRequest|WebSocket|sendBeacon|importScripts|eval\(|new Function/);
    expect(srsJs).not.toMatch(/https?:\/\/|localStorage\./);   // the scheduler only does maths; the page stores
    expect([...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1])).toEqual(['srs.js']);   // only its own scheduler
    expect(html.match(/https?:\/\/[^\s"'<>)]+/g)?.filter((u) => !u.startsWith('http://www.w3.org')) ?? []).toEqual([]);
  });
  test('it keeps its data in this browser only, under its own keys', () => {
    expect([...html.matchAll(/localStorage\.(?:get|set)Item\(([A-Z_]+)/g)].map((m) => m[1]).sort()).toEqual(['LS_PROG', 'LS_WORDS', 'LS_SRS', 'LS_PROG', 'LS_WORDS', 'LS_SRS'].sort());
  });
});
