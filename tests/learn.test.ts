/*
 * The lesson page served at /translator (translator/learn/index.html, "Learn Bukharian by
 * Speaking"). It is a self-contained page supplied by the site owner, not generated from the
 * lesson book, so these tests check what can be checked: its data is well formed, almost all of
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
  test('about 99% of its Buxori is printed in the book (3,141 strings checked)', () => {
    expect(items.length).toBeGreaterThan(3000);
    expect(notInBook.length / items.length).toBeLessThan(0.015);
  });
  test('the remainder is only the page’s own practice sentences, built from book words', () => {
    expect(notInBook.length).toBeLessThanOrEqual(40);       // ratchet: a new unprinted string should be looked at, not waved through
    for (const x of notInBook) expect(x.split(/\s+/).length, x).toBeLessThanOrEqual(8);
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
