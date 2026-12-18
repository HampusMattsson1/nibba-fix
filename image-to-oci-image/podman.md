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

## Kör i Kubernetes (KIND + Podman)

1. Bygg och tagga imagen (kräver att `nibepi-runtime-base:12` finns):

```powershell
podman build -f image-to-oci-image/nibepi-runtime/Containerfile.lightweight -t localhost/nibepi-runtime-lightweight:local .
```

2. Ladda in imagen i ditt lokala KIND-kluster (använder `podman save` + `kind load image-archive`):

```powershell
$env:KIND_EXPERIMENTAL_PROVIDER = "podman"
podman save -o nibepi-runtime-lightweight.tar localhost/nibepi-runtime-lightweight:local
kind load image-archive nibepi-runtime-lightweight.tar --name kind
Remove-Item nibepi-runtime-lightweight.tar
```

3. Deploya manifestet (kör med simulerad **NIBE F750 Cu** via `NIBEPI_MOCK_PUMP=F750`):

```powershell
kubectl apply -f image-to-oci-image/nibepi-runtime/k8s/nibepi-runtime.yaml
kubectl rollout status deployment/nibepi-runtime
```

4. Nå Node-RED Dashboard:
   - På ett befintligt KIND-kluster (utan portmappning för 31880):
     ```powershell
     kubectl port-forward svc/nibepi-runtime 1880:1880
     ```
     Öppna `http://127.0.0.1:1880/ui` (eller Podman-VM:ets IP om port-forward körs mot `--address 0.0.0.0`).
   - Eller skapa ett nytt KIND-kluster med NodePort 31880 mappad direkt:
     ```powershell
     kind create cluster --name nibepi --config image-to-oci-image/nibepi-runtime/k8s/kind-config.yaml
     ```
     Dashboard nås då på NodePort `31880` (`/ui`).
   - Mock-API för att testa scenarier (`normal`, `defrost`, `addition`, `exhaust_alarm`, `fan_locked_high`):
     - `GET /nibepi-mock/state`
     - `POST /nibepi-mock/scenario` med `{"scenario":"defrost"}`
