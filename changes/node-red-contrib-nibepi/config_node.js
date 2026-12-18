module.exports = function(RED) {
    const EventEmitter = require('events').EventEmitter;
    require('events').EventEmitter.defaultMaxListeners = 600;
    const https = require('https');
    const http = require('http');
    const tls = require('tls');
    const buildPriceGraph = require('./price_graph.js');
    const nibeData = new EventEmitter()
    const useMockPump = process.env.NIBEPI_MOCK_PUMP === 'F750' || Boolean(RED && RED._nibepiMock);
    const nibe = (RED && RED._nibepiMock)
        ? RED._nibepiMock
        : (useMockPump ? require('./f750_mock.js').createF750Mock() : require('nibepi'));
    var serialPort = "";
    var tcp_host = "";
    var tcp_port = "";
    let text = require('./language-SE.json')
    let translate = require('./translate.json')
    var series = "";
    var systems = {};
    let adjust = [];
    let hP;
    let weatherOffset = {};
    let indoorOffset = {};
    let priceOffset = {};
    let savedGraph = {};
    let savedData = {};
    const SunCalc = require('suncalc');
    const suncalc = (data) => {
        var times = SunCalc.getTimes(data.timestamp, data.lat, data.lon);
        return times;
    }
    const toTimestamp = (strDate) => {
        var datum = Date.parse(strDate);
        return Number((datum).toFixed());
    }
    const initiateCore = (host,port,cb) => {
        nibe.initiateCore(host,port, (err,data) => {
            if(err) console.log(err);
            nibe.core = data;
            cb(null,true);
        });
    }
    let timer = {};
    function updateConfig(category,parameter,data) {
        let config = nibe.getConfig();
        if(config[category]!==undefined && config[category][parameter]!==undefined) {
            if(config[category][parameter]!==data) {
                config[category][parameter] = data;
                // Config has changed
                nibeData.emit(`config_${category}`,config[category]);
                nibe.setConfig(config);
            }
        }
    }
    const REGULATION_LABELS = {
        indoor: 'Inomhusreglering',
        price: 'Elprisreglering',
        weather: 'Prognosreglering'
    };
    const regulationSummaries = {};
    const formatSigned = (val) => {
        const n = Number(val) || 0;
        const fixed = Number(n.toFixed(2));
        return (fixed > 0 ? '+' : '') + fixed;
    };
    const buildSystemSummary = (system, entry, config, effectiveValue, baseValue, targetMode) => {
        const contributions = {};
        let regSum = 0;
        if(entry && Array.isArray(entry.data)) {
            for(let o = 0; o < entry.data.length; o++) {
                const v = Number(entry.data[o].data) || 0;
                contributions[entry.data[o].name] = v;
                regSum += v;
            }
        }
        const manual = (config && config.home && config.home['adjust_' + system] !== undefined)
            ? (Number(config.home['adjust_' + system]) || 0)
            : 0;
        if(manual !== 0) {
            contributions.manual = manual;
        }
        const active = [];
        const keys = Object.keys(contributions);
        for(let k = 0; k < keys.length; k++) {
            const key = keys[k];
            const val = contributions[key];
            if(val !== 0) {
                active.push({
                    key: key,
                    name: key === 'manual' ? 'Manuell justering' : (REGULATION_LABELS[key] || key),
                    value: val,
                    formatted: formatSigned(val)
                });
            }
        }
        const totalAdjustment = Number((regSum + manual).toFixed(2));
        const sysLabel = system.toUpperCase();
        const modeLabel = targetMode === 'heatcurve'
            ? `Värmekurva ${sysLabel} (bas ${baseValue})`
            : `Offset ${sysLabel}`;
        const partsText = active.length > 0
            ? active.map(a => `${a.formatted} ${a.name}`).join(', ')
            : 'Ingen aktiv kurvpåverkan (0)';
        const effText = effectiveValue !== undefined ? effectiveValue : Math.round((baseValue || 0) + totalAdjustment);
        const text = `${sysLabel} [${modeLabel}]: ${partsText} → Summa ${formatSigned(totalAdjustment)} (Effektivt: ${effText})`;
        return {
            system: system,
            target: targetMode,
            base: baseValue,
            contributions: contributions,
            active: active,
            totalAdjustment: totalAdjustment,
            effectiveValue: effText,
            text: text,
            timestamp: Date.now()
        };
    };
    const emitRegulationSummary = () => {
        const systemsList = Object.keys(regulationSummaries).sort();
        const combinedText = systemsList.length > 0
            ? systemsList.map(s => regulationSummaries[s].text).join(' | ')
            : 'Ingen aktiv reglering';
        const payload = {
            register: 'regulation_summary',
            data: {
                systems: Object.assign({}, regulationSummaries),
                text: combinedText
            },
            raw_data: combinedText,
            unit: '',
            timestamp: Date.now()
        };
        nibeData.emit('regulation_summary', payload);
        nibeData.emit('data', payload);
        return payload.data;
    };
    const getRegulationSummary = () => {
        const systemsList = Object.keys(regulationSummaries).sort();
        return {
            systems: Object.assign({}, regulationSummaries),
            text: systemsList.length > 0
                ? systemsList.map(s => regulationSummaries[s].text).join(' | ')
                : 'Ingen aktiv reglering'
        };
    };
    let curveAdjustDelay = 5000;
    const applyCurveAdjustment = (system, entry) => {
        const config = nibe.getConfig();
        if(config.home===undefined) {
            config.home = {};
            nibe.setConfig(config);
        }
        const targetMode = (config.home.curve_target === 'heatcurve') ? 'heatcurve' : 'offset';
        const targetRegister = hP !== undefined
            ? (targetMode === 'heatcurve' ? hP['heatcurve_' + system] : hP['curveadjust_' + system])
            : undefined;
        let regSum = 0;
        for(var o = 0; o < entry.data.length; o++) {
            regSum = regSum + (Number(entry.data[o].data) || 0);
        }
        const manualAdjust = config.home['adjust_' + system] !== undefined
            ? (Number(config.home['adjust_' + system]) || 0)
            : 0;
        if(!targetRegister || targetRegister === '00000') {
            regulationSummaries[system] = buildSystemSummary(system, entry, config, undefined, 0, targetMode);
            emitRegulationSummary();
            return Promise.resolve(regulationSummaries[system]);
        }
        return nibe.reqData(targetRegister).then(result => {
            let baseValue = 0;
            let out;
            if(targetMode === 'heatcurve') {
                if(config.home['base_heatcurve_' + system] === undefined || config.home['base_heatcurve_' + system] === '') {
                    config.home['base_heatcurve_' + system] = Number(result.data) || 0;
                    nibe.setConfig(config);
                }
                baseValue = Number(config.home['base_heatcurve_' + system]) || 0;
                out = baseValue + manualAdjust + regSum;
                const minCurve = baseValue > 0 ? 1 : 0;
                if(out > 15) out = 15;
                if(out < minCurve) out = minCurve;
            } else {
                baseValue = 0;
                out = manualAdjust + regSum;
                if(out > 10) out = 10;
                if(out < -10) out = -10;
            }
            const rounded = Math.round(out);
            const currentVal = Number(result.data) || 0;
            if(Math.abs(out - currentVal) >= 0.5 && currentVal !== rounded) {
                nibe.setData(targetRegister, rounded, (err) => {
                    if(err) return console.log(err);
                });
            }
            regulationSummaries[system] = buildSystemSummary(system, entry, config, rounded, baseValue, targetMode);
            emitRegulationSummary();
            return regulationSummaries[system];
        }, () => {
            regulationSummaries[system] = buildSystemSummary(system, entry, config, undefined, 0, targetMode);
            emitRegulationSummary();
            return regulationSummaries[system];
        });
    };
    const curveAdjust = (type,system,data) => {
        const numericVal = Number(data);
        const safeData = isNaN(numericVal) ? 0 : numericVal;
        let entry = null;
        for(var i = 0; i < adjust.length; i++) {
            if(adjust[i].system === system) {
                entry = adjust[i];
                break;
            }
        }
        if(entry === null) {
            entry = { system: system, data: [] };
            adjust.push(entry);
        }
        let found = false;
        for(var o = 0; o < entry.data.length; o++) {
            if(entry.data[o].name === type) {
                entry.data[o].data = safeData;
                found = true;
                break;
            }
        }
        if(!found) {
            entry.data.push({ name: type, data: safeData });
        }
        // Immediately update the regulation summary for UI visibility
        const currentConf = nibe.getConfig();
        const mode = (currentConf.home && currentConf.home.curve_target === 'heatcurve') ? 'heatcurve' : 'offset';
        const base = mode === 'heatcurve' && currentConf.home && currentConf.home['base_heatcurve_' + system] !== undefined
            ? Number(currentConf.home['base_heatcurve_' + system]) || 0
            : 0;
        regulationSummaries[system] = buildSystemSummary(system, entry, currentConf, undefined, base, mode);
        emitRegulationSummary();

        if(timer[system] !== undefined) {
            clearTimeout(timer[system]);
        }
        if(curveAdjustDelay <= 0) {
            return applyCurveAdjustment(system, entry);
        }
        timer[system] = setTimeout(() => {
            applyCurveAdjustment(system, entry);
        }, curveAdjustDelay);
    }
    const getList = [];
    function clearList(plugin,system) {
        const promise = new Promise((resolve,reject) => {
            for( var i = 0; i < getList.length; i++){
                if(getList[i].system===system) {
                    for( var j = 0; j < getList[i].registers.length; j++){
                        if(getList[i].registers[j].plugin!==undefined) {
                            let len = getList[i].registers[j].plugin.length;
                            for( var k = 0; k <len ; k++){
                                if(getList[i].registers[j].plugin[k]===plugin) {
                                    getList[i].registers[j].plugin.splice(k,1);
                                    if(getList[i].registers[j].plugin.length===0) {
                                        getList[i].registers.splice(j,1);
                                    }
                                }
                            }
                        }
                        
                    }
                }
            }
            
            resolve(true);
        });
        return promise;
    }
    async function initiatePlugin(arrData,plugin,system="s1") {
        let arr = arrData.slice();
        const promise = new Promise((resolve,reject) => {
            clearList(plugin,system).then(result => {
                var newSystem = true;
                
                for( var i = 0; i < arr.length; i++){
                    if(arr[i].register===undefined) {
                        arr[i].register = hP[arr[i].topic];
                    }
                    for( var o = 0; o < getList.length; o++){
                        
                        if(getList[o].system===system) {
                            // System exists, moving on.
                            newSystem = false;
                                // Looking for the register from the incoming array.
                                let regI = getList[o].registers.findIndex(regI => regI.register == arr[i].register);
                                if(regI===-1) {
                                    // Register dont exist, adding new register.
                                    let newArr = arr[i];
                                    // Adding the plugin name to the first array
                                    newArr.plugin = [plugin];
                                    getList[o].registers.push(newArr);
                                } else {
                                    // The register already exists, checking if the plugin is already added and gets the index.
                                    let regP = getList[o].registers[regI].plugin.findIndex(regP => regP == plugin);
                                    if(getList[o].registers[regI].name===undefined) getList[o].registers[regI].name = arr[i].name;
                                    if(getList[o].registers[regI].topic===undefined) getList[o].registers[regI].topic = arr[i].topic;
                                    if(regP===-1) {
                                        getList[o].registers[regI].plugin.push(plugin);
                                    } else {

                                    }
                                }
                            
                        }
                    }
                }
                let checkReg = hP['supply_'+system];
                function checkRMU() {
                    if(plugin=="rmu") {
                        nibe.reqData(hP['startHW_rmu_'+system]).then(data => {
                            if(data!==undefined) {
                                console.log(data)
                                let regN = getList.findIndex(regN => regN.system == 's1');
                                if(regN!==-1) {
                                for( var i = 0; i < arr.length; i=i+1){
                                    let regI = getList[regN].registers.findIndex(regI => regI.register == arr[i].register);
                                    if(regI===-1) {
                                        let newArr = arr[i];
                                        newArr.plugin = [plugin];
                                        getList[regN].registers.push(newArr);
                                    } else {
                                        if(getList[regN].registers[regI].topic===undefined) getList[regN].registers[regI].topic = arr[i].topic;
                                        if(getList[regN].registers[regI].name===undefined) getList[regN].registers[regI].name = arr[i].name;
                                        let regP = getList[regN].registers[regI].plugin.findIndex(regP => regP == plugin);
                                        if(regP===-1) {
                                            getList[regN].registers[regI].plugin.push(plugin);
                                        } else {

                                        }
                                    }
                                    }
                                }
                                resolve(true)
                            } else {
                                return reject(false); 
                            }
                        },(error => {
                            //sendError('System',`System S${system.replace('s','')} ${text.sys_not_connected}`);
                            return reject(false);
                        }));
                    } else {
                        //sendError('System',`System S${system.replace('s','')} ${text.sys_not_connected}`);
                        //return reject(false);
                    }
                }
                if(newSystem===true) {
                    let regN = getList.findIndex(regN => regN.system == system);
                    if(regN===-1) {
                        checkRMU();
                        nibe.reqData(checkReg).then(data => {
                            if(data.data<-3276) {
                                checkRMU();
                                return reject(false);
                            } else {
                                systems[system] = true;
                                if(plugin=="fan") {
                                    nibe.reqData(hP.bs1_flow).then(data => {
                                        if(data.data<-3276) {
                                            return reject(false);
                                        } else {
                                            let regN = getList.findIndex(regN => regN.system == system);
                                if(regN===-1) {
                                    getList.push({system:system,registers:[]});
                                    for( var i = 0; i < arr.length; i=i+1){
                                        let regI = getList.findIndex(regI => regI.system == system);
                                        let newArr = arr[i];
                                        newArr.plugin = [plugin];
                                        getList[regI].registers.push(newArr);
                                    }
                                } else {
                                    for( var i = 0; i < arr.length; i=i+1){
                                    let regI = getList[regN].registers.findIndex(regI => regI.register == arr[i].register);
                                    if(regI===-1) {
                                        let newArr = arr[i];
                                        newArr.plugin = [plugin];
                                        getList[regN].registers.push(newArr);
                                    } else {
                                        if(getList[regN].registers[regI].topic===undefined) getList[regN].registers[regI].topic = arr[i].topic;
                                        if(getList[regN].registers[regI].name===undefined) getList[regN].registers[regI].name = arr[i].name;
                                        let regP = getList[regN].registers[regI].plugin.findIndex(regP => regP == plugin);
                                        if(regP===-1) {
                                            getList[regN].registers[regI].plugin.push(plugin);
                                        } else {

                                        }
                                    }
                                    }
                                }
                                resolve(true)
                                        }
                                    },(error => {
                                        return reject(false);
                                    }));
                            } else {
                                let regN = getList.findIndex(regN => regN.system == system);
                                if(regN===-1) {
                                    getList.push({system:system,registers:[]});
                                    for( var i = 0; i < arr.length; i=i+1){
                                        let regI = getList.findIndex(regI => regI.system == system);
                                        let newArr = arr[i];
                                        newArr.plugin = [plugin];
                                        getList[regI].registers.push(newArr);
                                    }
                                } else {
                                    for( var i = 0; i < arr.length; i=i+1){
                                    let regI = getList[regN].registers.findIndex(regI => regI.register == arr[i].register);
                                    if(regI===-1) {
                                        let newArr = arr[i];
                                        newArr.plugin = [plugin];
                                        getList[regN].registers.push(newArr);
                                    } else {
                                        if(getList[regN].registers[regI].topic===undefined) getList[regN].registers[regI].topic = arr[i].topic;
                                        if(getList[regN].registers[regI].name===undefined) getList[regN].registers[regI].name = arr[i].name;
                                        let regP = getList[regN].registers[regI].plugin.findIndex(regP => regP == plugin);
                                        if(regP===-1) {
                                            getList[regN].registers[regI].plugin.push(plugin);
                                        } else {

                                        }
                                    }
                                    }
                                }
                                resolve(true)
                            }
                                
                            }
                        },(error => {
                            checkRMU();
                            return reject(false);
                        }));
                        
                    } else {
                        checkRMU();
                        nibe.reqData(checkReg).then(data => {
                            if(data.data<-3276) {
                                checkRMU();
                                return reject(false);
                            } else {
                                systems[system] = true;
                                if(plugin=="fan") {
                                    nibe.reqData(hP.bs1_flow).then(data => {
                                        if(data.data<-3276) {
                                            return reject(false);
                                        } else {
                                            resolve(true)
                                        }
                                    },(error => {
                                        return reject(false);
                                    }));
                            } else {
                                resolve(true)
                            }
                            }
                        },(error => {
                            checkRMU();
                            return reject(false);
                        }));
                        
                    }
                } else {
                    checkRMU();
                    nibe.reqData(checkReg).then(data => {
                        if(data.data<-3276) {
                            checkRMU();
                            return reject(false);
                        } else {
                            systems[system] = true;
                            if(plugin=="fan") {
                                nibe.reqData(hP.bs1_flow).then(data => {
                                    if(data.data<-3276) {
                                        return reject(false);
                                    } else {
    
                                    }
                                },(error => {
                                    return reject(false);
                                }));
                        } else {
                            resolve(true)
                        }
                        }
                    },(error => {
                        checkRMU();
                        return reject(false);
                    }));
                    
                }
        })
    });
    return promise;
}
    async function updateData(hourly=false) {
        let timeNow = Date.now();
        /*
        Check emitters
        let events = nibeData.eventNames()
        console.log(JSON.stringify(events,null,2));
        for (const item of events) {
            let count = nibeData.listenerCount(item)
            console.log(`Eventname: ${item}, Count: ${count}`);
        }*/
        for (const item of getList) {
            const array = [];
            let result = {timestamp:timeNow};
            result.system = item.system;
            if(weatherOffset[item.system]===undefined) weatherOffset[item.system] = 0;
            if(indoorOffset[item.system]===undefined) indoorOffset[item.system] = 0;
            if(priceOffset[item.system]===undefined) priceOffset[item.system] = 0;
            result.indoorOffset = indoorOffset[item.system];
            result.weatherOffset = weatherOffset[item.system];
            result.priceOffset = priceOffset[item.system];
            for( var i = 0; i < item.registers.length; i++){
                if(item.registers[i].source!==undefined) {
                    if(item.registers[i].source=="mqtt") {
                        await nibe.getMQTTData(item.registers[i].register).then(atad => {
                            let data = Object.assign({}, atad);
                            let config = nibe.getConfig();
                            let sensor_timeout;
                            if(config.home===undefined) {
                                config.home = {};
                                nibe.setConfig(config);
                            }
                            if(config.home.sensor_timeout!==undefined && config.home.sensor_timeout!=="" && config.home.sensor_timeout!==0) {
                                sensor_timeout = data.timestamp+(config.home.sensor_timeout*60000);
                            } else if(config.home.sensor_timeout===0 || config.home.sensor_timeout===undefined || config.home.sensor_timeout==="") {
                                sensor_timeout = timeNow;
                            } else {
                                sensor_timeout = data.timestamp+(60*60000);
                            }
                            if(timeNow>sensor_timeout) {
                                sendError(text.extra_sensor,`${text.extra_sensor} ${item.registers[i].name} ${text.not_updated}`)
                            } else {
                                data.system = item.system;
                                data.timestamp = timeNow;
                                data.name = item.registers[i].name;
                                data.topic = item.registers[i].register;
                                result[item.registers[i].register] = data;
                                array.push(data)
                            }
                            
                        },(error => {
                            sendError(text.extra_sensor,`${text.extra_sensor} ${item.registers[i].name} ${text.no_values}`)
                        }));
                    } else if(item.registers[i].source=="tibber") {
                        console.log('Tibber Data request');
                    } else if(item.registers[i].source=="nibe") {
                            await getNibeData(item.registers[i].register).then(atad => {
                                let data = Object.assign({}, atad);
                                data.system = item.system;
                                data.name = item.registers[i].name;
                                data.topic = item.registers[i].topic;
                                result[item.registers[i].topic] = data;
                                array.push(data)
                            },(error => {
                                console.log(error)
                            }));
                    }
                }
            }
            runIndoor(result,array);
            runPrice(result,array);
            runRMU(result,array);
            if(hourly===true) {
                result.array = array;
                runWeather(result);
            } else {
                result.array = array;
                if(nibe.getConfig().weather['enable_'+item.system]===true) {
                    nibeData.emit('pluginWeather',result);
                }
            }
            nibeData.emit('updateGraph');
        }
      }
        const checkWind = (array,hours) => {
        var output = {};
        let config = nibe.getConfig();
        if(config.weather===undefined) {
            config.weather = {};
            nibe.setConfig(config);
        }
          if(config.weather.wind_enable!==undefined && config.weather.wind_enable===true) {
            
            var wind_speed_arr = [];
            var wind_gust_arr = [];
            var temp_arr = [];
            var feel_arr = [];
            var direction_arr = [];
            for( var o = 0; o < 49; o++){
                let timestamp = toTimestamp(array[o].validTime)
                let speed = array[o].parameters.find(speed => speed.name == "ws");
                let dir = array[o].parameters.find(dir => dir.name == "wd");
                let gust = array[o].parameters.find(gust => gust.name == "gust");
                let temp = array[o].parameters.find(temp => temp.name == "t");
                speed = speed.values[0];
                gust = gust.values[0];
                temp = temp.values[0];
                dir = dir.values[0];
                let direction = 0;
                let factor = 1;
                if(((1 <= dir) && (dir <= 45)) || ((315 <= dir) && (dir <= 360))) {
                    direction = -1;
                    if(config.weather.wind_factor_n===undefined) config.weather.wind_factor_n = 0; nibe.setConfig(config);
                    factor = config.weather.wind_factor_n;
                } else if(136 <= dir && dir <= 225) {
                    direction = -2;
                    if(config.weather.wind_factor_s===undefined) {config.weather.wind_factor_s = 0; nibe.setConfig(config);}
                    factor = config.weather.wind_factor_s;
                } else if(226 <= dir && dir <= 314) {
                    direction = -3;
                    if(config.weather.wind_factor_w===undefined) {config.weather.wind_factor_w = 0; nibe.setConfig(config);}
                    factor = config.weather.wind_factor_w;
                } else if(46 <= dir && dir <= 135) {
                    direction = -4;
                    if(config.weather.wind_factor_e===undefined) {config.weather.wind_factor_e = 0; nibe.setConfig(config);}
                    factor = config.weather.wind_factor_e;
                }
                let v = Math.pow(speed, 0.16);
                feel = Number((13.12+(0.6215*temp)-(13.956*v)+(0.48669*temp*v)).toFixed(2));
                if(feel>0) {
                    feel = Number((feel/factor).toFixed(2));
                    if(feel>temp) {
                        feel = temp;
                    }
                } else {
                    feel = Number((feel*factor).toFixed(2));
                    if(feel>temp) {
                        feel = temp;
                    }
                }
                if(speed<2 || temp>10 || speed>35 || direction===0) feel = temp;
                wind_speed_arr.push({x:timestamp,y:Number(speed)});
                wind_gust_arr.push({x:timestamp,y:Number(gust)});
                temp_arr.push({x:timestamp,y:Number(temp)});
                feel_arr.push({x:timestamp,y:feel});
                direction_arr.push({x:timestamp,y:direction});
                    if(o===hours) {
                        output.feel = feel;
                    }
            }
                wind_speed_arr.sort((a, b) => (a.x > b.x) ? 1 : -1)
                wind_gust_arr.sort((a, b) => (a.x > b.x) ? 1 : -1)
                temp_arr.sort((a, b) => (a.x > b.x) ? 1 : -1)
                feel_arr.sort((a, b) => (a.x > b.x) ? 1 : -1)
                direction_arr.sort((a, b) => (a.x > b.x) ? 1 : -1)
                output.graph = [
                    {
                        "series":["Vindhastighet","Byvind","Utomhustemp","Köldeffekt","Riktning"],
                        "data":[wind_speed_arr,wind_gust_arr,temp_arr,feel_arr,direction_arr],
                        "labels":["Vindhastighet","Byvind","Utomhustemp","Köldeffekt","Riktning"]
                    }];
          } else {
              output.feel = undefined;
              output.graph = [];
          }
            return output;
        }
    const runWeather = (val) => {
        nibe.log(`Startar Prognosreglering`,'weather','debug');
        let timeNow = Date.now();
        //var val = Object.assign({}, result);
        let config = nibe.getConfig();
        if(config.weather===undefined) {
            config.weather = {};
            nibe.setConfig(config);
        }
        if(config.weather!==undefined && config.weather['enable_'+val.system]===true) {
            let outside = val.outside.data;
            nibe.log(`Aktuell utomhustemperatur: ${outside}`,'weather','debug');
            let heatcurve = val['heatcurve_'+val.system].data;
            nibe.log(`Aktuell värmekurva: ${heatcurve}`,'weather','debug');
            let setOffset = val.weatherOffset;
            let lon = config.home.lon;
            let lat = config.home.lat;
            nibe.log(`Koordinater: (Latitud: ${config.home.lat}, Longitud: ${config.home.lon})`,'weather','debug');
            if(lon!==undefined && lat!==undefined && lon!="" && lat!="") {
                https.get(`https://opendata-download-metfcst.smhi.se/api/category/pmp3g/version/2/geotype/point/lon/${lon}/lat/${lat}/data.json`, (resp) => {
                    let data = '';
                    resp.on('data', (chunk) => {
                    data += chunk;
                    });
                    resp.on('end', () => {
                        if(resp.statusCode===200) {
                            let hours = config.home['hours_'+val.system];
                            let time = Number((Date.now()).toFixed())+(hours*3600000);
                            const astro = suncalc({lat:lat,lon:lon,timestamp:time})
                            var sunrise = toTimestamp(astro.sunrise)/1000;
                            var sunset = toTimestamp(astro.sunset)/1000;
                            var sunTime = Number((Date.now()/1000).toFixed())+(hours*3600);
                            let sun;
                            if(sunTime>sunrise && sunTime<sunset) {
                                nibe.log(`När prognosen infaller är det dag.`,'weather','debug');
                                sun = true;
                            } else {
                                nibe.log(`När prognosen infaller är det inte dag.`,'weather','debug');
                                sun = false;
                            }
                            data = JSON.parse(data);
                            let wind = checkWind(data.timeSeries,hours);
                            let windSet = wind.feel;
                            var tempPredicted = data.timeSeries[hours].parameters.find(tempPredicted => tempPredicted.name == "t");
                            var tempNow = data.timeSeries[0].parameters.find(tempNow => tempNow.name == "t");
                            var weatherPredicted = data.timeSeries[hours].parameters.find(weatherPredicted => weatherPredicted.name == "Wsymb2");
                            tempPredicted = tempPredicted.values[0];
                            weatherPredicted = Number(weatherPredicted.values[0]);
                            var sunFactor = 0;
                            if(config.weather.sun_enable!==undefined && config.weather.sun_enable===true) {
                                nibe.log(`Solfaktor aktiverad`,'weather','debug');
                                if(weatherPredicted===1 && sun===true) {
                                    if(config.weather.clear===undefined) { config.weather.clear = 0; nibe.setConfig(config); }
                                    sunFactor = config.weather.clear;
                                } else if(weatherPredicted===2 && sun===true) {
                                    if(config.weather.mostly_clear===undefined) { config.weather.mostly_clear = 0; nibe.setConfig(config); }
                                    sunFactor = config.weather.mostly_clear;
                                } else if(weatherPredicted===3 && sun===true) {
                                    if(config.weather.half_clear===undefined) { config.weather.half_clear = 0; nibe.setConfig(config); }
                                    sunFactor = config.weather.half_clear;
                                }
                                nibe.log(`Aktuell solfaktor är: ${sunFactor}`,'weather','debug');
                            }
                                    if(outside===undefined || heatcurve===undefined) {
                                        if(outside===undefined) nibe.log(`Saknar värde från utomhusgivare`,'weather','error');
                                        if(heatcurve===undefined) nibe.log(`Saknar värde från värmekurva`,'weather','error');
                                        return;
                                    }
                                    if(heatcurve===0) {
                                        nibe.log(`Prognosreglering fungerar inte med egen värmekurva.`,'weather','error');
                                        return;
                                    }
                                    if(config.weather.forecast_adjust===undefined) {
                                        config.weather.forecast_adjust = false;
                                        nibe.setConfig(config);
                                    }
                                    if(config.weather.forecast_adjust===true) {
                                        val.unfiltredTemp = {payload:tempPredicted,timestamp:toTimestamp(data.timeSeries[hours].validTime)};
                                        saveDataGraph('weather_unfilterd_'+val.system,toTimestamp(data.timeSeries[hours].validTime),tempPredicted,true)
                                        tempPredicted = Number(((outside-(tempNow.values[0]))+tempPredicted).toFixed(2));
                                        if(windSet!==undefined) windSet = Number(((outside-tempNow.values[0])+windSet).toFixed(2));
                                    }
                                    if(config.weather.wind_enable!==undefined && config.weather.wind_enable===true) {
                                        nibe.log(`Vindstyrning aktiverad. Köldeffekt: ${windSet} grader`,'weather','debug');
                                        setOffset = Number(((outside-windSet-sunFactor)*(heatcurve*1.2/10)/((heatcurve/10)+1)).toFixed(2));
                                    } else {
                                        setOffset = Number(((outside-tempPredicted-sunFactor)*(heatcurve*1.2/10)/((heatcurve/10)+1)).toFixed(2));
                                    }
                                    nibe.log(`Utför kurvjustering, värde: ${setOffset}`,'weather','debug');
                                    curveAdjust('weather',val.system,setOffset);
                                    val.windGraph = wind.graph;
                                    val.weatherOffset = setOffset;
                                    weatherOffset[val.system] = setOffset;
                                    val.predictedNow = {payload:tempNow.values[0],timestamp:toTimestamp(data.timeSeries[0].validTime)};
                                    val.predictedLater = {payload:tempPredicted,timestamp:toTimestamp(data.timeSeries[hours].validTime)};
                                    saveDataGraph('weather_forecast_'+val.system,toTimestamp(data.timeSeries[hours].validTime),tempPredicted,true);
                                    nibe.log(`Sparar värde för prognos. (${tempPredicted} grader)`,'weather','debug');
                                    saveDataGraph('weather_offset_'+val.system,timeNow,val.weatherOffset,true);
                                    nibe.log(`Sparar värde för kurvjustering. (${val.weatherOffset})`,'weather','debug');
                                    let inside;
                                    if(config.weather['sensor_'+val.system]!==undefined && config.weather['sensor_'+val.system]!=="") {
                                        let index = val.array.findIndex(i => i.name == config.weather['sensor_'+val.system]);
                                        if(index!==-1) {
                                            inside = val.array[index];
                                        }
                                    }
                                    if(inside===undefined) inside = val['inside_'+val.system];
                                    if(inside===undefined || inside.data<-3276) {
                                        nibe.log(`Ingen inomhusgivare vald eller felaktigt värde.`,'weather','debug');
                                        //server.sendError('Prognosreglering',`Inomhusgivare saknas (${data.system}).`);
                                    }
                                    val.weatherSensor = inside;
                                    if(inside===undefined) inside = val['inside_'+val.system];
                                    if(inside!==undefined && inside.data>-3276) {
                                        nibe.log(`Sparar värde för vald inomhusgivare (${inside.data} grader)`,'weather','debug');
                                        saveDataGraph('weather_sensor_'+val.system,timeNow,inside.data,true);
                                    }

                                    nibeData.emit('pluginWeather',val);
                        } else {
                            nibe.log(`Väderleverantör svarar inte, problem med uppkopplingen eller felaktigt angivna koordinater`,'weather','error');
                            if(weatherOffset[val.system]!==0) {
                                nibe.log(`Sätter kurvjustering till 0`,'weather','debug');
                                curveAdjust('weather',val.system,0);
                                weatherOffset[val.system] = 0;
                            }
                            saveDataGraph('weather_offset_'+val.system,timeNow,0,true);
                        }
                    });
                
                }).on("error", (err) => {
                    nibe.log(err.message,'weather','error');
                });
            } else {
                nibe.log(`Inga koordinater inlagda.`,'weather','error');
                if(weatherOffset[val.system]!==0) {
                    nibe.log(`Sätter kurvjustering till 0`,'weather','debug');
                    curveAdjust('weather',val.system,0);
                    weatherOffset[val.system] = 0;
                }
                saveDataGraph('weather_offset_'+val.system,timeNow,0,true);
            }
        } else {
            nibe.log(`Prognosreglering inte aktiverat`,'weather','debug');
            if(weatherOffset[val.system]!==0) {
                nibe.log(`Sätter kurvjustering till 0`,'weather','debug');
                curveAdjust('weather',val.system,0);
                weatherOffset[val.system] = 0;
            }
            saveDataGraph('weather_offset_'+val.system,timeNow,0,true);
        }
        
    }
    const indoorArray = [];
    const runIndoor = (data,array) => {
        var timeNow = Date.now();
        //let data = Object.assign({}, result);
        let conf = nibe.getConfig();
        let inside_enable = data['inside_enable_'+data.system];
        let inside;
        if(conf.indoor===undefined) {
            conf.indoor = {};
            nibe.setConfig(conf);
        }
        if((inside_enable!==undefined && inside_enable.data!==undefined && inside_enable.data===1) || (conf.indoor['enable_'+data.system]!==undefined && conf.indoor['enable_'+data.system]===true)) {
            if(conf.indoor['enable_'+data.system]!==undefined && conf.indoor['enable_'+data.system]===true) {
                if(conf.indoor['sensor_'+data.system]!==undefined && conf.indoor['sensor_'+data.system]!=="") {
                let index = array.findIndex(i => i.name == conf.indoor['sensor_'+data.system]);
                if(index!==-1) {
                    inside = array[index];
                }
            }
            }
        if(inside===undefined) inside = data['inside_'+data.system];
        if(inside===undefined || inside.data===undefined || inside.data<4) {
            sendError('Inomhusreglering',`Inomhusgivare saknas (${data.system}), avbryter...`);
            return;
        }
        data.indoorSensor = inside;
        saveDataGraph('indoor_sensor_'+data.system,timeNow,inside.data,true)
        let inside_set = data['inside_set_'+data.system];
        let factor = data['inside_factor_'+data.system];
        let dM = data.dM;
        let dMstart = data.dMstart;
        // Calculate setpoint accuracy
        if(inside!==undefined) {
            indoorArray.unshift({set:inside_set.data,act:inside.data});
            if(indoorArray.length>=2016) indoorArray.pop();
            let sum = 0;
            for (const arr of indoorArray) {
                sum = sum+(arr.act/arr.set)
            }
            let result = sum/(indoorArray.length);
            data.accuracy = result;
        }
        // Restore degree minutes if the inside conditions are good.
        if(conf.system.pump!=="F370" && conf.system.pump!=="F470") {
            if(conf.indoor.dm_reset_enable===true) {
                if(conf.indoor.dm_reset_value===undefined) {
                    conf.indoor.dm_reset_value = -200;
                    nibe.setConfig(conf);
                }
                if(conf.indoor.dm_reset_enable_stop===true && (inside.data - (Number(conf.indoor.dm_reset_stop_diff) || 0)) > inside_set.data) {
                    if(dM.data<(dMstart.data+conf.indoor.dm_reset_value)) {
                        nibe.setData(dM.register,100);
                    }
                } else if((inside.data - (Number(conf.indoor.dm_reset_slow_diff) || 0)) > inside_set.data) {
                    if(dM.data<(dMstart.data+conf.indoor.dm_reset_value)) {
                        nibe.setData(dM.register,dMstart.data);
                    }
                }
            }
        } else {
            // Non compatible heatpump
            if(conf.indoor.dm_reset_enable===true) {
                conf.indoor.dm_reset_enable = false;
                nibe.setConfig(conf);
            }
            if(conf.indoor.dm_reset_enable_stop===true) {
                conf.indoor.dm_reset_enable_stop = false;
                nibe.setConfig(conf);
            }
        }
            let setOffset = 0;
            if(conf.indoor['enable_'+data.system]!==undefined && conf.indoor['enable_'+data.system]===true) {
                setOffset = Number((((inside_set.data)-inside.data)*factor.data).toFixed(2));
                data.indoorOffset = setOffset;
                indoorOffset[data.system] = setOffset;
                curveAdjust('indoor',data.system,setOffset);
            } else {
                if(indoorOffset[data.system]!==0) {
                    indoorOffset[data.system] = 0;
                    curveAdjust('indoor',data.system,0);
                }
                data.indoorOffset = 0;
            }
            saveDataGraph('indoor_offset_'+data.system,timeNow,setOffset,true)
            nibeData.emit('pluginIndoor',data);
        } else {
            if(indoorOffset[data.system]!==0) {
                indoorOffset[data.system] = 0;
                curveAdjust('indoor',data.system,0);
            }
            data.indoorOffset = 0;
            saveDataGraph('indoor_offset_'+data.system,timeNow,0,true)
        }
    }
    const priceAdjustCurve = (dataIn) => {
        var data = Object.assign({}, dataIn);
        let level = data.price_level.data;
        let system = data.system;
        let inside = data.priceSensor;
        if(level!==undefined && level!==0) {
            let config = nibe.getConfig();
            
            if(config.price===undefined) {
                config.price = {};
                nibe.setConfig(config);
            }
            if(config.price['temp_low_'+system]===undefined) {
                config.price['temp_low_'+system] = 0;
                nibe.setConfig(config);
            }
            let hw_enable = config.price.hotwater_enable;
            let heat_enable = config.price['enable_heat_'+system];
            let temp_diff = Number(config.price['temp_low_'+system]) || 0;
            let tempAllowed = !config.price['enable_temp_'+system] || (
                inside !== undefined &&
                data['inside_set_'+system] !== undefined &&
                Number(inside.data) > (Number(data['inside_set_'+system].data) + temp_diff)
            );
            let hw_adjust;
            let heat_adjust = 0;
            if(level=="VERY_CHEAP") {
                if(hw_enable===true) hw_adjust = Number(config.price.hotwater_very_cheap);
                if(heat_enable===true && config.price['heat_very_cheap_'+system]!==undefined) heat_adjust = Number(config.price['heat_very_cheap_'+system]) || 0;
            } else if(level=="CHEAP") {
                if(hw_enable===true) hw_adjust = Number(config.price.hotwater_cheap);
                if(heat_enable===true && config.price['heat_cheap_'+system]!==undefined) heat_adjust = Number(config.price['heat_cheap_'+system]) || 0;
            } else if(level=="NORMAL") {
                if(hw_enable===true) hw_adjust = Number(config.price.hotwater_normal);
                if(heat_enable===true && config.price['heat_normal_'+system]!==undefined) heat_adjust = Number(config.price['heat_normal_'+system]) || 0;
            } else if(level=="EXPENSIVE") {
                if(hw_enable===true) hw_adjust = Number(config.price.hotwater_expensive);
                if(tempAllowed) {
                    if(heat_enable===true && config.price['heat_expensive_'+system]!==undefined) heat_adjust = Number(config.price['heat_expensive_'+system]) || 0;
                    if(config.system.pump!=="F370" && config.system.pump!=="F470") {
                        if(heat_adjust!==0 && data.dM && data.dMstart) {
                            if(data.dM.data<data.dMstart.data+(-100)) {
                                nibe.setData(hP['dM'],(data.dMstart.data/2));
                            }
                        }
                    }
                }
            } else if(level=="VERY_EXPENSIVE") {
                if(hw_enable===true) hw_adjust = Number(config.price.hotwater_very_expensive);
                if(heat_enable===true && tempAllowed) {
                    if(config.price['heat_very_expensive_'+system]!==undefined) heat_adjust = Number(config.price['heat_very_expensive_'+system]) || 0;
                    if(config.system.pump!=="F370" && config.system.pump!=="F470") {
                        if(heat_adjust!==0 && data.dM && data.dMstart) {
                            if(data.dM.data<data.dMstart.data+(-100)) {
                                nibe.setData(hP['dM'],(data.dMstart.data/2));
                            }
                        }
                    }
                }
            }
            data.priceOffset = heat_adjust;
            priceOffset[system] = heat_adjust;
            curveAdjust('price',system,heat_adjust);
            if(hw_adjust!==undefined) {
                nibe.reqData(hP.hw_mode).then(result => {
                    if(result.raw_data!==hw_adjust) nibe.setData(hP.hw_mode,hw_adjust);
                },(error => {
                    console.log(error)
                }))
            }
        } else {
            sendError('Elprisreglering',`Kunde ej hämta prisnivå från värmepumpen.`);
            if(priceOffset[system]!==0) {
                priceOffset[system] = 0;
                curveAdjust('price',system,0);
            }
            
        }
    }
    let nibeGraph = [];
    let nibeGraphAdjust = [];
    function nibeBuildGraph(data,system) {
        if(data.price_level.raw_data!==0) {
            if(nibeGraph.length>600) nibeGraph.shift();
            if(nibeGraphAdjust.length>600) nibeGraphAdjust.shift();
            let config = nibe.getConfig();
            if(config.price===undefined) {
                config.price = {};
                nibe.setConfig(config);
            }
            let heat_enable = config.price['enable_heat_'+system];
            var heat_adjust = 0;
            if(data.price_level.data=="CHEAP") {
                if(heat_enable!==undefined && heat_enable===true) if(config.price['heat_cheap_'+system]!==undefined) heat_adjust = config.price['heat_cheap_'+system];
            } else if(data.price_level.data=="NORMAL") {
                if(heat_enable!==undefined && heat_enable===true) if(config.price['heat_normal_'+system]!==undefined) heat_adjust = config.price['heat_normal_'+system];
            } else if(data.price_level.data=="EXPENSIVE") {
                if(heat_enable!==undefined && heat_enable===true) if(config.price['heat_expensive_'+system]!==undefined) heat_adjust = config.price['heat_expensive_'+system];
            }
            nibeGraph.push({x:data.price_current.timestamp,y:Number(data.price_current.data)});
            nibeGraphAdjust.push({x:data.price_current.timestamp,y:Number(heat_adjust)})
            nibeGraph.sort((a, b) => (a.x > b.x) ? 1 : -1)
            nibeGraphAdjust.sort((a, b) => (a.x > b.x) ? 1 : -1)
            var sendArray = [
                {
                    "series":["Pris","Kurvjustering"],
                    "data":[nibeGraph,nibeGraphAdjust],
                    "labels":["Pris","Kurvjustering"]
                }];
            let result = {values:sendArray,system:system};
            return result;
        } else {
            let result = {values:[],system:system};
            return result;
        }
        
    }
    function tibberBuildGraph(tibber,system) {
        let config = nibe.getConfig();
        if(config.price===undefined) {
            config.price = {};
            nibe.setConfig(config);
        }
        return buildPriceGraph(tibber.data.viewer.homes[0].currentSubscription.priceInfo, config.price, system);
    }
    async function runPrice(data,array) {
        //let data = Object.assign({}, result);
        let config = nibe.getConfig();
        if(config.price===undefined) {
            config.price = {};
            nibe.setConfig(config);
        }
        let inside;
        
        if(config.price['sensor_'+data.system]!==undefined && config.price['sensor_'+data.system]!=="") {
            let index = array.findIndex(i => i.name == config.price['sensor_'+data.system]);
            if(index!==-1) {
                inside = array[index];
            }
        }
        data.priceSensor = inside;
        if(config.price!==undefined && config.price.enable===true) {
            if(config.price.source=="tibber") {
                const fetchPrices = elprisToken.test(config.price.token) ? getElprisData : getTibberData;
                await fetchPrices().then(result => {
                    data.tibber = result;
                    const currentPrice = result.data.viewer.homes[0].currentSubscription.priceInfo.current;
                    const effectiveLevel = buildPriceGraph.resolvePriceLevel(currentPrice.energy, currentPrice.level, config.price);
                    data.price_current = {};
                    data.price_current.data = Number((currentPrice.energy*100).toFixed(2))
                    data.price_current.raw_data = Number((currentPrice.energy*100).toFixed(2))
                    data.price_level = {};
                    data.price_level.data = effectiveLevel;
                    data.price_level.raw_data = effectiveLevel;
                    priceAdjustCurve(data)
                    nibeData.emit('pluginPrice',data);
                    nibeData.emit('pluginPriceGraph',tibberBuildGraph(result,data.system));
                },(reject => {
                    console.log(reject)
                }));
            } else if(config.price.source=="nibe") {
                data.price_level = await getNibeData(hP['price_level']);
                data.price_enable = await getNibeData(hP['price_enable']);
                priceAdjustCurve(data)
                data.price_current = await getNibeData(hP['price_current']);
                nibeData.emit('pluginPriceGraph',nibeBuildGraph(data,data.system));
                nibeData.emit('pluginPrice',data);
            }
        } else if(priceOffset[data.system] !== undefined && priceOffset[data.system] !== 0) {
            priceOffset[data.system] = 0;
            curveAdjust('price', data.system, 0);
        }
    }
    const sendError = (from,message) => {
        let data = {from:from,message:message};
        nibeData.emit('fault',data);
    };
    const elprisToken = /^elpris:(SE[1-4])$/i;
    const elprisCache = {};
    const elprisLevel = (energy,avg) => {
        // elprisetjustnu has no price level, so levels are relative to the day's average
        if(avg<=0) return energy<=0 ? 'VERY_CHEAP' : 'NORMAL';
        const ratio = energy/avg;
        if(ratio<0.5) return 'VERY_CHEAP';
        if(ratio<0.9) return 'CHEAP';
        if(ratio<=1.1) return 'NORMAL';
        if(ratio<=1.5) return 'EXPENSIVE';
        return 'VERY_EXPENSIVE';
    };
    // Node 12 ignores HTTPS_PROXY, so HTTPS is tunnelled with CONNECT when it is set.
    const elprisGet = (options, onResponse, onError) => {
        const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
        if(proxy===undefined) return https.get(options, onResponse).on('error', onError);
        const via = new URL(proxy);
        http.request({host:via.hostname,port:via.port,method:'CONNECT',path:`${options.hostname}:${options.port}`}).on('connect', (res, socket) => {
            if(res.statusCode!==200) {
                socket.destroy();
                return onError(`Proxy ${res.statusCode}`);
            }
            const tunnel = new https.Agent();
            tunnel.createConnection = () => tls.connect({socket:socket,servername:options.hostname});
            https.get({...options,agent:tunnel}, onResponse).on('error', onError);
        }).on('error', onError).end();
    };
    const fetchElprisDay = (area,day) => {
        const key = area+'_'+day;
        const cached = elprisCache[key];
        if(cached!==undefined && Date.now()-cached.fetchedAt<15*60000) return Promise.resolve(cached.data);
        const path = `/api/v1/prices/${day.slice(0,4)}/${day.slice(5,7)}-${day.slice(8,10)}_${area}.json`;
        return new Promise((resolve,reject) => {
            elprisGet({hostname:'www.elprisetjustnu.se',port:443,path:path}, (res) => {
                let data = "";
                res.on('data', (d) => {
                    data += d;
                })
                res.on('end', () => {
                    if(res.statusCode===404) {
                        elprisCache[key] = {data:[],fetchedAt:Date.now()};
                        return resolve([]);
                    }
                    if(res.statusCode!==200) return reject(`Status ${res.statusCode}`);
                    try {
                        const rows = JSON.parse(data);
                        elprisCache[key] = {data:rows,fetchedAt:Date.now()};
                        resolve(rows);
                    } catch(err) {
                        reject('Ogiltigt svar');
                    }
                });
            }, (error) => {
                reject(error.message || error);
            });
        });
    };
    const mapElprisDay = (rows) => {
        const avg = rows.reduce((sum,r) => sum+r.SEK_per_kWh,0)/(rows.length||1);
        return rows.map(r => ({startsAt:r.time_start,endsAt:r.time_end,total:r.SEK_per_kWh,energy:r.SEK_per_kWh,tax:0,level:elprisLevel(r.SEK_per_kWh,avg)}));
    };
    const stockholmParts = (date) => {
        // Node 12 small-icu ignores the sv-SE locale, so read the date parts explicitly.
        const parts = {};
        new Intl.DateTimeFormat('en-US',{timeZone:'Europe/Stockholm',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).formatToParts(date).forEach(p => { parts[p.type] = p.value; });
        return parts;
    };
    const getElprisData = (token = nibe.getConfig().price.token) => {
        const area = elprisToken.exec(token)[1].toUpperCase();
        const now = stockholmParts(new Date());
        const today = `${now.year}-${now.month}-${now.day}`;
        const tomorrow = new Date(Date.UTC(+now.year,+now.month-1,+now.day+1)).toISOString().slice(0,10);
        return Promise.all([fetchElprisDay(area,today),fetchElprisDay(area,tomorrow).catch(() => [])]).then(([todayRows,tomorrowRows]) => {
            const todayPrices = mapElprisDay(todayRows);
            const tomorrowPrices = mapElprisDay(tomorrowRows);
            const nowMs = Date.now();
            const current = todayPrices.concat(tomorrowPrices).find(p => Date.parse(p.startsAt)<=nowMs && nowMs<Date.parse(p.endsAt));
            if(current===undefined) return Promise.reject('Inget aktuellt pris');
            nibeData.emit('pluginPriceSource',{active:true,area:area,updated:`${String(Number(now.hour)%24).padStart(2,'0')}:${now.minute}`,count:todayPrices.length+tomorrowPrices.length});
            return {data:{viewer:{homes:[{currentSubscription:{status:'ACTIVE',priceInfo:{today:todayPrices,tomorrow:tomorrowPrices,current:current}}}]}}};
        }).catch(error => {
            nibeData.emit('pluginPriceSource',{active:false,area:area,error:String(error)});
            sendError('Elpris',`Kunde inte hämta elpriser för ${area}.`);
            return Promise.reject(error);
        });
    };
    const getTibberData = () => {
        const promise = new Promise((resolve,reject) => {
        let config = nibe.getConfig();
        if(config.price===undefined) {
            config.price = {};
            nibe.setConfig(config);
        }
            if(config.price.token!==undefined && config.price.token!=="") {
                let data = "";
                let token = config.price.token;
                const request = JSON.stringify({
                    query: "{\
                        viewer {\
                          homes {\
                            currentSubscription {\
                              status\
                              priceInfo {\
                                today{\
                                  startsAt\
                                  total\
                                  energy\
                                  level\
                                  tax\
                                }\
                                current{\
                                  total\
                                  energy\
                                  level\
                                  tax\
                                  startsAt\
                                }\
                                tomorrow {\
                                  startsAt\
                                  total\
                                  level\
                                  energy\
                                  tax\
                                }\
                              }\
                            }\
                            consumption(resolution: HOURLY, last: 48) {\
                              nodes {\
                                from\
                                to\
                                consumption\
                                consumptionUnit\
                              }\
                            }\
                          }\
                        }\
                      }"
                    });
                  const options = {
                    hostname: 'api.tibber.com',
                    port: 443,
                    path: '/v1-beta/gql',
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${token}`,
                        'Content-Type': 'application/json'
                    }
                  };
                  
                  const req = https.request(options, (res) => {
                  
                    res.on('data', (d) => {
                            data += d;
                        
                    })
                    res.on('end', () => {
                        if(res.statusCode===200) {
                            resolve(JSON.parse(data))
                        } else {
                            sendError('Tibber',`Ej kontakt med servern`);
                            reject('No contact with server')
                        }
                        
                    });
                  })
                    
                  req.on('error', (error) => {
                    console.error(error)
                  })
                  
                  req.write(request)
                  req.end()
            } else {
                sendError('Tibber',`Token är inte giltigt.`);
                reject('No token')
            }
    });
    return promise;
    }
    let hwSavedTemp = [];
    let hwTargetValue;
    async function hotwaterPlugin() {
        let time = Date.now();
        let hwTriggerTemp;
        let config = nibe.getConfig();
        if(config.hotwater===undefined) {
            config.hotwater = {};
            nibe.setConfig(config);
        }
        let hwON;
        let bt6;
        let bt7;
        let hwMode;
        let hwStartTemp;
        let hwStopTemp;
        let data = {};
        if(config.hotwater.enable_autoluxury===true || config.hotwater.enable_hw_priority===true) {      
            hwON = await getNibeData(hP['startHW']);
            bt6 = await getNibeData(hP['bt6']);
            bt7 = await getNibeData(hP['bt7']);
            hwMode = await getNibeData(hP['hw_mode']);
            hwStopTemp = await getNibeData(hP['hw_stop_'+hwMode.raw_data]);
            data.bt6 = bt6;
            data.bt7 = bt7;
            data.hwMode = hwMode;
            hwStopTemp.data = hwStopTemp.data-1;
            data.hwStopTemp = hwStopTemp;
            saveDataGraph('hw_stop_temp',time,hwStopTemp.data,true);
            data.hwON = hwON;
        }
        if(config.hotwater.enable_autoluxury===true) {
            //if(hwON===undefined) {
            //    sendError('Varmvattenreglering',`Virtuell RMU ej aktiverad.`);
            //}
            let difference = Number(config.hotwater.diff);
            let diff_time = Number(config.hotwater.time);
            hwSavedTemp.unshift(bt6.data);
            //console.log(`Saving BT6 value, ${bt6.data} °C`)
            if(hwSavedTemp.length>=diff_time) {
                //console.log(JSON.stringify(hwSavedTemp));
                if(hwSavedTemp.length>diff_time) {
                    hwSavedTemp.splice(diff_time,hwSavedTemp.length);
                }
                hwTriggerTemp = hwSavedTemp.pop()
                hwTriggerTemp = hwTriggerTemp-difference;
            } else {
                //console.log(JSON.stringify(hwSavedTemp));
                hwTriggerTemp = hwSavedTemp[hwSavedTemp.length-1]
                hwTriggerTemp = hwTriggerTemp-difference;
            }
            hwTriggerTemp = Number(hwTriggerTemp.toFixed(2));
            //console.log(bt6.data+"<"+hwTriggerTemp)
            let hw_target_temp;
            if(hwON.raw_data!==4) {
                //if((clock>=config.hotwater.priority_time_start1 && clock<config.hotwater.priority_time_stop1) || clock>=config.hotwater.priority_time_start2) {
                    if(bt6.data<=hwTriggerTemp) {
                        hwTargetValue = hwTriggerTemp+difference-5;
                        hwTargetValue = Number(hwTargetValue.toFixed(2));
                        hw_target_temp = hwTargetValue;
                        //console.log(`Huge hotwater load. BT6 target value: ${hwTargetValue} °C, BT6 actual: ${bt6.data} °C`);
                        nibe.setData(hP['startHW'],4);
                    } else {
                        //console.log('Not huge hotwater load')
                    }
                //}
                
            } else {
                //console.log('Hotwater is already running luxury');
                if(hwTargetValue!==undefined) {
                    //console.log(`BT6 target value: ${hwTargetValue} °C, BT6 actual: ${bt6.data} °C`);
                    if(bt6.data>=hwTargetValue || bt6.data>=hwStopTemp.data) {
                        //console.log(`BT6 target (${hwTargetValue} °C) reached, BT6 actual: ${bt6.data} °C`);
                        hwTargetValue = undefined;
                        nibe.setData(hP['startHW'],0);
                    } else {
                        //console.log('Target temperature not reached yet.')
                    }
                }
            }
            if(hwTargetValue===undefined) {
                hw_target_temp = bt6.data;
            }
            data.hwTriggerTemp = hwTriggerTemp;
            data.hwTargetValue = hw_target_temp;

            saveDataGraph('hw_trigger_temp',time,hwTriggerTemp,true);
            saveDataGraph('hw_target_temp',time,hw_target_temp,true);
            nibeData.emit('pluginHotwaterAutoLuxury',data);
        }
        if(config.hotwater.enable_hw_priority===true) {
            hwStartTemp = await getNibeData(hP['hw_start_'+hwMode.data]);
            hwStartTemp.timestamp = time;
            if(hwON.raw_data!==4) {
                if(bt7.data<=hwStartTemp.data) {
                    //console.log(`Start HW priority. BT7 target value: ${hwStopTemp.data} °C, BT7 actual: ${bt7.data} °C`);
                    nibe.setData(hP['startHW'],4);
                } else {
                    //console.log('Not starting HW priority')
                }
            } else {
                //console.log('Hotwater is already running luxury');
                    //console.log(`BT7 target value: ${hwStopTemp.data} °C, BT7 actual: ${bt7.data} °C`);
                    if(bt7.data>=hwStopTemp.data && hwTargetValue===undefined) {
                        //console.log(`BT7 target (${hwStopTemp.data} °C) reached, BT7 actual: ${bt7.data} °C`);
                        nibe.setData(hP['startHW'],0);
                    } else {
                        //console.log('Target temperature not reached yet.')
                    }
            }
            data.hwStartTemp = hwStartTemp;
            saveDataGraph('hw_start_temp',time,hwStartTemp.data,true);
            nibeData.emit('pluginHotwaterPriority',data);
        }
        
    }
let fan_mode;
let flow_set;
let last_flow_set;
let flow_saved;
let fan_saved;
let fan_filter_normal_eff;
let fan_filter_low_eff;
let filter_eff;
let dMboost = false;
let co2boost = false;
async function runFan() {
    async function checkBoost(data) {
        const promise = new Promise(async function (resolve,reject) {
        let config = nibe.getConfig();
        if(config.fan.enable_dm_boost!==undefined && config.fan.enable_dm_boost===true && config.system.pump!=="F370" && config.system.pump!=="F470") {
        data.dMadd = await getNibeData(hP['dMadd']);
        data.dMstart = await getNibeData(hP['dMstart']);
        data.dM = await getNibeData(hP['dM']);
            nibe.log(`Luftflödes boost vid låga gradminuter aktiverat.`,'fan','debug');
            if(config.fan.dm_boost_start===undefined || config.fan.dm_boost_start=="" || config.fan.dm_boost_start===0) {
                config.fan.dm_boost_start = 300;
                nibe.setConfig(config);
                nibe.log(`Inget standard värde för boosting, ställer 300 gradminuter som diff.`,'fan','debug');
            }
        let boost = (data.dMstart.data-data.dMadd.data)+config.fan.dm_boost_start;
        nibe.log(`Boostvärde: ${boost}`,'fan','debug');
        if(boost>(data.dMstart.data-100)) {
            reject(new Error(`Startvärde för boost ligger för nära gradminuter vid start av kompressor, ${boost}>${data.dMstart.data-100}`))
        } else {
            if(data.dM.data<boost) {
                nibe.log(`Gradminuter under gränsvärde för boost: ${boost}, Gradminuter: ${data.dM.data}`,'fan','debug');
                if(data.alarm.raw_data!==183) {
                    if(config.fan.dm_boost_value!==undefined && config.fan.dm_boost_value!=="" && config.fan.dm_boost_value!==0) {
                        if(fan_mode!='dMboost') {
                            fan_mode = 'dMboost'
                            dMboost = true;
                        }
                        resolve(true)
                    } else {
                        reject(new Error('Inget boostvärde angivet'))
                    }
                } else {
                    nibe.log(`Gradminutboost uppfylld, men avfrostning pågår.`,'fan','debug');
                    reject();
                }
            } else if(data.dM.data>(boost+50)) {
                dMboost = false;
                nibe.log(`Gradminuter över gränsvärde för boost: ${boost+50}, Gradminuter: ${data.dM.data}`,'fan','debug');
                reject();
            } else {
                if(fan_mode=='dMboost') {
                    nibe.log(`Gradminuter under gränsvärde för boost, på väg mot stopp: ${boost}, Gradminuter: ${data.dM.data}`,'fan','debug');
                    resolve(true)
                } else {
                    dMboost = false;
                    nibe.log(`Gradminuter över gränsvärde för boost: ${boost}, Gradminuter: ${data.dM.data}`,'fan','debug');
                    reject();
                }
            }
        }
    } else {
        dMboost = false;
        nibe.log(`Luftflödes boost vid låga gradminuter ej aktiverat.`,'fan','debug');
        reject();
    }
    });
    return promise;
    }
    let config = nibe.getConfig();
    var data = {};
    var timeNow = Date.now();
    if(config.fan===undefined) { config.fan = {}; nibe.setConfig(config); }
    if(config.home.inside_sensors===undefined) { config.home.inside_sensors = []; nibe.setConfig(config); }
    if(config.fan.enable!==true) {
        // Function turned off, stopping.
        return;
    }
    data.temp_fan_speed = await getNibeData(hP['fan_mode']);
    if(data.temp_fan_speed===undefined) {
        nibe.log('Ingen data från fläktforceringsregister. Avbryter...','fan','error');
        return;
    }
    
    data.co2Sensor;
    data.fan_speed = await getNibeData(hP['fan_speed']);
    data.bs1_flow = await getNibeData(hP['bs1_flow']);
    // Check if bug with saving 0% resolves if(flow_set===undefined) flow_set = data.bs1_flow.raw_data;
    data.alarm = await getNibeData(hP['alarm']);
    data.evaporator = await getNibeData(hP['evaporator']);
    data.cpr_set = await getNibeData(hP['cpr_set']);
    
    if(config.fan.enable_co2===true) {
    if(config.fan.sensor===undefined || config.fan.sensor=="Ingen") {
        nibe.log('CO2 givare inte vald.','fan','error');
    } else {
        let index = config.home.inside_sensors.findIndex(i => i.name == config.fan.sensor);
        if(index!==-1) {
            nibe.log('CO2 givare hittad.\n'+JSON.stringify(data.co2Sensor,null,2),'fan','debug');
            data.co2Sensor = Object.assign({}, config.home.inside_sensors[index]);
        } else {
            nibe.log('CO2 givare inte hittad.','fan','debug');
        }
    }
    if(data.co2Sensor!==undefined) {
        if(data.co2Sensor.source=="mqtt") {
            await nibe.getMQTTData(data.co2Sensor.register).then(atad => {
                let result = Object.assign({}, atad);
                nibe.log('Data från CO2 givare\n'+result,'fan','debug');
                let sensor_timeout;
                if(config.home.sensor_timeout!==undefined && config.home.sensor_timeout!=="") {
                    sensor_timeout = result.timestamp+(config.home.sensor_timeout*60000);
                    nibe.log('Timeout vald för sensor, tid:'+config.home.sensor_timeout+" minuter",'fan','debug');
                } else if(config.home.sensor_timeout===0) {
                    sensor_timeout = timeNow;
                    nibe.log('Timeout är avvaktiverad för sensor','fan','debug');
                } else {
                    sensor_timeout = result.timestamp+(60*60000);
                    nibe.log('Timeout ej vald, sätter standard tid 60 minuter','fan','debug');
                }
                if(timeNow>sensor_timeout) {
                    nibe.log(`CO2 givare ${data.co2Sensor.name} har inte uppdaterats. Ignorerar.`,'fan','error');
                } else {
                    nibe.log(`CO2 givare ${data.co2Sensor.name} värde:${result}`,'fan','debug');
                    data.co2Sensor.data = result;
                    data.co2Sensor.data.timestamp = timeNow;
                    saveDataGraph('fan_co2Sensor',timeNow,data.co2Sensor.data.data,true)
                }
                
            },(error => {
                nibe.log(`CO2 givare ${data.co2Sensor.name} har inga värden än.`,'fan','error');
            }));
        } else if(data.co2Sensor.source=="tibber") {
            console.log('Tibber Data request');
        }
    }
}
    // Check if co2 wants boosting
        if(config.fan.enable_co2===true && config.fan.enable_high) {
            if(data.alarm.raw_data!==183) {
                nibe.log(`CO2 boosting aktiverad`,'fan','debug');
                if(config.fan.high_co2_limit===undefined || config.fan.high_co2_limit=="" || config.fan.high_co2_limit===0) {
                    nibe.log(`Inget standard värde för boosting, ställer in 1000 ppm`,'fan','debug');
                    config.fan.high_co2_limit = 1000;
                    nibe.setConfig(config);
                }
                data.high_co2_limit = config.fan.high_co2_limit;
                saveDataGraph('fan_high_co2_limit',timeNow,config.fan.high_co2_limit,true);
                if(data.co2Sensor!==undefined && data.co2Sensor.data!==undefined) {
                    data.co2Sensor.data.data = Number(data.co2Sensor.data.data);
                    if(data.co2Sensor.data.data>config.fan.high_co2_limit) {
                        nibe.log(`CO2 givares värde (${data.co2Sensor.data.data}) över gränsvärde ${config.fan.high_co2_limit}`,'fan','debug');
                        if(config.fan.speed_high!==undefined && config.fan.speed_high!="" && config.fan.speed_high!==0) {
                            if(fan_mode!='co2boost') {
                                fan_mode = 'co2boost'
                                co2boost = true;
                            }
                            flow_set = config.fan.speed_high;
                            nibe.log(`Ställer in högt luftflöde: ${config.fan.speed_high} m3/h`,'fan','debug');
                            dMboost = false;
                        } else {
                            nibe.log(`Inget luftflöde valt för boosting.`,'fan','error');
                        }
                    } else {
                        nibe.log(`CO2 givares värde (${data.co2Sensor.data.data}) under gränsvärde ${config.fan.high_co2_limit}`,'fan','debug');
                        if(fan_mode==='co2boost') {
                            fan_mode = undefined;
                            co2boost = false;
                            flow_saved = undefined;
                        }
                    }
                } else {
                    nibe.log(`Inget värde på CO2 givare`,'fan','error');
                    if(fan_mode==='co2boost') {
                        fan_mode = undefined;
                        co2boost = false;
                    }
                }
            } else {
                nibe.log(`Avfrostning pågår. Avvaktar.`,'fan','debug');
            }
    } else {
        nibe.log(`CO2 boosting ej aktiverad.`,'fan','debug');
        if(fan_mode==='co2boost') {
            fan_mode = undefined;
            co2boost = false;
        }
    }
    if(fan_mode!=="co2boost") {
        co2boost = false;
        await checkBoost(data).then(result => {
            nibe.log(`Villkor för gradminutboosting uppfyllda.`,'fan','debug');
            flow_set = config.fan.dm_boost_value;
            
        },(err => {
            if(err) {
                nibe.log(err,'fan','error');
            } else {
                if(config.fan.enable_low===true && data.cpr_set.raw_data<config.fan.low_cpr_freq) {
                    nibe.log(`Kompressorfrekvens under gränsvärde`,'fan','debug');
                    if(data.alarm.raw_data!==183) {
                        if(config.fan.enable_co2===true) {
                            nibe.log(`CO2 styrning aktiverad.`,'fan','debug');
                            if(data.co2Sensor!==undefined && data.co2Sensor.data!==undefined) {
                                nibe.log(`Värde finns från CO2 givare`,'fan','debug');
                                data.co2Sensor.data.data = Number(data.co2Sensor.data.data);
                                if(config.fan.low_co2_limit===undefined || config.fan.low_co2_limit=="" || config.fan.low_co2_limit===0) {
                                    config.fan.low_co2_limit = 800;
                                    nibe.setConfig(config);
                                    nibe.log(`Inget standard värde för CO2 valt, sätter 800 ppm.`,'fan','debug');
                                }
                                data.low_co2_limit = config.fan.low_co2_limit;
                                saveDataGraph('fan_low_co2_limit',timeNow,config.fan.low_co2_limit,true);
                                if(data.co2Sensor.data.data<config.fan.low_co2_limit) {
                                    if(fan_mode=="low") {
                                        flow_set = config.fan.speed_low;
                                        nibe.log(`CO2 givares värde (${data.co2Sensor.data.data}) ppm under gränsvärde för att kunna forcera låg fläkthastighet (${config.fan.low_co2_limit} ppm)`,'fan','debug');
                                    } else {
                                        if(fan_mode==="normal") {
                                            fan_saved = data.fan_speed.raw_data;
                                            nibe.log(`Sparar fläkthastighet vid första upptäckt av låg frekvens med CO2, värde: ${fan_saved}%`,'fan','debug');
                                        }
                                        fan_mode = "low";
                                    }
                                } else {
                                    if(fan_mode=="normal") {
                                        flow_set = config.fan.speed_normal;
                                        nibe.log(`CO2 givares värde (${data.co2Sensor.data.data}) ppm över gränsvärde för att kunna forcera låg fläkthastighet (${config.fan.low_co2_limit} ppm)`,'fan','debug');
                                    } else {
                                        fan_mode = "normal";
                                        nibe.log(`CO2 givares värde (${data.co2Sensor.data.data}) ppm över gränsvärde men avvaktar en cykel (${config.fan.low_co2_limit} ppm`,'fan','debug');
                                    }
                                }
                            } else {
                                    nibe.log(`Inget värde på CO2 givare, ställer in normalt luftflöde: ${config.fan.speed_normal} m3/h`,'fan','debug');
                                    flow_set = config.fan.speed_normal;
                                    fan_mode = "normal";                            
                            }
                        } else {
                            nibe.log(`CO2 styrning ej aktiverad`,'fan','debug');
                            if(config.fan.speed_low!==undefined && config.fan.speed_low!=="" && config.fan.speed_low!==0) {
                                if(fan_mode=="low") {
                                    flow_set = config.fan.speed_low;
                                    nibe.log(`Ställer in lågt luftflöde: ${config.fan.speed_low} m3/h`,'fan','debug');
                                } else {
                                    if(fan_mode==="normal") {
                                        fan_saved = data.fan_speed.raw_data;
                                        nibe.log(`Sparar fläkthastighet vid första upptäckt av låg frekvens, värde: ${fan_saved}%`,'fan','debug');
                                    }
                                    fan_mode = "low";
                                }
                            } else {
                                nibe.log(`Inget värde på lågt luftflöde`,'fan','debug');
                            }
                        }
                    } else {
                        nibe.log(`Avfrostning pågår, avvaktar.`,'fan','debug');
                    }
                } else {
                        if(fan_mode=="low") {
                            nibe.log(`Kompressorfrekvens över gränsvärde och föregående läge var låg frekvens.`,'fan','debug');
                            if(data.alarm.raw_data!==183) {
                                if(fan_saved!==undefined) {
                                    nibe.setData(hP.fan_speed,fan_saved);
                                    data.fan_speed.raw_data = fan_saved;
                                    nibe.log(`Återställer fläkthastighet (${fan_saved}%)`,'fan','debug');
                                }
                                flow_set = config.fan.speed_normal;
                                fan_mode = "normal";
                                nibe.log(`Ställer in normalt luftflöde: ${config.fan.speed_normal} m3/h`,'fan','debug');
                            } else {
                                nibe.log(`Avfrostning pågår, avvaktar, sparad fläkthastighet (${fan_saved}%)`,'fan','debug');
                            }
                        } else {
                            nibe.log(`Villkor uppfyllda för normalt luftflöde: ${config.fan.speed_normal} m3/h`,'fan','debug');
                            if(data.alarm.raw_data!==183) {
                                flow_set = config.fan.speed_normal;
                                fan_mode = "normal";
                                nibe.log(`Ställer in normalt luftflöde: ${config.fan.speed_normal} m3/h`,'fan','debug');
                            } else {
                                nibe.log(`Avfrostning pågår, avvaktar...`,'fan','debug');
                            }
                        }
                }
            }
        }));
    }
    
    
    // Start regulating only if not defrosting and vented air is above freezing temperatures.
    if(dMboost===true || co2boost===true || (data.alarm.raw_data!==183 && data.evaporator.raw_data>0 && data.temp_fan_speed!==undefined && data.temp_fan_speed.raw_data===0)) {
        const numericFlowSet = Number(flow_set);
        if(flow_set===undefined || isNaN(numericFlowSet)) {
            nibe.log(`Inget börvärde på flöde, avvaktar...`,'fan','error');
            return;
        }
        flow_set = numericFlowSet;
        if(flow_set<100) {
            nibe.log(`För lågt luftflöde inställt, avbryter.`,'fan','error');
            return;
        }
        if(last_flow_set !== flow_set) {
            flow_saved = undefined;
            last_flow_set = flow_set;
        }
        nibe.log(`Villkor uppfyllda för reglering av flöde.`,'fan','debug');
        nibe.log(`Flowset: ${flow_set}, Flöde: ${data.bs1_flow.raw_data}, Flowsaved: ${flow_saved}`,'fan','debug');
        if(data.bs1_flow.raw_data>(flow_set+25)) {
            const nextSpeed = Math.max(0, data.fan_speed.raw_data - 2);
            nibe.log(`Luftflöde långt över börvärde: ${flow_set}, Flöde: ${data.bs1_flow.raw_data} m3/h, -2% (${nextSpeed}%)`,'fan','debug');
            if(data.fan_speed.raw_data>0) nibe.setData(hP.fan_speed, nextSpeed);
        } else if(data.bs1_flow.raw_data>(flow_set+10)) {
            const nextSpeed = Math.max(0, data.fan_speed.raw_data - 1);
            nibe.log(`Luftflöde över gränsvärde: ${flow_set+10}, Flöde: ${data.bs1_flow.raw_data} m3/h, -1% (${nextSpeed}%)`,'fan','debug');
            if(data.fan_speed.raw_data>0) nibe.setData(hP.fan_speed, nextSpeed);
        } else if(data.bs1_flow.raw_data<(flow_set-25)) {
            const nextSpeed = Math.min(100, data.fan_speed.raw_data + 2);
            nibe.log(`Luftflöde långt under börvärde: ${flow_set}, Flöde: ${data.bs1_flow.raw_data} m3/h, +2% (${nextSpeed}%)`,'fan','debug');
            if(data.fan_speed.raw_data<100) nibe.setData(hP.fan_speed, nextSpeed);
        } else if(data.bs1_flow.raw_data<(flow_set-10)) {
            const nextSpeed = Math.min(100, data.fan_speed.raw_data + 1);
            nibe.log(`Luftflöde under gränsvärde: ${flow_set-10}, Flöde: ${data.bs1_flow.raw_data} m3/h, +1% (${nextSpeed}%)`,'fan','debug');
            if(data.fan_speed.raw_data<100) nibe.setData(hP.fan_speed, nextSpeed);
        } else {
            nibe.log(`Luftflöde stabilt (${data.bs1_flow.raw_data} m3/h)`,'fan','debug');
            dMboost = false;
            co2boost = false;
            flow_saved = data.bs1_flow.raw_data;
            if(config.fan.enable_filter===true) {
                nibe.log(`Filterkontroll är aktiverad`,'fan','debug');
            // Value is stable, save fan speeds if calibration is active.
            if(fan_mode=="low") {
                if(config.fan.filter_value_low===-1) {
                    config.fan.filter_value_low = data.fan_speed.raw_data;
                    nibe.setConfig(config);
                } else {
                    if(config.fan.filter_value_low!==undefined && config.fan.filter_value_low!="") {
                        let saved = config.fan.filter_value_low;
                        fan_filter_low_eff = Number(((saved/data.fan_speed.raw_data)*100).toFixed(0));
                    }
                }
            } else if(fan_mode=="normal") {
                if(config.fan.filter_value_normal===-1) {
                    config.fan.filter_value_normal = data.fan_speed.raw_data;
                    nibe.setConfig(config);
                } else {
                    if(config.fan.filter_value_normal!==undefined && config.fan.filter_value_normal!="") {
                        let saved = config.fan.filter_value_normal;
                        fan_filter_normal_eff = Number(((saved/data.fan_speed.raw_data)*100).toFixed(0));
                    }
                    
                }
            }
            fan_mode = undefined;
            if(fan_filter_low_eff!==undefined && fan_filter_normal_eff===undefined) {
                filter_eff = Number((fan_filter_low_eff).toFixed(0));
                if(filter_eff>100) filter_eff = 100;
            } else if(fan_filter_low_eff===undefined && fan_filter_normal_eff!==undefined) {
                filter_eff = Number((fan_filter_normal_eff).toFixed(0));
                if(filter_eff>100) filter_eff = 100;
            } else if(fan_filter_low_eff!==undefined && fan_filter_normal_eff!==undefined) {
                filter_eff = Number(((fan_filter_low_eff+fan_filter_normal_eff)/2).toFixed(0));
                if(filter_eff>100) filter_eff = 100;
            } else {

            }
            }
        }
    } else {
        if(co2boost===false) nibe.log(`Villkor för reglering ej uppfyllt, CO2 boost inte över gränsvärde`,'fan','debug');
        if(dMboost===false) nibe.log(`Villkor för reglering ej uppfyllt, Gradminutboost inte under gränsvärde`,'fan','debug');
        if(data.alarm.raw_data===183) nibe.log(`Villkor för reglering ej uppfyllt, avfrostning pågår.`,'fan','debug');
        if(data.evaporator.raw_data<0) nibe.log(`Villkor för reglering ej uppfyllt, förångaren för kall (${data.evaporator.raw_data})`,'fan','debug');
        if(data.temp_fan_speed!==undefined && data.temp_fan_speed.raw_data!==0) nibe.log(`Villkor för reglering ej uppfyllt, Tillfällig fläktforcering pågår. värde: ${data.temp_fan_speed.raw_data}`,'fan','debug');
    }
    data.cpr_act = await getNibeData(hP['cpr_act']);
    saveDataGraph('fan_setpoint',timeNow,flow_set,true);
    saveDataGraph('filter_eff',timeNow,filter_eff,true);
    data.filter_eff = filter_eff;
    data.setpoint = flow_set;
    nibeData.emit('pluginFan',data);
}
async function runRMU(result,array) {
    let config = nibe.getConfig();
    var data = Object.assign({}, result);
    if(config.rmu===undefined) config.rmu = {};
    for( var i = 1; i < 5; i++){
        data.system = "s"+i;
        let inside;
        if(config.rmu['sensor_s'+i]!==undefined && config.rmu['sensor_s'+i]!=="") {
            let ind = array.findIndex(index => index.name == config.rmu['sensor_s'+i]);
            if(ind!==-1) inside = array[ind];
        }
        let register = nibe.getRegister();
        let sensor = register.find(index => index.register == hP['rmu_sensor_s'+i]);
        if(sensor!==undefined && sensor.mode=="R/W") {
            if(inside!==undefined) {
                nibe.setData(hP['rmu_sensor_s'+i],inside.data);
            } else {
                sendError(`RMU40 System ${i}`,`Givare har inga värden, avbryter...`);
                return;
            }
            data.rmuSensor = inside;
            nibeData.emit('pluginRMU',data);
        } else {

        }
    }
}
async function getNibeData(register) {
    const promise = new Promise((resolve,reject) => {
    if(savedData[register]===undefined || Date.now()>(savedData[register].timestamp+10000)) {
        nibe.reqData(register).then(atad => {
            let data = Object.assign({}, atad);
            resolve(data);
        },err => {
            reject(err);
        });
    } else {
        resolve(savedData[register]);
    }
});
return promise;
}
isObject = function(a) {
    return (!!a) && (a.constructor === Object);
};
function saveDataGraph(name,ts,data,save=false) {
    function isValid(data) {
        if(data!==undefined) {
            //First data, saving.
            if(isObject(data)===true) {
                return true;
            } else {
                if(data>-3276) {
                    return true;
                } else {
                    return false;
                    //Invalid first data, not saving.
                }
            }
        } else {
            return false;
        }
    }
    if(savedGraph[name]===undefined) savedGraph[name] = [];
    let lastIndex = savedGraph[name].length-1;
    if(savedGraph[name].length>=2) {
        if(ts>=(savedGraph[name][lastIndex].x+55000)) {
            if(isValid(data)===true) {
                if((Math.abs(savedGraph[name][lastIndex].y-data)>0.1)) {
                    savedGraph[name].push({x:ts,y:data});
                } else {
                    if(savedGraph[name][lastIndex-1].y===data) {
                        savedGraph[name][lastIndex].x = ts;
                    } else {
                        savedGraph[name].push({x:ts,y:data});
                    }
                    
                }
            }
        } else {
            // Check if the timestamp match saved timestamp.
            if(isValid(data)===true) {
                let index = savedGraph[name].findIndex(i => i.x == ts);
                if(index!==-1) {
                    savedGraph[name][index].y = data;
                }
            }
        }
    } else {
        if(isValid(data)===true) savedGraph[name].push({x:ts,y:data});
    }
    if(save===true) {
        savedData[name] = {data:data,raw_data:data,timestamp:ts};
    }
    
}
const gethP  = () => {
    return hP;
}
function getSavedData() {
    return savedData;
}
function getSavedGraph() {
    return savedGraph;
}
function getSystems() {
    return systems;
}
let defrostTimer = 60000;
let defrosting;
let cpr_running;
let defrost_saved;
let runTime;
let savedRunTime = Date.now();
async function checkEfficiency(runtime,defrost) {
    let time = Date.now();
    let total = runtime+defrost;
    let uptime = Number((runtime/total*100).toFixed(0));
    let downtime = 100-uptime;
    saveDataGraph('cpr_uptime',time,uptime,true);
    saveDataGraph('cpr_downtime',time,downtime,true);
}
async function runDiagnostic() {
    nibe.log(`Running diagnostic`,'diagnostic','debug');
    async function uptimeCheck() {
        getNibeData(hP['cpr_act']).then(cpr => {
            if(cpr.data>=1) {
                if(cpr_running===undefined) {
                    saveDataGraph('cpr_runtime',Date.now(),Number(((Date.now()-savedRunTime)/60000).toFixed(0)),true);
                } else if(cpr_running===false) {
                    nibe.log(`Compressor just started.`,'diagnostic','debug');
                    if(runTime!==undefined && defrost_saved!==undefined) {
                        nibe.log(`Cycle completed. Run time: ${(runTime/60000).toFixed()} minutes, Defrost time: ${(defrost_saved/60).toFixed(0)}`,'diagnostic','debug');
                        checkEfficiency(Number((runTime/1000).toFixed(0)),defrost_saved);
                        saveDataGraph('cpr_efficiency',Date.now(),{uptime:Number((runTime/1000).toFixed(0)),defrost:defrost_saved},true);
                        runTime = undefined;
                        defrost_saved = undefined;
                    }
                    savedRunTime = Date.now();
                    saveDataGraph('cpr_runtime',Date.now(),Number(((Date.now()-savedRunTime)/60000).toFixed(0)),true);
                    cpr_running = true;
                    
                } else {
                    nibe.log(`Compressor running.`,'diagnostic','debug');
                    saveDataGraph('cpr_runtime',Date.now(),Number(((Date.now()-savedRunTime)/60000).toFixed(0)),true);
                }
            } else {
                if(cpr_running===undefined) {
                    nibe.log(`Compressor not running at startup`,'diagnostic','debug');
                    cpr_running = false;
                } else if(cpr_running===true) {
                    runTime = Date.now()-savedRunTime;
                    nibe.log(`Compressor just shutdown. Run time: ${(runTime/60000).toFixed(0)} minutes`,'diagnostic','debug');
                    cpr_running = false;
                }
                saveDataGraph('cpr_runtime',Date.now(),0,true);
            }
        });
    }
    async function defrostCheck() {
        if(timer.diagnostic!==undefined && timer.diagnostic._idleTimeout>0) {
            clearTimeout(timer.diagnostic);
        }
        nibe.log(`Defrost timer running...`,'diagnostic','debug');
        getNibeData(hP['defrost_time']).then(defrost => {
            nibe.log(`Got defrost data: ${defrost.data} sec`,'diagnostic','debug');
            if(defrost.data>0) {
                defrostTimer = 10000;
                defrost_saved = defrost.data;
                nibe.log(`Defrost is active!, checking again in ${defrostTimer/1000} sec`,'diagnostic','debug');
                saveDataGraph('defrosting',Date.now(),Number((defrost.data/60).toFixed(0)),true);
                saveDataGraph('cpr_runtime',Date.now(),0,true);
            } else {
                if(defrost_saved===undefined) {
                    defrost_saved = defrost.data;
                }
                saveDataGraph('defrosting',Date.now(),0,true);
                defrostTimer = 60000;
                nibe.log(`Defrost is inactive, checking again in ${defrostTimer/1000} sec`,'diagnostic','debug');
            }
            if(timer.diagnostic===undefined || timer.diagnostic._idleTimeout===-1) {
                timer.diagnostic = setTimeout(defrostCheck, defrostTimer);
            }
        },(err => {
            nibe.log(`No defrost data.`,'diagnostic','debug');
            defrostTimer = 60000;
            if(timer.diagnostic===undefined || timer.diagnostic._idleTimeout===-1) {
                timer.diagnostic = setTimeout(defrostCheck, defrostTimer);
            }
        }))
        uptimeCheck();
    }
    let config = nibe.getConfig();
    if(config.system===undefined) {
        config.system = {};
        nibe.setConfig(config);
    }
    if(config.system.pump!==undefined && (config.system.pump=="F730" || config.system.pump=="F750")) {
        nibe.log(`Heatpump is supported, starting defrost check timer, timer: ${defrostTimer/1000} sec`,'diagnostic','debug');
        if(timer.diagnostic===undefined || timer.diagnostic._idleTimeout===-1) {
            timer.diagnostic = setTimeout(defrostCheck, defrostTimer);
        }
    } else {
        nibe.log(`Heatpump is not supported`,'diagnostic','error');
    }
}
async function tenMinuteUpdate() {
    let config = nibe.getConfig();
    if(config.system.auto_update===undefined || config.system.auto_update===true) {
        getNibeData(hP['inside_set_s1']);
        if(systems!==undefined && systems.s2===true) {
            getNibeData(hP['inside_set_s2']);
        }
    }
}
const EXHAUST_ALARM_MAP = {
    0: { text: 'Inga larm', severity: 'ok', isExhaust: false },
    64: { text: 'Låg frånluftstemperatur', severity: 'error', isExhaust: true },
    83: { text: 'Misslyckad avfrostning', severity: 'warning', isExhaust: true },
    164: { text: 'Låg frånluftstemperatur', severity: 'error', isExhaust: true },
    180: { text: 'Frysskydd aktiverat', severity: 'error', isExhaust: true },
    181: { text: 'Misslyckad periodisk höjning', severity: 'warning', isExhaust: false },
    182: { text: 'Effektvakt aktiverad', severity: 'warning', isExhaust: false },
    183: { text: 'Avfrostning pågår', severity: 'info', isExhaust: false },
    184: { text: 'Filterlarm (frånluft)', severity: 'warning', isExhaust: true },
    251: { text: 'Kommunikationsavbrott Modbus', severity: 'error', isExhaust: false }
};
const CPR_STATE_MAP = {
    20: 'Stoppad',
    40: 'Startar',
    60: 'Igång',
    100: 'Stoppar'
};
const DEFROST_KIND_MAP = {
    0: 'Ingen avfrostning',
    1: 'Passiv avfrostning',
    2: 'Aktiv avfrostning'
};
const powerHistory = [];
async function safeGetNibeData(reg) {
    if(!reg || reg === '00000') return undefined;
    try {
        return await getNibeData(reg);
    } catch (e) {
        return undefined;
    }
}
async function pollPumpStatus() {
    if(!hP) return undefined;
    const now = Date.now();
    const cprState = await safeGetNibeData(hP['cpr_state']);
    const cprStatus = await safeGetNibeData(hP['cpr_status']);
    const cprAct = await safeGetNibeData(hP['cpr_act']);
    const defrostKind = await safeGetNibeData(hP['defrost_kind']);
    const defrostTime = await safeGetNibeData(hP['defrost_time']);
    const alarm = await safeGetNibeData(hP['alarm']);
    const addPower = await safeGetNibeData(hP['add_power']);
    const maxAddPower = await safeGetNibeData(hP['max_add_power']);
    const outdoorSet = await safeGetNibeData(hP['outdoor_set']);
    const outdoorSetAdd = await safeGetNibeData(hP['outdoor_set_add']);
    const be1 = await safeGetNibeData(hP['be1_current']);
    const be2 = await safeGetNibeData(hP['be2_current']);
    const be3 = await safeGetNibeData(hP['be3_current']);

    const cprHz = cprAct && cprAct.data !== undefined ? Number(cprAct.data) || 0 : 0;
    const cprStateRaw = cprState && cprState.raw_data !== undefined ? Number(cprState.raw_data) : undefined;
    const cprStatusRaw = cprStatus && cprStatus.raw_data !== undefined ? Number(cprStatus.raw_data) : undefined;
    const compressorRunning = cprStatusRaw === 1 || cprStateRaw === 60 || cprHz > 0;

    const alarmCode = alarm && alarm.raw_data !== undefined ? Number(alarm.raw_data) : 0;
    const defrostKindRaw = defrostKind && defrostKind.raw_data !== undefined ? Number(defrostKind.raw_data) : 0;
    const defrostSec = defrostTime && defrostTime.data !== undefined ? Number(defrostTime.data) || 0 : 0;
    const defrosting = alarmCode === 183 || defrostKindRaw > 0 || defrostSec > 0;
    const defrostText = defrosting
        ? (DEFROST_KIND_MAP[defrostKindRaw] || 'Avfrostning pågår') + (defrostSec > 0 ? ` (${defrostSec} s)` : '')
        : 'Ingen avfrostning';

    let compressorText = 'Stoppad';
    if(defrosting) {
        compressorText = 'Avfrostning (' + defrostText + ')';
    } else if(cprStateRaw !== undefined && CPR_STATE_MAP[cprStateRaw]) {
        compressorText = CPR_STATE_MAP[cprStateRaw] + (cprHz > 0 ? ` (${cprHz} Hz)` : '');
    } else if(compressorRunning) {
        compressorText = `Igång (${cprHz} Hz)`;
    }

    const additionKw = addPower && addPower.data !== undefined ? Number((Number(addPower.data) || 0).toFixed(2)) : 0;
    const additionActive = additionKw > 0;

    // Estimate compressor power from frequency (F750 Cu ~0.0185 kW/Hz, max ~2.5 kW), or phase currents if available
    let compressorKw = 0;
    const totalAmps = (be1 ? (Number(be1.data) || 0) : 0) + (be2 ? (Number(be2.data) || 0) : 0) + (be3 ? (Number(be3.data) || 0) : 0);
    if(totalAmps > 0) {
        const phaseKw = Number(((totalAmps * 230) / 1000).toFixed(2));
        compressorKw = compressorRunning ? Number(Math.max(0, phaseKw - additionKw).toFixed(2)) : 0;
    } else if(compressorRunning) {
        compressorKw = cprHz > 0 ? Number(Math.min(2.5, Math.max(0.25, cprHz * 0.0185)).toFixed(2)) : 0.8;
    }
    const totalKw = Number((compressorKw + additionKw).toFixed(2));

    let component = 'Viloläge';
    if(compressorRunning && additionActive) {
        component = 'Kompressor + Tillsats';
    } else if(additionActive) {
        component = 'Tillsats';
    } else if(compressorRunning) {
        component = defrosting ? 'Kompressor (Avfrostning)' : 'Kompressor';
    }

    const alarmInfo = EXHAUST_ALARM_MAP[alarmCode] || {
        text: alarm && alarm.data ? String(alarm.data) : `Larmkod ${alarmCode}`,
        severity: alarmCode > 0 ? 'error' : 'ok',
        isExhaust: alarmCode > 0
    };

    const statusObj = {
        compressorRunning: compressorRunning,
        compressorStateText: compressorText,
        compressorHz: cprHz,
        defrosting: defrosting,
        defrostText: defrostText,
        additionActive: additionActive,
        additionKw: additionKw,
        additionText: additionActive ? `Igång (${additionKw} kW)` : 'Av (0 kW)',
        maxAdditionKw: maxAddPower && maxAddPower.data !== undefined ? Number(maxAddPower.data) : undefined,
        outdoorBlockCompressor: outdoorSet && outdoorSet.data !== undefined ? Number(outdoorSet.data) : undefined,
        outdoorBlockAddition: outdoorSetAdd && outdoorSetAdd.data !== undefined ? Number(outdoorSetAdd.data) : undefined,
        compressorKw: compressorKw,
        totalKw: totalKw,
        component: component,
        timestamp: now
    };
    const alarmObj = {
        code: alarmCode,
        text: alarmInfo.text,
        severity: alarmInfo.severity,
        isExhaust: alarmInfo.isExhaust,
        hasAlarm: alarmCode !== 0 && alarmCode !== 183,
        timestamp: now
    };
    const powerPoint = {
        timestamp: now,
        totalKw: totalKw,
        compressorKw: compressorKw,
        additionKw: additionKw,
        component: component
    };
    powerHistory.push(powerPoint);
    if(powerHistory.length > 288) powerHistory.shift();

    saveDataGraph('power_total_kw', now, totalKw, true);
    saveDataGraph('power_compressor_kw', now, compressorKw, true);
    saveDataGraph('power_addition_kw', now, additionKw, true);

    const statusMsg = { register: 'pump_status', data: statusObj, raw_data: statusObj, unit: '', timestamp: now };
    const alarmMsg = { register: 'exhaust_alarm', data: alarmObj, raw_data: alarmCode, unit: '', timestamp: now };
    const powerMsg = { register: 'power_usage', data: Object.assign({ history: powerHistory.slice() }, powerPoint), raw_data: totalKw, unit: 'kW', timestamp: now };

    nibeData.emit('pump_status', statusMsg);
    nibeData.emit('data', statusMsg);
    nibeData.emit('exhaust_alarm', alarmMsg);
    nibeData.emit('data', alarmMsg);
    nibeData.emit('power_usage', powerMsg);
    nibeData.emit('data', powerMsg);

    return { status: statusObj, alarm: alarmObj, power: powerPoint };
}
async function minuteUpdate() {
    let config = nibe.getConfig();
    if(config.system.auto_update===undefined) {
        config.system.auto_update = true;
        nibe.setConfig(config);
    }
    if(config.system.auto_update===true) {
        getNibeData(hP['outside']);
        getNibeData(hP['inside_s1']);
        getNibeData(hP['curveadjust_s1']);
        getNibeData(hP['setpoint_s1']);
        getNibeData(hP['supply_s1']);
        if(systems!==undefined && systems.s2===true) {
            getNibeData(hP['inside_s2']);
            getNibeData(hP['curveadjust_s2']);
            getNibeData(hP['setpoint_s2']);
            getNibeData(hP['supply_s2']);
        }
        pollPumpStatus();
    }
}
const checkTranslation = (node) => {
    let config = nibe.getConfig();
    if(config.system===undefined) {
        config.system = {language:"SE"};
        nibe.setConfig(config);
    }
    if(config.system.language===undefined) {
        config.system.language = "SE";
        nibe.setConfig(config);
    }
    text = require(`./language-${config.system.language}.json`)
    node.context().global.set(`translate`, translate);
}
    console.log(text.starting)

    function nibeConfig(n) {
        RED.nodes.createNode(this,n);
        var cron = require('node-cron');
        nibeData.emit('config',nibe.getConfig());
        checkTranslation(this);
        const handleMQTT = (config) => {
            if(config.mqtt===undefined) config.mqtt = {};
            nibe.handleMQTT(config.mqtt.enable,config.mqtt.host,config.mqtt.port,config.mqtt.user,config.mqtt.pass, (err,result) => {
                if(err) this.warn(err);
                if(result===true) {
                    //console.log('MQTT broker is connected')
                } else {
                    //console.log('MQTT broker is disconnected')
                }
            })
        }
        
        const handleCore = (config,force=false) => {
            if(config.connection===undefined) config.connection = {};
            if(config.serial===undefined) config.serial = {};
            if(config.tcp===undefined) config.tcp = {};
            console.log(`Heatpump Series: ${config.connection.series}`);
            if(config.connection.series=="fSeries") {
                hP = require('./dataregister.json').fSeries;
            } else if(config.connection.series=="sSeries") {
                hP = require('./dataregister.json').sSeries;
            } else {
                hP;
            }
            if(tcp_host!==config.tcp.host || tcp_port!==config.tcp.port || serialPort!==config.serial.port || series!==config.connection.series || force===true) {
                nibe.stopCore(nibe.core).then(result => {
                    nibe.resetCore();
                    if(config.connection.series=="fSeries") {
                    if(config.serial.port!=="" && config.serial.port!==undefined && (config.connection.enable==="serial" || config.connection.enable==="nibegw")) {
                        if(nibe.core===undefined || nibe.core.connected===undefined || nibe.core.connected===false) {
                            initiateCore(null,config.serial.port, (err,result)=> {
                                if(err) console.log(err);
                                let config = nibe.getConfig();
                                if(config.system===undefined) {
                                    config.system = {};
                                    nibe.setConfig(config);
                                }
                                if(config.system.pump=="F750") hP.supply_s1 = "40047";
                                sendError('Kärnan',`Nibe ${config.system.pump} är ansluten`);
                                console.log('Core is connected');
                                updateData(true);
                                nibe.redOn();
                                this.register = nibe.getRegister();
                                this.context().global.set(`register`, this.register);
                                nibeData.emit('ready',true);
                            })
                        }
                    }
                } else if(config.connection.series=="sSeries") {
                    if(config.tcp.host!==undefined && config.tcp.host!=="" && config.tcp.port!==undefined && config.tcp.port!=="" && config.connection.enable==="tcp") {
                        if(nibe.core===undefined || nibe.core.connected===undefined || nibe.core.connected===false) {
                            initiateCore(config.tcp.host,config.tcp.port, (err,result)=> {
                                if(err) console.log(err);
                                let config = nibe.getConfig();
                                if(config.system===undefined) {
                                    config.system = {};
                                    nibe.setConfig(config);
                                }
                                sendError('Kärnan',`Nibe ${config.tcp.pump} är ansluten`);
                                console.log('Core is connected');
                                updateData(true);
                                nibe.redOn();
                                this.register = nibe.getRegister();
                                this.context().global.set(`register`, this.register);
                                nibeData.emit('ready',true);
                            })
                        }
                    }
                }
                });
                }
            serialPort = config.serial.port;
            series = config.connection.series;
            tcp_host = config.tcp.host;
            tcp_port = config.tcp.port;
        }
        const checkReady = (cb) => {
            if(nibe.core!==undefined && nibe.core.connected!==undefined && nibe.core.connected===true) {
                cb(null,nibe.core.connected);
            }
        }
        if(nibe.core!==undefined && nibe.core.connected!==undefined && nibe.core.connected===true) {
            runDiagnostic();
            setTimeout(() => { pollPumpStatus(); emitRegulationSummary(); }, 2000);
        } else {
            nibeData.on('ready', (data) => {
                runDiagnostic();
                setTimeout(() => { pollPumpStatus(); emitRegulationSummary(); }, 2000);
            })
        }
        if(useMockPump && RED.httpNode) {
            RED.httpNode.get('/nibepi-mock/state', function(req, res) {
                res.json({
                    model: nibe.model || 'NIBE F750 Cu',
                    registers: typeof nibe.getState === 'function' ? nibe.getState() : {},
                    regulations: getRegulationSummary()
                });
            });
            RED.httpNode.post('/nibepi-mock/scenario', function(req, res) {
                const body = req.body || {};
                if(body.scenario && typeof nibe.applyScenario === 'function') {
                    nibe.applyScenario(body.scenario);
                }
                if(body.registers && typeof nibe.setRegister === 'function') {
                    Object.keys(body.registers).forEach(reg => nibe.setRegister(reg, body.registers[reg]));
                }
                pollPumpStatus().then(result => {
                    res.json({ ok: true, result: result, registers: nibe.getState() });
                }).catch(err => {
                    res.status(500).json({ ok: false, error: String(err) });
                });
            });
        }
        handleCore(nibe.getConfig());
        handleMQTT(nibe.getConfig());
        nibe.requireGraph().then(result => {
            let config = nibe.getConfig();
            if(config.system===undefined || config.system.save_graph!==true) return;
            if(result===undefined) return;
            savedGraph = result;
            //this.context().global.set(`graphs`, result);
        },(err => {

        }));
        
        RED.httpAdmin.post("/config/:id", RED.auth.needsPermission("nibe-config.write"), function(req, res) {
            nibe.setConfig(req.body.config);
            handleCore(req.body.config);
            nibeData.emit(req.params.id,req.body.data);
            //handleMQTT(req.body);
        });
        RED.httpAdmin.get('/config', function(req, res) {
            res.json(nibe.getConfig());
        });
        async function saveGraph() {
            const promise = new Promise((resolve,reject) => {
                let config = nibe.getConfig();
                
                    trimGraph().then(data => {
                        if(config.system.save_graph!==undefined && config.system.save_graph===true) {
                            if(savedGraph!==undefined && savedGraph.length!==0) {
                                nibe.saveGraph(savedGraph).then(result => {
                                    resolve(result);
                                },(err => {
                                    reject(err);
                                }));
                            }
                        } else {
                            reject('Not saving graphs')
                        }
                    })
                
            
        });
        return promise
        }
        function trimGraph() {
            const promise = new Promise((resolve,reject) => {
                for (var object in savedGraph) {
                    if (savedGraph.hasOwnProperty(object)) {
                        if(savedGraph[object]!==undefined && savedGraph[object].length>5000) {
                            let len = savedGraph[object].length-5000;
                            savedGraph[object].splice(0,len)
                        }
                    }
                }
                resolve()
            });
            return promise;
        }
        
        var everyminute = cron.schedule('*/1 * * * *', () => {
            if(nibe.core!==undefined && nibe.core.connected!==undefined && nibe.core.connected===true) {
                nibeData.emit('updateGraph');
                minuteUpdate();
                hotwaterPlugin();
                runFan()
            }
            
        })
        var threeminutes = cron.schedule('*/3 * * * *', () => {
            if(nibe.core!==undefined && nibe.core.connected!==undefined && nibe.core.connected===true) {
                updateData();
            }
            
        })
        var tenminutes = cron.schedule('*/10 * * * *', () => {
            if(nibe.core!==undefined && nibe.core.connected!==undefined && nibe.core.connected===true) {
                tenMinuteUpdate()
            }
        })
        
        var hourly = cron.schedule('0 * * * *', () => {
            if(nibe.core!==undefined && nibe.core.connected!==undefined && nibe.core.connected===true) {
            //let graph = this.context().global.get(`graphs`);
            saveGraph().catch(err => {
                
            });
            updateData(true);
            }
        })

    const elprisEnvToken = process.env.NIBEPI_ELPRIS_TOKEN;
    let elprisPoll;
    // Graf is fed by this poll, not by updateData, which needs a connected heat pump.
    const elprisPollToken = () => {
        if(elprisToken.test(elprisEnvToken || "")) return elprisEnvToken;
        const price = nibe.getConfig().price || {};
        if(price.enable===true && price.source==="tibber" && elprisToken.test(price.token || "")) return price.token;
        return undefined;
    };
    const pollElpris = () => {
        const token = elprisPollToken();
        if(token===undefined) return;
        Promise.resolve().then(() => getElprisData(token)).then(result => {
            const priceInfo = result.data.viewer.homes[0].currentSubscription.priceInfo;
            const priceConfig = nibe.getConfig().price || {};
            ['s1','s2','s3','s4'].forEach(system => nibeData.emit('pluginPriceGraph', buildPriceGraph(priceInfo, priceConfig, system)));
        }).catch(() => {});
    };
    setTimeout(pollElpris, 15000);
    elprisPoll = cron.schedule('*/15 * * * *', pollElpris);

    nibe.data.on('config',data => {
        if(timer.config!==undefined && timer.config._idleTimeout>0) {
            clearTimeout(timer.config);
        }
        timer.config = setTimeout(() => {
            nibeData.emit('config',data);
        }, 500);
        this.config = data;
        this.context().global.set(`config`, this.config);
    })

    
    nibe.data.on('data',data => {
        nibeData.emit(data.register,data);
        nibeData.emit('data',data);
        savedData[data.register] = data;
        saveDataGraph(data.register,Date.now(),data.raw_data)
        //console.log(`${data.register}, ${data.titel}: ${data.data} ${data.unit}`)
    })
    nibe.data.on('mqttData',data => {
        saveDataGraph(data.register,data.timestamp,data.raw_data,true)
    })
    var rmu_ready = false;
    nibe.data.on('rmu_ready',data => {
        rmu_ready = true;
        nibeData.emit('rmu_ready',data);
    });
    function checkRMU() {
        return rmu_ready;
    }
    nibe.data.on('updateSensor',data => {
        nibeData.emit('ready',true);
    })
        nibe.data.on('fault',data => {
            if(data.from=="core") {
                sendError(data.from,data.message);
                nibe.core = undefined;
                handleCore(nibe.getConfig(),true);
            } else {
                sendError(data.from,data.message);
            }
            
        })        
        this.config = nibe.getConfig();
        this.saveGraph = saveGraph;
        this.suncalc = suncalc;
        this.savedData = getSavedData;
        this.savedGraph = getSavedGraph;
        this.systems = getSystems;
        this.updateConfig = updateConfig;
        this.nibe = nibe;
        this.cron = cron;
        this.text = text;
        this.checkRMU = checkRMU;
        this.nibeData = nibeData;
        this.initiatePlugin = initiatePlugin;
        this.updateData = updateData;
        this.hotwaterPlugin = hotwaterPlugin;
        this.runTibber = getTibberData;
        this.runElpris = getElprisData;
        this.runFan = runFan;
        this.runIndoor = runIndoor;
        this.runPrice = runPrice;
        this.priceAdjustCurve = priceAdjustCurve;
        this.pollPumpStatus = pollPumpStatus;
        this.getRegulationSummary = getRegulationSummary;
        this.setCurveAdjustDelay = (ms) => { curveAdjustDelay = ms; };
        this.sendError = sendError;
        this.curveAdjust = curveAdjust;
        this.hP = gethP;
        this.checkReady = checkReady;
        this.translate = translate;
        this.on('close', function() {
            console.log('Closing listeners');
            nibeData.removeAllListeners();
            nibe.data.removeAllListeners();
            everyminute.stop();
            if(elprisPoll!==undefined) elprisPoll.stop();
            threeminutes.stop();
            tenminutes.stop();
            hourly.stop();
            clearTimeout(timer.diagnostic);
        });
    }
    
    RED.nodes.registerType("nibe-config",nibeConfig);

}