# Mapping Lab

**Progetta e verifica regole di mapping YAML sui tuoi CSV, con l’evidenza di ogni passo.**

Mapping Lab è un laboratorio per scrivere regole dichiarative di trasformazione dati
(sorgenti, join, mapping, validazioni, expand, reduce, righe aggiuntive, quadrature, policy)
e provarle subito su dati di esempio. Il motore esegue la regola e mostra:

- **la pipeline**, passo per passo, con righe in ingresso/uscita, note e il dataset prodotto;
- **l’evidenza di ogni riga**: da quali righe sorgente arriva, come è stato calcolato ogni campo
  (espressione, valori letti, gruppo delle window) e cosa le è successo (scarto, unpivot, scelta nella reduce…);
- **gli scarti** con il motivo, **le quadrature** con i valori calcolati, **l’esito** della policy.

## Avvio rapido

> **Tutti i comandi si lanciano dalla cartella principale `mapping-lab-app/`**, quella che contiene
> questo README. Non serve entrare in `apps/` o `packages/`: c'è **una sola** installazione,
> in `mapping-lab-app/node_modules`, condivisa da tutte le parti del progetto.

Scegli uno dei modi qui sotto.

### 0. Senza scaricare il codice

```bash
docker run --rm -p 8080:8080 ghcr.io/smarty1974/mapping-lab-app:latest     # oppure podman run …
```

L'immagine (amd64 e arm64) è pubblicata da GitHub Actions a ogni push su `master`.
Solo il laboratorio, senza server: **https://smarty1974.github.io/mapping-lab-app/**.

### A. Con Docker (niente Node sul computer)

```bash
cd mapping-lab-app
docker compose up --build -d
```

