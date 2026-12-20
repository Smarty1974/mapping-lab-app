# Mapping Lab con Podman


Mapping Lab gira con Podman senza modifiche: una sola immagine serve interfaccia e API sulla porta 8080. L’unica differenza da ricordare rispetto a Docker è `--format docker` nella build, che conserva il controllo di salute dell’immagine.

## In breve

Dalla cartella principale `mapping-lab-app/` (quella con `Dockerfile` e `docker-compose.yml`):

```bash
podman build --format docker -t mapping-lab:latest .
podman run -d --name mapping-lab -p 8080:8080 --read-only mapping-lab:latest
```

Apri http://localhost:8080. Gli stessi due passi con gli script del progetto: `npm run podman:build` e `npm run podman:up`.

| Obiettivo | Comando | Sezione |
| --- | --- | --- |
| Provare l’app | `podman run …` | Build e avvio |
| Usare il file compose | `podman compose up -d` | Avvio con podman compose |
| Tenerla sempre accesa, anche dopo un riavvio | file Quadlet + `systemctl --user` | Avvio come servizio |
| Provare i manifest Kubernetes | `podman kube play` | Manifest Kubernetes in locale |

Non serve Node.js sul computer: dipendenze, build e test avvengono dentro la build dell’immagine.

## Immagine pronta da GitHub

Senza build locale si usa l'immagine che GitHub Actions pubblica a ogni push sul ramo principale, per linux/amd64 e linux/arm64 (Mac con Apple Silicon compresi):

```bash
podman run --rm -p 8080:8080 ghcr.io/smarty1974/mapping-lab-app:latest
```

| Tag | Quando cambia |
| --- | --- |
| `latest` | a ogni push su `master` (o `main`) |
| `sha-<commit>` | uno per commit, non cambia più |
| `0.2.0`, `0.2` | a ogni release `v0.2.0` |

Con Compose: `IMAGE=ghcr.io/smarty1974/mapping-lab-app:latest podman compose up -d --no-build`. Con Quadlet: nel file `.container` usa `Image=ghcr.io/smarty1974/mapping-lab-app:latest` e `AutoUpdate=registry`, poi `podman auto-update` scarica le nuove versioni e riavvia il servizio.

Se il pacchetto su ghcr.io è privato serve prima `podman login ghcr.io -u <utente>`, con un token GitHub che abbia `read:packages` come password. Per pubblicare una nuova versione dal computer: `npm run github:publish` (deploy) oppure `npm run github:release -- minor` (versione, tag e release); i dettagli sono nel README, sezione «Deploy su GitHub».

## Requisiti e installazione

Serve Podman 4.6 o successivo (consigliato 5.x); compose e Quadlet sono facoltativi. Su macOS e Windows Podman lavora dentro una macchina virtuale che va creata una volta.

| Sistema | Installazione | Prima di usarlo |
| --- | --- | --- |
| Linux (Fedora, RHEL 9) | `sudo dnf install podman` | niente: gira come utente normale (rootless) |
| Linux (Debian, Ubuntu) | `sudo apt install podman` | niente |
| macOS | Podman Desktop oppure `brew install podman` | `podman machine init` e `podman machine start` |
| Windows | Podman Desktop oppure `winget install RedHat.Podman` | WSL2 attivo, poi `podman machine init` e `podman machine start` |

Controlla che funzioni:

```bash
podman version
podman info --format '{{.Host.Security.Rootless}}'   # true = rootless, la modalità consigliata
```

Per `podman compose` installa anche un provider: `docker-compose` (ha la precedenza se presente) oppure `pip install podman-compose`. Sui computer aziendali Podman Desktop si installa spesso dal portale software interno.

## Build e avvio

La build esegue installazione, compilazione e test dentro l’immagine; il container finale contiene solo Node, il server e i file dell’interfaccia.

1. **Build.** `--format docker` è necessario: nel formato OCI, il default di Podman, l’istruzione `HEALTHCHECK` viene ignorata.

   ```bash
   podman build --format docker -t mapping-lab:latest .
   ```

   In alternativa imposta una volta `export BUILDAH_FORMAT=docker` (PowerShell: `$env:BUILDAH_FORMAT="docker"`). Per saltare i test della build: `--build-arg RUN_TESTS=false`.
2. **Avvio** con le stesse protezioni usate in produzione:

   ```bash
   podman run -d --name mapping-lab \
     -p 8080:8080 \
     --read-only --cap-drop ALL --security-opt no-new-privileges --init \
     -e CORS_ORIGIN='*' \
     mapping-lab:latest
   ```
3. **Verifica.**

   ```bash
   curl http://localhost:8080/health/ready     # {"status":"UP",...}
   podman healthcheck run mapping-lab          # "healthy" se l'immagine è in formato docker
   podman ps                                   # STATUS: Up … (healthy)
   ```

