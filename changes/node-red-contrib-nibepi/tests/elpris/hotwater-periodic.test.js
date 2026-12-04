const test = require('node:test');
const assert = require('node:assert/strict');
const { DAY_MS, periodicDecision, periodicStopReached } = require('../../hotwater_periodic.js');

const base = { lastRun: 0, intervalDays: 14, maxPostponeDays: 3, luxuryRunning: false };

test('waits until the interval has passed', () => {
    const r = periodicDecision({ ...base, now: 13 * DAY_MS, priceLevel: 'CHEAP' });
    assert.equal(r.action, 'wait');
});

test('starts when due and price is not expensive', () => {
    const r = periodicDecision({ ...base, now: 14 * DAY_MS, priceLevel: 'NORMAL' });
    assert.equal(r.action, 'start');
});

test('postpones when due during expensive prices within the max postponement', () => {
    const r = periodicDecision({ ...base, now: 15 * DAY_MS, priceLevel: 'VERY_EXPENSIVE' });
    assert.equal(r.action, 'postpone');
});

test('starts anyway once the max postponement is exceeded', () => {
    const r = periodicDecision({ ...base, now: 17 * DAY_MS, priceLevel: 'EXPENSIVE' });
    assert.equal(r.action, 'start');
});

test('waits while luxury hot water is already running', () => {
    const r = periodicDecision({ ...base, now: 14 * DAY_MS, priceLevel: 'CHEAP', luxuryRunning: true });
    assert.equal(r.action, 'wait');
});

test('stops when bt6 reaches the stop temperature or the max run time is exceeded', () => {
    const maxRunMs = 6 * 60 * 60 * 1000;
    assert.equal(periodicStopReached({ now: 1000, startedAt: 0, bt6: 55, stopTemp: 55, maxRunMs }), true);
    assert.equal(periodicStopReached({ now: maxRunMs, startedAt: 0, bt6: 40, stopTemp: 55, maxRunMs }), true);
    assert.equal(periodicStopReached({ now: 1000, startedAt: 0, bt6: 40, stopTemp: 55, maxRunMs }), false);
});
