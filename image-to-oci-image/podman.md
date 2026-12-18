podman build -f image-to-oci-image/nibepi-runtime/Containerfile.base -t nibepi-runtime-base:12 .

podman build -f image-to-oci-image/nibepi-runtime/Containerfile -t nibepi-runtime .

## Lightweight variant

podman build -f image-to-oci-image/nibepi-runtime/Containerfile.base -t nibepi-runtime-base:12 .
podman build -f image-to-oci-image/nibepi-runtime/Containerfile.lightweight -t nibepi-runtime-lightweight .

podman run -d --name nibepi-lightweight -p 1882:1880 localhost/nibepi-runtime-lightweight:latest

Lightweight-varianterna bygger på en Bookworm-slim-bas och installerar Node 12
eftersom `serialport@7` behöver den NAN-versionen som projektet använder.
Buildverktygen tas bort från slutbilden, men `libatomic1` och TLS-certifikat
behålls. Tjänsten kör som den obepriviligierade användaren `pi` och har en
HTTP-readinessprobe i Kubernetes.

## Kör lokalt

podman run -d --name nibepi -p 1880:1880 localhost/nibepi-runtime:latest

Node-RED: http://localhost:1880
Dashboard: http://localhost:1880/ui

Loggar: podman logs -f nibepi
Stoppa: podman rm -f nibepi

## Kör i Kubernetes

kubectl apply -f image-to-oci-image/nibepi-runtime/k8s/nibepi-runtime.yaml

Kräver att imagen finns lokalt (`imagePullPolicy: Never`). Node-RED på NodePort 31880.
