Alla punkter i `problems-and-features.md` har utvärderats och implementerats i `changes/`:

### 1. Egna prisgränser i öre (`Väldigt högt pris` / `Väldigt lågt pris`) & skärmdumpen
- **Kodlogik:** Lade till `resolvePriceLevel` i `price_graph.js` och kopplade in den i `runPrice` i `config_node.js`. När `enable_own_setting` är aktiverad klassificeras priser `<= verycheap` (öre) som `VERY_CHEAP` och `>= veryexpensive` (öre, när `> 0`) som `VERY_EXPENSIVE`, och relativa toppar/dalar utanför gränserna begränsas till `EXPENSIVE`/`CHEAP`. Detta gäller både styrningen av värmepumpen/varmvattnet och prisgrafen.
- **UI-felet i skärmdumpen (`sketch-1796320926483.png`):** I `flows.json` aktiverade funktionen `6374de5f1a8acb86` bara de egna prisinställningarna när källan var `priceai` och inaktiverade dem för `tibber` (samt krockade med `9ac3eba8b1e80cd7`). Nu aktiveras `Använd egna prisgränser` även för `tibber`, och reglagen för väldigt högt/lågt pris styrs av `enable_own_setting`. Krockande `order`-värden i gruppen `Inställningar` (`order: 6` på två fält) och överlappande höjd på infotexten justerades också.

### 2. Svenska översättningar
- Lade till alla 20 saknade översättningsnycklar från `flows.json` i `translate.json` (både `SE` och `EN`), bland annat `price_area_label`, `price_tibber_home`, `price_time_label`, `price_min_spread`, `price_lowhigh_setting_info`, `price_enable_own_setting`, `price_now_level_hw`, `enable_up`, `enable_down` samt pool- och MQTT-fälten.
- Ändrade hårdkodad `Datasource` till `Datakälla` i `flows.json`.

### 3. Onödiga SD-kortsskrivningar & konstig refresh i Elprisreglering
- **Orsak:** Subflowet `Update core config` (`1dd16422.6e81ec`) i `flows.json` anropade `setConfig` även när värdet var oförändrat — vilket remountade `/` som skrivbar, skrev `config.json` till SD-kortet och skickade ut `config`-eventet som triggar omritning av alla 200+ UI-noder. Dessutom nollställde `321fde4.84f6d22` `price.source` vid avstängning (en extra SD-skrivning) och `912b5ed8.d07cf` skickade tabb-byten in i `nibe-price`.
- **Åtgärd:** Lade till ändringskontroll (`if (config[pluginName][msg.topic] === msg.payload) return;`) i `1dd16422.6e81ec`, tog bort den onödiga `source`-rensningen i `321fde4.84f6d22` och kopplade bort `aa3b6866.eabab8` från `912b5ed8.d07cf` i `flows.json`.

### 4. OS-tid högst upp på webbsidan
- Lade till HTTP-endpointen `/nibepi-os-time` (`nibepi_os_time_http_in` -> `nibepi_os_time_fn` -> `nibepi_os_time_http_out`) och en global `ui_template` (`nibepi_os_clock_template`) i `flows.json` som visar aktuell OS-tid (`OS: ÅÅÅÅ-MM-DD HH:MM:SS`) uppe till höger i toppmenyn på alla flikar.

### 5. Raspberry Pi tidssynk
- NibePi kör med root-filsystemet monterat som **read-only**, vilket hindrar `fake-hwclock` från att spara tid och gör att `ntpd` vägrar korrigera stora tidshopp (>1000 s).
- Skapade `fix-pi-time-sync.sh` och `README.md` som lägger till `tinker panic 0` i `/etc/ntp.conf` samt installerar en systemd-tjänst + timer (`nibepi-http-timesync`) som synkar UTC-tid via HTTPS `Date`-headern vid uppstart och var 6:e timme.

### Verifiering
- Körde `node --test changes/node-red-contrib-nibepi/tests/elpris/price-graph.test.js changes/node-red-contrib-nibepi/tests/elpris/price-node.test.js`: **10 av 10 tester passerade** (inklusive nytt test för `verycheap`/`veryexpensive` i öre i `price-graph.test.js`).
- Verifierade att `flows.json` är giltig JSON och att det inte finns några saknade `SE`- eller `EN`-översättningar mot `translate.json`.