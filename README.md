# PharmaChain — Blockchain-Powered Supply Chain Tracking for Counterfeit Prevention

**Project code: 27ITPS045** · *Block-chain-Powered Supply Chain Tracking System for Counterfeit Prevention in Pharma Industry*

Counterfeit drugs are a growing problem, and the pharma supply chain lacks end-to-end visibility. PharmaChain is a
track-and-trace system built on a blockchain. It gives authenticity, transparency and accountability across the whole
drug lifecycle, from manufacturer to distributor to wholesaler to pharmacy to patient.

## Expected-solution coverage

| # | Module | Type | Where it is implemented |
|---|--------|------|-------------------------|
| 1 | **QR Code and RFID Tagging**: digitally tag each medicine batch at origin | Dependent | `src/tagging/gs1.js` (GS1 GTIN-14 + **SGTIN-96 RFID EPC** encoder/decoder, checked against the official GS1 test vector), `src/tagging/codes.js` (**ECDSA-signed QR** codes for each batch and each unit), Portal → *Register batch*, `labels.html` (printable unit labels), Portal → *RFID reader* |
| 2 | **Blockchain Transaction Logging**: record each transfer of ownership | Dependent | `src/blockchain/*`: secp256k1-signed transactions, SHA-256 hash-linked blocks, Merkle roots and proof-of-work mining. A two-step **SHIP → RECEIVE** custody hand-off. The chain is persisted in `data/chain.json` and fully re-validated at start-up. |
| 3 | **Smart Contracts for Compliance**: enforce regulations and expiry dates automatically | Dependent | `src/contracts/compliance.js` executes **every** transaction. It enforces licences, custody, allowed distribution paths, shelf life, cold-chain limits (auto-quarantine), recalls, one-time dispensing, GTIN/RFID ownership and **automatic expiry** (an `EXPIRE` transaction is issued by the contract authority). Blocked attempts are written on-chain as `VIOLATION` records. |
| 4 | **Consumer Verification App**: let consumers scan products and check authenticity | Independent | `verify.html` is mobile friendly. It scans with the live camera (jsQR), from a photo upload or by manual entry. Results are **Genuine / Suspicious / Unsafe / Counterfeit**, with reasons, the pack's journey and a blockchain receipt. It also detects cloned labels and diverted packs. |
| 5 | **Supply Chain Analytics Dashboard**: show bottlenecks, fraud attempts and product movement | Independent | `dashboard.html` shows KPIs, product movement, units dispensed, **bottleneck analysis** (average dwell/transit hours per stage), delayed shipments, busiest routes, **fraud attempts** over time / by type / by city, batch status, stock by participant, an alert feed, a **block explorer** and a one-click **chain integrity check**. |

## Tech stack

- **Backend:** Node.js (≥ 18.17) + Express 5. The blockchain, smart contract and crypto are implemented from scratch with Node's built-in `crypto` (SHA-256, ECDSA secp256k1, scrypt).
- **Libraries:** `qrcode` (QR generation), `jsqr` (in-browser QR decoding), `chart.js` (dashboard charts).
- **Frontend:** plain HTML/CSS/JS with no build step.
- **Storage:** JSON files in `data/`. The blockchain is the single source of truth, and world state is rebuilt by replaying the chain.

## Setup and run

```powershell
npm install
```
```powershell
npm start
```

Then open **http://localhost:3000**.

The first time it starts, the server builds a realistic **demo network** covering about 110 days of activity. This
includes 9 participants, more than 25 tagged batches, shipments, dispensing, a recall, cold-chain quarantines, an
expired batch, blocked violations, and genuine, counterfeit and cloned consumer scans. Every record goes through the
same smart contract, so the whole chain is valid.

| Command | Purpose |
|---------|---------|
| `npm start` | Start the server (port 3000, or set `PORT`) |
| `npm run dev` | Start with auto-reload |
| `npm run seed` | **Reset** the network and regenerate the demo data (stop the server first) |
| `npm test` | Run the automated test suite (GS1 encoding, lifecycle, contract rules, verification, tamper detection) |
| `npm run tamper-demo` | Show that edited, re-mined, deleted or forged blocks are detected (works on an in-memory copy; your data is not touched) |

### Demo accounts (password `password123` for all)

| Username | Role | Organisation |
|----------|------|--------------|
| `regulator` | Regulator | Central Drug Regulatory Authority |
| `sunrise` | Manufacturer | Sunrise Pharmaceuticals Ltd (GS1 prefix 8901234) |
| `medicore` | Manufacturer | Medicore Laboratories (GS1 prefix 8905678) |
| `primelog` | Distributor | PrimeLogistics Distribution |
| `swiftmed` | Distributor | SwiftMed Distributors |
| `healthbridge` | Wholesaler | HealthBridge Wholesale |
| `citycare` | Pharmacy | CityCare Pharmacy |
| `greencross` | Pharmacy | GreenCross Pharmacy |
| `mediquick` | Pharmacy | MediQuick Pharmacy (**licence expired**, so its actions are rejected) |

