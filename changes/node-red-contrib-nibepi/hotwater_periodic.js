const DAY_MS = 24 * 60 * 60 * 1000;
const EXPENSIVE_LEVELS = ['EXPENSIVE', 'VERY_EXPENSIVE'];

function periodicDecision({ now, lastRun, intervalDays, maxPostponeDays, priceLevel, luxuryRunning }) {
    const due = lastRun + intervalDays * DAY_MS;
    if (now < due || luxuryRunning) return { action: 'wait', due };
    if (EXPENSIVE_LEVELS.includes(priceLevel) && now - due < maxPostponeDays * DAY_MS) {
        return { action: 'postpone', due };
    }
    return { action: 'start', due };
}

function periodicStopReached({ now, startedAt, bt6, stopTemp, maxRunMs }) {
    return bt6 >= stopTemp || now - startedAt >= maxRunMs;
}

module.exports = { DAY_MS, periodicDecision, periodicStopReached };
