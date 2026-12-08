/*
 * The spaced-repetition scheduler behind My Words (translator/learn/srs.js), checked against
 * Anki's default SM-2 behaviour.
 */
import { describe, expect, test } from 'vitest';
// @ts-expect-error: a plain browser script with no type declarations
await import('../translator/learn/srs.js');           // a plain browser script: it sets globalThis.SRS
const SRS = (globalThis as any).SRS;
const { AGAIN, HARD, GOOD, EASY, MIN, DAY } = SRS;
const T0 = new Date(2026, 0, 5, 12, 0, 0).getTime();     // noon, local time
const mid = () => 0.5;                                     // no fuzz
const card = () => SRS.newCard('x|r', 'x', 'r', T0);
const days = (due: number, from: number) => Math.round((SRS.dayStart(due) - SRS.dayStart(from)) / DAY);

describe('learning steps (1 min, 10 min)', () => {
  test('a new card: Again 1m, Hard 6m, Good 10m, Easy 4 days', () => {
    expect(SRS.preview(card(), T0)).toEqual({ 1: '1m', 2: '6m', 3: '10m', 4: '4d' });
  });
  test('on the last step, Good says 1d even late at night (reviews are due by study day)', () => {
    const late = new Date(2026, 0, 5, 23, 30).getTime();
    const c = SRS.answer(card(), GOOD, late, mid);
    expect(SRS.preview(c, late)[3]).toBe('1d');
    expect(SRS.preview(c, late)[1]).toBe('1m');
  });
  test('Good, Good graduates to a 1-day review', () => {
    let c = SRS.answer(card(), GOOD, T0, mid);
    expect(c.state).toBe('learn'); expect(c.due - T0).toBe(10 * MIN);
    c = SRS.answer(c, GOOD, T0 + 10 * MIN, mid);
    expect(c.state).toBe('review'); expect(c.ivl).toBe(1); expect(days(c.due, T0)).toBe(1);
  });
  test('Again goes back to the first step', () => {
    let c = SRS.answer(card(), GOOD, T0, mid);
    c = SRS.answer(c, AGAIN, T0 + 10 * MIN, mid);
    expect(c.step).toBe(0); expect(c.due - (T0 + 10 * MIN)).toBe(MIN); expect(c.state).toBe('learn');
  });
});

describe('reviews', () => {
  const graduated = () => SRS.answer(SRS.answer(card(), GOOD, T0, mid), GOOD, T0, mid);
  test('Good multiplies the interval by the ease (2.5)', () => {
    let c = graduated(), t = c.due;
    c = SRS.answer(c, GOOD, t, mid);            // 1 → 3 (max(ivl+1, 1*2.5)=2.5 → 3)
    expect(c.ivl).toBe(3);
    t = c.due; c = SRS.answer(c, GOOD, t, mid); // 3 → 7.5 → 8
    expect(c.ivl).toBe(8); expect(c.ease).toBe(2.5);
  });
  test('Hard ×1.2 and −15% ease; Easy ×ease×1.3 and +15% ease', () => {
    const base = { ...graduated(), ivl: 10 };
    const h = SRS.answer(base, HARD, base.due, mid);
    expect(h.ivl).toBe(12); expect(h.ease).toBeCloseTo(2.35);
    const e = SRS.answer(base, EASY, base.due, mid);
    expect(e.ivl).toBe(33); expect(e.ease).toBeCloseTo(2.65);
  });
  test('Again is a lapse: −20% ease, a 10-minute relearning step, then back at 1 day', () => {
    const base = { ...graduated(), ivl: 20 };
    let c = SRS.answer(base, AGAIN, base.due, mid);
    expect(c.state).toBe('relearn'); expect(c.lapses).toBe(1); expect(c.ease).toBeCloseTo(2.3); expect(c.due - base.due).toBe(10 * MIN);
    c = SRS.answer(c, GOOD, c.due, mid);
    expect(c.state).toBe('review'); expect(c.ivl).toBe(1);
  });
  test('ease never drops below 130%', () => {
    let c: any = { ...graduated(), ivl: 5 };
    for (let i = 0; i < 20; i++) { c = SRS.answer(c, AGAIN, c.due, mid); c = SRS.answer(c, GOOD, c.due, mid); }
    expect(c.ease).toBe(1.3);
  });
  test('an overdue card answered Good gets credit for half the extra days', () => {
    const base = { ...graduated(), ivl: 10 };
    const late = SRS.answer(base, GOOD, base.due + 4 * DAY, mid);
    expect(late.ivl).toBe(Math.round((10 + 2) * 2.5));
  });
  test('fuzz spreads long intervals a little, never below the unfuzzed ivl+1 floor by much', () => {
    const base = { ...graduated(), ivl: 40 };
    const ivls = new Set([0, 0.25, 0.75, 0.999].map((r) => SRS.answer(base, GOOD, base.due, () => r).ivl));
    expect(ivls.size).toBeGreaterThan(1);
    for (const i of ivls) expect(Math.abs(i - 100)).toBeLessThanOrEqual(5);
  });
  test('intervals are capped at 100 years', () => {
    const base = { ...graduated(), ivl: 30000 };
    expect(SRS.answer(base, EASY, base.due, mid).ivl).toBe(36500);
  });
});

