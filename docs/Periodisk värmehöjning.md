Den periodiska varmvattenhöjningen är implementerad i `changes/node-red-contrib-nibepi/`, men den är inte testad mot en riktig värmepump.

**Vad som gör det**
- Om "Aktivera periodisk höjning" är på startar `config_node.js` höjningen med `startHW = 4` var 14:e dag (standard). Den stoppas när BT6 når stopptemperaturen (register 47046) eller efter 6 timmar.
- Om förfallodagen infaller när priset är `EXPENSIVE` eller `VERY_EXPENSIVE` skjuts höjningen upp. Högst 3 dagar (konfigurerbart), sedan körs den ändå.
- Beslutslogiken ligger i `hotwater_periodic.js`.
- `hotwater.js` visar status (nästa datum eller uppskjutning) och skickar händelser på en ny tredje utgång "Periodisk höjning". Befintliga utgångar är oförändrade.
- `hotwater.html` har nya fält för aktivering, intervall och max uppskjutning.
- `dataregister.json` har fått registret för stopptemperaturen.

**Verifiering**
- `node --check` är grön för `config_node.js`, `hotwater.js` och `hotwater_periodic.js`, och JSON-filen är giltig.
- Sex nya tester i `hotwater-periodic.test.js` går igenom. De befintliga tio Elpris-testerna går också igenom.
- Containerfilen är uppdaterad, men containerbygget har inte körts.

**Kvar för dig**
1. **Dashboarden:** jag har inte ändrat `changes/defined-flows-to-use/flows.json`. Koppla den nya utgången "Periodisk höjning" till det du vill visa i webb-GUI:t. Statustexten på noden visar också läget.
2. **Konflikt med NIBE:** den inbyggda periodiska höjningen (register 47050) är inte avstängd av den här koden. Stäng av den i pumpen, annars kan två höjningar köra.
3. **Okänt mot pumpen:** jag har inte bekräftat att `startHW = 4` och stopptemperaturen 47046 beter sig som förväntat på din modell, och inte heller att autoluxury inte stänger av höjningen i förtid. Testa med en manuell körning först.

Filerna under `node-red-contrib-nibepi/` (den körande versionen) är oförändrade. Ändringarna ligger bara i `changes/`, enligt din instruktion. 