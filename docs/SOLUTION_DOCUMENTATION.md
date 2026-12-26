# Senjuku Nihongo (せんじゅく日本語) — Solution Design Document

**Branding:** Senjuku (Full Name: Senjuku Nihongo / せんじゅく日本語)  
**Version:** 2.6 (Bab 1–25, Kana Writing Companion, Google Cloud Neural2 TTS, Gemini AI Study Advisor, Sumi & Urushi + Casual Pop Web/Mobile UI, Total Skor Leaderboard, Multi-User RBAC, SQLite + Litestream)  
**Runtime:** Node.js v24+ (Zero External npm Dependencies — Native `node:http`, `node:sqlite`, `node:crypto`, `node:tls`, `fetch`)

---

## 1. Application Functionality

**Senjuku Nihongo Reading Gym** (brand: **Senjuku**) is an interactive Japanese reading & Kana-writing web application inspired by *Minna no Nihongo* (**Bab 1–25**, Audio Tracks **001–087**), engineered as a single responsive web app for desktop and mobile browsers.

### 1.1 Access Control & Multi-User Accounts
- **Registered Users Only (Auth Gate)**: Anonymous browsing is blocked both in the UI (`body.auth-gate-locked`) and on the API (`/api/leaderboard`, `/api/progress/*`, `/api/profile`, `/api/achievements/*`, `/api/tts*`, `/api/activity/*`, `/api/advisor/*`, `/api/admin/*` return `401 Unauthorized` without a valid session cookie).
- **Email-Link Registration**: Users register with **Nickname + Email** only. A single-use 24-hour verification link is emailed via TLS SMTP (`smtp.yourdomain.com:465`). Clicking the link opens `verify.html` to set a password and immediately activates & signs in the account.
- **Forgot Password**: Clicking **Lupa kata sandi?** in the Login modal sends a 24-hour single-use reset link (`verify.html?token=...&mode=reset`) and clears any active login lockout upon password reset.
- **Roles (3-Tier RBAC & Multi-User Tenancy)**:
  - **`student`** *(default)*: Strictly isolated to own progress, SRS cards, profile, AI Advisor, and privacy-safe Papan Peringkat. All `/api/admin/*` endpoints return `403 Forbidden`.
  - **`teacher`** *(Sensei / Guru)*: Everything `student` has, plus read access to **`教 Dashboard Sensei`** overview and **all students only** (`role IN ('student', 'member')`) — cannot view `admin` or other `teacher` accounts (`403`), cannot change roles or disable accounts (`403`), and private student emails are masked (`null`) and excluded from search to preserve user privacy.
  - **`admin`**: Everything `teacher` has, plus full visibility and management of **all users** (`admin`, `teacher`, `student`, `member`), role assignment, manual verification, and account activation/deactivation (with self-demotion/self-disable blocked and immediate session revocation when `is_active = 0`).
- **Login Brute-Force Protection**: Dual-layer defense combining per-IP sliding-window rate limiting (`20` requests / `15` min per IP), persistent SQLite per-account lockout (`5` failures / `5` min → `15`-minute lockout), standard `Retry-After` HTTP headers, constant-time dummy `scrypt` verification for non-existent accounts, and a live countdown lock on the Login button (`js/auth-ui.js`).
- **Membership Tiers**: `free` and `pro` (editable in the Profile & Membership modal, badge shown in header & Leaderboard).

### 1.2 Drill Modes (Quiz Mode vs. Learning Mode)
Each drill session draws a **bite-sized byte of 8 questions** (`SESSION_BYTE_SIZE = 8`) from selected lessons across Bab 1–25 (presets: `Semua`, `1-5`, `6-10`, `11-15`, `16-20`, `21-25`, `Reset`):

| Mode | Format | Quiz Mode Timer | Learning Mode Timer | Audio Limit |
|---|---|---:|---:|---|
| **Pilihan Ganda: Tebak Baca** | 4-option reading recognition | **30 s / Q** | No limit (Flashcard) | Quiz: **3× manual**<br>Learning: **5× manual** (autoplay exempt) |
| **Ketik Cepat: Kosa Kata** | Kana writing via **Japanese Kana On-Screen Keyboard** (no Romaji auto-convert) | **30 s / Q** | **30 s / Q** (`Tulis Cepat`) | Quiz: **3× manual**<br>Learning: **5× manual** |
| **Vocab Booster: Kana** | 3 Indonesian ↔ 3 Kana pairing (click-swap, ▲/▼, drag-and-drop; 1-shot all-or-nothing) | **30 s / Q** | No limit | Learning: **5× manual** |
| **Vocab Booster: Kanji** | 3 Indonesian ↔ 3 Kanji pairing (1-shot all-or-nothing) | **30 s / Q** | No limit | Learning: **5× manual** |
| **Ketik Cepat: Kalimat Penuh** | Full-sentence Kana writing from audio transcripts via Kana On-Screen Keyboard | **50 s / Q** | **50 s / Q** (`Tulis Cepat`) | Quiz: **3× manual**<br>Learning: **5× manual** |
| **Pilihan Ganda: Kalimat Rumpang** | Fill-in-the-blank Kana/Kanji only + SVG context visual (2× weight, mandatory 100%) | **30 s / Q** | No limit | Quiz: **3× manual**<br>Learning: **5× manual** |
| **Speak Aloud (Word / Sentence)** | Live reading via Web Speech API (`ja-JP`), 5 words + 3 short sentences, 50/50 Kana/Kanji (`2.5×` Word / `3.5×` Sentence) | **25 s / Word**<br>**50 s / Sentence** | No limit | Quiz (no answer reveal) & Learning (`Play Normal` / `Play Slow 0.7×`) |
| **Perbaiki Skor Saya** | Targeted repetition of mistakes made in the last 7 days | **25 s / Q** | No limit | Quiz: **3× manual**<br>Learning: **5× manual** |
| **Spesial Katakana** | Loanword Katakana reading blitz | **25 s / Q** | No limit | Quiz: **3× manual**<br>Learning: **5× manual** |

### 1.2.1 Bite-Sized Byte Generation & Unbiased Randomization (`js/drills.js`)
- **Question Presentation Order Randomization (`buildByteQueue`)**:
  - Pulls candidate questions prioritizing uncovered items first (`coverageCredit === 0`), followed by learning-only items (`0 < credit < 1.0`), then spaced-repetition due review cards.
  - Slices a bite-sized byte of exactly 8 questions (`SESSION_BYTE_SIZE = 8`), then executes an unbiased **Fisher-Yates shuffle** on the final 8-question byte queue so new cards, learning cards, and review cards are interleaved uniformly without predictable sequencing.
- **Answer Appearance Randomization**:
  - **4-Option MCQ & Kalimat Rumpang (Cloze)**: The correct answer and 3 dynamically drawn distractors are shuffled using an unbiased Fisher-Yates algorithm, ensuring the correct answer appears uniformly across all 4 button positions (A, B, C, D / slots 0..3) with no bias toward any specific position.
  - **Vocab Booster 3-Pair Matching (Kana & Kanji)**: The right-hand column options are shuffled using a **strict derangement shuffle** (`shuffled[i].id !== left[i].id` for all \(i \in \{0, 1, 2\}\)), guaranteeing that zero cards start pre-aligned in their matching row at question load time.

### 1.2.2 Session Scoring, Completion Modal & Early Exit Penalization (`js/drills.js`, `js/app.js`)
- **Explicit Numerical Score & Question Count Display (`#sessionCompleteModal`)**:
  - **Jawaban Benar**: Explicitly displays how many questions were answered correctly out of the session total (e.g., **`8 / 8 Soal Benar`** or **`6 / 8 Soal Benar`**), eliminating ambiguous passive terminology.
  - **Skor Sesi**: Prominently presents a scaled numerical score (**`Skor: X / 100`**) with dynamic semantic color-coding:
    - **Emerald Green** (`highlight-green`): Score \(\ge 80\) (Passing / Full Target).
    - **Amber Gold** (`highlight-gold`): Score \(50 \le \text{Score} < 80\) (Satisfactory).
    - **Urushi Red** (`highlight-red`): Score \(< 50\) (Needs Improvement).
  - **Learning Mode Transparency**: Explicitly indicates that Learning Mode contributes 10% coverage weight relative to Quiz Mode (**`100 / 100 (Bobot 10% Belajar)`**).
  - **Cakupan Bank Soal Bab**: Displays the total calculated coverage score achieved so far (**`score / 100`**, or `100 🏆` upon full mastery) directly beside each Bab progress bar, intentionally omitting redundant raw decimal percentages to keep student feedback clean, focused, and immediately actionable.
