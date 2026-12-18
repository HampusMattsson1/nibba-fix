const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');

// Lightweight stubs for runtime-only deps not installed in the isolated node:22-alpine test image
const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
    if (request === 'suncalc') {
        return { getTimes: () => ({ sunrise: new Date(), sunset: new Date() }) };
    }
    if (request === 'node-cron') {
        return { schedule: () => ({ stop: () => {}, destroy: () => {} }) };
    }
    if (request === './language-SE.json' || request === './language-EN.json' || request === './language-DE.json') {
        try {
            return originalLoad.apply(this, arguments);
        } catch {
            return { starting: 'Starting mock', extra_sensor: 'Extra givare', not_updated: 'ej uppdaterad', no_values: 'inga värden' };
        }
    }
    return originalLoad.apply(this, arguments);
};

const { createF750Mock } = require('../../f750_mock.js');
const registerConfigNode = require('../../config_node.js');

function createHarness(mockOptions = {}) {
    const mock = createF750Mock(mockOptions);
    const registeredTypes = {};
    const globalStore = {};

    const RED = {
        _nibepiMock: mock,
        httpAdmin: { get: () => {}, post: () => {} },
        httpNode: { get: () => {}, post: () => {} },
        auth: { needsPermission: () => (req, res, next) => next && next() },
        nodes: {
            createNode: (node) => {
                const ev = new EventEmitter();
                node.on = ev.on.bind(ev);
                node.emit = ev.emit.bind(ev);
                node.warn = () => {};
                node.context = () => ({
                    global: {
                        set: (k, v) => { globalStore[k] = v; },
                        get: (k) => globalStore[k]
                    }
                });
                node.id = 'test-config-node';
            },
            registerType: (name, ctor) => {
                registeredTypes[name] = ctor;
            }
        }
    };

    registerConfigNode(RED);
    const configNodeInstance = new registeredTypes['nibe-config']({});
    configNodeInstance.setCurveAdjustDelay(0);

    return {
        mock,
        node: configNodeInstance,
        cleanup: () => {
            configNodeInstance.emit('close');
        }
    };
}

test('Elpris and Inomhusreglering sum together in offset mode (including string config values)', async () => {
    const { mock, node, cleanup } = createHarness({
        config: {
            system: { pump: 'F750', language: 'SE', auto_update: true, save_graph: false },
            connection: { series: 'fSeries', enable: 'serial' },
            serial: { port: '/dev/mock-f750cu' },
            tcp: { host: '', port: '' },
            mqtt: { enable: false },
            home: { adjust_s1: 0, curve_target: 'offset', inside_sensors: [] },
            indoor: { enable_s1: true },
            price: { enable: true, source: 'tibber', enable_heat_s1: true, heat_expensive_s1: '-1' },
            weather: { enable_s1: false },
            fan: { enable: false },
            hotwater: {},
            log: { enable: false }
        }
    });

    try {
        const insideS1 = await mock.reqData('40033'); // 20.0
        const insideSetS1 = await mock.reqData('47398'); // 21.0
        const factorS1 = await mock.reqData('47402'); // 2.0
        const dM = await mock.reqData('43005');
        const dMstart = await mock.reqData('47206');

        // Indoor: (21.0 - 20.0) * 2.0 = +2
        node.runIndoor({
            system: 's1',
            inside_s1: insideS1,
            inside_set_s1: insideSetS1,
            inside_factor_s1: factorS1,
            inside_enable_s1: { data: 1 },
            dM,
            dMstart,
            outside: { data: 2.5, timestamp: Date.now() }
        }, []);

        // Price: EXPENSIVE -> "-1" (string coerced to -1)
        node.priceAdjustCurve({
            system: 's1',
            price_level: { data: 'EXPENSIVE' },
            priceSensor: insideS1,
            inside_set_s1: insideSetS1,
            dM,
            dMstart
        });

        await new Promise(r => setTimeout(r, 20));

        assert.equal(mock.getRegisterValue('47011'), 1, 'Expected curveadjust_s1 = +2 + (-1) = 1');
        const summary = node.getRegulationSummary();
        assert.match(summary.text, /Inomhusreglering/);
        assert.match(summary.text, /Elprisreglering/);
        assert.equal(summary.systems.s1.totalAdjustment, 1);
        assert.equal(summary.systems.s1.effectiveValue, 1);
    } finally {
        cleanup();
    }
});

test('Curve target "heatcurve" sums against Värmekurva S1 and S2 separately', async () => {
    const { mock, node, cleanup } = createHarness({
        config: {
            system: { pump: 'F750', language: 'SE', auto_update: true, save_graph: false },
            connection: { series: 'fSeries', enable: 'serial' },
            serial: { port: '/dev/mock-f750cu' },
            tcp: { host: '', port: '' },
            mqtt: { enable: false },
            home: {
                adjust_s1: 0,
                adjust_s2: 0,
                base_heatcurve_s1: 7,
                base_heatcurve_s2: 5,
                curve_target: 'heatcurve',
                inside_sensors: []
            },
            indoor: { enable_s1: true, enable_s2: true },
            price: { enable: true, source: 'tibber', enable_heat_s1: true, enable_heat_s2: true },
            weather: {},
            fan: { enable: false },
            hotwater: {},
            log: { enable: false }
        }
    });

    try {
        await node.curveAdjust('indoor', 's1', 2);
        await node.curveAdjust('price', 's1', -1);
        await node.curveAdjust('indoor', 's2', -2);
        await node.curveAdjust('price', 's2', 0);
        await new Promise(r => setTimeout(r, 20));

        assert.equal(mock.getRegisterValue('47007'), 8, 'S1 heatcurve should be 7 + 2 - 1 = 8');
        assert.equal(mock.getRegisterValue('47006'), 3, 'S2 heatcurve should be 5 - 2 + 0 = 3');
        assert.equal(mock.getRegisterValue('47011'), 0, 'S1 offset should remain untouched');
        assert.equal(mock.getRegisterValue('47010'), 0, 'S2 offset should remain untouched');
    } finally {
        cleanup();
    }
});