describe('the study queue', () => {
  const store = (words: string[]) => SRS.sync({}, words, T0);
  test('each saved word gives a recognise and a produce card; removed words drop theirs', () => {
    const s = store(['a', 'b']);
    expect(Object.keys(s.cards).sort()).toEqual(['a|p', 'a|r', 'b|p', 'b|r']);
    SRS.sync(s, ['b'], T0);
    expect(Object.keys(s.cards).sort()).toEqual(['b|p', 'b|r']);
  });
  test('new cards come recognise-first, one per word; the sibling waits for another day', () => {
    const s = store(['a', 'b']);
    expect(SRS.queue(s, T0).map((c: any) => c.id)).toEqual(['a|r', 'b|r']);
    SRS.grade(s, 'a|r', GOOD, T0, mid);
    const q = SRS.queue(s, T0 + MIN).map((c: any) => c.id);
    expect(q).not.toContain('a|p');
    expect(q).toContain('b|r');
    const tomorrow = T0 + DAY;
    expect(SRS.queue(s, tomorrow).map((c: any) => c.id)).toContain('a|p');
  });
  test('learning cards due now come first, then reviews, then new', () => {
    const s = store(['a', 'b', 'c']);
    s.cards['b|r'] = { ...s.cards['b|r'], state: 'review', ivl: 3, due: T0 - DAY };
    SRS.grade(s, 'a|r', AGAIN, T0, mid);
    const q = SRS.queue(s, T0 + 2 * MIN);
    expect(q[0].id).toBe('a|r'); expect(q[1].id).toBe('b|r'); expect(q.slice(2).every((c: any) => c.state === 'new')).toBe(true);
  });
  test('no more than 20 new cards a day; the count resets the next day', () => {
    const words = Array.from({ length: 30 }, (_, i) => 'w' + i);
    const s = store(words);
    for (let i = 0; i < 20; i++) SRS.grade(s, SRS.queue(s, T0).find((c: any) => c.state === 'new').id, EASY, T0, mid);
    expect(SRS.counts(s, T0).new).toBe(0);
    expect(SRS.counts(s, T0 + DAY).new).toBe(20);
  });
  test('a review due later today is due now; one due tomorrow is not', () => {
    const s = store(['a']);
    s.cards['a|r'] = { ...s.cards['a|r'], state: 'review', ivl: 2, due: SRS.dayStart(T0) };
    s.cards['a|p'] = { ...s.cards['a|p'], state: 'review', ivl: 2, due: SRS.dayStart(T0) + DAY };
    expect(SRS.queue(s, T0).map((c: any) => c.id)).toEqual(['a|r']);
  });
  test('the day starts at 4 am, as in Anki', () => {
    const at3 = new Date(2026, 0, 6, 3, 0).getTime(), at5 = new Date(2026, 0, 6, 5, 0).getTime();
    expect(SRS.dayNum(at3)).toBe(SRS.dayNum(T0));
    expect(SRS.dayNum(at5)).toBe(SRS.dayNum(T0) + 1);
  });
  test('a month of daily Good answers spaces a card out (1, 3, 8, 20 … days)', () => {
    let c = SRS.answer(SRS.answer(card(), GOOD, T0, mid), GOOD, T0, mid);
    const seen = [c.ivl];
    for (let i = 0; i < 4; i++) { c = SRS.answer(c, GOOD, c.due, mid); seen.push(c.ivl); }
    expect(seen).toEqual([1, 3, 8, 20, 50]);
  });
});
