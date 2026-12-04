#!/usr/bin/env bash
set -euo pipefail

# Fixar tidssynk på NibePi (read-only rootfs + ntp + fake-hwclock)
# Körs på Raspberry Pi: sudo bash fix-pi-time-sync.sh

echo "Monterar / som skrivbar temporärt..."
mount -o remount,rw /

# 1. Tillåt ntpd att hoppa stora tidsskillnader vid uppstart (tinker panic 0)
if [ -f /etc/ntp.conf ] && ! grep -q '^tinker panic 0' /etc/ntp.conf; then
    sed -i '1i tinker panic 0' /etc/ntp.conf
fi

# 2. Skapa ett systemd-service som synkar tiden via HTTPS Date-header om NTP (UDP 123) blockeras eller klockan är långt fel
cat <<'EOF' > /etc/systemd/system/nibepi-http-timesync.service
[Unit]
Description=NibePi HTTPS time sync fallback
After=network-online.target
Wants=network-online.target
Before=nodered.service

[Service]
Type=oneshot
ExecStart=/bin/bash -c 'HDR=$(curl -fsI --max-time 10 https://www.elprisetjustnu.se | tr -d "\r" | sed -n "s/^[Dd]ate: //p"); if [ -n "$HDR" ]; then date -u -s "$HDR"; fi'

[Install]
WantedBy=multi-user.target
EOF

# 3. Timer som kör HTTPS-tidssynk var 6:e timme om ntpd inte synkar
cat <<'EOF' > /etc/systemd/system/nibepi-http-timesync.timer
[Unit]
Description=Run NibePi HTTPS time sync every 6 hours

[Timer]
OnBootSec=30s
OnUnitActiveSec=6h
Unit=nibepi-http-timesync.service

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now nibepi-http-timesync.service nibepi-http-timesync.timer

# Uppdatera fake-hwclock innan / återgår till read-only
if command -v fake-hwclock >/dev/null 2>&1; then
    fake-hwclock save || true
fi

if systemctl is-active --quiet ntp; then
    systemctl restart ntp
fi

echo "Nuvarande OS-tid: $(date)"
echo "Återställer / till read-only..."
mount -o remount,ro /