Porta diversa sul computer: `-p 8090:8080`. Le variabili d’ambiente (`MAX_BODY_MB`, `MAX_EVIDENCE_ROWS`, `SERVE_WEB`, …) sono quelle del README principale, passate con `-e`.

## Avvio con podman compose

Il `docker-compose.yml` del progetto funziona anche con Podman: `podman compose` passa il file a `docker-compose` o a `podman-compose`, collegati al socket di Podman. Conviene costruire l’immagine con Podman prima, così il formato docker è garantito qualunque provider sia installato.

```bash
podman build --format docker -t mapping-lab:latest .
podman compose up -d          # usa l'immagine appena costruita, senza ricostruirla
podman compose ps
podman compose logs -f
podman compose down
```

Con `docker-compose` come provider, su Linux attiva una volta il socket dell’utente:

```bash
systemctl --user enable --now podman.socket
```

Su macOS e Windows il socket è già attivo nella macchina Podman. Porta, registry e proxy si impostano copiando `.env.example` in `.env`, come con Docker.

Rootless, il limite di memoria del compose (`memory: 512m`) richiede che cgroups v2 deleghi il controller della memoria all’utente; se ricevi un errore sui cgroup, togli il blocco `deploy` dal file o vedi Problemi comuni.

## Rete aziendale

Dietro proxy e registry interni servono tre impostazioni: dove prendere le immagini base, dove prendere i pacchetti npm e, se il proxy ispeziona l’HTTPS, il certificato della CA aziendale. Su macOS e Windows i file vanno modificati dentro la macchina Podman (`podman machine ssh`).

**Immagini base da un mirror interno.** In `~/.config/containers/registries.conf` (rootless) o `/etc/containers/registries.conf`:

```toml
[[registry]]
prefix = "docker.io"
location = "docker.io"

[[registry.mirror]]
location = "nexus.example.it/docker-hub"
```

Il Dockerfile usa nomi completi (`docker.io/library/node:…`), quindi il mirror si applica senza toccarlo. In alternativa passa le immagini interne alla build: `--build-arg BUILD_IMAGE=nexus.example.it/library/node:22-bookworm-slim --build-arg RUNTIME_IMAGE=nexus.example.it/library/node:22-alpine`.

**Pacchetti npm e proxy durante la build.**

```bash
podman build --format docker \
  --build-arg NPM_REGISTRY=https://nexus.example.it/repository/npm-group/ \
  -t mapping-lab:latest .
```

`podman build` passa ai container di build le variabili `HTTP_PROXY`, `HTTPS_PROXY` e `NO_PROXY` presenti nel terminale; se non sono impostate lì, aggiungile con `--build-arg`.

**Certificato della CA aziendale.** Su Fedora e RHEL, e nella macchina Podman:

```bash
sudo cp ca-aziendale.pem /etc/pki/ca-trust/source/anchors/
sudo update-ca-trust
```

Su Debian e Ubuntu: `/usr/local/share/ca-certificates/ca-aziendale.crt` e `sudo update-ca-certificates`. Per i registry con login: `podman login nexus.example.it`.

## Avvio come servizio (Quadlet)

Su un server Linux, Quadlet trasforma un file `.container` in un servizio systemd: Mapping Lab parte al boot, si riavvia se cade e viene ucciso e riavviato se il controllo di salute fallisce. Il file pronto è nel progetto in `deploy/podman/mapping-lab.container`.

```ini
[Unit]
Description=Mapping Lab (interfaccia + API)
After=network-online.target

[Container]
Image=localhost/mapping-lab:latest
ContainerName=mapping-lab
PublishPort=8080:8080
Environment=CORS_ORIGIN=*
ReadOnly=true
DropCapability=ALL
NoNewPrivileges=true
RunInit=true
HealthCmd=node -e "fetch('http://127.0.0.1:8080/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
HealthInterval=30s
HealthOnFailure=kill

[Service]
Restart=always

[Install]
WantedBy=default.target
```

Il controllo di salute è scritto nel file, così funziona anche con un’immagine costruita in formato OCI.

Installazione come utente (rootless):

1. Costruisci l’immagine: `podman build --format docker -t mapping-lab:latest .`
2. Copia il file: `mkdir -p ~/.config/containers/systemd && cp deploy/podman/mapping-lab.container ~/.config/containers/systemd/`
3. Carica e avvia: `systemctl --user daemon-reload && systemctl --user start mapping-lab.service`
4. Avvio anche senza login: `loginctl enable-linger $USER`

Non serve `systemctl enable`: il servizio generato parte al boot grazie alla sezione `[Install]`. Se il servizio è «not found», Quadlet ha scartato il file; l’errore si vede con `/usr/lib/systemd/system-generators/podman-system-generator --user --dryrun`. Per un servizio di sistema (root) il file va in `/etc/containers/systemd/` e i comandi sono senza `--user`.

