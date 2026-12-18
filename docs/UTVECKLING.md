# Pågående utveckling och buggfixar

Kort översikt över ny funktionalitet, buggfixar, värmepumpsmock och lokal KIND-drift som utvecklats i `changes/` och `image-to-oci-image/`.

## Sammanfattning

- **Samtidiga regleringar & kurvmål (S1/S2):** Elpris-, inomhus- och prognosreglering summeras korrekt utan att krocka. I inställningarna går det att välja om summan styr **Offset-registret** (`47011`/`47010`) eller **Värmekurva S1/S2** (`47007`/`47006`), helt separerat per klimatsystem.
- **Överblick på startsidan:** Visar aktiva regleringar och varje reglerings bidrag (t.ex. `+2 Inomhusreglering, -1 Elprisreglering → Summa +1`), aktuell status för **kompressor**, **avfrostning** och **tillsats (kW)**, en egen ruta för **frånluftslarm**, samt **aktuell och historisk strömförbrukning** uppdelad per komponent (kompressor / tillsats).
- **Separata utomhustemp-spärrar:** Egen inställning för utomhustemperaturblockering av kompressor/värme (`47375`) och separat för el-tillsats (`47376`).
- **Tillsatsbegränsning (kW):** Möjlighet att blockera tillsats helt (`0 kW`) eller delvis i steg om `0,5 kW` upp till `7,5 kW` (`47212`).
- **Gradminut-text:** Den dubbla svenska texten för `dm_reset_enable_stop` är rättad till *"Stoppa värmeproduktion"* (funktionerna skiljer sig åt i koden, så båda behålls).
- **Fläktreglering:** Åtgärdad bugg där fläkten låste sig på för hög hastighet när luftflödet låg mer än `25 m³/h` över börvärdet.
- **Tema-sida:** Ny dashboard-sida med **color picker**, snabbpalett och **mörkt tema (Dark mode)** som sparas i webbläsarens `localStorage`.
- **NIBE F750 Cu-mock & KIND:** Inbyggd mock av NIBE F750 Cu för både automatiska tester och lokal körning i Podman/KIND.

## Ändrade och nya filer

| Fil | Beskrivning |
|-----|-------------|
| `changes/node-red-contrib-nibepi/config_node.js` | Fixad `curveAdjust` (S1/S2, Offset vs Värmekurva, `regulation_summary`), samtidig elpris + inomhus, fixad `runFan`, ny `pollPumpStatus` (kompressor, avfrostning, tillsats, frånluftslarm, effekthistorik) samt mock-stöd via `NIBEPI_MOCK_PUMP=F750`. |
| `changes/node-red-contrib-nibepi/indoor.js` | Fixad operatorprecedens så inomhusreglering startar korrekt när den aktiveras via NibePi. |
| `changes/node-red-contrib-nibepi/dataregister.json` | Nya F750-register: `outdoor_set_add` (`47376`), `max_add_power` (`47212`), `add_power` (`43084`), `cpr_state` (`43427`), `cpr_status` (`43435`), `defrost_kind` (`40932`) och fasmätare (`40079`/`40081`/`40083`). |
| `changes/node-red-contrib-nibepi/translate.json` | Rättad svensk text för `dm_reset_enable_stop` samt texter för nya inställningar. |
| `changes/node-red-contrib-nibepi/f750_mock.js` | Simulerad NIBE F750 Cu baserad på `nibepi/models/F750.json` med testscenarier. |
| `changes/node-red-contrib-nibepi/tests/f750-mock/` | Enhetstester mot F750-mocken för regleringar, S1/S2, fläkt, spärrar, larm och status. |
| `changes/defined-flows-to-use/flows.json` | Nya dashboard-grupper på Startsidan, separata utomhustemp-reglage, Max tillsats-reglage, val av kurvjusteringsmål samt nya fliken **Tema**. |
| `image-to-oci-image/nibepi-runtime/k8s/nibepi-runtime.yaml` | Uppdaterat K8s-manifest för lokal KIND-körning med `NIBEPI_MOCK_PUMP=F750`, probes och resursgränser. |
| `image-to-oci-image/nibepi-runtime/k8s/kind-config.yaml` | KIND-konfiguration med portmappning för NodePort `31880`. |

## Tester och lokal körning

### Enhetstester i Podman
```powershell
podman build -f changes/node-red-contrib-nibepi/tests/elpris/Containerfile -t nibba-elpris-test changes/node-red-contrib-nibepi
podman run --rm nibba-elpris-test
```

### Lokal körning i KIND (med F750 Cu-mock)
```powershell
$env:KIND_EXPERIMENTAL_PROVIDER = "podman"
podman build -f image-to-oci-image/nibepi-runtime/Containerfile.lightweight -t localhost/nibepi-runtime-lightweight:local .
podman save -o nibepi-runtime-lightweight.tar localhost/nibepi-runtime-lightweight:local
kind load image-archive nibepi-runtime-lightweight.tar --name kind
Remove-Item nibepi-runtime-lightweight.tar
kubectl apply -f image-to-oci-image/nibepi-runtime/k8s/nibepi-runtime.yaml
kubectl port-forward svc/nibepi-runtime 1880:1880
```

- Dashboard: `http://127.0.0.1:1880/ui`
- Mock-status: `GET /nibepi-mock/state`
- Byt mock-scenario (`normal`, `defrost`, `addition`, `exhaust_alarm`, `fan_locked_high`): `POST /nibepi-mock/scenario` med `{"scenario":"defrost"}`
