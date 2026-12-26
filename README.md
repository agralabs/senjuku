# Senjuku (せんじゅく) — Senjuku Nihongo (せんじゅく日本語)
### Japanese Reading Gym & Kana-Writing Web Application

An interactive Japanese reading, vocabulary, speaking, and Kana-writing web application inspired by *Minna no Nihongo* (Lessons 1–25). This app is intended as a classroom teaching companion, providing a 20-minute daily drill to accelerate classical learning.

It is built with a zero-external-npm Node.js v24 backend, vanilla ECMAScript modules, SQLite WAL mode, and the **Sumi & Urushi** + **Casual Pop** dual-theme design system.

> 📖 **Documentation**:
> - **Student User Guide**: [🇬🇧 English](docs/USER_GUIDE.md) | [🇮🇩 Bahasa Indonesia](docs/USER_GUIDE_ID.md)
> - **Solution Architecture & Deployment**: Detailed specifications, SRS formulas, database schemas, and Cloud Run / Docker / VM guides — [`docs/SOLUTION_DOCUMENTATION.md`](docs/SOLUTION_DOCUMENTATION.md)

---

## 🏗️ Solution Architecture

Senjuku is engineered as a lightweight, zero-dependency SPA + REST architecture designed for desktop and mobile browsers, deployable as a container on Cloud Run with Litestream continuous replication.

```mermaid
flowchart LR
    Browser["SPA Frontend\n(index.html, verify.html,\nESM js/*, css/*)"] -->|REST JSON + HttpOnly Cookie| Server["Node.js v24 HTTP Server\n(server.js + .env loader)"]
    Server --> Static["Static Asset Handler\n(Blocks /server, /database, /tools, *.db)"]
    Server --> API["Auth, Sync, Leaderboard,\nAdmin & Feature Router\n(server/auth.js)"]
    API --> DB["SQLite WAL Database\n(server/db.js -> node:sqlite)"]
    API --> TTS["Neural TTS Engine\n(server/tts.js -> data/tts-cache/)"]
    API --> Advisor["AI Study Advisor\n(server/advisor.js -> 5-Layer Guardrails)"]
    API --> Mailer["Zero-Dep TLS SMTP Client\n(server/mailer.js -> node:tls)"]
    TTS -->|HTTPS REST| GCloudTTS["Google Cloud TTS\n(ja-JP-Neural2-C / B)"]
    Advisor -->|HTTPS REST| Gemini["Google Gemini API\n(gemini-3.1-flash-lite)"]
    Mailer -->|Port 465 SSL/TLS| SMTP["smtp.yourdomain.com"]
    DB -.->|WAL Streaming| Litestream["Litestream Sidecar -> Object Storage"]
```

### Architectural Highlights

| Layer | Responsibility | Key Technologies |
|---|---|---|
| **Core Runtime** | Zero-dependency HTTP routing, static asset serving, path-traversal guards, security headers. | Native `node:http`, Node.js v24+ |
| **Persistence** | **Default: Optimized SQLite** (`node:sqlite` WAL, covering/partial indexes, prepared-statement cache, atomic `BEGIN IMMEDIATE` sync). **Optional: MariaDB** (`mysql2/promise` pool, `InnoDB utf8mb4`, chunked bulk upserts) with automatic fallback to SQLite if unreachable. | Native `node:sqlite` (default) / optional `mysql2` (MariaDB) |
| **Authentication & RBAC** | Salted `scrypt` hashing, constant-time timing guard, session cookies (`kk_session`), dual brute-force protection (20 req/15m per-IP + 5 fails/5m → 15m per-account lockout with `Retry-After`), active-user session revocation, and 3-tier RBAC (`student`, `teacher`, `admin`). | Native `node:crypto`, `server/http-utils.js`, `server/routes/*` |
| **Neural TTS** | Tokyo Japanese speech synthesis with permanent SHA-256 disk cache and browser voice fallback. | Google Cloud TTS Neural2 (`ja-JP-Neural2-C/B`) |
| **AI Study Advisor** | One-shot analytical coaching bullets based on aggregated user timing and mistake history (zero free-text chat). | Google Gemini API (`gemini-3.1-flash-lite`), `server/advisor/*` 5-layer guardrails |
| **Transactional Email** | Account activation, password reset, lesson clear, and grade unlock milestone notifications. | Native `node:tls` / `node:net` SMTP client (Port 465 SSL/TLS & Port 587 STARTTLS) |
| **UI Design System & Types** | Modular CSS with native `@layer` (`base`, `components`, `themes`, `overrides`), **Sumi & Urushi** + **Casual Pop** themes, and zero-build JSDoc TypeScript checking (`tsconfig.json` `checkJs` + `noEmit`). | Vanilla ESM + CSS `@layer` + JSDoc `checkJs` |