## Manifest Kubernetes in locale

`podman kube play` avvia il `Deployment` di `deploy/k8s` sul computer, senza cluster: utile per provare sonde, utente non root e filesystem in sola lettura prima di OpenShift.

```bash
podman build --format docker -t mapping-lab:latest .
podman kube play --replace --publish 8080:8080 deploy/k8s/deployment.yaml
podman pod ps
podman kube down deploy/k8s/deployment.yaml
```

Il manifest cita l’immagine `mapping-lab:latest`, che Podman trova tra le immagini locali (`localhost/mapping-lab:latest`). Podman avvia un solo pod anche se il Deployment chiede 2 repliche, e non usa `service.yaml`, la Route e `kustomization.yaml`: quelli servono solo sul cluster.

Per generare il manifest dal container in esecuzione, il percorso inverso: `podman kube generate mapping-lab > mapping-lab-pod.yaml`.

## Operazioni quotidiane

I comandi cambiano solo in base a come hai avviato l’app.

| Operazione | Con podman run | Con Quadlet |
| --- | --- | --- |
| Stato | `podman ps` | `systemctl --user status mapping-lab` |
| Log | `podman logs -f mapping-lab` | `journalctl --user -u mapping-lab -f` |
| Salute | `podman healthcheck run mapping-lab` | uguale |
| Fermare | `podman stop mapping-lab` | `systemctl --user stop mapping-lab` |
| Rimuovere | `podman rm -f mapping-lab` | togli il file e `systemctl --user daemon-reload` |

**Aggiornare a una nuova versione** del codice:

```bash
podman build --format docker -t mapping-lab:latest .
podman rm -f mapping-lab && podman run -d --name mapping-lab -p 8080:8080 --read-only mapping-lab:latest
# con Quadlet: systemctl --user restart mapping-lab
```

**Pubblicare l’immagine** sul registry interno:

```bash
podman tag mapping-lab:latest registry.example.it/mapping-lab/mapping-lab:0.1.0
podman push registry.example.it/mapping-lab/mapping-lab:0.1.0
```

**Fare spazio** dopo molte build: `podman image prune` (immagini senza nome) e `podman system prune` (anche container fermi e cache di build).

## Problemi comuni

| Sintomo | Causa | Soluzione |
| --- | --- | --- |
| `podman ps` non mostra `(healthy)`; avviso «HEALTHCHECK is not supported for OCI image format» | immagine costruita nel formato OCI | ricostruisci con `--format docker` o `BUILDAH_FORMAT=docker` |
| Podman chiede da quale registry scaricare `node` | nome breve di un’immagine | usa il Dockerfile aggiornato (nomi `docker.io/library/…`) o nomi completi nei `--build-arg` |
| La build si ferma su `npm ci` o `npm install` | registry npm o proxy non raggiungibili | `--build-arg NPM_REGISTRY=…`, variabili proxy, CA aziendale (Rete aziendale) |
| `x509: certificate signed by unknown authority` scaricando le immagini | proxy che ispeziona l’HTTPS | installa la CA aziendale, nella macchina Podman su macOS e Windows |
| Errore sui cgroup o sulla memoria con `podman compose` rootless | controller memoria non delegato all’utente | togli `deploy.resources` dal compose oppure abilita la delega cgroups v2 |
| `address already in use` sulla 8080 | porta occupata | `-p 8090:8080` (o `HOST_PORT=8090` in `.env`) |
| Su macOS o Windows `Cannot connect to Podman` | macchina Podman spenta | `podman machine start` |
| Quadlet: `Unit mapping-lab.service not found` | file non valido o in cartella sbagliata | controlla il percorso e lancia il generatore con `--dryrun` |
| `podman compose` dice che manca il provider | né `docker-compose` né `podman-compose` installati | installane uno (vedi Requisiti) |

Non ho potuto eseguire Podman nell’ambiente in cui ho preparato questa guida: i comandi seguono la documentazione ufficiale e la parte finale dell’immagine è stata provata con Docker, con utente casuale e filesystem in sola lettura.

## Fonti

- [podman compose](https://docs.podman.io/en/v5.8.3/markdown/podman-compose.1.html)
- [Quadlet: podman-container.unit](https://docs.podman.io/en/latest/markdown/podman-container.unit.5.html)
- [Quadlet: podman-systemd.unit](https://docs.podman.io/en/v4.9.0/markdown/podman-systemd.unit.5.html)
- [Red Hat, health check con Containerfile](https://docs.redhat.com/ja/documentation/red_hat_enterprise_linux/9/html/building_running_and_managing_containers/performing-a-health-check-using-a-containerfile_assembly_monitoring-containers)
- [podman build e BUILDAH\_FORMAT](https://docs.podman.io/en/v1.6.4/markdown/podman-build.1.html)
