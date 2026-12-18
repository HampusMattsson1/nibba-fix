const EventEmitter = require('events').EventEmitter;
const fs = require('fs');
const path = require('path');

const FALLBACK_F750_REGISTERS = [
    { register: '40004', factor: 10, size: 's16', mode: 'R', titel: 'BT1 Outdoor Temperature', unit: '°C', min: '-500', max: '500' },
    { register: '40007', factor: 10, size: 's16', mode: 'R', titel: 'EP21-BT2 Supply temp S2', unit: '°C', min: '0', max: '800' },
    { register: '40008', factor: 10, size: 's16', mode: 'R', titel: 'BT2 Supply temp S1', unit: '°C', min: '0', max: '800' },
    { register: '40013', factor: 10, size: 's16', mode: 'R', titel: 'BT7 HW Top', unit: '°C', min: '0', max: '800' },
    { register: '40014', factor: 10, size: 's16', mode: 'R', titel: 'BT6 HW Load', unit: '°C', min: '0', max: '800' },
    { register: '40020', factor: 10, size: 's16', mode: 'R', titel: 'EB100-BT16 Evaporator temp', unit: '°C', min: '-300', max: '500' },
    { register: '40025', factor: 10, size: 's16', mode: 'R', titel: 'BT20 Exhaust air temp. 1', unit: '°C', min: '-300', max: '500' },
    { register: '40026', factor: 10, size: 's16', mode: 'R', titel: 'BT21 Vented air temp. 1', unit: '°C', min: '-300', max: '500' },
    { register: '40032', factor: 10, size: 's16', mode: 'R', titel: 'EP21-BT50 Room Temp S2', unit: '°C', min: '0', max: '0' },
    { register: '40033', factor: 10, size: 's16', mode: 'R', titel: 'BT50 Room Temp S1', unit: '°C', min: '0', max: '0' },
    { register: '40047', factor: 10, size: 's16', mode: 'R', titel: 'EB100-BT61 Supply Radiator Temp', unit: '°C', min: '0', max: '1000' },
    { register: '40050', factor: 10, size: 's16', mode: 'R', titel: 'EB100-BS1 Air flow', unit: 'm3/h', min: '0', max: '5000' },
    { register: '40079', factor: 10, size: 'u32', mode: 'R', titel: 'EB100-BE3 Current', unit: 'A', min: '0', max: '500' },
    { register: '40081', factor: 10, size: 'u32', mode: 'R', titel: 'EB100-BE2 Current', unit: 'A', min: '0', max: '500' },
    { register: '40083', factor: 10, size: 'u32', mode: 'R', titel: 'EB100-BE1 Current', unit: 'A', min: '0', max: '500' },
    { register: '40932', factor: 1, size: 'u8', mode: 'R', titel: 'Kind of defrost', unit: '', min: '0', max: '2' },
    { register: '43005', factor: 10, size: 's16', mode: 'R/W', titel: 'Degree Minutes', unit: 'DM', min: '-30000', max: '30000' },
    { register: '43008', factor: 10, size: 's16', mode: 'R', titel: 'Calc. Supply S2', unit: '°C', min: '0', max: '800' },
    { register: '43009', factor: 10, size: 's16', mode: 'R', titel: 'Calc. Supply S1', unit: '°C', min: '0', max: '800' },
    { register: '43066', factor: 1, size: 's16', mode: 'R', titel: 'Defrosting time', unit: 's', min: '0', max: '0' },
    { register: '43084', factor: 100, size: 's16', mode: 'R', titel: 'Int. el.add. Power', unit: 'kW', min: '0', max: '0' },
    { register: '43091', factor: 1, size: 'u8', mode: 'R', titel: 'Int. el.add. State', unit: '', min: '0', max: '0' },
    { register: '43136', factor: 10, size: 'u16', mode: 'R', titel: 'Compressor Frequency, Actual', unit: 'Hz', min: '0', max: '0' },
    { register: '43182', factor: 10, size: 'u16', mode: 'R', titel: 'Compressor Frequency, Target', unit: 'Hz', min: '0', max: '0' },
    { register: '43427', factor: 1, size: 'u8', mode: 'R', titel: 'Compressor State EP14', unit: '', min: '0', max: '0' },
    { register: '43435', factor: 1, size: 'u8', mode: 'R', titel: 'Cpr Status EP14', unit: '', min: '0', max: '0' },
    { register: '45001', factor: 1, size: 's16', mode: 'R', titel: 'Alarm', unit: '', min: '0', max: '0', map: [
        { '0': 'Inga larm' },
        { '64': 'Låg frånluftstemperatur' },
        { '83': 'Misslyckad avfrostning' },
        { '164': 'Låg frånluftstemperatur' },
        { '180': 'Frysskydd' },
        { '181': 'Misslyckad periodisk höjning' },
        { '182': 'Effektvakt aktiverad' },
        { '183': 'Avfrostning' },
        { '184': 'Filterlarm' },
        { '251': 'Kom.avb Modbus' }
    ] },
    { register: '45171', factor: 1, size: 'u8', mode: 'R/W', titel: 'Alarm Reset', unit: '', min: '0', max: '1' },
    { register: '47006', factor: 1, size: 's8', mode: 'R/W', titel: 'Heat Curve S2', unit: '', min: '0', max: '15' },
    { register: '47007', factor: 1, size: 's8', mode: 'R/W', titel: 'Heat Curve S1', unit: '', min: '0', max: '15' },
    { register: '47010', factor: 1, size: 's8', mode: 'R/W', titel: 'Heat Offset S2', unit: '', min: '-10', max: '10' },
    { register: '47011', factor: 1, size: 's8', mode: 'R/W', titel: 'Heat Offset S1', unit: '', min: '-10', max: '10' },
    { register: '47041', factor: 1, size: 'u8', mode: 'R/W', titel: 'Hot water mode', unit: '', min: '0', max: '2' },
    { register: '47206', factor: 1, size: 's16', mode: 'R/W', titel: 'Start compressor', unit: 'DM', min: '-1000', max: '-30' },
    { register: '47212', factor: 100, size: 's16', mode: 'R/W', titel: 'Max int add. power', unit: 'kW', min: '0', max: '4500' },
    { register: '47260', factor: 1, size: 'u8', mode: 'R/W', titel: 'Fan mode', unit: '', min: '0', max: '4' },
    { register: '47265', factor: 1, size: 'u8', mode: 'R/W', titel: 'Fan speed', unit: '%', min: '0', max: '100' },
    { register: '47375', factor: 10, size: 's16', mode: 'R/W', titel: 'Stop Temperature Heating', unit: '°C', min: '-200', max: '400' },
    { register: '47376', factor: 10, size: 's16', mode: 'R/W', titel: 'Stop Temperature Additive', unit: '°C', min: '-250', max: '400' },
    { register: '47393', factor: 1, size: 'u8', mode: 'R/W', titel: 'Room sensor S2 enable', unit: '', min: '0', max: '1' },
    { register: '47394', factor: 1, size: 'u8', mode: 'R/W', titel: 'Room sensor S1 enable', unit: '', min: '0', max: '1' },
    { register: '47397', factor: 10, size: 's16', mode: 'R/W', titel: 'Room sensor S2 setpoint', unit: '°C', min: '50', max: '300' },
    { register: '47398', factor: 10, size: 's16', mode: 'R/W', titel: 'Room sensor S1 setpoint', unit: '°C', min: '50', max: '300' },
    { register: '47401', factor: 10, size: 'u8', mode: 'R/W', titel: 'Room sensor S2 factor', unit: '', min: '0', max: '60' },
    { register: '47402', factor: 10, size: 'u8', mode: 'R/W', titel: 'Room sensor S1 factor', unit: '', min: '0', max: '60' },
    { register: '48072', factor: 1, size: 's16', mode: 'R/W', titel: 'DM diff start add.', unit: 'DM', min: '0', max: '2000' },
    { register: '48132', factor: 1, size: 'u8', mode: 'R/W', titel: 'Temporary lux', unit: '', min: '0', max: '4' }
];