---

## 🎯 Core Features

1. **Bite-Sized 8-Question Drill Sessions (`SESSION_BYTE_SIZE = 8`)**:
   - **Mode Latihan (Learning Mode)**: **Flashcard**, **Tulis Cepat**, **Vocab Booster** (cascading *Kana* / *Kanji*), and **Speak Aloud** (`+3 XP` Word / `+5 XP` Sentence warm-up).
   - **Mode Quiz — Pilihan Ganda**: Cascading **Tebak Baca** (4-option reading recognition with unbiased Fisher-Yates answer slot shuffling) and **Kalimat Rumpang** (context-rich fill-in-the-blank grammar & particle drills with SVG visuals, `2×` coverage weight).
   - **Mode Quiz — Ketik Cepat**: Cascading **Kosa Kata** and **Kalimat Penuh** Kana writing enforced via the built-in Japanese Kana On-Screen Keyboard.
   - **Mode Quiz — Vocab Booster**: Cascading **Vocab Booster: Kana** and **Vocab Booster: Kanji** 3-pair drag-and-drop / click-swap matching with strict derangement shuffling.
   - **Mode Quiz — Speak Aloud**: Live Japanese pronunciation drill (`5` words + `3` short sentences, 50/50 random Kana/Kanji) via Web Speech API (`ja-JP`), awarding the **highest score multipliers** (`2.5×` Word / `+25 XP` base, `3.5×` Sentence / `+35 XP` base) with `25s`/`50s` Quiz timers and `Play Normal` / `Play Slow (0.7×)` in Learning Mode.
   - **Perbaiki Skor Saya & Spesial Katakana**: Targeted repetition of weak cards failed within the past 7 days, plus Katakana loanword blitz.

2. **Session Scoring & Early Exit Penalty**:
   - Explicit numerical scoring (`X / 100`) and correct count (`X / Y Soal Benar`).
   - Premature exits penalize all remaining unanswered questions as wrong, demoting cards in the SRS Leitner box.

3. **Audio Bank (`読 Audio Bank`) & Tokyo Neural2 TTS**:
   - Complete conversation transcripts (Bab 1–25, Tracks 001–087).
   - 3 Furigana display modes (*Tampilkan Semua*, *Hover to Reveal*, *Tanpa Furigana*).
   - High-fidelity Google Cloud Neural2 speech synthesis with permanent disk caching (`data/tts-cache/`).

4. **Kana Writing Companion (`書 Tulis Kana`)**:
   - All 46 Hiragana and 46 Katakana characters with KanjiVG animated stroke orders, step-by-step guides, mnemonics, and printable workbook mode (`Klee One` font).

5. **Progression, Scoring & Leaderboard**:
   - 5-Grade gradual block unlock system (Bab 1–5 &rarr; 6–10 &rarr; 11–15 &rarr; 16–20 &rarr; 21–25).
   - Transparent Bab question-bank coverage score (`score / 100`, or `100 🏆` upon mastery) with weighted multipliers (`1×` standard, `2×` Kalimat Rumpang, `2.5×` Speak Aloud Word, `3.5×` Speak Aloud Sentence) and **Total Skor (`/ 2.500`)** synced to the Leaderboard (with interactive `ℹ️ Cara Hitung Skor` guide).
   - Privacy-safe public Leaderboard (Weekly & All-Time ranked by `Total Skor → Total XP → Weekly Minutes`) and Sensei Admin Dashboard.

---

## 🚀 Quick Installation

### Prerequisites
- **Node.js v24.0.0+** (uses native `node:sqlite`; no external npm packages required).
- Or **Docker** (no local Node.js installation required).

### Option 1: Local Machine
```bash
git clone https://github.com/agralabs/senjuku.git
cd senjuku
cp .env.example .env
node server.js
```
Open **http://localhost:3000**.