Apri **http://localhost:8080**: interfaccia e API sono sulla stessa porta.
Per fermarlo: `docker compose down`. Dietro un registry o un proxy aziendale vedi [Rete aziendale](#rete-aziendale).

Con **Podman** (Docker non serve):

```bash
podman build --format docker -t mapping-lab:latest .   # --format docker conserva l'HEALTHCHECK
podman run -d --name mapping-lab -p 8080:8080 --read-only mapping-lab:latest
```

oppure `npm run podman:build && npm run podman:up`. Guida completa (compose, servizio systemd con Quadlet,
`podman kube play`, rete aziendale) in [`docs/podman.md`](docs/podman.md).

### B. Con Node.js, in un passo

Serve Node.js 22 LTS (minimo 20.19; la versione è in `.nvmrc`).

```bash
cd mapping-lab-app
node scripts/setup.mjs     # controlla l'ambiente, installa, compila
npm start                  # http://localhost:8080
```

`setup.mjs` funziona da qualunque cartella (lavora sempre nella principale), segnala le installazioni
fatte nel posto sbagliato e con `--clean` le rimuove. Opzioni: `--test` esegue anche i test, `--no-build` salta la compilazione.

### C. Per sviluppare

```bash
cd mapping-lab-app
npm install
npm run dev                # interfaccia su http://localhost:5173 (ricarica a caldo), API su :8080
```

In sviluppo Vite inoltra `/api` al servizio, quindi la modalità «Microservizio» funziona con l'indirizzo vuoto.

### Se qualcosa non va

```bash
npm run doctor             # versione di Node, registry, installazione, build, porte, Docker
npm run clean && node scripts/setup.mjs    # ripartire da zero
```

## Comandi

Dalla cartella principale:

| Comando | Cosa fa |
|---|---|
| `node scripts/setup.mjs` | installazione guidata (controlli, `npm ci`/`npm install`, build) |
| `npm run doctor` | diagnosi dell'ambiente |
| `npm run dev` | interfaccia (:5173) e API (:8080) con ricaricamento |
| `npm run build` | typecheck e build di tutto: `apps/web/dist`, `apps/api/dist/server.cjs` |
| `npm start` | avvia la build: interfaccia + API su :8080 |
| `npm run serve` | `build` + `start` |
| `npm test` | test di linguaggio, motore, generatore e API |
| `npm run docker:up` / `docker:down` / `docker:logs` | ciclo di vita con Docker Compose |
| `npm run docker:build` | solo l'immagine `mapping-lab:latest` |
| `npm run podman:build` / `podman:up` / `podman:down` | lo stesso con Podman |
| `npm run github` | stato del repository GitHub, ultimi deploy, indirizzi di immagine e demo |
| `npm run github:publish` | verifiche, commit e push: GitHub Actions pubblica immagine e demo |
| `npm run github:release -- patch` | come sopra + nuova versione e tag `v…`: anche la release su GitHub |
| `npm run deploy:server` | build e deploy sul proprio server (es. develop.liviero.site): servizio systemd + Nginx |
| `npm run clean` | rimuove `node_modules`, build e cache in tutte le cartelle |

## Struttura

```
mapping-lab-app/           ← i comandi si lanciano qui
  package.json             workspace npm: un solo node_modules per tutto
  Dockerfile               immagine unica (build → test → runtime)
  docker-compose.yml
  scripts/                 setup, doctor, clean (Node puro, Windows/macOS/Linux)
  deploy/k8s/              Deployment, Service, Route OpenShift, kustomization
  Jenkinsfile              pipeline per Jenkins (es. con Bitbucket Data Center)
  apps/
    web/                   React + Vite: editor YAML con palette, scenari di prova, copybook, risultati, generazione codice
    api/                   microservizio Node (node:http): API e, in produzione, anche l'interfaccia
  packages/
    cobol/                 copybook, EBCDIC, DISPLAY/COMP/COMP-3/COMP-1/COMP-2, PIC, aritmetica decimale esatta
    spec-model/            tipi della regola, lettura YAML, espressioni, validazione
    rule-engine/           motore di esecuzione ed evidenza
    codegen/               generatori di progetti Quarkus, Apache Spark e Spark SQL
    tsconfig/              configurazioni TypeScript condivise
```

Web e API usano lo stesso `rule-engine`: una regola dà lo stesso risultato nel browser e nel servizio.
La struttura riprende [Ark Lab](https://github.com/trash-maker/ark-lab-app).

## Distribuzione

L'artefatto è **un solo processo Node**: `apps/api/dist/server.cjs` contiene API, motore e generatore
in un unico file (nessun `node_modules` a runtime) e serve l'interfaccia compilata dalla stessa porta.
L'interfaccia si cerca in quest'ordine: `WEB_DIR`, `./public` accanto al server (immagine Docker),
`apps/web/dist` (build locale). Con `SERVE_WEB=false` il servizio espone solo le API.

### Immagine Docker

Il `Dockerfile` ha tre stadi: dipendenze (in cache finché non cambia un `package.json`), build con i test,
runtime su `node:22-alpine` con solo `server.cjs` e i file dell'interfaccia. L'immagine finale:

- gira come utente non root (UID 1000, gruppo 0: compatibile con l'UID casuale di OpenShift);
- funziona con filesystem in sola lettura e senza capability;
- ha un `HEALTHCHECK` su `/health/ready` fatto con Node (non servono curl o wget);
- si ferma pulita su `SIGTERM` (Compose usa `init: true`).

```bash
docker build -t mapping-lab .
docker run --rm -p 8080:8080 --read-only mapping-lab
```

Argomenti di build: `BUILD_IMAGE`, `RUNTIME_IMAGE`, `NPM_REGISTRY`, `HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY`,
`APP_VERSION`, `RUN_TESTS` (default `true`).

### Kubernetes / OpenShift

```bash
kubectl apply -k deploy/k8s      # oppure: oc apply -k deploy/k8s
```

Imposta l'immagine in `deploy/k8s/kustomization.yaml`; su OpenShift togli il commento a `route-openshift.yaml`.
Le sonde usano `/health/live` e `/health/ready`.

### Variabili d'ambiente

| Variabile | Default | Significato |
|---|---|---|
| `PORT` | `8080` | porta HTTP |
| `HOST` | `0.0.0.0` | interfaccia di ascolto |
| `WEB_DIR` | auto | cartella dell'interfaccia compilata |
| `SERVE_WEB` | `true` | `false` = solo API |
| `CORS_ORIGIN` | `*` | origini ammesse per chiamate da altri siti |
| `MAX_BODY_MB` | `20` | dimensione massima delle richieste |
| `MAX_EVIDENCE_ROWS` | `2000` | righe di evidenza restituite da `/run` |
| `APP_VERSION` | `0.1.0` | versione mostrata in `/health` e `/api/v1/info` |

## Dopo ogni modifica: dal codice al server

| Passo | Comando | Quando |
|---|---|---|
| 1. prendere le modifiche | `git am <file>.patch` oppure `git pull` | ogni volta |
| 2. dipendenze | `npm run setup` | se è cambiato un `package.json` (nel dubbio, sempre: è veloce) |
| 3. provare in locale | `npm run dev` → http://localhost:5173 | facoltativo |
| 4. rilascio sul server | `npm run deploy:server -- --bump patch` | ogni rilascio: versione nuova, build, upload, riavvio |
| 5. verifica | `npm run deploy:server -- status` | dopo il rilascio: versione, commit, stato del servizio |
| 6. GitHub (facoltativo) | `git push --follow-tags` | per salvare commit e tag della versione |

`--bump patch` porta la versione da 0.1.0 a 0.1.1 (`minor` → 0.2.0, `major` → 1.0.0), fa il commit
`chore(release): v0.1.1` e il tag `v0.1.1`. Senza `--bump` si rilascia la stessa versione con il codice
nuovo (il commit della release cambia). `--https` e `--nginx` servono solo la prima volta o per rifare la
configurazione di Nginx. La versione dell'applicazione è accanto a «Mapping Lab» in alto (passandoci sopra:
commit e ora della build); quella accanto al nome della regola è il campo `version` del YAML.

## Deploy sul proprio server

Un comando porta l'applicazione su un server Linux con Nginx (Debian/Ubuntu), per esempio
**develop.liviero.site**: build sul computer, upload, servizio systemd, Nginx come proxy, HTTPS facoltativo.

```bash
cp deploy/server/deploy.env.example deploy/server/deploy.env   # una volta: server, dominio, porta (file escluso da git)
npm run deploy:server -- --https    # primo deploy, con certificato Let's Encrypt
npm run deploy:server               # deploy successivi
```

| Comando | Cosa fa |
|---|---|
| `npm run deploy:server` | build, upload di una nuova release, riavvio, health check (se fallisce torna alla precedente) |
| `… -- --https` | certificato Let's Encrypt e redirect a HTTPS (serve il DNS del dominio puntato al server) |
| `… -- --bump patch` | prima aumenta la versione (`patch`, `minor`, `major`) con commit e tag |
| `… -- --skip-build` | usa la build già presente |
| `… -- --nginx` | riscrive la configurazione Nginx del dominio |
| `… -- --password` | cambia la password dell'accesso protetto (`AUTH_USER`) |
| `… -- status` / `logs` / `releases` / `rollback` | stato, log in tempo reale, elenco release, torna alla precedente |

Sul server:

- `/var/www/<dominio>/releases/<data>-<commit>/` contiene `server.cjs`, `public/` e `openapi.yaml`, senza
  `node_modules`. Il link `current` punta alla release attiva; ne restano `KEEP_RELEASES` per il rollback.
- Il servizio systemd `mapping-lab` gira con l'utente senza privilegi `mappinglab`, solo su `127.0.0.1:APP_PORT`
  (default 3101, diversa dalla 3001 di altri servizi). Variabili aggiuntive in `/var/www/<dominio>/app.env`.
- Nginx: un file `sites-available/<dominio>` creato solo se manca. Se il dominio è già servito da un altro file,
  lo script non lo tocca e spiega cosa cambiare. `/health` resta senza password.
- Node.js 20+ sul server: se manca, viene installato Node 22 da NodeSource.
- Con `AUTH_USER` la pagina chiede utente e password (Nginx basic auth): la password si digita al primo
  deploy e sul server ne resta solo l'hash.

Consigliato l'accesso SSH con chiave (`ssh-copy-id root@<server>`): lo script apre una sola connessione,
quindi un'eventuale password SSH viene chiesta una volta sola.

## Deploy su GitHub

Il repository si pubblica da solo: a ogni push sul ramo principale (`main` o `master`) e a ogni tag `v*`
il workflow [`deploy.yml`](.github/workflows/deploy.yml) esegue:

| Passo | Cosa fa | Risultato |
|---|---|---|
| test | typecheck, test, build, prova del servizio ([`ci.yml`](.github/workflows/ci.yml)) | blocca tutto se fallisce |
| image | immagine linux/amd64 + linux/arm64 con attestazione di provenienza | `ghcr.io/smarty1974/mapping-lab-app:latest`, `:sha-<commit>`, `:<versione>` |
| pages | il laboratorio come sito statico (motore nel browser) | https://smarty1974.github.io/mapping-lab-app/ |
| release | solo per i tag: note, zip del sorgente e della demo | pagina *Releases* |

Gli altri rami e le pull request passano solo da `ci.yml` (verifiche e prova del container, niente pubblicazione).

Dal computer, un comando fa verifiche, commit e push:

```bash
npm run github:publish -- -m "feat(web): palette per lo YAML"   # deploy dell'ultima versione
npm run github:release -- minor                                 # 0.1.0 → 0.2.0, tag v0.2.0 e release
npm run github                                                  # stato e indirizzi
```

Opzioni: `--skip-checks` (niente test locali), `--watch` (segue il deploy, serve la [CLI gh](https://cli.github.com)),
`--dry-run`, `--remote <url>` (collega il repository la prima volta). I messaggi di commit seguono le
[Conventional Commits](https://www.conventionalcommits.org) (`feat:`, `fix:`, `chore:` …): commitlint li controlla.

Una volta sola, nelle impostazioni del repository:

1. **Settings → Pages → Build and deployment → Source: GitHub Actions** (senza, il passo *pages* fallisce).
2. **Settings → Actions → General → Workflow permissions**: lasciare il default; i permessi
   (`packages: write`, `pages: write`, `contents: write` per le release) sono dichiarati nel workflow.
3. Dopo il primo deploy, il pacchetto su ghcr.io è privato: **Packages → mapping-lab-app → Package settings →
   Change visibility → Public** per scaricarlo senza login. Privato, serve
   `docker login ghcr.io -u <utente>` con un token che abbia `read:packages`.

La demo su Pages ha l'etichetta *demo* e gira tutta nel browser; con «Microservizio» si può puntare a
un'istanza dell'immagine (CORS aperto di default). Il `package-lock.json` rende uguali le installazioni
locali, in CI e nell'immagine: `npm run github:publish` lo crea se manca e il registry è raggiungibile.

## Rete aziendale

**npm sul computer.** Il file `.npmrc` del progetto ha le righe pronte da attivare:

```ini
registry=https://nexus.example.it/repository/npm-group/
cafile=/percorso/ca-aziendale.pem
```

**Docker.** Copia `.env.example` in `.env` e compila registry delle immagini, registry npm e proxy:
`docker compose up --build` li passa alla build. Con `docker build` usa i corrispondenti `--build-arg`.

**Lockfile.** Dopo la prima installazione fai commit di `package-lock.json`: build e immagini useranno
`npm ci` con le stesse versioni ovunque.

## Problemi comuni

| Sintomo | Soluzione |
|---|---|
| `Cannot find module '@mapping-lab/...'` | hai installato in una sottocartella: `node scripts/setup.mjs --clean` dalla principale |
| `EBADENGINE` / versione di Node | installa Node 22 LTS (`nvm use` legge `.nvmrc`) |
| `npm install` va in timeout o dà errori di certificato | registry o `cafile` aziendali in `.npmrc`; `npm run doctor` mostra quelli in uso |
| «La porta 8080 è già occupata» | chiudi l'altra istanza o usa `PORT=8090 npm start` (Windows PowerShell: `$env:PORT=8090; npm start`) |
| `npm start` mostra «solo API» | manca la build dell'interfaccia: `npm run build` |
| L'indicatore «Microservizio» è rosso | il servizio non risponde all'indirizzo indicato; vuoto = stessa origine |

## Microservizio

| Metodo | Percorso | Corpo | Risposta |
|---|---|---|---|
| GET | `/health`, `/health/live`, `/health/ready` | — | `{ status: "UP" }` |
| GET | `/api/v1/info` | — | versione, interfaccia servita, generatori |
| GET | `/api/v1/functions` | — | catalogo delle funzioni |
| POST | `/api/v1/validate` | `{ spec }` oppure YAML grezzo | `{ valid, diagnostics, spec }` |
| POST | `/api/v1/run` | `{ spec, inputs: { clienti: "<csv>", speciale: { content: "<base64>", format: "binary" } }, copybooks? }` | `RunResult` completo |
| POST | `/api/v1/run?evidence=summary` | come sopra | solo esito, passi, quadrature |
| POST | `/api/v1/generate?target=quarkus\|spark` | `{ spec, inputs? \| scenarios?, copybooks?, options? }` | progetto Maven in `.zip` (`&format=json` per i file) |
| GET | `/api/v1/rules` | | regole salvate sul server (se `DATA_DIR`) |
| GET · PUT · DELETE | `/api/v1/rules/<id>` | PUT: `{ name, yaml, copybooks, scenarios }`, `?baseRevision=n` | regola con scenari e dataset; 409 se nel frattempo salvata da altri |

`/run` accetta anche `multipart/form-data`, comodo da riga di comando:

```bash
curl -s localhost:8080/api/v1/run?evidence=summary \
  -F spec=@regola.yaml -F clienti=@clienti.csv -F prodotti=@prodotti.csv \
  -F speciale=@SPECIALE.dat -F copybook:MY_COPYBOOK.cpy=@MY_COPYBOOK.cpy -F copybook:OUT_CLIPROD.cpy=@OUT_CLIPROD.cpy
```

I dataset host si inviano così come scaricati dal mainframe (trasferimento **binario**, senza conversione
di caratteri); ogni copybook citato dalla regola va in un campo `copybook:<nome>`.

`status` vale `ACCEPTED`, `REJECTED`, `ERROR` (es. input mancante) o `INVALID` (regola con errori, HTTP 422).
Contratto in [`apps/api/openapi.yaml`](apps/api/openapi.yaml).

## Generazione di codice

Una regola verificata nel laboratorio diventa un progetto Maven con **Genera codice** (o `POST /api/v1/generate`):

| | Quarkus | Apache Spark | Spark SQL |
|---|---|---|---|
| Cosa produce | microservizio REST `POST /rules/<key>/run` | job batch `spark-submit` (Java, Column API) | script SQL di viste + job Java che lo esegue |
| Esecuzione | in memoria, stessa semantica del laboratorio | distribuita: window, `row_number`, `posexplode` | distribuita, solo funzioni native (Catalyst, codegen) |
| Input | CSV nel JSON, dataset host in base64 | csv, parquet, dataset host (`binaryRecords` / RDW) | come Spark |
| Output | JSON; host in base64 | CSV; host `.dat` | Parquet zstd (o CSV); host `.dat` |
| Versioni | Quarkus 3.33 LTS, Java 21 | Spark 4.0.x, Scala 2.13, Java 21 | Spark 3.5.3, Scala 2.12, Java 17 |

**Spark SQL** è pensato per le prestazioni: niente UDF (salvo le funzioni PIC), numeri in `DECIMAL` esatto con
`TRY_CAST`/`try_*` (nessun errore anche con ANSI), join su chiavi normalizzate con broadcast e skew gestiti da AQE,
cache `MEMORY_AND_DISK` delle viste lette più volte e del risultato di ogni mapping (dati, scarti e conteggi da un
solo calcolo), window senza ordinamento e `reduce` con `GROUP BY` + `min_by`/`max_by` invece di `row_number`,
quadrature in un'unica riga. Lo script (`src/main/resources/sql/<regola>.sql`) è leggibile e commentato.

Con *Includi i test* la regola viene eseguita su ogni scenario di prova scelto: input e risultato
(dati, scarti, quadrature, esito, byte del dataset host in uscita) finiscono in
`src/test/resources/fixtures/<scenario>/` e diventano un test JUnit per scenario.
Se il codice generato si comporta diversamente dal laboratorio, `mvn test` fallisce.

I copybook diventano costanti Java (`<Regola>Layouts`) e la conversione dei tracciati host è nel
progetto (`Host.java`, `Pic.java`), senza dipendenze esterne: stessi byte del laboratorio, aritmetica
in `BigDecimal`.

Ogni progetto contiene lo YAML d'origine (`src/main/resources/rules/`) e un README.
Le differenze note di Spark (chiavi di join confrontate come testo, `min`/`max` restituiti come decimali,
ordine di `first`/`last` non garantito dopo uno shuffle) sono segnalate alla generazione.

## La regola YAML

Una regola è una **pipeline di passi con un nome**: ogni passo legge uno o più passi precedenti, e i **target**
dicono quali passi sono le uscite. Le quadrature (`reconcile`) girano dopo tutta la pipeline.

```yaml
key: anagrafica.prodotto_cliente
version: 1.0.0

pipeline:
  - name: clienti                       # input: csv, json, parquet, host
    type: csv
    separator: "|"
    fields:                             # campi calcolati, in aggiunta alle colonne del file
      saldo: to_number(src.clienti.saldo)   # stesso nome di una colonna: la sostituisce
  - name: prodotti
    type: parquet

  - name: clienti_attivi                # le righe escluse spariscono, non diventano scarti
    type: filter
    source: clienti
    rules:
      - saldo > 0                       # nome semplice = colonna del passo letto

  - name: clienti_prodotti
    type: join
    left: clienti_attivi
    right: prodotti
    how: left                           # inner (default), left, right, full
    on:
      - left: id
        right: id_cliente

  - name: rapporti                      # il risultato contiene solo questi campi
    type: mapping
    source: clienti_prodotti
    fields:
      id_cliente: map(src.clienti_attivi.id)
      saldo: map(src.clienti_attivi.saldo)
      credit: condition(saldo < 0, "false", "true")     # saldo: il campo appena definito
      saldo_massimo: window(max(saldo), group_by(id_cliente))
      prd_0: map(src.prodotti.prd_0)
      prd_1: map(src.prodotti.prd_1)

  - name: rapporti_ok                   # le righe che violano una regola diventano scarti, con il motivo
    type: validate
    source: rapporti
    rules:
      - saldo_massimo < 1000

  - name: per_prodotto                  # da una riga a N
    type: expand
    source: rapporti_ok
    how: unpivot
    columns: [prd_0, prd_1]
    into: prodotto
    drop: [prd_0, prd_1]
    skip_null: true

  - name: prodotti_unici                # da N righe a una per gruppo
    type: reduce
    source: per_prodotto
    group_by: [prodotto]
    keep:                               # campo: aggregato
      saldo_massimo: min(saldo_massimo)
    maintain: [id_cliente]              # deve valere uguale in tutto il gruppo, altrimenti il gruppo è scartato

  - name: tutti                         # righe di più passi, abbinate per nome di colonna
    type: union
    sources: [prodotti_unici, speciali]

targets:                                # quali passi sono le uscite
  - source: tutti
    schema: clienti_prodotto@1.0
    rejected: clienti_prodotto_scarti
    output: { format: csv }             # csv, json o host (con copybook, encoding, path, …)
    policy:                             # facoltativa: altrimenti vale quella generale
      acceptance: threshold
      min_rate: 0.6

reconcile:                              # quadratura dopo tutta la pipeline
  - target: clienti_prodotto
    checks:
      - count_distinct(tgt.id_cliente) = count(src.clienti_attivi.$rows)

policy:                                 # generale
  acceptance: strict

report:                                 # report markdown dell'esecuzione
  enabled: true
  debug: false                          # true: anche le prime 100 righe di ogni passo (dati reali)
  path: target/reports
  name: clienti_prodotto.md
```

L’esempio completo si carica nel laboratorio con **Esempio** (`packages/spec-model/src/example.ts`); la regola PC999
nel nuovo formato è un esempio più grande, con due linee temporali e un flusso host.

### I passi

| type | legge | cosa fa |
|---|---|---|
| `csv`, `json`, `parquet`, `host` | un file | input; `fields` aggiunge colonne calcolate; `path` è il file dell'elaborazione ufficiale |
| `filter` | `source` | tiene le righe che rispettano tutte le `rules`; le altre spariscono (non sono scarti) |
| `join` | `left`, `right` | unisce per chiave (`inner`, `left`, `right`, `full`), anche su più colonne; `fields` facoltativo |
| `distinct` | `source` | una riga per chiave (`by`) |
| `mapping` | `source` | i campi del risultato (riga per riga, poi `window(…)`), e nient'altro |
| `validate` | `source` | le righe che violano una delle `rules` vanno negli scarti, con il motivo |
| `expand` | `source` | `unpivot` (N colonne → N righe) o `split` (un valore con separatore → N righe) |
| `timeline` | `source` | periodi di validità contigui per gruppo: vince la priorità più alta dove si sovrappongono |
| `reduce` | `source` | una riga per `group_by`: `keep` (campo → aggregato) e `maintain` (campi uguali nel gruppo) |
| `union` | `sources` | righe di più passi, per nome di colonna: colonne di tutti i lati, vuote dove mancano |
| `order` | `source` | ordinamento ed eventuale progressivo (per riga o per gruppo) |

**Nomi**: solo lettere, cifre e `_` (`host_cobol`, non `host-cobol`: il `-` si leggerebbe come un meno).

**Come si leggono le colonne.** Dopo un input, un `filter` su un solo passo e un `distinct` le colonne sono
`src.<passo>.<colonna>`; dopo una `join` restano i nomi dei passi uniti (`src.clienti_attivi.saldo`,
`src.prodotti.categoria`). Dopo `mapping`, `validate`, `expand`, `timeline`, `reduce`, `union` e `order` il dataset
ha colonne semplici. Nei passi che leggono un solo passo un nome semplice è una colonna di quel passo (`saldo > 0`);
dentro un `mapping` un nome semplice è prima di tutto un campo dello stesso mapping (`credit` usa `saldo`).

**reduce.** `keep` è una mappa campo → aggregato (`count`, `count_distinct`, `sum`, `min`, `max`, `avg`, `first`,
`last`), più `min_by(campo, chiave)` / `max_by(campo, chiave)`: il valore del campo nella riga con la chiave minima o
massima del gruppo (una sola chiave per reduce). `maintain` elenca i campi da portare avanti che devono valere uguale in
tutto il gruppo: se non è così tutte le righe del gruppo vanno negli scarti («maintain x: valori diversi nel gruppo»).
Il risultato ha i campi di `group_by`, `maintain` e `keep`.

**Scarti e policy.** Gli scarti di un `validate` o di un `reduce` appartengono a ogni target che sta a valle, con il
nome del passo davanti al motivo. La policy (`threshold` con `min_rate`, `strict`, `lenient`; `reconcile: warn` per non
bloccare sulle quadrature) vale per tutti i target, oppure per il singolo target con `policy` sotto il target.

**Come gira.** Passi consecutivi letti da un solo passo confluiscono in un unico calcolo, nell'ordine mapping →
validate → expand → timeline → reduce → union → order: lo stesso codice del formato precedente, con le stesse
prestazioni. Un passo letto da più passi (o un `filter` dopo un `expand`) diventa un dataset intermedio: nei progetti
Spark SQL è una vista in cache, in Quarkus e Spark un dataset riusato. Nel laboratorio ogni passo ha la sua evidenza.

**Formato precedente.** Le regole con `sources`/`mapping`/`expand`/`reduce`/… si leggono ancora; il laboratorio le
segnala e il pulsante **Converti al formato pipeline** le riscrive (commenti compresi, stessi risultati):
`where` → `filter`, `validate_post` → `validate`, più blocchi mapping → `union`, `add_rows` → `mapping` + `union`,
`reduce` con `keep: min(x)` e `maintain` → `keep` con `min_by(campo, x)`.

### Espressioni

- Riferimenti: `src.<passo>.<colonna>`, `tgt.<campo>` o semplicemente `<campo>`, `$rows`.
- Operatori: `= != < <= > >= + - * / %`, `and`, `or`, `not`.
- Valori: `map`, `fixed`, `condition`, `lower`, `upper`, `trim`, `concat`, `substr`, `replace`,
  `coalesce`, `to_number`, `to_string`, `round`, `abs`, `len`, `add_days`.
- PIC COBOL: `pic(x, "S9(7)V99")` (come una MOVE: decimali troncati, cifre intere in eccesso = errore
  e riga scartata), `round_pic(x, "S9V9")` (MOVE … ROUNDED), `implied(x, "S9(5)V99")` (testo con virgola
  implicita e segno sovrapposto, es. `"001234N"` → `-123.45`).
- Condizioni: `not_null`, `is_null`, `not_empty`, `is_number`, `in`, `matches`, `between`, `fits_pic`.
- Aggregati (in `window`, `reconcile`, `reduce.keep`): `count`, `count_distinct`, `sum`,
  `min`, `max`, `avg`, `first`, `last`; solo in `reduce.keep`: `min_by`, `max_by`.
- Date: `add_days(data, giorni)` sposta una data AAAA-MM-GG di n giorni (anche negativi); 9999-12-31 resta «per
  sempre», una data non valida dà null.

I valori CSV sono testo: confronti e somme diventano numerici quando entrambi i lati sono numeri
(anche con la virgola decimale). Una cella vuota è `null`. `+ - * / %`, `sum` e `avg` lavorano in
decimale esatto (niente errori di virgola mobile: `0.1 + 0.2 = 0.3`); la divisione tiene 18 decimali.

### Campi calcolati

`fields` su un input, una `join` o un `distinct` aggiunge colonne calcolate riga per riga. Si usano come le altre
colonne: nella `on` di una join, nei `filter` e nei campi di tutti i passi, senza ripetere l'espressione. Ogni campo
vede quelli dichiarati prima di lui; niente `window()` né aggregati.

```yaml
  - name: rapporti
    type: csv
    separator: ";"
    fields:
      CD_company: condition(src.rapporti.COD_ABI = "01025", "01", "99")
  - name: rs
    type: join
    left: rapporti
    right: societa
    how: left
    on:
      - left: CD_company                  # campo calcolato usato come chiave
        right: CD_company
    fields:                               # si leggono come src.rs.<campo>
      DESCR: coalesce(src.societa.DESCR, "sconosciuta")
```

In una catena di join ogni passo entra una sola volta: per agganciare due volte gli stessi dati (le righe e le loro
chiavi distinte) si usa `distinct`.

### Linea temporale di validità (`timeline`)

Trasforma righe con un periodo di validità (`from`–`to`, date AAAA-MM-GG, estremi inclusi) in **periodi contigui
senza sovrapposizioni** per ogni gruppo. Dove più righe valgono nello stesso giorno vince quella con `priority` più
alta (a parità l'inizio più recente, poi la prima letta); finita una deroga torna a valere lo standard. `merge` fonde
i periodi attigui con gli stessi valori.

```yaml
  - name: periodi                         # lo standard con priorità 1, le deroghe con priorità 2
    type: union
    sources: [periodi_standard, periodi_deroga]
  - name: validita
    type: timeline
    source: periodi
    group_by: [rapporto, condizione]
    from: data_inizio                     # vuota = da sempre
    to: data_fine                         # vuota o 9999-12-31 = per sempre
    priority: priorita
    merge: [origine, valore]
  - name: solo_standard                   # un passo successivo legge la linea temporale già costruita
    type: filter
    source: validita
    rules:
      - origine = "STANDARD"
```

Standard dal 01/01 per sempre e deroga dal 01/03 al 31/03 → standard 01/01–28/02, deroga 01/03–31/03, standard
dal 01/04. Le righe con date non valide o con l'inizio dopo la fine sono ignorate (e segnalate), i periodi che nessuna
riga copre restano buchi (segnalati). Costo per gruppo O(n log n): nei progetti Spark e Spark SQL è un equi-join sul
gruppo più finestre sulle stesse chiavi, senza prodotti cartesiani.

### Ordinamento e progressivo (`order`)

Ordina le righe e, se serve, le numera. Per ogni campo di `by` vengono prima i null, poi i numeri in ordine numerico,
poi i testi; `campo desc` inverte. A parità resta l'ordine delle righe. `number` scrive un progressivo in `field`: uno
per riga oppure, con `per`, lo stesso numero per tutte le righe del gruppo (i campi di `per` devono essere i primi di
`by`). Con `width` il progressivo è testo con gli zeri davanti, comodo per un campo `PIC X(n)` di un tracciato host.

```yaml
  - name: flusso_ordinato
    type: order
    source: flusso
    by: [abi, rapporto, tipo_record, condizione]
    number:
      field: identificativo                         # chiave dell'evento
      per: [abi, rapporto]                          # uno per rapporto (senza per: uno per riga)
      start: 1
      width: 11                                     # 00000000001, 00000000002, …
```

Nei progetti Spark e Spark SQL l'ordinamento è un ORDER BY finale; il progressivo per gruppo è un `row_number()`
calcolato sui soli gruppi distinti e riportato sulle righe con un equi-join.

### Report (`report`)

Con `enabled: true` ogni esecuzione produce un report markdown: esito, target (righe, scarti, motivi della policy),
passi con le righe entrate e uscite, scarti raggruppati per motivo, quadrature. Con `debug: true` contiene anche le
prime `rows` righe (default 100) di ogni passo, in tabella: sono **dati reali**, va trattato come i dati elaborati.
Nel laboratorio si scarica dal pulsante «Report .md» dei risultati; i job Spark e Spark SQL lo scrivono in
`path/name`, il servizio Quarkus lo restituisce nel campo `report` del risultato.

### File dell'elaborazione ufficiale (`path`)

I dati di prova del laboratorio servono a verificare la regola; in produzione i file sono altri. Ogni input e
ogni target dichiara dove si trova il suo file ufficiale:

```yaml
pipeline:
  - name: deroghe
    type: host
    path: /dati/prod/pc999/deroghe.txt        # file da leggere
    copybook: TRACCIATO_DEROGHE.cpy
    encoding: latin1
    record: lines
  - name: map_new_to_old
    type: csv
    separator: ","
    encoding: utf-8                           # csv e json: utf-8 (default), latin1, cp1252
    path: hdfs:///prod/pc999/map_new_to_old.csv
targets:
  - source: pc999_ordinato
    schema: pc999_senza_deroghe@1.0
    output:
      format: host
      copybook: PCCON0_CNDZ0.cpy
      path: /dati/prod/pc999/out/CNDZ0.txt   # file da scrivere
      rejected_path: /dati/prod/pc999/out/CNDZ0_scarti.csv   # facoltativo: default accanto al file
```

Nel laboratorio il riquadro «Elaborazione ufficiale» (in Dati per ogni input, nella scheda «Uscita» dei risultati
per ogni target) mostra tracciato, record ed encoding e permette di scrivere il percorso: lo YAML si aggiorna da solo.

Lo **Spark SQL** generato legge da lì: in testa `SET mappinglab.input.<sorgente>=<percorso>`, poi per ogni input la
lettura esplicita — `USING csv/json/parquet` per i file di testo, e per i dataset host i byte del file (righe di testo,
`binaryFile`) decodificati **campo per campo secondo il copybook** (posizione e lunghezza in byte, zoned con segno,
COMP-3, COMP, COMP-1/2, code page EBCDIC o di testo), con il risultato nella vista `in_<sorgente>`. Il job Java esegue
le stesse istruzioni (per i record fissi usa `binaryRecords`, divisibile in partizioni) e scrive ogni target nel suo
percorso ufficiale.

**Esporta…** (barra in alto) scarica in un ZIP, o un file per volta: la regola YAML, lo Spark SQL, la configurazione
degli input e delle uscite (`<regola>.config.yaml`: formato, copybook, lunghezza del record, encoding, percorso) e tutti
i copybook.

### Spark SQL modificato a mano (`spark_sql`)

Nella vista **Spark SQL** il pulsante «Modifica» rende lo script modificabile (con colori, ricerca e sostituzione).
«Salva nello YAML» confronta il testo con lo script generato istruzione per istruzione — ogni istruzione ha una
chiave: `view:<nome>`, `cache:<nome>`, `set:<chiave>` — e salva le differenze nella regola:

- un'istruzione cambiata la **sostituisce** (`key` + `sql`), una cancellata si **toglie** (`remove: true`), una nuova
  si **aggiunge** dopo quella che la precede (`after`);
- le righe `SET mappinglab.input.<sorgente>=…` cambiano il `path` dell'input (vale anche il contrario).

```yaml
spark_sql:
  - key: view:m_condizioni_rapporto_1
    base: "3fa2c1d0"          # impronta dell'istruzione generata su cui si è lavorato
    sql: |
      CREATE OR REPLACE TEMPORARY VIEW `m_condizioni_rapporto_1` AS
      SELECT …
  - after: view:tgt_condizioni_rapporto
    sql: |
      CREATE OR REPLACE TEMPORARY VIEW `controllo_extra` AS SELECT count(*) AS n FROM `tgt_condizioni_rapporto`
  - key: cache:mb_condizioni_rapporto
    remove: true
```

Lo YAML resta la fonte: ogni sua modifica rigenera lo script, con le modifiche manuali applicate sopra (marcate
`-- ✎` nel testo). Se lo YAML cambia un'istruzione modificata a mano, la vista segnala «⚠ da rivedere». «Ripristina
generato» toglie tutte le modifiche. Il laboratorio esegue lo YAML: le modifiche manuali valgono nello script Spark
SQL, nell'esportazione e nel progetto Spark SQL (i cui test confrontano con i risultati del laboratorio), non nei
progetti Quarkus e Spark.

### Quadratura tra due flussi

Con una join `full` sulla chiave e un `filter` per caso si separano i record abbinati da quelli presenti in un solo
flusso; i controlli sugli altri attributi vanno in un `validate` e chi non li rispetta finisce negli scarti con il
motivo, riga per riga:

```yaml
  - name: coppie
    type: filter
    source: confronto                      # join full origine ↔ destinazione sulla chiave
    rules:
      - not_null(src.origine.rapporto) and not_null(src.destinazione.rapporto)
  - name: abbinati_righe
    type: mapping
    source: coppie
    fields: { … }
  - name: abbinati
    type: validate
    source: abbinati_righe
    rules:
      - divisa_a = divisa_b
      - abs(differenza) <= 0.01
```

Esempio completo in [`examples/quadratura`](examples/quadratura): regola, i due CSV e il file
`.mapping-lab.json` da aprire nel laboratorio con «Regole → Apri da file…».

### Dataset host (COBOL)

Con `options: { display_pic_always_string: true }` sull'input i numeri DISPLAY (zoned, `PIC 9`/`S9`) restano testo con
tutte le cifre (`00123`, `-001.20`) invece di diventare numeri: utile per codici e chiavi con gli zeri davanti.

Un sorgente `type: host` legge un dataset EBCDIC descritto da un copybook; un target con `output.format: host`
viene scritto nello stesso modo.

```yaml
sources:
  input:
    - name: movimenti
      type: host
      copybook: MOVIMENTI.cpy     # nella libreria «Copybook» del laboratorio, oppure il testo con `copybook: |`
      encoding: cp1144            # vedi la tabella sotto
      record: fixed               # fixed (FB) | variable (VB: ogni record ha l'RDW di 4 byte) | lines (una riga per record)
      float: ibm                  # COMP-1/COMP-2: ibm (z/OS, esadecimale) | ieee
targets:
  - schema: uscita@1.0
    rejected: uscita_scarti
    output: { format: host, copybook: USCITA.cpy, encoding: cp1144, rounding: truncate }
```

`encoding` dipende da **come è arrivato il file**, non da com'era sul mainframe:

| Il file | encoding | record |
|---|---|---|
| scaricato dal mainframe in **binario** (FTP `binary`, IND$FILE senza `ASCII CRLF`): byte EBCDIC, nessun a capo | la code page del dataset: `cp037`/`cp1140` (USA, con €), `cp280`/`cp1144` (Italia, con €), `cp500`, `cp273` | `fixed` (FB) o `variable` (VB) |
| trasferito in **modalità testo** (FTP `ascii`) o estratto su PC: si apre con un editor, una riga per record | `latin1` (ASCII), `cp1252` (Windows, con €) o `utf-8` | `lines` |

In un file di testo i numeri DISPLAY sono cifre leggibili; il segno sovrapposto (`S9`) è la lettera che resta
dopo la conversione (`{` `A`–`I` positivi, `}` `J`–`R` negativi). I campi COMP, COMP-3 e COMP-1/2 non
sopravvivono a un trasferimento in modalità testo: per quei tracciati il file va scaricato in binario.
Se un file di testo viene letto come EBCDIC, il laboratorio lo riconosce e dice cosa cambiare.

| Nel copybook | Supporto |
|---|---|
| `PIC X`, `PIC 9`, `S9(n)V9(m)` DISPLAY (zoned, segno sovrapposto) | lettura e scrittura |
| `SIGN LEADING/TRAILING SEPARATE` | lettura e scrittura |
| `COMP`, `COMP-4`, `COMP-5`, `BINARY` | lettura e scrittura (complemento a due) |
| `COMP-3` / `PACKED-DECIMAL` | lettura e scrittura (segno C/D/F) |
| `COMP-1`, `COMP-2` | lettura e scrittura (IBM HFP o IEEE) |
| `OCCURS` (anche annidati), `REDEFINES`, `FILLER`, livelli 66/88 | sì; le aree REDEFINES si leggono ma non si scrivono |
| PIC editate (`ZZZ9.99`) | come testo |
| `PIC P` (scala), `OCCURS DEPENDING ON` | non supportati (segnalati) |

Le colonne prendono il nome del campo con `_` al posto di `-` (`SPE-SALDO` → `src.speciale.SPE_SALDO`);
le occorrenze di `OCCURS` diventano `RATA_1`, `RATA_2`, … In scrittura i campi del copybook si abbinano
ai campi del target per nome (maiuscole/minuscole e `-`/`_` indifferenti). Una riga che non entra nel
tracciato (es. 10 cifre intere in un `S9(7)V99`) non viene scritta: finisce negli scarti con il motivo
e conta per la policy.

`parquet` indica il formato di produzione: nel laboratorio i dati di prova si forniscono in CSV o JSON.

## Nel laboratorio

- **Palette** (a sinistra dell'editor): blocchi (sorgente CSV o host, join, target, target host, mapping,
  expand, reduce, add_rows, quadratura, policy), campi già pronti (anche con PIC) e validazioni,
  funzioni e colonne delle sorgenti (dai copybook e dai CSV di prova). Si trascinano nell'editor o
  si inseriscono con un click: i blocchi vanno sempre nella sezione giusta, con l'indentazione giusta;
  campi ed espressioni dove li lasci.
- **Copybook**: libreria dei tracciati con il layout calcolato (offset, byte, usage) e una prova
  veloce delle PIC (`pic`, `round_pic`, `implied`, `fits_pic`). I copybook citati ma mancanti sono segnalati.
  **Importa da Excel** legge un `.xlsx` con un tracciato per foglio (nome, tipo `CHAR`/`DECIMAL`/`COMP-3`…,
  lunghezza come `5` o `15 (10,5)`, descrizione; oppure una riga di intestazione Campo/Tipo/Lunghezza/Decimali/PIC)
  e propone un copybook per foglio, con le descrizioni come commenti e il controllo del totale del record.
- **Dati di prova legati alle sorgenti**: eliminando una sorgente dal YAML si eliminano i suoi dati in tutti gli
  scenari (con «Annulla»); rinominandola, i dati la seguono; se torna (taglia e incolla) tornano anche i dati.
- **YAML / Spark SQL**: in alto a sinistra si passa dalla regola YAML allo script Spark SQL che ne viene generato,
  aggiornato a ogni modifica (sola lettura), con indice delle viste, ricerca, copia e download del `.sql`.
- **Disposizione delle sezioni**: i separatori fra regola, dati e risultati si trascinano (doppio clic per
  ripristinarli); ogni sezione si riduce a una barra (–) o va a tutto schermo (⤢, oppure Alt+1 regola, Alt+2 dati,
  Alt+3 risultati; Esc per tornare). Palette ed elenco dei passi si nascondono dai pulsanti «Palette» e «Passi»;
  in alto lo schermo intero del browser e il ripristino della disposizione. La disposizione resta tra le visite.
- **Regole salvate** («Regole», «Salva», ⌘S/Ctrl+S): ogni regola si salva con YAML, copybook usati, scenari e
  dataset di prova. **Nel browser** (IndexedDB: solo su quel computer) o **sul server** (cartella `DATA_DIR`
  del microservizio: condivise, con le ultime 10 versioni di ognuna). Si aprono, duplicano, eliminano ed
  esportano su file `.mapping-lab.json` (da riaprire con «Apri da file…» su un altro computer). Se due persone
  salvano la stessa regola, la seconda viene avvisata invece di sovrascrivere.
- **Scenari**: più insiemi di dati di prova con nome; si duplicano, si esportano/importano in JSON
  e si eseguono tutti insieme (riepilogo con esito, righe, scarti e quadrature per scenario).
  Ogni scenario diventa un test nel codice generato.
- **Dati host**: le righe si scrivono in chiaro in una griglia e il laboratorio le codifica nel
  tracciato; «Genera casuali» crea N righe valide; si carica e si scarica il `.dat`; la vista
  «Byte per record» mostra offset, esadecimale e valore di ogni campo. Lo stesso ispettore c'è
  per il dataset host prodotto (scheda «Uscita host»).
- **Cerca e sostituisci**: nell'editor YAML ⌘F/Ctrl+F cerca (parte dalla selezione), ⌘⌥F/Ctrl+H sostituisce,
  oppure il pulsante «Cerca». Opzioni maiuscole/minuscole (Alt+C), parola intera (Alt+W) ed espressione regolare
  (Alt+R, con `$1`, `$<nome>`, `$&` nella sostituzione); Invio/⇧Invio scorrono le corrispondenze, evidenziate nel
  testo, Esc chiude e seleziona la corrente. «Sostituisci» e «Tutte» si annullano con ⌘Z/Ctrl+Z. Nella vista
  Spark SQL (sola lettura) la stessa barra cerca nello script.
- **Scaricare i file host in testo**: accanto a «Scarica .dat EBCDIC» (i byte esatti, COMP e COMP-3
  compresi: è il file per il mainframe, da trasferire in **binario**) il menu «Testo ▾» dà la versione da
  aprire su PC: un record per riga, alfanumerici convertiti dalla code page, numerici (DISPLAY, COMP,
  COMP-3) in cifre con la virgola implicita del tracciato e, se hanno segno, segno separato in testa;
  COMP-1/COMP-2 in notazione esponenziale; campi in REDEFINES non ripetuti. In UTF-8 (a capo LF) o
  Windows-1252 (CR LF, un byte per carattere). «Copybook del testo» scarica il tracciato della versione
  testo (tutti i campi DISPLAY, `SIGN LEADING SEPARATE`): con `encoding: utf-8` (o `cp1252`) e
  `record: lines` il file testo si rilegge nel laboratorio o in un programma COBOL su PC con gli stessi
  valori del dataset host. Il dataset EBCDIC non viene mai convertito. Vale per l'uscita e per i dati di
  prova host.

Attenzione a `separator: |` senza apici: per YAML è l’inizio di un blocco di testo, non il carattere pipe.
Il validatore lo riconosce, lo interpreta come `|` e suggerisce di scrivere `separator: "|"`.