function loadF750Model() {
    const candidates = [
        path.join(__dirname, '..', '..', 'nibepi', 'models', 'F750.json'),
        path.join(__dirname, 'models', 'F750.json')
    ];
    try {
        candidates.unshift(require.resolve('nibepi/models/F750.json'));
    } catch (e) {
        // Optional when nibepi is not installed in isolated test container
    }
    for (let i = 0; i < candidates.length; i++) {
        try {
            if (fs.existsSync(candidates[i])) {
                return JSON.parse(fs.readFileSync(candidates[i], 'utf8'));
            }
        } catch (e) {
            // Fall through to next candidate
        }
    }
    return FALLBACK_F750_REGISTERS;
}

const DEFAULT_VALUES = {
    '40004': 2.5,    // BT1 Outdoor temp (°C)
    '40007': 31.0,   // Supply S2 (°C)
    '40008': 36.5,   // Supply S1 (°C)
    '40047': 36.5,   // BT61 Supply Radiator Temp (F750)
    '40013': 51.2,   // BT7 HW Top
    '40014': 48.0,   // BT6 HW Load
    '40020': 4.2,    // BT16 Evaporator temp (>0 for fan regulation)
    '40025': 21.3,   // BT20 Exhaust air temp
    '40026': 5.1,    // BT21 Vented air temp
    '40032': 20.5,   // BT50 Room temp S2
    '40033': 20.0,   // BT50 Room temp S1
    '40050': 16.5,   // BS1 Air flow (raw_data=165 m3/h)
    '40079': 0,      // BE3 Current
    '40081': 0,      // BE2 Current
    '40083': 0,      // BE1 Current
    '40932': 0,      // Kind of defrost: 0=None, 1=Passive, 2=Active
    '43005': -120,   // Degree minutes
    '43008': 31.5,   // Calc supply S2
    '43009': 37.0,   // Calc supply S1
    '43066': 0,      // Defrosting time (s)
    '43084': 0.0,    // Int. el.add. Power (kW)
    '43091': 0,      // Int. el.add. State (steps)
    '43136': 65.0,   // Compressor actual frequency (Hz)
    '43182': 65.0,   // Compressor target frequency (Hz)
    '43427': 60,     // Compressor State EP14 (60=Running)
    '43435': 1,      // Cpr Status EP14 (1=On)
    '45001': 0,      // Alarm (0=Inga larm)
    '47006': 5,      // Heat Curve S2
    '47007': 7,      // Heat Curve S1
    '47010': 0,      // Heat Offset S2
    '47011': 0,      // Heat Offset S1
    '47041': 1,      // HW mode Normal
    '47206': -60,    // Start compressor DM
    '47212': 7.5,    // Max int add. power (kW)
    '47260': 0,      // Fan mode (0=Normal)
    '47265': 55,     // Fan speed (%)
    '47375': 16.0,   // Stop Temperature Heating (Compressor/Heating block)
    '47376': 0.0,    // Stop Temperature Additive (Addition block)
    '47393': 1,      // Room sensor S2 enable
    '47394': 1,      // Room sensor S1 enable
    '47397': 21.0,   // Room sensor S2 setpoint
    '47398': 21.0,   // Room sensor S1 setpoint
    '47401': 2.0,    // Room sensor S2 factor
    '47402': 2.0,    // Room sensor S1 factor
    '48072': 400,    // DM diff start add
    '48132': 0       // Temporary lux
};