### Option 2: Docker (Quick Container)
```bash
git clone https://github.com/agralabs/senjuku.git
cd senjuku
cp .env.example .env
docker build -t senjuku-nihongo .
docker run -d --name senjuku-nihongo --restart unless-stopped \
  -p 3000:3000 --env-file .env -e PORT=3000 -e DB_PATH=/data/senjuku.db \
  -v senjuku_data:/data senjuku-nihongo node server.js
```

### Option 3: Linux VM (Ubuntu / Debian)
```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs git
git clone https://github.com/agralabs/senjuku.git /opt/senjuku-nihongo
cd /opt/senjuku-nihongo
cp .env.example .env   # Configure BASE_URL, ADMIN_DEFAULT_*, SMTP_*
node server.js         # Or run via systemd + Caddy (see Solution Documentation)
```

### Option 4: Deploy with Optional MariaDB
By default, Senjuku Nihongo runs on **optimized SQLite** (`data/senjuku.db` or `data/kirakira.db`). To use **MariaDB** in production:

1. **Create the MariaDB database & user** (`utf8mb4_unicode_ci` required for Japanese Kanji/Kana + emoji):
   ```sql
   CREATE DATABASE senjuku CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   CREATE USER 'senjuku'@'%' IDENTIFIED BY 'YourStrongPassword!';
   GRANT ALL PRIVILEGES ON senjuku.* TO 'senjuku'@'%';
   FLUSH PRIVILEGES;
   ```
2. **Install the MariaDB driver (`mysql2`)**:
   ```bash
   npm install --omit=dev
   ```
3. **Configure `.env`**:
   ```env
   DB_HOST=127.0.0.1
   DB_PORT=3306
   DB_USER=senjuku
   DB_PASSWORD=YourStrongPassword!
   DB_NAME=senjuku
   # Set DB_STRICT_MARIADB=1 to disable automatic SQLite fallback in production
   DB_STRICT_MARIADB=1
   ```
4. *(Optional)* **Migrate existing SQLite data into MariaDB**:
   ```bash
   node tools/migrate-sqlite-to-mariadb.mjs data/senjuku.db
   ```
5. **Start the server** (tables and indexes are auto-created on first boot):
   ```bash
   node server.js
   ```
   *(Or run `docker compose up -d --build` using the included [docker-compose.yml](docker-compose.yml) which bundles `mariadb:11` + `senjuku-nihongo`.)*