### Scanning with a phone

The server prints a `Network:` address at start-up, for example `http://192.168.1.10:3000`. On the same Wi-Fi:

- Open `http://<that-ip>:3000/verify.html` on the phone. **Upload photo** opens the phone camera and works over plain HTTP.
- Browsers only allow the live **Scan with camera** mode over HTTPS or on `localhost`.
- To make printed QR labels point to that address, start with `PUBLIC_URL`:

```powershell
$env:PUBLIC_URL="http://192.168.1.10:3000"; npm start
```

## Suggested demo walkthrough

1. **Tagging:** sign in as `sunrise`, open **Register batch**, pick a product preset and register it. You get a signed batch QR, an SGTIN-96 EPC and printable unit labels.
2. **Transfer of ownership:** in **My inventory**, choose **Ship** and send the batch to *PrimeLogistics*. Sign in as `primelog`, open **Incoming** and choose **Receive**. Each step becomes a new block.
3. **Compliance:** as `primelog`, try shipping with a 35 °C dispatch temperature, or to *MediQuick* (expired licence). The contract rejects it and records the attempt on-chain. Receiving with an out-of-range temperature auto-quarantines the batch.
4. **Regulator:** sign in as `regulator` to recall a batch, release a quarantined batch, suspend or renew licences, register new participants and review violations.
5. **Consumer:** open **Verify Medicine** and try the sample packs, or scan a label from `labels.html` with a phone.
6. **Analytics:** open **Analytics** to see bottlenecks, fraud attempts, movement and alerts. Use **Verify chain integrity** in the explorer.
7. **Tamper-proofing:** run `npm run tamper-demo`.

## Architecture

```
server.js                    Express app, static files, expiry-sweep timer
src/
  config.js                  Rules & thresholds (shelf life, clone detection, allowed flows…)
  blockchain/
    crypto.js                SHA-256, secp256k1 ECDSA, scrypt, canonical JSON
    transaction.js           Signed transactions (id = hash of contents + nonce)
    block.js                 Merkle root, proof-of-work mining, structural validation
    ledger.js                Chain, submit → contract → mine, full replay/verification
  contracts/compliance.js    PharmaCompliance smart contract (all business rules)
  state.js                   World state rebuilt from the chain
  tagging/gs1.js             GTIN-14 & SGTIN-96 RFID EPC encode/decode
  tagging/codes.js           Signed QR payloads (PHU1 unit / PHB1 batch)
  services/supplyChain.js    Use-cases: register, tag, ship, receive, dispense, recall, verify
  services/analytics.js      KPIs, bottlenecks, fraud & movement analytics
  api.js / auth.js           REST API + session auth
  seed.js                    Demo network generator
public/                      index, portal, labels, verify, dashboard pages
scripts/                     seed & tamper demo
tests/                       node:test suite
```

### How counterfeit detection works

- **Forged label:** each QR code carries `PHU1.<unitId>.<ECDSA signature>` made with the manufacturer's private key. The verifier checks it against the manufacturer's public key on the chain. Without that private key, a counterfeiter cannot produce a valid code.
- **Unknown batch or serial:** the batch must exist on the chain, and the serial must be within the batch quantity.
- **Cloned label (a genuine code copied onto fakes):** every scan is logged on the chain. A pack scanned more than 5 times, or in 3 or more different cities, is flagged **Suspicious**.
- **Diversion:** a pack scanned by a consumer before it reaches a licensed pharmacy is flagged.
- **Recalled, expired or quarantined stock** is reported as **Unsafe**.

### REST API (summary)

`POST /api/auth/login` · `GET /api/participants` · `POST /api/participants` · `POST /api/participants/:id/license` ·
`GET/POST /api/batches` · `GET /api/batches/:id` · `POST /api/batches/:id/{ship|receive|dispense|recall|release}` ·
`GET /api/batches/:id/label` · `GET /api/batches/:id/units` · `GET /api/rfid/:epc` · `POST /api/verify` ·
`GET /api/analytics` · `GET /api/violations` · `GET /api/scans` · `GET /api/chain/{stats|blocks|blocks/:i|tx/:id|verify}`

### Configuration (environment variables)

| Variable | Default | Meaning |
|----------|---------|---------|
| `PORT` | `3000` | HTTP port |
| `PUBLIC_URL` | request host | Base URL embedded in QR codes |
| `POW_DIFFICULTY` | `3` | Leading zero hex digits required per block |
| `DATA_DIR` | `./data` | Where `chain.json` and `wallets.json` are stored |
| `DEMO_MODE` | on | Set to `false` to hide the sample-codes endpoint used by the verify page |

> `data/wallets.json` holds participants' private keys and password hashes. It is a custodial demo wallet and is ignored by `.gitignore`.
#   a k 4 5 6 6  
 