function createF750Mock(options) {
    const opts = options || {};
    const modelDefs = loadF750Model();
    const defMap = {};
    for (let i = 0; i < modelDefs.length; i++) {
        defMap[String(modelDefs[i].register)] = modelDefs[i];
    }

    const values = Object.assign({}, DEFAULT_VALUES, opts.initialValues || {});
    const writes = [];
    const logs = [];
    const dataEmitter = new EventEmitter();
    dataEmitter.setMaxListeners(600);

    let config = Object.assign({
        system: { pump: 'F750', language: 'SE', auto_update: true, save_graph: false },
        connection: { series: 'fSeries', enable: 'serial' },
        serial: { port: '/dev/mock-f750cu' },
        tcp: { host: '', port: '' },
        mqtt: { enable: false },
        home: { adjust_s1: 0, adjust_s2: 0, curve_target: 'offset', inside_sensors: [] },
        indoor: { enable_s1: true, enable_s2: false },
        price: { enable: false, source: 'tibber', token: 'elpris:SE4', enable_heat_s1: true },
        weather: { enable_s1: false, enable_s2: false },
        fan: { enable: false, speed_normal: 160, speed_low: 130, speed_high: 210 },
        hotwater: {},
        log: { enable: false }
    }, opts.config || {});

    function buildPayload(address) {
        const key = String(address);
        const def = defMap[key] || { register: key, factor: 1, size: 's16', mode: 'R', titel: 'Mock ' + key, info: '', unit: '', min: '0', max: '0' };
        const val = values[key] !== undefined ? Number(values[key]) : 0;
        const factor = Number(def.factor) || 1;
        const raw = Math.round(val * factor);
        let mappedData = val;
        if (Array.isArray(def.map)) {
            for (let i = 0; i < def.map.length; i++) {
                if (def.map[i][String(raw)] !== undefined) {
                    mappedData = def.map[i][String(raw)];
                    break;
                }
            }
        }
        return {
            register: key,
            data: mappedData,
            raw_data: raw,
            titel: def.titel || '',
            info: def.info || '',
            unit: def.unit || '',
            mode: def.mode || 'R',
            factor: factor,
            timestamp: Date.now()
        };
    }

    const mock = {
        model: 'NIBE F750 Cu',
        data: dataEmitter,
        core: { connected: true },
        initiateCore: function(host, port, cb) {
            mock.core = { connected: true };
            if (cb) cb(null, mock.core);
        },
        stopCore: function() {
            return Promise.resolve(true);
        },
        resetCore: function() {},
        getConfig: function() {
            return config;
        },
        setConfig: function(next) {
            config = next;
            return config;
        },
        refreshConfig: function() {
            return config;
        },
        getRegister: function() {
            return modelDefs;
        },
        addRegister: function() {},
        removeRegister: function() {},
        addSensor: function() {},
        removeSensor: function() {},
        handleMQTT: function(enable, host, port, user, pass, cb) {
            if (cb) cb(null, false);
        },
        getMQTTData: function() {
            return Promise.reject(new Error('No MQTT data in mock'));
        },
        requireGraph: function() {
            return Promise.resolve({});
        },
        saveGraph: function() {
            return Promise.resolve(true);
        },
        redOn: function() {},
        log: function(msg, area, level) {
            logs.push({ msg: msg, area: area, level: level, timestamp: Date.now() });
        },
        reqData: function(address) {
            if (address === undefined || address === null || address === '00000') {
                return Promise.reject(new Error('Invalid register: ' + address));
            }
            const payload = buildPayload(address);
            dataEmitter.emit(payload.register, payload);
            dataEmitter.emit('data', payload);
            return Promise.resolve(payload);
        },
        setData: function(address, value, cb) {
            const key = String(address);
            const def = defMap[key];
            if (!def) {
                if (cb) cb('Register dont exist');
                return;
            }
            if (def.mode !== 'R/W') {
                if (cb) cb('Register not writeable');
                return;
            }
            const factor = Number(def.factor) || 1;
            let scaled = Number(value) * factor;
            const min = Number(def.min);
            const max = Number(def.max);
            if (!isNaN(min) && !isNaN(max) && (min !== 0 || max !== 0)) {
                if (scaled > max) scaled = max;
                if (scaled < min) scaled = min;
            }
            const finalValue = scaled / factor;
            values[key] = finalValue;
            // Simulate fan airflow responding to fan speed changes on F750 Cu
            if (key === '47265') {
                // ~3 m3/h per 1% fan speed (raw_data = data * 10)
                values['40050'] = Number(((finalValue * 3) / 10).toFixed(1));
                const flowPayload = buildPayload('40050');
                dataEmitter.emit('40050', flowPayload);
                dataEmitter.emit('data', flowPayload);
            }
            writes.push({ register: key, value: finalValue, raw_data: Math.round(scaled), timestamp: Date.now() });
            const payload = buildPayload(key);
            dataEmitter.emit(payload.register, payload);
            dataEmitter.emit('data', payload);
            if (cb) cb(null, true);
        },
        // Helpers for tests & live scenario control
        setRegister: function(address, value) {
            values[String(address)] = Number(value);
            const payload = buildPayload(address);
            dataEmitter.emit(payload.register, payload);
            dataEmitter.emit('data', payload);
            return payload;
        },
        getRegisterValue: function(address) {
            return values[String(address)];
        },
        getState: function() {
            return Object.assign({}, values);
        },
        getWrites: function() {
            return writes.slice();
        },
        clearWrites: function() {
            writes.length = 0;
        },
        getLogs: function() {
            return logs.slice();
        },
        applyScenario: function(name) {
            const touched = [];
            const setReg = function(reg, val) {
                values[reg] = val;
                touched.push(reg);
            };
            if (name === 'normal') {
                setReg('43427', 60);
                setReg('43435', 1);
                setReg('43136', 65.0);
                setReg('40932', 0);
                setReg('43066', 0);
                setReg('45001', 0);
                setReg('43084', 0.0);
                setReg('43091', 0);
            } else if (name === 'defrost') {
                setReg('43427', 60);
                setReg('43435', 1);
                setReg('43136', 45.0);
                setReg('40932', 2);
                setReg('43066', 240);
                setReg('45001', 183);
                setReg('43084', 0.0);
            } else if (name === 'addition') {
                setReg('43427', 60);
                setReg('43435', 1);
                setReg('43136', 110.0);
                setReg('40932', 0);
                setReg('43066', 0);
                setReg('45001', 0);
                setReg('43084', 3.5);
                setReg('43091', 7);
                setReg('40004', -12.0);
            } else if (name === 'exhaust_alarm') {
                setReg('45001', 64); // Låg frånluftstemperatur
                setReg('40025', 14.2);
            } else if (name === 'fan_locked_high') {
                setReg('47260', 0);
                setReg('47265', 80);
                setReg('40050', 22.0); // raw_data = 220 m3/h vs setpoint 160 m3/h
                setReg('45001', 0);
                setReg('40020', 5.0);
            } else if (name === 'dual_system') {
                setReg('40033', 19.5); // S1 cold -> +3
                setReg('47398', 21.0);
                setReg('40032', 22.0); // S2 warm -> -2
                setReg('47397', 21.0);
            }
            for (let i = 0; i < touched.length; i++) {
                const payload = buildPayload(touched[i]);
                dataEmitter.emit(payload.register, payload);
                dataEmitter.emit('data', payload);
            }
            return mock.getState();
        }
    };

    return mock;
}

module.exports = {
    createF750Mock: createF750Mock,
    loadF750Model: loadF750Model,
    DEFAULT_VALUES: DEFAULT_VALUES
};