- **Early Exit Penalization (Unanswered = Wrong)**:
  - If a student finishes or exits a session prematurely (via the `#finishDrillBtn` "Akhiri sesi sekarang" button or timer expiration) before completing all 8 questions:
    1. **Unanswered Question Detection**: `unanswered = Math.max(0, totalByte - cardsReviewed)`.
    2. **Automatic Failure Attribution**: `this.wrongCount += unanswered`.
    3. **SRS Leitner Box Demotion**: In Quiz Mode, every remaining unanswered card is immediately recorded as failed in the SRS engine via `progress.recordCardReview(card.id, false)`, demoting its Leitner stage, resetting streak to 0, logging a mistake timestamp, and scheduling it for immediate repeat. This strictly prevents students from dodging difficult questions.
    4. **Full-Byte Score Scaling**: The session score is calculated against the full 8 questions: `Math.round((correctCount / totalByte) * 100)`. For example, answering 2 correctly out of 8 yields a score of **`25 / 100`** (not 100% or 67%).
    5. **Completion Bonus Forfeiture**: Session completion bonus XP (`15 XP` / `50 XP`) is forfeited if `unanswered > 0`.
    6. **Transparent UI Reporting**: The completion modal displays clear feedback: e.g., **`2 / 8 Soal Benar`** with annotation `(6 belum dijawab = salah)`.
  - Confirmation prompt on early exit explicitly warns the user: *"Akhiri sesi sekarang? Soal yang belum dijawab akan dihitung sebagai salah."*

### 1.2.3 Availability & Visual Appearance of Romaji & Translation (Arti) in Quiz Mode vs. Learning Mode
Reading aids are controlled globally via header toggle buttons (`#headerToggleRomajiBtn`, `#headerToggleTransBtn`), in-drill HUD pills (`#drillHudToggleRomajiBtn`, `#drillHudToggleTransBtn`), and keyboard shortcuts (**`M`** for Romaji, **`T`** for Arti/Translation). Settings persist in `localStorage('kirakira_reading_prefs')` and toggle CSS classes `body.hide-romaji` and `body.hide-translation` on `document.body` (causing matched `.disp-romaji` and `.disp-translation` elements to instantly switch `display: none !important`).

To ensure pedagogical rigor (preventing cognitive crutches during active testing while providing rich, multi-layered scaffolding during learning and review), the system strictly distinguishes **how** and **where** these aids visually appear between **Quiz Mode** and **Learning Mode**:

#### A. How Reading Aids Appear in Quiz Mode (Mode Kuis)
- **Active Question State (During Countdown)**:
  - **Romaji Appearance**: **Strictly Excluded & Hidden**. In MCQ reading drills, the 4 option buttons (1–4 / A–D) render authentic Kana only (`<span class="opt-text">${opt}</span>`). Romaji never renders in the question prompt or option cards, ensuring students cannot lean on Latin letters. In Typing drills, Romaji is completely blocked from the input field (Kana On-Screen Keyboard is enforced). In Cloze and Full-Sentence Typing, Romaji is suppressed entirely during the question timer.
  - **Translation (Arti) Appearance**: In Kanji reading and word typing, the Indonesian translation of the *context sentence* (`<p class="drill-sentence-id disp-translation">"${card.sentenceId}"</p>`) appears as an italicized quote below the Japanese sentence to clarify sentence context. Pressing **`T`** (or clicking the HUD/Header toggle) instantly shows or hides this quote. In Cloze and Full-Sentence Typing, sentence translation is completely hidden during the active question countdown to test genuine contextual comprehension.
- **Feedback Drawer State (After Submitting Answer or Timeout)**:
  - An animated drawer slides open below the drill card:
    - **Romaji**: Appears in parentheses immediately adjacent to the emerald/ruby reading badge: `<span class="badge-reading">${card.kana}</span> <span class="quiz-romaji disp-romaji">(${card.romaji})</span>`. Shows or hides dynamically with the Romaji toggle (**`M`**).
    - **Translation (Arti)**: Appears on a dedicated row: `<p class="quiz-meaning-row disp-translation"><strong>Arti:</strong> ${card.meaningId}</p>`. Shows or hides dynamically with the Translation toggle (**`T`**).

#### B. How Reading Aids Appear in Learning Mode (Mode Belajar)
Learning Mode is engineered as an instructional study guide rather than an exam, making rich reading and translation scaffolding readily accessible across distinct interactive components:
- **Flashcard Format (Tebak Bacaan Belajar)**:
  - **Front Face**: Displays only the large target Kanji (`.large-kanji.flashcard-kanji-target`), paired with the **`Tampilkan Kartu (tekan spasi)`** reveal button below. Romaji and Translation are intentionally absent from the front face to encourage initial active memory recall.
  - **Back Face (Flipped on Card Click or Spacebar)**:
    - **Romaji**: Displayed prominently in parentheses right beside the large Kana reading: `<span class="flashcard-kana">${card.kana}</span> <span class="flashcard-romaji disp-romaji">(${card.romaji})</span>`. Controlled by the Romaji toggle (**`M`**).
    - **Translation (Arti)**: Displayed in two dedicated locations:
      1. Meaning line: `<div class="flashcard-meaning-row disp-translation"><span class="flashcard-meaning-label">Arti:</span> <span class="flashcard-meaning-text">${card.meaningId}</span></div>`.
      2. Context sentence quote: `<p class="fc-sentence-id disp-translation">"${card.sentenceId}"</p>`. Controlled by the Translation toggle (**`T`**).
- **Word Typing Learning Format**:
  - Positions an explicit **Learning Hints Bar (`.learning-hints-bar`)** right between the target Kanji and the context sentence box:
    - **Romaji Hint**: `<span class="learning-hint-item disp-romaji">Bacaan: <strong class="hint-kana">${card.kana}</strong> <span class="hint-romaji">(${card.romaji})</span></span>`.
    - **Translation Hint**: `<span class="learning-hint-item disp-translation">Arti: <strong class="hint-meaning">${card.meaningId}</strong></span>`.
    - Both hints can be toggled on/off independently via **`M`** and **`T`** without leaving the keyboard.
- **Full-Sentence Typing Learning Format (`sentence_romaji`)**:
  - Features an instructional **Sentence Learning Hints Box (`.sentence-romaji-learning-hints`)** above the input area:
    - **Romaji**: `<span class="learning-hint-item disp-romaji"><strong>Romaji:</strong> ${card.romaji}</span>`.
    - **Translation**: `<span class="learning-hint-item disp-translation"><strong>Arti:</strong> ${card.translation}</span>`.
    - Also includes an interactive `"👁️ Lihat Kunci Kana"` button allowing learners to preview the Kana character sequence prior to submission.
- **Vocab Booster 3-Pair Matching Learning Format**:
  - **Right-Hand Cards (Kanji Mode)**: Displays a subtle Kana reading sub-pill (`<span class="vb-kana-hint disp-romaji">${right.kana}</span>`) directly below each Kanji character. Controlled by the Romaji toggle (**`M`**).
  - **Pronunciation Audio**: An individual audio speaker button (`🔊`) is attached to each card row for on-demand playback.
  - **Left-Hand Cards**: Always displays the Indonesian meaning (`.vb-meaning-text`). Because this meaning represents the matching puzzle's question prompt itself, it remains permanently visible and is not suppressed by the translation toggle.

#### C. Simple Matrix: Availability (ON / OFF) of Romaji & Translation by Part & Mode

