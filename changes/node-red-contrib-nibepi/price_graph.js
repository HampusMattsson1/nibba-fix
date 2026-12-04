const LEVEL_KEYS = {
    VERY_CHEAP: 'very_cheap',
    CHEAP: 'cheap',
    NORMAL: 'normal',
    EXPENSIVE: 'expensive',
    VERY_EXPENSIVE: 'very_expensive'
};

const toTimestamp = (strDate) => Number(Date.parse(strDate).toFixed());

function resolvePriceLevel(energy, baseLevel, priceConfig) {
    if (!priceConfig || priceConfig.enable_own_setting !== true) {
        return baseLevel;
    }
    const priceOre = Number((Number(energy) * 100).toFixed(2));
    const hasLow = priceConfig.verycheap !== undefined && priceConfig.verycheap !== '' && !Number.isNaN(Number(priceConfig.verycheap));
    const hasHigh = priceConfig.veryexpensive !== undefined && priceConfig.veryexpensive !== '' && !Number.isNaN(Number(priceConfig.veryexpensive));
    const veryLow = hasLow ? Number(priceConfig.verycheap) : null;
    const veryHigh = hasHigh ? Number(priceConfig.veryexpensive) : null;

    if (veryLow !== null && priceOre <= veryLow) {
        return 'VERY_CHEAP';
    }
    if (veryHigh !== null && veryHigh > 0 && priceOre >= veryHigh) {
        return 'VERY_EXPENSIVE';
    }
    if (baseLevel === 'VERY_CHEAP' && veryLow !== null) {
        return 'CHEAP';
    }
    if (baseLevel === 'VERY_EXPENSIVE' && veryHigh !== null && veryHigh > 0) {
        return 'EXPENSIVE';
    }
    return baseLevel;
}

// priceConfig values may be strings when they come from the UI, so coerce before arithmetic.
function buildPriceGraph(priceInfo, priceConfig, system) {
    const priceArray = (priceInfo.today || []).concat(priceInfo.tomorrow || []);
    priceArray.sort((a, b) => a.energy - b.energy);

    const valueArray = [];
    const adjustArray = [];
    for (const price of priceArray) {
        const timestamp = toTimestamp(price.startsAt);
        const effectiveLevel = resolvePriceLevel(price.energy, price.level, priceConfig);
        const levelKey = LEVEL_KEYS[effectiveLevel];
        const adjust = levelKey ? Number(priceConfig[`heat_${levelKey}_${system}`] || 0) : 0;
        valueArray.push({ x: timestamp, y: Number((price.energy * 100).toFixed(2)) });
        adjustArray.push({ x: timestamp, y: Number(adjust.toFixed(2)) });
    }
    valueArray.sort((a, b) => a.x - b.x);
    adjustArray.sort((a, b) => a.x - b.x);

    return {
        values: [{
            series: ['Pris', 'Kurvjustering'],
            data: [valueArray, adjustArray],
            labels: ['Pris', 'Kurvjustering']
        }],
        system: system
    };
}

buildPriceGraph.resolvePriceLevel = resolvePriceLevel;

module.exports = buildPriceGraph;