test('Separate outdoor temp blocking (47375 vs 47376) and max addition kW (47212 in 0.5 kW steps)', async () => {
    const mock = createF750Mock();

    await new Promise((resolve, reject) => mock.setData('47375', 14, (err) => err ? reject(err) : resolve()));
    await new Promise((resolve, reject) => mock.setData('47376', -3, (err) => err ? reject(err) : resolve()));
    assert.equal(mock.getRegisterValue('47375'), 14);
    assert.equal(mock.getRegisterValue('47376'), -3);

    for (const kw of [0, 0.5, 3.5, 7.5]) {
        await new Promise((resolve, reject) => mock.setData('47212', kw, (err) => err ? reject(err) : resolve()));
        const readBack = await mock.reqData('47212');
        assert.equal(readBack.data, kw);
        assert.equal(readBack.raw_data, Math.round(kw * 100));
    }
});

test('Fan speed regulation steps down when airflow is far above setpoint instead of locking high', async () => {
    const { mock, node, cleanup } = createHarness({
        config: {
            system: { pump: 'F750', language: 'SE', auto_update: true, save_graph: false },
            connection: { series: 'fSeries', enable: 'serial' },
            serial: { port: '/dev/mock-f750cu' },
            tcp: { host: '', port: '' },
            mqtt: { enable: false },
            home: { inside_sensors: [] },
            indoor: {},
            price: {},
            weather: {},
            fan: { enable: true, speed_normal: 160, speed_low: 130, speed_high: 210, enable_low: false, enable_co2: false, enable_dm_boost: false },
            hotwater: {},
            log: { enable: false }
        }
    });

    try {
        mock.applyScenario('fan_locked_high'); // fan_speed=80%, bs1_flow=220 m3/h vs setpoint 160
        const initialSpeed = mock.getRegisterValue('47265');
        assert.equal(initialSpeed, 80);

        for (let step = 0; step < 20; step++) {
            await node.runFan();
        }

        const finalSpeed = mock.getRegisterValue('47265');
        const finalFlow = (await mock.reqData('40050')).raw_data;
        assert.ok(finalSpeed < initialSpeed, `Expected fan speed to step down from ${initialSpeed}, got ${finalSpeed}`);
        assert.ok(finalFlow >= 150 && finalFlow <= 170, `Expected airflow to converge near 160 ± 10 m3/h, got ${finalFlow}`);
    } finally {
        cleanup();
    }
});

test('pollPumpStatus reports compressor, defrost, addition kW, exhaust alarms, and power history', async () => {
    const { mock, node, cleanup } = createHarness();
    try {
        mock.applyScenario('normal');
        const normal = await node.pollPumpStatus();
        assert.equal(normal.status.compressorRunning, true);
        assert.equal(normal.status.defrosting, false);
        assert.equal(normal.status.additionKw, 0);
        assert.equal(normal.status.component, 'Kompressor');
        assert.equal(normal.alarm.hasAlarm, false);

        mock.applyScenario('defrost');
        const defrost = await node.pollPumpStatus();
        assert.equal(defrost.status.defrosting, true);
        assert.match(defrost.status.defrostText, /Aktiv avfrostning/);
        assert.equal(defrost.alarm.code, 183);
        assert.equal(defrost.alarm.hasAlarm, false);

        mock.applyScenario('addition');
        const addition = await node.pollPumpStatus();
        assert.equal(addition.status.additionActive, true);
        assert.equal(addition.status.additionKw, 3.5);
        assert.equal(addition.status.component, 'Kompressor + Tillsats');
        assert.ok(addition.power.totalKw > 3.5);

        mock.applyScenario('exhaust_alarm');
        const alarm = await node.pollPumpStatus();
        assert.equal(alarm.alarm.code, 64);
        assert.equal(alarm.alarm.hasAlarm, true);
        assert.equal(alarm.alarm.isExhaust, true);
        assert.match(alarm.alarm.text, /frånluft/i);
    } finally {
        cleanup();
    }
});

test('translate.json fixes duplicate Swedish text for dm_reset_enable_stop', () => {
    const translate = JSON.parse(fs.readFileSync(path.join(__dirname, '../../translate.json'), 'utf8')).dash;
    assert.notEqual(translate.dm_reset_enable.SE, translate.dm_reset_enable_stop.SE);
    assert.match(translate.dm_reset_enable_stop.SE, /Stoppa värmeproduktion/);
    assert.ok(translate.indoor_settings_outside_add.SE);
    assert.ok(translate.max_add_power_label.SE);
    assert.ok(translate.curve_target_label.SE);
});