| Tipe Soal (Question Type) | Bagian / Komponen (Part) | Mode Kuis: Romaji | Mode Kuis: Arti | Mode Belajar: Romaji | Mode Belajar: Arti | Penjelasan Tampilan & Shortcut |
|---|---|:---:|:---:|:---:|:---:|---|
| **1. Pilihan Ganda: Tebak Baca** | **Pilihan Jawaban (Opsi 1–4)** | ❌ **OFF** | ❌ **OFF** | *N/A (Flashcard)* | *N/A (Flashcard)* | Opsi tombol kuis hanya berisi Kana murni (`opt-text`) |
| | **Kalimat Contoh Soal** | ❌ **OFF** | ✅ **ON (`T`)** | *N/A (Flashcard)* | *N/A (Flashcard)* | Terjemahan kalimat konteks sebagai kutipan (`T`) |
| | **Flashcard: Sisi Depan** | *N/A (Opsi MCQ)* | *N/A (Opsi MCQ)* | ❌ **OFF** | ❌ **OFF** | Hanya Kanji target besar untuk memicu *active recall* |
| | **Flashcard: Sisi Belakang** | *N/A (Opsi MCQ)* | *N/A (Opsi MCQ)* | ✅ **ON (`M`)** | ✅ **ON (`T`)** | Muncul setelah klik/spasi: `kana (romaji)` & baris arti |
| | **Laci Pembahasan (Feedback)** | ✅ **ON (`M`)** | ✅ **ON (`T`)** | *N/A (Flashcard)* | *N/A (Flashcard)* | Lencana bacaan + `(romaji)` dan baris arti terjemahan |
| **2. Ketik Cepat: Kosa Kata** | **Kotak Input Jawaban** | ❌ **OFF** | ❌ **OFF** | ❌ **OFF** | ❌ **OFF** | Wajib Keyboard Kana (input Romaji ditolak sistem) |
| | **Hint Bar Pembelajaran** | ❌ **OFF** | ❌ **OFF** | ✅ **ON (`M`)** | ✅ **ON (`T`)** | `.learning-hints-bar` di atas input: `Kana (Romaji)` & Arti |
| | **Kalimat Contoh Soal** | ❌ **OFF** | ✅ **ON (`T`)** | ❌ **OFF** | ✅ **ON (`T`)** | Terjemahan konteks di bawah kalimat Jepang (`T`) |
| | **Laci Pembahasan (Feedback)** | ✅ **ON (`M`)** | ✅ **ON (`T`)** | ✅ **ON (`M`)** | ✅ **ON (`T`)** | Kunci bacaan Kana + Romaji dan arti kata |
| **3. Vocab Booster: Kana** | **Kartu Kiri (Makna)** | ❌ **OFF** | 🔒 **ON (Tetap)** | ❌ **OFF** | 🔒 **ON (Tetap)** | Makna Indonesia = prompt soal (selalu tampil) |
| | **Kartu Kanan (Kana)** | ❌ **OFF** | ❌ **OFF** | ❌ **OFF** | ❌ **OFF** | Tombol pasangan hanya menampilkan Kana |
| **4. Vocab Booster: Kanji**| **Kartu Kiri (Makna)** | ❌ **OFF** | 🔒 **ON (Tetap)** | ❌ **OFF** | 🔒 **ON (Tetap)** | Makna Indonesia = prompt soal (selalu tampil) |
| | **Kartu Kanan (Kanji)** | ❌ **OFF** | ❌ **OFF** | ✅ **ON (`M`)** | ❌ **OFF** | Sub-pill Kana (`.vb-kana-hint`) di bawah Kanji + audio `🔊` |
| **5. Ketik Cepat: Kalimat Penuh** | **Saat Mengetik (Timer)** | ❌ **OFF** | ❌ **OFF** | ✅ **ON (`M`)** | ✅ **ON (`T`)** | Kuis: disembunyikan. Belajar: kotak hint + *"Lihat Kunci"* |
| | **Laci Pembahasan (Feedback)** | ✅ **ON (`M`)** | ✅ **ON (`T`)** | ✅ **ON (`M`)** | ✅ **ON (`T`)** | Transkrip Romaji dan arti kalimat lengkap |
| **6. Pilihan Ganda: Kalimat Rumpang**| **Saat Soal Aktif** | ❌ **OFF** | ❌ **OFF** | ❌ **OFF** | ✅ **ON (`T`)** | Kuis: tanpa terjemahan. Belajar: terjemahan kalimat aktif (`T`) |
| | **Laci Pembahasan (Feedback)** | ✅ **ON (`M`)** | ✅ **ON (`T`)** | ✅ **ON (`M`)** | ✅ **ON (`T`)** | Kalimat utuh + bacaan Romaji & terjemahan Indonesia |
| **7. Audio Transcript** | **Gelembung Dialog** | ✅ **ON (`M`)** | ✅ **ON (`T`)** | ✅ **ON (`M`)** | ✅ **ON (`T`)** | Bubble Romaji & terjemahan dialog per baris percakapan |
| **8. Tulis Kana (Workbook)** | **Header Karakter** | 🔒 **ON (Tetap)** | *N/A* | 🔒 **ON (Tetap)** | *N/A* | Fonem rōmaji (`a, i, u...`) pemandu goresan |

### 1.3 Japanese Kana On-Screen Keyboard (`js/kana-keyboard.js`)
- Replaces auto Romaji→Kana conversion in both Word Typing and Full-Sentence Typing to genuinely test Kana writing skills.
- Full 10-column Gojūon grid (compact `42px` touch keys on mobile `<= 600px`) with **Hiragana / Katakana** switcher + live character modifiers: **`゛` (Dakuten)**, **`゜` (Handakuten)**, **`小` (Small Kana: っゃゅょ)**, **`ー`**, **`⌫`**, and **`C`**.
- Latin/Romaji answers are rejected with an inline reminder.

### 1.4 Kana Writing Companion — `書 Tulis Kana` (`js/kana-companion.js`, `data/kana-writing-data.js`)
- Unified **Hiragana & Katakana** stroke-order workbook module covering all 46 Hiragana and 46 Katakana characters across 10 Gojūon rows.
- Authentic **KanjiVG stroke-order SVG paths** with animated stroke playback, numbered stroke guides, step-by-step inspection, mnemonic memory tips, native Japanese pronunciation audio, and printable paper-workbook practice sheet mode (`Klee One` brush-terminal font).

### 1.5 Audio Transcript & Native Japanese Neural TTS (`js/explorer.js`, `js/audio.js`, `server/tts.js`)
- Complete conversation transcripts (**Bab 1–25**, Tracks **001–087**) with exact section mapping badges (`会話 (Conversation)`, `問題 1番 (Exercise 1)`, `問題 2番/3番`), hairline dialogue row separators, and horizontal scrollable Bab chip strip on mobile.
- 3 Furigana modes (**Tampilkan Semua**, **Hover to Reveal**, **Tanpa Furigana**), Romaji & Indonesian toggles, interactive Kanji detail modal, **Shadowing Auto-Play**, and a **🎙️ Suara** voice diagnostic/test panel.
- **Native Tokyo Japanese Neural TTS (`/api/tts`)**:
  - **Priority 1 — Google Cloud Text-to-Speech (Neural2)** *(1M free chars/month)*: `ja-JP-Neural2-C` (native Tokyo male) and `ja-JP-Neural2-B` (native Tokyo female), `MP3` at `speakingRate: 0.96`.
  - **Optional Alternatives**: Azure Speech (`ja-JP-KeitaNeural` / `ja-JP-NanamiNeural`) or local offline VOICEVOX (`Speaker 13` / `Speaker 2`).
  - **Permanent Disk Cache**: Synthesized MP3/WAV files are hashed by `sha256(provider|voice|text)` and stored permanently in `data/tts-cache/`, ensuring repeated drills incur zero extra API cost.
  - **Priority 2 — Browser Fallback**: Gracefully falls back to ranked native browser Japanese voices (Edge Keita/Nanami, macOS Otoya/Kyoko, Android `ja-JP`) when offline or unconfigured.