### Option 5: Google Cloud Run (with GCS FUSE SQLite Persistence)
To deploy on Cloud Run with persistent SQLite + TTS cache on a GCS bucket:
1. Checkpoint your local SQLite DB into `data/senjuku.db` (`VACUUM INTO`) if migrating existing data.
2. Prepare a local `cloudrun-env.yaml` from `.env` (excluding Cloud Run's reserved `PORT` variable; ignored by `.gitignore`/`.dockerignore`/`.gcloudignore`).
3. Ensure the Cloud Run runtime service account has **`roles/storage.objectUser`** on your GCS bucket, then deploy with **`--max-instances=1`**, **`--memory=1Gi`**, and **`SQLITE_JOURNAL_MODE=DELETE`** *(required for GCS FUSE because GCS FUSE does not support SQLite WAL `mmap`)*:
```bash
gcloud run deploy senjuku-nihongo \
  --project=<EXACT_PROJECT_ID> \
  --region=us-central1 \
  --source=. \
  --allow-unauthenticated \
  --max-instances=1 \
  --memory=1Gi \
  --add-volume=name=senjuku-gcs,type=cloud-storage,bucket=<YOUR_GCS_BUCKET> \
  --add-volume-mount=volume=senjuku-gcs,mount-path=/mnt/gcs \
  --env-vars-file=cloudrun-env.yaml \
  --update-env-vars="NODE_ENV=production,DB_CLIENT=sqlite,DB_PATH=/mnt/gcs/senjuku.db,DB_SEED_PATH=/app/data/senjuku.db,SQLITE_JOURNAL_MODE=DELETE,TTS_CACHE_DIR=/mnt/gcs/tts-cache" \
  --quiet
```
*(For multi-instance Cloud Run scaling, use **Option 4: MariaDB / Cloud SQL** instead. Full details in [`docs/SOLUTION_DOCUMENTATION.md`](docs/SOLUTION_DOCUMENTATION.md#option-a-deploy-to-google-cloud-run-gcs-fuse-volume-mount-or-litestream).)*

### Default Admin Login (Fresh Install)
On a fresh SQLite database, `server/admin-bootstrap.js` automatically creates an active Admin (**Sensei**) account without requiring SMTP:
- **Email / Nickname**: `admin@senjuku.local` / `SenseiAdmin`
- **Default Password**: `AdminSenjuku123!` *(override via `ADMIN_DEFAULT_PASSWORD` in `.env`, or change immediately in **Profil → Ubah Kata Sandi** on first login)*.

> 📖 For full **GCP Cloud Run (Litestream + GCS)**, **Docker**, and **VM (systemd + Caddy HTTPS + automated backups)** guides, see [`docs/SOLUTION_DOCUMENTATION.md`](docs/SOLUTION_DOCUMENTATION.md#3-deployment-guide).

---

## 📂 Project Structure

```text
senjuku/
├── index.html                   # Main single-page application entry
├── verify.html                  # Email verification & password reset page
├── server.js                    # Zero-dependency Node.js HTTP server + .env loader
├── style.css                    # Modular CSS @layer entrypoint
├── tsconfig.json                # Zero-build JSDoc TypeScript checking (checkJs, noEmit)
├── package.json                 # Project metadata & start script (zero runtime deps)
├── Dockerfile                   # Production container (CyberPanel / Docker)
├── Dockerfile.cloudrun          # Cloud Run + Litestream container
├── docker-compose.yml           # Local / VPS Docker Compose config
├── litestream.yml               # Litestream SQLite WAL replication config
├── run.sh / start.bat           # Cloud Run & Windows startup scripts
├── .env.example                 # Environment template
│
├── css/
│   ├── base.css                 # Resets, typography & design tokens (@layer base)
│   ├── header.css               # Top header, nav tabs & mobile More sheet
│   ├── drills.css               # Drill setup, active arena & flashcard styles
│   ├── drills-extended.css      # Cloze, Sentence Romaji, Vocab Booster & Speak Aloud
│   ├── explorer.css             # Audio transcript viewer & furigana rules
│   ├── scorecard.css            # Progress charts & lesson coverage bars
│   ├── modals.css               # Shared modal dialogs & responsive rules
│   ├── auth-leaderboard.css     # Auth modal, profile & leaderboard styles
│   ├── kana-companion.css       # Kana stroke workbook & canvas styles
│   ├── ai-advisor.css           # AI Study Advisor report card styles
│   ├── sumi-urushi.css          # Sumi & Urushi unified editorial design system
│   └── casual-pop.css           # Casual & dynamic Neo-Brutalist/glass pop layer
│
├── server/
│   ├── auth.js                  # Modular /api/* router facade
│   ├── http-utils.js            # Shared HTTP, cookie, session, scrypt & rate-limit helpers
│   ├── routes/
│   │   ├── auth-routes.js       # /api/auth/* (register, verify, login, brute-force, password)
│   │   ├── profile-progress-routes.js # /api/profile, /api/progress/*, /api/leaderboard
│   │   ├── admin-routes.js      # /api/admin/* (Admin all-users & Teacher student-only RBAC)
│   │   └── activity-advisor-routes.js # /api/tts*, /api/activity/log, /api/advisor/*
│   ├── advisor.js               # AI Study Advisor orchestrator & context aggregator
│   ├── advisor/
│   │   ├── guardrails.js        # Layer 1/3/4 payload allowlist, sanitizer & 300-word cap
│   │   ├── fallback.js          # Deterministic rule-based coaching fallback
│   │   └── gemini.js            # Gemini REST client & structured JSON schema
│   ├── db.js                    # Native SQLite WAL layer, statement cache & atomic sync
│   ├── admin-bootstrap.js       # Default Admin auto-seed module (fresh install)
│   ├── tts.js                   # Neural TTS synthesizer & disk cache
│   └── mailer.js                # TLS/STARTTLS SMTP client for transactional emails
│
├── data/
│   ├── book-mapping.js          # Lessons 1–25 audio & chapter mapping
│   ├── lessons-*.js             # Transcripts & dialogues (Bab 1–25)
│   ├── kanji-vocabulary.js      # Kanji vocabulary master bank
│   ├── bank-15-25.js / bank-expansion.js # Extended Bab 15–25 vocabulary banks
│   ├── cloze-sentences.js       # Cloze fill-in-the-blank question bank
│   ├── cloze-illustrations.js   # SVG context visuals for Cloze drills
│   ├── vocab-booster.js         # 3-pair vocabulary matching bank
│   ├── sentence-romaji.js       # Full-sentence typing bank
│   ├── speak-aloud.js           # Speak Aloud word & sentence generator
│   ├── kana-strokes.js / katakana-strokes.js # 92 Hiragana/Katakana stroke data
│   └── tts-cache/               # SHA-256 cached Neural TTS audio files
│
├── js/
│   ├── core/
│   │   ├── types.js             # Shared JSDoc @typedef types
│   │   ├── api.js               # Centralized /api/* fetch wrapper & 401 hooks
│   │   ├── store.js             # EventTarget pub/sub state store
│   │   ├── prefs.js             # Romaji, Arti & Theme persistence + DOM sync
│   │   ├── router.js            # Tab navigation & mobile More sheet controller
│   │   └── shortcuts.js         # Global keyboard shortcuts (M, T)
│   ├── drills/
│   │   ├── queue.js             # Pure byte-queue builder & Fisher-Yates shuffles
│   │   ├── scoring.js           # Pure scoring, timers & early-exit penalty
│   │   ├── setup.js             # Setup persistence, lesson summary & daily goal math
│   │   └── renderer.js          # Active drill HUD timer & stats renderer
│   ├── auth/
│   │   └── modals.js            # Login, Register, Forgot Password & Profile modals
│   ├── leaderboard/
│   │   └── view.js              # Privacy-safe Papan Peringkat view
│   ├── admin/
│   │   └── sensei-dashboard.js  # Admin & Teacher Sensei dashboard view
│   ├── app.js                   # Main application orchestrator
│   ├── drills.js                # Drill engine facade
│   ├── auth-ui.js               # Auth & cloud progress sync controller
│   ├── srs.js                   # Leitner box spaced repetition engine
│   ├── audio.js                 # Neural2 & browser audio playback engine
│   ├── speech.js                # Web Speech API recognizer for Speak Aloud
│   ├── kana-keyboard.js         # Japanese Kana on-screen virtual keyboard
│   ├── kana-companion.js        # Kana writing workbook & stroke animator
│   ├── explorer.js              # Audio transcript viewer & shadowing
│   ├── scorecard.js             # SVG progress charts & coverage calculators
│   ├── ai-advisor.js            # AI Study Advisor UI integration
│   ├── progression.js           # Grade block unlock & celebration modals
│   └── weakness.js              # Mistake focus (Perbaiki Skor Saya)
│
├── docs/
│   ├── SOLUTION_DOCUMENTATION.md # Technical specification, modularity & deployment guide
│   ├── USER_GUIDE.md             # Student User Guide (English)
│   └── USER_GUIDE_ID.md          # Student User Guide (Bahasa Indonesia)
│
└── tools/
    ├── manage-user.mjs          # Admin CLI tool (list, set-admin, set-teacher, set-student, verify, toggle)
    ├── migrate-sqlite-to-mariadb.mjs # One-time SQLite -> MariaDB data migration CLI
    ├── reset-password.mjs       # Emergency admin password reset CLI
    ├── test-smtp.mjs            # SMTP connectivity diagnostic CLI
    ├── verify-tenancy-rbac.mjs  # Multi-user tenancy, Admin/Teacher/Student RBAC & privacy suite
    ├── verify-answer-randomization.mjs # 2,000-iteration statistical test suite
    ├── verify-early-exit-and-scores.mjs # Scoring & early exit verification
    └── verify-*.mjs             # Zero-dependency automated test suites
```

---

## 🧪 Verification & Automated Tests

All test suites run natively using Node.js without third-party test runners:

```bash
# Verify multi-user tenancy, Admin/Teacher/Student RBAC & privacy
node tools/verify-tenancy-rbac.mjs

# Verify session scoring & early exit penalty
node tools/verify-early-exit-and-scores.mjs

# Verify 2,000-iteration statistical answer & question randomization
node tools/verify-answer-randomization.mjs

# Verify multi-user authentication, tokens, lockout & security
node tools/verify-multiuser-auth.mjs

# Verify AI Study Advisor guardrails & quota
node tools/verify-ai-advisor.mjs
```

---

## 📄 License

This project is licensed under the MIT License.
