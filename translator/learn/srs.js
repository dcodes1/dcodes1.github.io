/*
 * Spaced repetition for saved words, modelled on Anki's SM-2 scheduler.
 * Runs entirely in this browser: no network, no server. The page stores the card states
 * in localStorage; this file only does the scheduling maths, so it can be tested on its own.
 *
 * Each saved word gives two cards: "recognise" (Buxori → English) and "produce"
 * (English → Buxori). A card is new, learning, review or relearning, as in Anki.
 *
 * Settings follow Anki's defaults:
 *   learning steps 1 min, 10 min · graduating interval 1 day · easy interval 4 days
 *   starting ease 250% · Again −20% ease, Hard −15%, Easy +15% · minimum ease 130%
 *   hard interval ×1.2 · easy bonus ×1.3 · relearning step 10 min · lapsed interval → 1 day
 *   new cards per day 20 · day rolls over at 4 am local time · maximum interval 100 years
 */
(function (root) {
  'use strict';
  const MIN = 60 * 1000, DAY = 24 * 60 * MIN;
  const CFG = {
    learnSteps: [1, 10],      // minutes
    relearnSteps: [10],       // minutes
    graduatingIvl: 1,         // days
    easyIvl: 4,               // days
    startEase: 2.5,
    minEase: 1.3,
    hardFactor: 1.2,
    easyBonus: 1.3,
    lapseIvl: 1,              // days, after a lapse is relearned
    newPerDay: 20,
    maxIvl: 36500,
    rolloverHour: 4,
    learnAheadMin: 20,        // a learning card due within 20 min counts as due (Anki's learn-ahead)
  };
  const AGAIN = 1, HARD = 2, GOOD = 3, EASY = 4;
  const DIRS = ['r', 'p'];    // r = recognise (Buxori → English), p = produce (English → Buxori)

  /** The start of the study day containing `now` (days begin at 4 am local time). */
  function dayStart(now) {
    const d = new Date(now);
    if (d.getHours() < CFG.rolloverHour) d.setDate(d.getDate() - 1);
    d.setHours(CFG.rolloverHour, 0, 0, 0);
    return d.getTime();
  }
  /** Study-day number, so "due in N days" is counted in days, not 24-hour blocks. */
  function dayNum(now) { return Math.round(dayStart(now) / DAY); }

  function newCard(id, word, dir, now) {
    return { id, word, dir, state: 'new', step: 0, due: now, ivl: 0, ease: CFG.startEase, reps: 0, lapses: 0, added: now, last: 0 };
  }

  /** Small random spread on review intervals (Anki's fuzz), so cards added together drift apart. */
  function fuzz(ivl, rand) {
    if (ivl < 2.5) return ivl;
    const spread = ivl < 7 ? 1 : ivl < 30 ? Math.max(2, Math.round(ivl * 0.15)) : Math.max(4, Math.round(ivl * 0.05));
    return ivl + Math.round((rand() * 2 - 1) * spread);
  }
  const clampIvl = (d) => Math.max(1, Math.min(CFG.maxIvl, Math.round(d)));

  /** Due time for a review interval of `ivl` days: the start of that study day. */
  function reviewDue(now, ivl) { return dayStart(now) + ivl * DAY; }

  /**
   * Answer a card. Returns a new card object (the input is not changed).
   * `rand` is injectable so tests are repeatable; leave it out to get Math.random.
   */
  function answer(card, rating, now, rand) {
    rand = rand || Math.random;
    const c = Object.assign({}, card, { reps: card.reps + 1, last: now });
    const steps = c.state === 'relearn' ? CFG.relearnSteps : CFG.learnSteps;

    if (c.state === 'new' || c.state === 'learn' || c.state === 'relearn') {
      const relearn = c.state === 'relearn';
      if (c.state === 'new') { c.state = 'learn'; c.step = 0; }
      if (rating === AGAIN) { c.step = 0; c.due = now + steps[0] * MIN; return c; }
      if (rating === HARD) {
        // Anki: on the first step Hard waits halfway between step 1 and step 2; afterwards it repeats the step.
        // With a single step, Hard waits 1.5× that step (at most a day longer).
        const wait = c.step === 0 ? (steps.length > 1 ? (steps[0] + steps[1]) / 2 : Math.min(steps[0] * 1.5, steps[0] + 1440)) : steps[c.step];
        c.due = now + wait * MIN; return c;
      }
      if (rating === GOOD && c.step + 1 < steps.length) { c.step += 1; c.due = now + steps[c.step] * MIN; return c; }
      // Graduates (Good on the last step, or Easy at any step).
      if (relearn) c.ivl = clampIvl(rating === EASY ? c.ivl + 1 : c.ivl);
      else c.ivl = rating === EASY ? CFG.easyIvl : CFG.graduatingIvl;
      c.state = 'review'; c.step = 0; c.due = reviewDue(now, c.ivl);
      return c;
    }

    // Review card.
    const late = Math.max(0, dayNum(now) - dayNum(c.due));   // days overdue
    if (rating === AGAIN) {
      c.lapses += 1;
      c.ease = Math.max(CFG.minEase, c.ease - 0.2);
      c.ivl = CFG.lapseIvl;
      c.state = 'relearn'; c.step = 0; c.due = now + CFG.relearnSteps[0] * MIN;
      return c;
    }
    let ivl;
    if (rating === HARD) {
      c.ease = Math.max(CFG.minEase, c.ease - 0.15);
      ivl = Math.max(c.ivl + 1, c.ivl * CFG.hardFactor);
    } else if (rating === GOOD) {
      ivl = Math.max(c.ivl + 1, (c.ivl + late / 2) * c.ease);
    } else {
      c.ease = c.ease + 0.15;
      ivl = Math.max(c.ivl + 1, (c.ivl + late) * card.ease * CFG.easyBonus);
    }
    c.ivl = clampIvl(fuzz(ivl, rand));
    c.due = reviewDue(now, c.ivl);
    return c;
  }

  /** Preview of what each button would do, for the labels under the buttons ("10m", "3d"). */
  function preview(card, now) {
    const out = {};
    for (const r of [AGAIN, HARD, GOOD, EASY]) out[r] = fmtDue(answer(card, r, now, () => 0.5).due, now);
    return out;
  }
  /** "10m" for a wait within today; "1d", "3d", "2.5mo" for a later study day (reviews are due by day). */
  function fmtDue(due, now) {
    if (due < dayStart(now) + DAY) return fmtWait(due - now);
    return fmtDays(dayNum(due) - dayNum(now));
  }
  function fmtWait(ms) {
    if (ms < 60 * MIN) return Math.max(1, Math.round(ms / MIN)) + 'm';
    if (ms < DAY) return Math.round(ms / (60 * MIN)) + 'h';
    return fmtDays(Math.round(ms / DAY));
  }
  function fmtDays(d) {
    if (d < 31) return d + 'd';
    if (d < 365) return (Math.round(d / 30 * 10) / 10) + 'mo';
    return (Math.round(d / 365 * 10) / 10) + 'y';
  }

  /**
   * Bring the card store in line with the saved words: add two cards for each new word,
   * drop cards whose word was removed. Returns the same store, changed in place.
   */
  function sync(store, wordKeys, now) {
    store.cards = store.cards || {};
    store.day = store.day || { n: dayNum(now), newDone: 0 };
    const keep = new Set();
    let i = 0;
    for (const w of wordKeys) for (const dir of DIRS) {
      const id = w + '|' + dir; keep.add(id);
      // Stagger "added" by a millisecond so new cards keep a stable order (recognise before produce).
      if (!store.cards[id]) store.cards[id] = newCard(id, w, dir, now + (i++));
    }
    for (const id of Object.keys(store.cards)) if (!keep.has(id)) delete store.cards[id];
    return store;
  }

  /** Counts for the header: new cards still allowed today, learning due, reviews due. */
  function counts(store, now) {
    const q = queue(store, now);
    return { new: q.filter((c) => c.state === 'new').length, learn: q.filter((c) => c.state === 'learn' || c.state === 'relearn').length, review: q.filter((c) => c.state === 'review').length };
  }

  /**
   * Cards to study now, in Anki's order: learning cards that are due, then reviews due today,
   * then new cards up to today's limit. A new card's sibling (the other direction of the same
   * word) waits until a later day if the first one was introduced today, as Anki buries siblings.
   */
  function queue(store, now) {
    const today = dayNum(now), endOfDay = dayStart(now) + DAY;
    if (!store.day || store.day.n !== today) store.day = { n: today, newDone: 0 };
    const all = Object.values(store.cards || {});
    const introducedToday = new Set(all.filter((c) => c.first !== undefined && dayNum(c.first) === today).map((c) => c.word));
    const learn = all.filter((c) => (c.state === 'learn' || c.state === 'relearn') && c.due <= now + CFG.learnAheadMin * MIN).sort((a, b) => a.due - b.due);
    const review = all.filter((c) => c.state === 'review' && c.due < endOfDay).sort((a, b) => a.due - b.due || a.id.localeCompare(b.id));
    const left = Math.max(0, CFG.newPerDay - store.day.newDone);
    const fresh = all.filter((c) => c.state === 'new' && !introducedToday.has(c.word)).sort((a, b) => a.added - b.added);
    const newPick = [], words = new Set();
    for (const c of fresh) { if (newPick.length >= left) break; if (words.has(c.word)) continue; words.add(c.word); newPick.push(c); }
    return learn.concat(review, newPick);
  }

  /** Record an answer in the store (card state, today's new-card count). Returns the updated card. */
  function grade(store, id, rating, now, rand) {
    const before = store.cards[id];
    const after = answer(before, rating, now, rand);
    if (before.state === 'new') { after.first = now; store.day.newDone = (store.day.newDone || 0) + 1; }
    store.cards[id] = after;
    return after;
  }

  /** When the next card becomes due (for "next review in …"), or null if there are none. */
  function nextDue(store, now) {
    let best = null;
    for (const c of Object.values(store.cards || {})) if (c.state !== 'new' && c.due > now && (best === null || c.due < best)) best = c.due;
    return best;
  }

  const SRS = { CFG, AGAIN, HARD, GOOD, EASY, DIRS, MIN, DAY, dayStart, dayNum, newCard, answer, preview, fmtDue, fmtWait, sync, counts, queue, grade, nextDue };
  root.SRS = SRS;
})(globalThis);