### 1.6 AI Study Advisor (`server/advisor.js`, `js/ai-advisor.js`, `css/ai-advisor.css`)
- Embedded in **進 My Progress** (`#tab-scorecard`), providing one-shot, data-backed coaching reports (strictly **not** a chatbot — zero free-text inputs or chat loops).
- **Real-Data Analytics**: Aggregates `user_progress`, `user_srs_cards` (joined against all 4 curriculum banks), and 30-day `user_activity_logs` (bucketed into 4 local time-of-day windows + weekday vs. weekend) into a zero-PII JSON snapshot.
- **Gemini Integration + Deterministic Fallback**: Calls Google Gemini REST API (`GEMINI_ADVISOR_MODEL`, e.g., `gemini-3.1-flash-lite` / `gemini-3.5-flash-lite`, structured `responseSchema`, `thinkingLevel: low`) to generate 3–5 fluid coaching bullets (**Strength**, **Needs Work**, **Best Timing**, **Next Step**) up to **300 words** in Bahasa Indonesia (default) or English. Falls back automatically to deterministic real-data coaching if `GEMINI_API_KEY` is absent or unreachable.
- **5-Layer Non-Chatbot Guardrails & Quota**:
  1. Strict payload allowlist (`{ forceRefresh, locale }` only).
  2. Zero-PII server-side aggregation (never sends email, nickname, or raw user text to Gemini).
  3. Locked analytical system instruction prohibiting greetings, follow-up questions, or fabricated stats.
  4. Post-response sanitizer (`validateAndSanitizeAdvice`) enforcing `3–5` bullets, `<= 300` words, HTML/control-character stripping, conversational-pattern rejection, and rejection of fenced code blocks (```` ``` ````) and markdown headings (`# `–`###### `).
  5. **Persistent 3×/day per-user SQLite quota** (`ai_advisor_daily_usage`), `60s` refresh cooldown, and `6h` fingerprint-keyed SQLite cache (`ai_advisor_cache`).

### 1.7 Progression, Gradual 5-Lesson Unlock, Badges & Engagement Emails
- **Scorecard & Coverage Rule**: Full score (`100 🏆`) per lesson requires **≥80% weighted question-bank coverage** AND **100% Kalimat Rumpang** (Quiz = `1.0×` weight, Cloze = `2.0×` weight, Speak Aloud Word = `2.5×`, Speak Aloud Sentence = `3.5×` highest per-question weight, Learning = 10% weight). Total max score across Bab 1–25 is **2,500**. Presented in a slim, high-density 2-column grid on desktop (1-column on mobile).
- **Gradual 5-Lesson Block Unlock**:
  - **Grade 1 (Bab 1–5)** unlocked by default → clearing all 5 unlocks **Grade 2 (Bab 6–10)** → **Grade 3 (Bab 11–15)** → **Grade 4 (Bab 16–20)** → **Grade 5 Master (Bab 21–25)**.
- **Celebrations & Engagement Emails**:
  - Clearing 1 lesson triggers a **golden starburst animation** + idempotent congratulatory email (`POST /api/achievements/notify`).
  - Clearing a 5-lesson block triggers a **Grade Unlock celebration modal** + idempotent Grade Unlock email.
- **Public Badges, Total Skor & Leaderboard**: Earned badges, `total_score` (`/ 2,500`), and `cleared_lessons_count` are computed server-side from persisted `user_srs_cards` and displayed on **位 Papan Peringkat** (both `Sepanjang Waktu` and `Minggu Ini` sorted by `total_score DESC, xp DESC, weekly_minutes DESC, streak_days DESC, mastered_cards DESC`). An interactive **`ℹ️ Cara Hitung Skor`** collapsible guide (`js/progression.js`) is available on both the Leaderboard and Progres tabs, explaining Total Skor vs. XP, card credits, `2×` Cloze, `2.5×`/`3.5×` Speak Aloud multipliers, and SRS (`Stage 0–4`, `1 → 2 → 4 → 7 → 14` day intervals).
- **Per-Question Timers**: Word Typing and Quiz non-typing modes use a **30s** countdown (`WORD_TYPING_LIMIT_SEC = 30`, `QUIZ_NON_TYPING_LIMIT_SEC = 30`); Full-Sentence Romaji Typing uses a **50s** countdown (`FULL_SENTENCE_TYPING_LIMIT_SEC = 50`).

### 1.8 "Sumi & Urushi" + "Casual Pop" Dual-Theme Design System (`css/sumi-urushi.css`, `css/casual-pop.css`)
- **5-Token Palette** (Light & Dark themes): **Urushi Red** (`#7A131E` / `#991B1B`), **Sumi Ink** (`#10131A` / `#F4F5F7`), **Washi / Obsidian Canvas** (`#F3F4F6` / `#0B0E14`), **Paper / Charcoal Surface** (`#FFFFFF` / `#131720`) with **Slate Rule** (`#D8DEE6` / `#232A38`), and **Aizome Blue** (`#1D3E8A` / `#60A5FA`).
- **Casual Pop Layer (`css/casual-pop.css`)**: Adds `Plus Jakarta Sans` display headings, subtle Urushi/Aizome ambient blur orbs, compact 34px header nav pills, Neo-Brutalist tactile mode/category cards with offset shadows and bouncy hover transitions, and a clickable funny Ninja SVG shortcut (`#btnNinjaClozeShortcut`) in the hero header that launches Quiz Mode Kalimat Rumpang.
- **Modern Platform Theming**: `<meta name="color-scheme" content="light dark">`, root `color-scheme`, `accent-color`, `scrollbar-color` (with WebKit fallback), `@media (prefers-reduced-motion: reduce)`, and `@media (forced-colors: active)`.
- **Typography**: `IBM Plex Sans` (with `font-variant-numeric: tabular-nums` for scores, XP, streaks, and timers) + `Noto Sans JP` for reading + `Klee One` for Kana stroke practice.
- **Japanese Kanji Hanko Navigation**: Main tabs use crisp Kanji markers (`練` Daily Drill · `書` Tulis Kana · `読` Audio Transcript · `進` My Progress · `復` Perbaiki Skor Saya · `位` Papan Peringkat · `教` Dashboard Sensei) that highlight in Urushi Red when active.
- **Mobile Ergonomics (`<= 640px`)**: Compact header, fixed bottom navigation bar (auto-hidden during active drills), sticky Urushi Red CTA, `100dvh` modals, and `16px` inputs to prevent iOS auto-zoom.

---

## 2. Technical Specification, Architecture & Approach

### 2.1 System Architecture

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
    DB -.->|Cloud Run WAL Streaming| Litestream["Litestream Sidecar -> GCS Bucket"]
```

### 2.2 Module Separation

| Layer | Path | Responsibility |
|---|---|---|
| **Server Entry** | `server.js` | Zero-dependency `.env` loader, HTTP routing (`/api/*` vs static files including `.mp3`/`.wav`), path-traversal guard, blocks direct downloads of `/server/`, `/database/`, `/tools/`, and `*.db`. |
| **Database** | `server/db.js` | **Default: Optimized SQLite** (`node:sqlite` WAL tuning, prepared-statement cache, covering/partial indexes, atomic `BEGIN IMMEDIATE` sync). **Optional: MariaDB** (`mysql2/promise` lazy-loaded pool, `InnoDB utf8mb4_unicode_ci`, chunked bulk upserts) enabled via `DB_HOST`/`DATABASE_URL` with automatic fallback to SQLite unless `DB_STRICT_MARIADB=1`. |
| **API & Security** | `server/auth.js`, `server/http-utils.js`, `server/routes/*` | Modular route handlers (`auth-routes.js`, `profile-progress-routes.js`, `admin-routes.js`, `activity-advisor-routes.js`), salted `scrypt` hashing + constant-time timing guard, session cookies (`kk_session`) with `is_active` enforcement, 2×/24h email quota, per-IP (20/15m) + per-account (5/5m → 15m) login lockout with `Retry-After`, and 3-tier RBAC (`student`, `teacher`, `admin`). |
| **Neural TTS** | `server/tts.js` | Google Cloud TTS Neural2 (`ja-JP-Neural2-C` / `B`), Azure Speech, and VOICEVOX synthesis with permanent SHA-256 disk caching (`data/tts-cache/`). |
| **AI Advisor** | `server/advisor.js`, `server/advisor/*` | Zero-PII SQLite performance/timing aggregator + modular `guardrails.js` (5-layer non-chatbot guardrails, `<= 300` words), `fallback.js` (deterministic coaching), `gemini.js` (Gemini REST client), 6h cache, and 3×/day persistent SQLite quota. |
| **SMTP Mailer** | `server/mailer.js` | Zero-dependency `node:tls` SMTP client (`AUTH LOGIN`, RFC 5321 dot-stuffing, UTF-8 Base64 MIME) with HTML + text templates for verification, password reset, lesson clear, and grade unlock. |
| **Data Banks** | `data/book-mapping.js`, `data/lessons-*.js`, `data/kanji-vocabulary.js`, `data/cloze-sentences.js`, `data/vocab-booster.js`, `data/sentence-romaji.js`, `data/bank-15-25.js`, `data/kana-strokes.js`, `data/katakana-strokes.js` | Canonical Bab 1–25 section mapping, transcripts, furigana, multi-mode question banks, and 92-character Hiragana/Katakana KanjiVG stroke-order definitions. |
| **Frontend Core** | `js/app.js`, `js/core/*`, `js/drills.js`, `js/drills/*`, `js/srs.js`, `js/audio.js`, `js/kana-keyboard.js`, `js/kana-converter.js`, `tsconfig.json` | Modular Vanilla ESM with zero-build JSDoc type-checking (`tsconfig.json` `checkJs` + `noEmit`): centralized `api.js`, `store.js`, `prefs.js`, `router.js`, `shortcuts.js`, pure drill `queue.js`/`scoring.js`/`setup.js`/`renderer.js`, per-user SRS, and Kana on-screen keyboard. |
| **Frontend Views** | `js/kana-companion.js`, `js/explorer.js`, `js/scorecard.js`, `js/ai-advisor.js`, `js/weakness.js`, `js/progression.js`, `js/auth-ui.js`, `js/auth/modals.js`, `js/leaderboard/view.js`, `js/admin/sensei-dashboard.js` | Kana Writing Companion, Audio Transcript Explorer, My Progress (Scorecard + AI Advisor), Weakness Focus, Block Unlock popups & Score Guide, Auth/Profile modals, Leaderboard, and Admin/Teacher Sensei Dashboard. |
| **Stylesheets** | `style.css` (`@layer` entry), `css/base.css`, `css/header.css`, `css/drills.css`, `css/drills-extended.css`, `css/explorer.css`, `css/scorecard.css`, `css/modals.css`, `css/auth-leaderboard.css`, `css/kana-companion.css`, `css/ai-advisor.css`, `css/sumi-urushi.css`, `css/casual-pop.css` | Feature-split CSS using native `@layer base, components, themes, overrides;` + **Sumi & Urushi** and **Casual Pop** themes. |
| **CLI & Tests** | `tools/manage-user.mjs`, `tools/verify-tenancy-rbac.mjs`, `tools/verify-ai-advisor.mjs`, `tools/verify-ai-advisor-ui.mjs`, `tools/verify-audio-playback-limits.mjs`, `tools/verify-layout.mjs`, `tools/verify-multiuser-auth.mjs`, `tools/verify-answer-randomization.mjs`, `tools/verify-early-exit-and-scores.mjs` | ESM Admin CLI (`list`, `set-admin`, `set-teacher`, `set-student`, `verify`, `toggle`, `create-admin`) and zero-dependency automated verification suites for tenancy/RBAC, auth, layout, audio limits, AI advisor, randomization, and scoring/early exit. |

#### 2.2.1 Solution Modularity & Architectural Principles

Senjuku Nihongo is intentionally structured as a **zero-build, modular Vanilla ESM + JSDoc TypeScript** application so that `git pull` + `npm start` (`node server.js`) works on any Node.js v22+/v24+ host without a frontend bundler:

1. **Zero-Build Type Safety (`tsconfig.json` + `js/core/types.js`)**:
   - Uses TypeScript's `allowJs: true`, `checkJs: true`, and `noEmit: true` with JSDoc annotations across modular frontend (`js/core/`, `js/drills/`, `js/auth/`, `js/leaderboard/`, `js/admin/`) and backend (`server/http-utils.js`, `server/auth.js`, `server/routes/`, `server/advisor/`) modules.
   - Provides full IDE IntelliSense and static type verification (`npx tsc --noEmit`) without compiling or emitting build artifacts.
2. **Frontend Core vs. Feature Views (`js/core/` vs. Feature Subfolders)**:
   - Shared cross-cutting concerns live in `js/core/`: centralized `/api/*` client (`api.js`), `EventTarget`-based reactive pub/sub state (`store.js`), Romaji/Arti/Theme persistence (`prefs.js`), tab/Mobile More Sheet router (`router.js`), and global keyboard shortcuts (`shortcuts.js`).
   - Pure, DOM-free business logic (`js/drills/queue.js`, `js/drills/scoring.js`, `js/drills/setup.js`) is separated from DOM rendering (`js/drills/renderer.js`, `js/auth/modals.js`, `js/leaderboard/view.js`, `js/admin/sensei-dashboard.js`) so logic can be unit-tested directly in Node.js.
   - Top-level facades (`js/app.js`, `js/drills.js`, `js/auth-ui.js`) preserve backward-compatible exports and stable DOM IDs.
3. **Domain-Split Backend (`server/routes/`, `server/advisor/`, `server/http-utils.js`)**:
   - `server/auth.js` acts as a thin `/api/*` dispatcher delegating to 4 focused route modules (`auth-routes.js`, `profile-progress-routes.js`, `admin-routes.js`, `activity-advisor-routes.js`).
   - Shared HTTP/cookie/session/scrypt/rate-limit utilities live once in `server/http-utils.js`.
   - `server/advisor.js` delegates guardrails (`advisor/guardrails.js`), deterministic fallback (`advisor/fallback.js`), and Gemini REST calls (`advisor/gemini.js`) into isolated modules.
4. **Shared Isomorphic Curriculum Data (`data/*.js`)**:
   - `data/*.js` modules are pure ESM with zero DOM dependencies, allowing both the browser SPA and `server/db.js` / `server/advisor.js` to import the exact same canonical question banks for authoritative server-side scoring (`/ 2,500`).
5. **Native CSS `@layer` Modularity (`style.css` + `css/*.css`)**:
   - `style.css` declares `@layer base, components, themes, overrides;` and imports 7 feature stylesheets (`base.css`, `header.css`, `drills.css`, `drills-extended.css`, `explorer.css`, `scorecard.css`, `modals.css`), allowing `sumi-urushi.css` and `casual-pop.css` to layer cleanly without specificity conflicts.

#### 2.2.2 Folder Structure

```text
senjuku/
├── index.html                           # Main SPA entry point
├── verify.html                          # Email verification & password reset page
├── server.js                            # Zero-dependency HTTP server + .env loader
├── style.css                            # Modular CSS @layer entrypoint
├── tsconfig.json                        # Zero-build JSDoc type-checking (checkJs, noEmit)
├── package.json                         # Project metadata & start script (zero runtime deps)
├── Dockerfile                           # Production container (CyberPanel / Docker)
├── Dockerfile.cloudrun                  # Cloud Run + Litestream container
├── docker-compose.yml                   # Local / VPS Docker Compose definition
├── litestream.yml                       # Litestream SQLite WAL replication config
├── run.sh                               # Cloud Run + Litestream startup script
├── start.bat                            # Windows quick-start launcher
├── .env.example                         # Environment variable template
│
├── css/                                 # Modular feature & theme stylesheets
│   ├── base.css                         # Resets, typography & CSS custom properties (@layer base)
│   ├── header.css                       # Top navigation bar, tabs & mobile More sheet
│   ├── drills.css                       # Drill setup, active arena & flashcard styles
│   ├── drills-extended.css              # Cloze, Sentence Romaji, Vocab Booster & Speak Aloud
│   ├── explorer.css                     # Audio Bank transcript bubbles & furigana rules
│   ├── scorecard.css                    # Progress charts & lesson coverage bars
│   ├── modals.css                       # Shared dialogs & base responsive rules
│   ├── auth-leaderboard.css             # Auth modals, profile, leaderboard & Sensei tables
│   ├── kana-companion.css               # Kana stroke-order workbook & drawing canvas
│   ├── ai-advisor.css                   # AI Study Advisor report card styles
│   ├── sumi-urushi.css                  # Sumi & Urushi design system theme
│   └── casual-pop.css                   # Casual Pop Neo-Brutalist/glass theme layer
│
├── data/                                # Pure ESM curriculum banks + runtime SQLite/TTS cache
│   ├── book-mapping.js                  # Lessons 1–25 audio & chapter mapping
│   ├── lessons-1-5.js … lessons-21-25.js # Conversation transcripts & dialogues (Bab 1–25)
│   ├── kanji-vocabulary.js              # Master Kanji & vocabulary drill bank
│   ├── bank-15-25.js / bank-expansion.js # Extended Bab 15–25 vocabulary banks
│   ├── cloze-sentences.js               # Kalimat Rumpang fill-in-the-blank bank
│   ├── cloze-illustrations.js           # SVG context illustrations for Cloze drills
│   ├── sentence-romaji.js               # Full-sentence typing question bank
│   ├── vocab-booster.js                 # 3-pair Kana/Kanji matching bank
│   ├── speak-aloud.js                   # Speak Aloud word & sentence generator
│   ├── kana-strokes.js / katakana-strokes.js # 92 Hiragana & Katakana KanjiVG stroke paths
│   └── tts-cache/                       # SHA-256 cached Neural TTS audio files (runtime)
│
├── js/                                  # Modular Vanilla ESM frontend
│   ├── core/                            # Shared infrastructure (zero feature coupling)
│   │   ├── types.js                     # Shared JSDoc @typedef definitions
│   │   ├── api.js                       # Centralized /api/* fetch client & 401 hooks
│   │   ├── store.js                     # EventTarget pub/sub application store
│   │   ├── prefs.js                     # Romaji, Arti & Theme persistence + DOM sync
│   │   ├── router.js                    # Tab navigation & mobile More sheet controller
│   │   └── shortcuts.js                 # Global keyboard shortcuts (M, T)
│   ├── drills/                          # Modular drill logic & HUD renderer
│   │   ├── queue.js                     # Pure byte-queue builder & Fisher-Yates shuffles
│   │   ├── scoring.js                   # Pure scoring, timers, early-exit penalty & activity payload
│   │   ├── setup.js                     # Setup persistence, lesson summary & daily goal math
│   │   └── renderer.js                  # Active drill HUD timer & stats renderer
│   ├── auth/
│   │   └── modals.js                    # Login, Register, Forgot Password & Profile modal templates
│   ├── leaderboard/
│   │   └── view.js                      # Privacy-safe Papan Peringkat view
│   ├── admin/
│   │   └── sensei-dashboard.js          # Admin (all users) & Teacher (students-only) dashboard
│   ├── app.js                           # Main SPA orchestrator & bootstrapper
│   ├── drills.js                        # Drill engine facade & mode renderers
│   ├── auth-ui.js                       # Session auth & cloud progress sync controller
│   ├── srs.js                           # Leitner-box SRS, XP/leveling & coverage tracker
│   ├── audio.js                         # Neural TTS + Web Speech fallback & playback limiter
│   ├── speech.js                        # Web Speech API recognizer for Speak Aloud
│   ├── kana-keyboard.js                 # On-screen 10-column Gojūon Kana virtual keyboard
│   ├── kana-converter.js                # Romaji/Kana conversion & answer matching
│   ├── kana-companion.js                # Kana Writing Companion workbook & stroke animator
│   ├── explorer.js                      # Audio Bank transcript viewer & shadowing player
│   ├── scorecard.js                     # My Progress charts & Bab coverage grid
│   ├── ai-advisor.js                    # AI Study Advisor UI report card
│   ├── progression.js                   # Grade block unlock popups, badges & Score Guide
│   └── weakness.js                      # Perbaiki Skor Saya 7-day mistake review
│
├── server/                              # Modular zero-dependency Node.js backend
│   ├── auth.js                          # Thin /api/* router facade
│   ├── http-utils.js                    # Shared JSON, cookie, session, scrypt & rate-limit helpers
│   ├── routes/                          # Domain-separated REST route handlers
│   │   ├── auth-routes.js               # /api/auth/* (register, verify, login, brute-force, password)
│   │   ├── profile-progress-routes.js   # /api/profile, /api/progress/*, /api/leaderboard, /api/achievements
│   │   ├── admin-routes.js              # /api/admin/* (3-tier RBAC: Admin all, Teacher students-only)
│   │   └── activity-advisor-routes.js   # /api/tts*, /api/activity/log, /api/advisor/*
│   ├── advisor.js                       # AI Advisor orchestrator, context aggregator & quota
│   ├── advisor/                         # Isolated AI Advisor components
│   │   ├── guardrails.js                # Payload allowlist, HTML/chat/markdown sanitizer & 300-word cap
│   │   ├── fallback.js                  # Deterministic rule-based coaching fallback
│   │   └── gemini.js                    # Gemini REST client & structured JSON schema
│   ├── db.js                            # Native node:sqlite WAL layer, statement cache & atomic sync
│   ├── admin-bootstrap.js               # Fresh-install default Admin auto-seeder
│   ├── tts.js                           # Google Cloud Neural2 / Azure / VOICEVOX TTS + cache
│   └── mailer.js                        # Native node:tls / node:net SMTP client & email templates
│
├── docs/                                # Architecture, deployment & user guides
│   ├── SOLUTION_DOCUMENTATION.md        # Technical specification, modularity & deployment guide
│   ├── USER_GUIDE.md                    # Student User Guide (English)
│   └── USER_GUIDE_ID.md                 # Student User Guide (Bahasa Indonesia)
│
└── tools/                               # Zero-dependency CLI utilities & verification suites
    ├── manage-user.mjs                  # ESM user/role CLI (list, set-admin/teacher/student, verify, toggle)
    ├── migrate-sqlite-to-mariadb.mjs    # One-time SQLite -> MariaDB data migration CLI
    ├── reset-password.mjs               # Emergency password reset CLI
    ├── test-smtp.mjs                    # SMTP connectivity diagnostic CLI
    ├── verify-tenancy-rbac.mjs          # Multi-user tenancy, Admin/Teacher/Student RBAC & privacy tests
    ├── verify-multiuser-auth.mjs        # Auth, token, lockout & leaderboard privacy tests
    ├── verify-ai-advisor.mjs            # AI Advisor 5-layer guardrail & quota tests
    ├── verify-early-exit-and-scores.mjs # Session scoring & early-exit penalty tests
    ├── verify-answer-randomization.mjs  # 2,000-iteration shuffle & derangement statistical tests
    └── verify-*.mjs / audit_*.mjs       # Additional DOM, cloze, layout & data integrity scripts
```

### 2.3 Entity-Relationship Diagram (SQLite Schema)

```mermaid
erDiagram
    USERS ||--o{ VERIFICATION_TOKENS : has
    USERS ||--o{ SESSIONS : maintains
    USERS ||--|| USER_PROGRESS : tracks
    USERS ||--o{ USER_SRS_CARDS : reviews
    USERS ||--o{ ACHIEVEMENT_EMAILS : receives
    USERS ||--o{ USER_ACTIVITY_LOGS : logs
    USERS ||--o{ AI_ADVISOR_CACHE : caches
    USERS ||--o{ AI_ADVISOR_DAILY_USAGE : quotas

    USERS {
        TEXT id PK "UUID"
        TEXT email UK "Private email (NOCASE)"
        TEXT nickname UK "Public display name"
        TEXT password_hash "16-byte salt : 64-byte scrypt hex"
        TEXT role "student | teacher | admin"
        TEXT membership_tier "free | pro"
        TEXT avatar_emoji "Default 🌸"
        TEXT bio "Max 160 chars"
        INTEGER is_verified "0=pending, 1=active"
        INTEGER is_active "0=suspended, 1=active"
        DATETIME created_at
        DATETIME updated_at
    }

    VERIFICATION_TOKENS {
        TEXT token PK "32-byte random hex (single-use)"
        TEXT user_id FK
        DATETIME expires_at "24 hours"
        DATETIME created_at
    }

    SESSIONS {
        TEXT session_token PK "32-byte random hex"
        TEXT user_id FK
        DATETIME expires_at "30 days"
        DATETIME created_at
    }

    USER_PROGRESS {
        TEXT user_id PK,FK
        INTEGER xp
        INTEGER level
        INTEGER streak_days
        TEXT last_active_date "YYYY-MM-DD"
        REAL weekly_minutes
        INTEGER total_score "0..2500 server-computed"
        INTEGER cleared_lessons_count "0..25"
        TEXT badges_json "JSON array of badge IDs"
        TEXT history_json "Private daily history JSON"
        DATETIME updated_at
    }

    USER_SRS_CARDS {
        TEXT user_id PK,FK
        TEXT card_id PK
        INTEGER stage "0..4"
        INTEGER streak
        INTEGER correct
        INTEGER wrong
        REAL coverage_credit "0..1.0 (wire key: cov)"
        INTEGER learning_views
        DATETIME next_due
    }

    USER_ACTIVITY_LOGS {
        INTEGER id PK
        TEXT user_id FK
        TEXT event_type "app_open | login | drill_complete"
        TEXT session_type "quiz | learning"
        TEXT drill_mode
        TEXT input_format "mcq | typing | booster"
        INTEGER duration_sec
        INTEGER cards_reviewed
        INTEGER correct_count
        INTEGER wrong_count
        INTEGER local_hour "0..23"
        INTEGER local_dow "0..6"
        TEXT occurred_at "ISO-8601"
    }

    AI_ADVISOR_CACHE {
        TEXT user_id PK,FK
        TEXT locale PK "id | en"
        TEXT data_fingerprint "SHA-256"
        TEXT advice_json "Validated JSON bullets"
        TEXT model
        TEXT source "gemini | rule-based-fallback"
        TEXT created_at "ISO-8601 (6h TTL)"
    }

    AI_ADVISOR_DAILY_USAGE {
        TEXT user_id PK,FK
        TEXT usage_date PK "YYYY-MM-DD"
        INTEGER count "Max 3 per day"
        TEXT updated_at "ISO-8601"
    }

    VERIFICATION_EMAIL_LOGS {
        INTEGER id PK
        TEXT email
        INTEGER sent_at "Unix ms (2x / 24h quota)"
    }

    LOGIN_FAILURES {
        INTEGER id PK
        TEXT account_key "user:<id> or ident:<str>"
        INTEGER failed_at "Unix ms (5x / 5m window)"
    }

    LOGIN_LOCKOUTS {
        TEXT account_key PK
        INTEGER locked_until "Unix ms (15m lockout)"
    }

    ACHIEVEMENT_EMAILS {
        TEXT user_id PK,FK
        TEXT event_key PK "lesson_clear_N | block_unlock_B"
        INTEGER sent_at "Unix ms (idempotent)"
    }
```

### 2.4 REST API Contract

| Method | Endpoint | Auth | Purpose |
|---|---|---|---|
| `POST` | `/api/auth/register` | Public | Register with Email & Nickname (2×/24h email limit), sends activation link. |
| `GET` | `/api/auth/verify?token=...` | Public | Validate single-use activation/reset token. |
| `POST` | `/api/auth/set-password` | Public (Token) | Hash password (`scrypt`), activate account, clear lockouts, issue 30-day `HttpOnly` cookie. |
| `POST` | `/api/auth/forgot-password` | Public | Send password reset link (2×/24h limit, privacy-safe response). |
| `POST` | `/api/auth/login` | Public | Email/Nickname + Password login (5×/5m → 15m lockout). |
| `POST` | `/api/auth/logout` | Session | Revoke session token & clear cookie. |
| `GET` | `/api/auth/me` | Session | Return current authenticated user profile. |
| `PATCH` | `/api/profile` | Session | Update nickname, avatar emoji, bio, and membership tier. |
| `GET` | `/api/progress/me` | Session | Fetch full private progress (XP, level, streak, badges, history, SRS cards). |
| `POST` | `/api/progress/sync` | Session | Atomically sync progress & SRS cards (`replace` or `merge`; client maps `coverageCredit` → `cov` over the wire to avoid WAF/ModSecurity `403` false positives, and `pullCloudProgress` auto-merges unsynced scoped `localStorage` data). |
| `GET` | `/api/leaderboard?period=all\|week` | Session | Privacy-safe ranking (Nickname, Avatar, Tier, Total Skor `/ 2,500`, Level, XP, Streak, Mastered Cards, Weekly Minutes, Badges). |
| `POST` | `/api/achievements/notify` | Session | Idempotent lesson-clear (`1..25`) and grade-unlock (`1..5`) email trigger. |
| `GET` | `/api/tts/status` | Session | Check whether server-side Neural TTS is enabled and which male/female voices are active. |
| `GET` | `/api/tts?text=...&gender=male\|female` | Session | Synthesize (or serve cached MP3/WAV from `data/tts-cache/`) native Japanese audio. |
| `POST` | `/api/activity/log` | Session | Record validated `app_open`, `login`, or `drill_complete` timing & accuracy telemetry. |
| `GET` | `/api/advisor/status?locale=id\|en` | Session | Return AI Advisor readiness, cached report, cooldown, and remaining `3×/day` quota. |
| `POST` | `/api/advisor/generate` | Session | Generate or refresh data-backed AI study advice (`{ forceRefresh, locale }`; enforces `3×/day` quota). |
| `GET` | `/api/admin/overview` | Admin | Class-wide analytics & top struggling cards. |
| `GET` | `/api/admin/students` | Admin | Searchable student directory. |
| `GET` | `/api/admin/students/:id/detail` | Admin | Detailed student scorecard & mistakes. |
| `POST` | `/api/admin/students/:id/action` | Admin | `resend_verification`, `verify_manual`, `toggle_active`, `change_role`. |

### 2.5 Security, Privacy & Isolation Controls
- **Password Storage**: `crypto.scryptSync(password, 16-byte-salt, 64)` compared with `crypto.timingSafeEqual`.
- **Sessions**: 32-byte random hex stored server-side in `sessions`, delivered via `HttpOnly; SameSite=Lax` cookie (`Secure` in `NODE_ENV=production`).
- **Persistent Rate Limiting (SQLite)**:
  - Verification & password-reset emails: **max 2× per 24 hours** per email.
  - Failed logins: **max 5× within 5 minutes → 15-minute lockout** (blocks even the correct password until expiry or password reset).
  - AI Advisor generations: **max 3× per calendar day** per user (`ai_advisor_daily_usage`) + `60s` refresh cooldown.
- **Privacy Isolation**:
  - Leaderboard API **never** selects or returns `email`, `password_hash`, `history_json`, or per-card `wrong` counts.
  - AI Advisor sends **zero PII** (no email, nickname, or free-text user input) to Gemini and clears all local DOM/cache state cleanly on auth switch.
  - Client-side `localStorage` is strictly scoped per user (`kirakira_nihongo_user_<userId>`).
- **Static Server Hardening**: Path normalization prevents directory traversal (`../`) and explicitly returns `403 Forbidden` for `/server/`, `/database/`, `/tools/`, and `*.db`.

---

## 3. Deployment Guide

### Environment Variables (Shared by Cloud Run, Docker & VM)

| Variable | Required | Default | Description |
|---|---|---|---|
| `PORT` | No | `3000` (Cloud Run sets `8080`) | HTTP listening port |
| `HOST` | No | `0.0.0.0` | Bind interface |
| `NODE_ENV` | Prod | `production` | Enables `Secure` flag on session cookies |
| `BASE_URL` | **Yes (Prod)** | `http://localhost:3000` | Public HTTPS origin used in email verification & reset links (e.g., `https://senjuku.yourdomain.com`) |
| `DB_PATH` | No | `./data/senjuku.db` | SQLite database file path (e.g., `/data/senjuku.db` in container) |
| `ADMIN_DEFAULT_EMAIL` | No | `admin@senjuku.local` | Auto-seeded default Admin (Sensei) email on fresh DB |
| `ADMIN_DEFAULT_NICKNAME` | No | `SenseiAdmin` | Auto-seeded default Admin nickname |
| `ADMIN_DEFAULT_PASSWORD` | Recommended (Prod) | `AdminSenjuku123!` | Initial Admin password (if omitted, fallback is used & flagged for mandatory change on first login) |
| `ADMIN_FORCE_CHANGE_PASSWORD` | No | `1` (fallback) / `0` (custom) | Forces password change prompt in Profile modal on first login |
| `DISABLE_ADMIN_AUTO_SEED` | No | `0` | Set to `1` to disable automatic admin creation |
| `SMTP_HOST` | Yes (for email) | — | SMTP server hostname (set `SKIP_SMTP=1` to disable SMTP in local dev) |
| `SMTP_PORT` | No | `465` | `465` (Implicit SSL/TLS) or `587` / `2525` (STARTTLS) |
| `SMTP_USER` | Yes (for email) | — | SMTP login username |
| `SMTP_PASS` | Yes (Secret) | — | SMTP password / App Password (store in Secret Manager or `.env` `chmod 600`) |
| `SMTP_FROM` | No | `SMTP_USER` | Sender email address |
| `SMTP_TLS_REJECT_UNAUTHORIZED` | No | `true` | Set `false` only if your mail host uses a self-signed TLS certificate |
| `GOOGLE_TTS_API_KEY` | Recommended | — | Google Cloud Text-to-Speech API key (1M free chars/month; falls back to browser TTS if omitted) |
| `GOOGLE_TTS_MALE_VOICE` | No | `ja-JP-Neural2-C` | Native Tokyo male voice |
| `GOOGLE_TTS_FEMALE_VOICE` | No | `ja-JP-Neural2-B` | Native Tokyo female voice |
| `GEMINI_API_KEY` | Recommended | — | Google AI Studio / Gemini API key for AI Study Advisor (falls back to Local Analytics if omitted) |
| `GEMINI_ADVISOR_MODEL` | No | `gemini-3.5-flash-lite` | Gemini model ID (e.g., `gemini-3.1-flash-lite` or `gemini-3.5-flash-lite`) |
| `GEMINI_ADVISOR_THINKING_LEVEL` | No | `low` | Gemini thinking budget (`minimal`, `low`, `medium`, `high`) |

### Default Admin Bootstrap (`server/admin-bootstrap.js`)

On first startup with a fresh SQLite database (zero existing `admin` users), `server/admin-bootstrap.js` automatically seeds an active, verified Admin (`Sensei`) account with zero SMTP dependency:
- **Fallback credentials** (when `ADMIN_DEFAULT_*` vars are not set): `admin@senjuku.local` / `AdminSenjuku123!` (`must_change_password = 1`).
- Upon first login with the fallback password, the Profile modal opens automatically with a security banner prompting the administrator to update the password via `POST /api/auth/change-password`.
- When `ADMIN_DEFAULT_PASSWORD` is supplied via environment variables/Secret Manager, the password is **never printed** to stdout/container logs.
- Emergency CLI password reset: `node tools/reset-password.mjs <email-or-nickname> <new-password>`.
- SMTP diagnostic CLI: `node tools/test-smtp.mjs <recipient-email>`.

---

### Option A: Deploy to Google Cloud Run (GCS FUSE Volume Mount or Litestream)

Cloud Run containers have ephemeral local disks, so SQLite data must be persisted to **Google Cloud Storage (GCS)** (or external **MariaDB / Cloud SQL** if scaling beyond 1 instance).

#### Key Cloud Run & SQLite Persistence Nuances
1. **Single Writer (`--max-instances=1`) & Memory (`--memory=1Gi`)**: Always pin `--max-instances=1` when using SQLite on GCS FUSE so two containers never write to the same database file concurrently. Allocate `--memory=1Gi` for smooth Node.js + SQLite caching + Neural TTS handling.
2. **GCS FUSE Journal Mode (`SQLITE_JOURNAL_MODE=DELETE`)**: SQLite's default `WAL` mode requires POSIX shared-memory (`mmap` / `-shm`) locking, which **Cloud Run GCS FUSE volume mounts do not support** (`SQLITE_IOERR`). Setting `SQLITE_JOURNAL_MODE=DELETE` automatically configures `server/db.js` for GCS FUSE (`PRAGMA journal_mode = DELETE`, `PRAGMA mmap_size = 0`, `PRAGMA synchronous = FULL`, `PRAGMA busy_timeout = 10000`).
3. **Carrying & Auto-Seeding Existing SQLite Data (`DB_SEED_PATH`)**:
   - Before deploying, fold any local WAL frames into a single self-contained snapshot:
     ```bash
     node -e "import('node:sqlite').then(({DatabaseSync}) => { const d = new DatabaseSync('data/kirakira.db'); d.exec(\"VACUUM INTO 'data/senjuku.db'\"); d.close(); })"
     ```
   - `.dockerignore` and `.gcloudignore` allow `data/senjuku.db` inside the container build (while `.gitignore` keeps `*.db` out of Git).
   - Set `DB_PATH=/mnt/gcs/senjuku.db` and `DB_SEED_PATH=/app/data/senjuku.db`: on first boot against an empty GCS bucket, `server/db.js` automatically copies `/app/data/senjuku.db` → `/mnt/gcs/senjuku.db`, and reuses the persistent GCS copy on all subsequent restarts.
   - Set `TTS_CACHE_DIR=/mnt/gcs/tts-cache` so synthesized Google Neural2 TTS audio is also persisted in GCS.
4. **Reserved Cloud Run Env Vars (`--env-vars-file`)**: Cloud Run rejects deployments if `PORT`, `K_SERVICE`, `K_REVISION`, or `K_CONFIGURATION` appear in `--env-vars-file` (`cloudrun-env.yaml`). Keep `cloudrun-env.yaml` mode `0600` and excluded from `.gitignore`, `.dockerignore`, and `.gcloudignore`.
5. **Project ID & IAM**: Use the exact GCP **Project ID** (not Display Name; verify via `gcloud projects list`). Grant the Cloud Run runtime service account **`roles/storage.objectUser`** on the GCS bucket (and **`roles/secretmanager.secretAccessor`** if using Secret Manager).

#### 1. Create a GCS Bucket for Persistent SQLite & TTS Cache
```bash
export PROJECT_ID="your-exact-gcp-project-id"
export REGION="us-central1"
export BUCKET_NAME="senjuku-nihongo-data-${PROJECT_ID}"

gcloud storage buckets create "gs://${BUCKET_NAME}" \
  --project="${PROJECT_ID}" \
  --location="${REGION}" \
  --uniform-bucket-level-access
```

#### 2. Deploy to Cloud Run with GCS FUSE Volume Mount (Recommended for Simple Setup)
```bash
gcloud run deploy senjuku-nihongo \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --source=. \
  --allow-unauthenticated \
  --max-instances=1 \
  --memory=1Gi \
  --add-volume="name=senjuku-gcs,type=cloud-storage,bucket=${BUCKET_NAME}" \
  --add-volume-mount="volume=senjuku-gcs,mount-path=/mnt/gcs" \
  --env-vars-file=cloudrun-env.yaml \
  --update-env-vars="NODE_ENV=production,DB_CLIENT=sqlite,DB_PATH=/mnt/gcs/senjuku.db,DB_SEED_PATH=/app/data/senjuku.db,SQLITE_JOURNAL_MODE=DELETE,TTS_CACHE_DIR=/mnt/gcs/tts-cache" \
  --quiet
```

#### 3. Alternative: Litestream Continuous WAL Replication (`Dockerfile.cloudrun` + `litestream.yml`)
If you prefer full SQLite `WAL` performance on local container disk with 1-second continuous streaming to GCS, set `LITESTREAM_REPLICA_URL=gcs://${BUCKET_NAME}/db` and deploy using `Dockerfile.cloudrun` + `run.sh` (keep `SQLITE_JOURNAL_MODE=WAL`, `DB_PATH=/app/data/senjuku.db`, and `--max-instances=1`).

> **Scaling Beyond 1 Instance**: If you ever need `--max-instances > 1` on Cloud Run, switch from SQLite to **MariaDB / Cloud SQL** (see **Section 3.4** below).

---

### Option B: Deploy with Docker (Standalone Container / Docker Compose)

Ideal for local servers, VPS hosts, or homelabs using a persistent host volume for SQLite.

#### 1. Build Image & Prepare `.env`
```bash
git clone https://github.com/agralabs/senjuku.git
cd senjuku
cp .env.example .env
# Edit .env with your BASE_URL, ADMIN_DEFAULT_*, SMTP_*, and optional API keys
docker build -t senjuku-nihongo .
```

#### 2. Run Container with Persistent SQLite Volume
```bash
docker run -d \
  --name senjuku-nihongo \
  --restart unless-stopped \
  -p 3000:3000 \
  --env-file .env \
  -e PORT=3000 \
  -e DB_PATH=/data/senjuku.db \
  -v senjuku_data:/data \
  senjuku-nihongo \
  node server.js
```
Check startup logs to view the auto-seeded Admin banner (on fresh volume):
```bash
docker logs senjuku-nihongo
```

---

### Option C: Deploy to Linux VM (Ubuntu/Debian + systemd + Caddy HTTPS)

#### 1. Install Node.js v24 & Clone Repository
```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs caddy git
sudo mkdir -p /opt/senjuku-nihongo /var/lib/senjuku-nihongo
sudo git clone https://github.com/agralabs/senjuku.git /opt/senjuku-nihongo
```

#### 2. Create Secure Environment File (`/etc/senjuku-nihongo.env`)
```bash
sudo tee /etc/senjuku-nihongo.env > /dev/null <<'EOF'
NODE_ENV=production
HOST=127.0.0.1
PORT=3000
BASE_URL=https://senjuku.yourdomain.com
DB_PATH=/var/lib/senjuku-nihongo/senjuku.db
ADMIN_DEFAULT_EMAIL=admin@yourdomain.com
ADMIN_DEFAULT_NICKNAME=SenseiAdmin
ADMIN_DEFAULT_PASSWORD=CHANGE_ME_STRONG_PASSWORD
SMTP_HOST=smtp.yourdomain.com
SMTP_PORT=465
SMTP_USER=noreply@yourdomain.com
SMTP_PASS=YOUR_SMTP_PASSWORD
GOOGLE_TTS_API_KEY=YOUR_GOOGLE_TTS_API_KEY
GOOGLE_TTS_MALE_VOICE=ja-JP-Neural2-C
GOOGLE_TTS_FEMALE_VOICE=ja-JP-Neural2-B
GEMINI_API_KEY=YOUR_GEMINI_API_KEY
GEMINI_ADVISOR_MODEL=gemini-3.5-flash-lite
EOF
sudo chmod 600 /etc/senjuku-nihongo.env
```

#### 3. Create `systemd` Service (`/etc/systemd/system/senjuku-nihongo.service`)
```ini
[Unit]
Description=Senjuku Nihongo Reading Gym
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/senjuku-nihongo
EnvironmentFile=/etc/senjuku-nihongo.env
ExecStart=/usr/bin/node /opt/senjuku-nihongo/server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```
Enable, start, and verify:
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now senjuku-nihongo
sudo systemctl status senjuku-nihongo
```

#### 4. Reverse Proxy with Automatic HTTPS (Caddy — `/etc/caddy/Caddyfile`)
```caddyfile
senjuku.yourdomain.com {
    reverse_proxy 127.0.0.1:3000
}
```
```bash
sudo systemctl reload caddy
```

#### 5. Daily Automated SQLite Backup (Cron) & Maintenance CLIs
```bash
# Safe online SQLite backup via Node.js VACUUM INTO at 02:00 daily
0 2 * * * /usr/bin/node -e "const {DatabaseSync}=require('node:sqlite'); new DatabaseSync('/var/lib/senjuku-nihongo/senjuku.db').exec(\"VACUUM INTO '/var/backups/senjuku_$(date +\%F).db'\")"

# Test SMTP delivery from VM
cd /opt/senjuku-nihongo && node tools/test-smtp.mjs your@email.com

# Emergency admin password reset
cd /opt/senjuku-nihongo && DB_PATH=/var/lib/senjuku-nihongo/senjuku.db node tools/reset-password.mjs admin@yourdomain.com NewPassword123!
```

---

### 3.4 Optional: Deploying with MariaDB (Production Multi-Node / Managed DB)

By default, Senjuku Nihongo runs on **optimized SQLite** (WAL mode, covering indexes, atomic transactions, zero DB server required). When you prefer a dedicated **MariaDB 10.6+ / 11+** server (e.g., CyberPanel MariaDB, Cloud SQL, or Docker Compose), follow this procedure:

#### 1. Create the MariaDB Database & User
Always use `utf8mb4_unicode_ci` so Japanese Kanji, Kana, and avatar emojis store cleanly:
```sql
CREATE DATABASE senjuku CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'senjuku'@'%' IDENTIFIED BY 'YourStrongPassword!';
GRANT ALL PRIVILEGES ON senjuku.* TO 'senjuku'@'%';
FLUSH PRIVILEGES;
```

#### 2. Install the MariaDB Driver (`mysql2`)
`mysql2` is lazy-loaded only when MariaDB is configured:
```bash
npm install --omit=dev
```

#### 3. Configure `.env`
Set either `DATABASE_URL` or individual `DB_*` variables:
```env
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=senjuku
DB_PASSWORD=YourStrongPassword!
DB_NAME=senjuku
DB_POOL_SIZE=10
# Optional: fail fast on startup if MariaDB is unreachable instead of falling back to SQLite
DB_STRICT_MARIADB=1
```

#### 4. Migrate Existing SQLite Data (Optional)
If upgrading an existing SQLite deployment (`data/senjuku.db` or `data/kirakira.db`), run the transactional migration CLI once:
```bash
node tools/migrate-sqlite-to-mariadb.mjs data/senjuku.db
```
All 9 user/progress/SRS/session/activity/advisor tables are migrated atomically with `ON DUPLICATE KEY UPDATE` idempotency.

#### 5. Start & Verify
```bash
node server.js
```
On startup, `server/db.js` automatically creates any missing tables/indexes and logs:
```text
[Senjuku Nihongo] MariaDB connected: 127.0.0.1:3306/senjuku
```
For containerized deployments, run `docker compose up -d --build` using the bundled `docker-compose.yml` (which provisions `mariadb:11` + `senjuku-nihongo` with healthchecks).

#### 6. Daily Automated MariaDB Backup (Cron)
```bash
0 2 * * * mysqldump --single-transaction --routines --triggers -u senjuku -p'YourStrongPassword!' senjuku | gzip > /var/backups/senjuku_$(date +\%F).sql.gz
```
