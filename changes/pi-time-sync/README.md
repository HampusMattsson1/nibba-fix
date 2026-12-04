# Tidssynk på Raspberry Pi (NibePi)

## Orsak till problemet
NibePi kör med root-filsystemet monterat som **read-only** (`ro`) för att skydda SD-kortet:
- `fake-hwclock.service` kan inte spara aktuell tid till `/etc/fake-hwclock.data`, så efter omstart hoppar klockan tillbaka till en gammal tidpunkt.
- `ntp.service` (`ntpd`) vägrar som standard att ställa om klockan om avvikelsen är större än 1000 sekunder ("panic threshold"), och kan inte heller skriva `/var/lib/ntp/ntp.drift`. Dessutom kan UDP port 123 (NTP) vara blockerad i vissa nätverk.

## Lösning
Skriptet [fix-pi-time-sync.sh](./fix-pi-time-sync.sh):
1. Lägger till `tinker panic 0` i `/etc/ntp.conf` så `ntpd` tillåts korrigera stora tidshopp.
2. Skapar en systemd-tjänst + timer (`nibepi-http-timesync.service` / `.timer`) som hämtar aktuell UTC-tid från HTTPS `Date`-headern (`https://www.elprisetjustnu.se`) vid boot (före Node-RED) och var 6:e timme, utan att kräva skrivbart filsystem eller UDP port 123.
3. Sparar aktuell tid till `fake-hwclock` innan `/` monteras tillbaka som read-only.

## Användning på Raspberry Pi
```bash
sudo bash fix-pi-time-sync.sh
```
Kontrollera därefter med:
```bash
date
systemctl status nibepi-http-timesync.service
```
