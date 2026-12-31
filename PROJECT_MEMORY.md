# PROJECT_MEMORY.md — PeDitX Music Studio

> **Single source of truth for this project.** Any agent / model / session that picks up
> work here MUST read this file first. It is intentionally self-contained so that a model
> swap, harness change, compacted session, or fresh session loses zero context.
>
> **Last updated:** 2026-12-31
> **Owner:** PeDitX (project owner — all implementation decisions must stay aligned with
> the owner's standing instructions in `~/.config/opencode/AGENTS.md` and
> `/media/peditx/HDD/OpenCode/skills/system/USER-PROFILE.md`).

---

## 1. Identity & Goal

| Field | Value |
|---|---|
| Project | **PeDitX Music Studio** — local desktop workstation for AI music generation |
| Workspace root | `/media/peditx/HDD/OpenCode/PeDitX-Music-Studio` |
| Backend engine | `ACE-Step-1.5/` — cloned from `https://github.com/ACE-Music/ACE-Step-1.5` (MIT, commit `2e59c9d`, 31 MB, shallow clone) |
| Frontend design | React 19 + TypeScript + Vite 8 + Tailwind 4, extracted from user's zip `/home/peditx/Downloads/peditx-music-studio-dec-31-2026-12-31-47-am.zip` |
| Target shell | **Tauri 2** (Rust backend + React webview), **local-only** |
| UI design language | "Carbon & titanium studio console" — `#0A0A0B` void, `#F4F4F5` accent, `#E5484D` signal, `#30A46C` meter, fonts Outfit / Plus Jakarta Sans / JetBrains Mono |
| Reply language | **Always Persian (فارسی)** to the user; code/commands/identifiers in English |

### ⚖️ Governing Principle (Owner-First Control — NON-NEGOTIABLE)
The user runs the model **locally on their own hardware**, so **the user is the system
administrator and decision-maker**. The app MUST NOT auto-download models, auto-install
dependencies, or auto-start the Python service. Every step — prerequisites, environment
setup, model download, service start/stop, model load/unload, diagnostics — must be
explicitly triggered, inspectable (exact command / size / VRAM / risk shown beforehand),
and cancellable by the user. No changes to the user's machine outside the project folder
without explicit authorization.

---

## 2. What Has Been Done So Far

| # | Action | Status |
|---|---|---|
| 1 | Read PeDitX system boot files (`AGENT-BOOT.md`, `USER-PROFILE.md`, `memory.md`, `my-data.md`) | ✅ |
| 2 | `git clone --depth 1 https://github.com/ACE-Music/ACE-Step-1.5.git` into `ACE-Step-1.5/` | ✅ |
| 3 | Full analysis of ACE-Step 1.5 architecture, REST API, Gradio modes, GPU tiers, `docs/en/UI_SUPPORT.md` | ✅ |
| 4 | Extracted user's React UI zip into workspace root; removed junk (`public/assets/aistudio/*`, generic AI Studio `README.md`, `.env.example` for Gemini, `.aistudio/`) | ✅ |
| 5 | Loaded skills `tauri-desktop-apps` and `tauri-desktop-builder` | ✅ |
| 6 | Asked user two clarifying questions; got answers (see §5) | ✅ |
| 7 | Wrote roadmap v1 → user corrected it → **roadmap v2 written in this file (§4)** | ✅ |
| 8 | **Phase 1 + 2 + Tauri scaffold implemented** (see §10). `npm run lint`, `npm run build`, `cargo check` all green. No model downloaded, no Python process started, no system deps installed. | ✅ |
| 9 | **Full project completed & verified**: Phase 1–5 done. `npm run lint`, `npm run build`, `cargo check`, `cargo test` (4/4), `cargo build`, `cargo build --release`, mock FastAPI 13/13, live browser UI flow, live `tauri dev` launch, zero auto-actions verified. | ✅ |

---

## 3. ACE-Step 1.5 Technical Facts (verified from cloned source)

### Architecture
- Hybrid: **5Hz LM** (Qwen3-based: `acestep-5Hz-lm-0.6B` / `1.7B` / `4B`) as planner
  (Chain-of-Thought → caption, lyrics, metadata, audio codes) + **DiT** decoder
  (`acestep-v15-base` / `sft` / `turbo`, plus **XL 4B**: `xl-base` / `xl-sft` / `xl-turbo`).
- Python 3.11–3.12, `uv sync`; entry points in `pyproject.toml`:
  - `acestep` → Gradio UI (port 7860)
  - `acestep-api` → **REST API server (port 8001)** ← the one our UI connects to
  - `acestep-download` → model downloader
  - `acestep-openrouter` → OpenAI-compatible API
- Hardware: CUDA / ROCm / MPS(MLX) / Intel XPU / CPU; `acestep/gpu_config.py` defines
  **GPU tiers** `tier1` (≤4GB) … `tier6b` (20–24GB) with automatic duration/batch/LM/offload/INT8 limits.
- `uv` is **NOT installed** on this machine (`which uv` → not found). `python3`, `node v26.9.0`, `cargo 1.100.0` exist.

### REST API (port 8001, default host `127.0.0.1`)
Core workflow: `POST /release_task` → `task_id` → poll `POST /query_result` with
`{"task_id_list": [...]}` → `status`: `0` queued/running, `1` succeeded, `2` failed →
audio URL from `result` (JSON string array; `file` field like `/v1/audio?path=...`) →
`GET /v1/audio?path=...`.
- Unified response wrapper: `{data, code, error, timestamp, extra}`.
- Auth optional: `ACESTEP_API_KEY` → `Authorization: Bearer <key>` or `ai_token` body field.
- CORS in `acestep/api/route_setup.py` allows ONLY `null`, `http://localhost`,
  `http://127.0.0.1` and regex `^https?://(localhost|127\.0\.0\.1)(:\d+)?$`, methods
  `GET, POST, OPTIONS`, headers `Content-Type, Authorization`.
  → **Solution: route frontend fetches through a Rust Tauri command proxy** (no upstream edit, no CORS issues).

**Endpoint inventory (verified in `acestep/api/`):**
| Group | Endpoints |
|---|---|
| Generation | `POST /release_task`, `POST /query_result`, `GET /v1/audio`, `POST /format_input`, `POST /create_random_sample`, `POST /v1/create_sample` |
| Models | `GET /health`, `GET /v1/stats`, `GET /v1/models`, `GET /v1/model_inventory`, `POST /v1/init`, `POST /v1/reinitialize` |
| LoRA inference | `POST /v1/lora/load`, `/unload`, `/toggle`, `/scale`, `GET /v1/lora/status` |
| Training | `POST /v1/training/start`, `/start_lokr`, `/stop`, `GET /status`, `POST /load_tensor_info`, `/export` |
| Dataset | `POST /v1/dataset/scan`, `/load`, `/save`, `/auto_label`, `/preprocess`, `/preprocess_async`, `GET /samples`, `GET /preprocess_status/{task_id}`, `GET/PUT /sample/{idx}` |

**`task_type` values:** `text2music`, `cover`, `repaint`, `extract`, `lego`, `complete`.
**Mode mapping** (`acestep/constants.py` `MODE_TO_TASK_TYPE`):
`Simple`→text2music, `Custom`→text2music, `Remix`→cover, `Repaint`→repaint,
`Extract`/`Lego`/`Complete`→base-model-only.
**Key params:** `prompt`, `lyrics`, `thinking`, `sample_mode`, `sample_query`, `bpm`,
`key_scale`, `time_signature` (**values `2|3|4|6`**, NOT `5/4`), `audio_duration` (10–600),
`inference_steps` (turbo 1–20, base 1–200), `guidance_scale`, `shift`, `infer_method`
(`ode`/`sde`), `timesteps`, `use_adg`, `cfg_interval_start/end`, `seed`, `use_random_seed`,
`batch_size` (max 8), `audio_format` (`flac|mp3|opus|aac|wav|wav32`), LM params
(`lm_temperature`, `lm_cfg_scale`, `lm_top_k`, `lm_top_p`, `lm_negative_prompt`),
CoT toggles, edit params (`reference_audio_path`, `src_audio_path`, `repainting_start/end`,
`audio_cover_strength`, `chunk_mask_mode`, `track_name`). Multipart upload fields:
`src_audio` / `ref_audio`.
**`thinking` note:** LM auto-skipped for `cover`, `repaint`, `extract`. LM features
(`thinking`, sample mode, format) require `llm_initialized=true` from `/health`.

**Upstream guidance:** `docs/en/UI_SUPPORT.md` has a full **"Gradio Feature Coverage Matrix"**
defining what any future UI should preserve (launch/runtime config, hardware adaptation,
model/LM init, LoRA inference, 7 generation modes, metadata/diffusion/LM controls,
batch, playback/reuse, score/LRC, dataset builder, LoRA/LoKr training, help, i18n).
`AGENTS.md` in that repo: Python 3.11–3.12, 4 spaces, max 100 cols, docstrings,
module ≤150 LOC (≤200 hard cap), unittest `*_test.py`, loguru, small scoped patches,
feature-gate WIP paths.

---

## 4. Current Extracted UI (React design — do NOT redesign visually)

Root files: `index.html`, `package.json`, `vite.config.ts`, `tsconfig.json`, `src/`, `public/`, `metadata.json`.
`package.json`: `"name": "react-example"` (rename later), deps `react ^19`, `lucide-react`,
`@tailwindcss/vite ^4.3.3`, `vite ^8.3.0`, **`express` + `dotenv` + `@google/genai` (unused junk — remove)**.
`vite.config.ts` has a plugin `copy-unbundled-src-assets` (copies `src/assets` → `dist/src/assets`)
— keep it, root-relative image URLs depend on it.

| File | LOC | Role |
|---|---:|---|
| `src/App.tsx` | 1276 | Main state, localStorage `acestep_studio_state_v1`, polling, `handleGenerate`, player bar, nav |
| `src/components/CreateView.tsx` | 1258 | Main creation screen (Lyrics / Style / Song Settings / Variations) |
| `src/components/LibraryView.tsx` | 249 | Track library |
| `src/components/LyricsLabView.tsx` | 756 | Lyrics arrangement + ACE diffusion controls |
| `src/components/ModelsView.tsx` | 1134 | Model catalog + API connection panel + LoRA/settings |
| `src/components/StemsStudioView.tsx` | 826 | Multitrack stems mixer + extract/lego/repaint/complete triggers |
| `src/components/SpectrumAnalyzer.tsx`, `RotaryKnob.tsx`, `WaveformBar.tsx`, `PedItxLogo.tsx` | ~358 | Visual widgets |
| `src/lib/aceApi.ts` | 360 | `checkAceHealth`, `submitAceReleaseTask`, `queryAceTaskResult`, `buildAceAudioUrl`, `formatInputViaApi`, `createRandomSampleViaApi`, `scanLoraDatasetViaApi`, `buildReleaseTaskPayload`, `localFormatLyrics` |
| `src/lib/audioEngine.ts` | 602 | Web Audio preview synth / effects / WAV export |
| `src/data/aceCatalog.ts` | 949 | `ACE_MODELS`, `COVER_IMAGES`, `INITIAL_TRACKS`, `DEFAULT_EFFECTS`, `SIMPLE_MODE_SAMPLES`, `TRACK_CLASSES`, helpers |
| `src/types/studio.ts` | 193 | `ViewRoute`, `AceTaskType`, `GenerationParams`, `StudioTrack`, `AceModelSpec`, `ApiConnectionConfig`, `ActiveJob`, etc. |

### Known mismatches in the extracted UI vs real ACE-Step API (FIX during Phase 4)
1. `src/lib/aceApi.ts:317` calls `POST /api/lora/dataset/scan` → does not exist; correct endpoint is `POST /v1/dataset/scan`.
2. `src/types/studio.ts:80` allows `timeSignature: '5/4'` → ACE-Step accepts `2|3|4|6` only.
3. `src/components/ModelsView.tsx` shows `Pro Plan` / `Upgrade Now`, `App.tsx` nav shows `2 credits`, `Pro` badge, avatar → **DELETE ALL** (owner decision, no credits/IAP for open-source local app).
4. `@google/genai` in `package.json` and Gemini `.env` → unused, remove.
5. `handleGenerate` falls back to "Preview Synth" when API disconnected → replace with explicit "Engine not ready — open Setup Panel" state; no fake generation.
6. Polling is fixed 60 × 1.5 s → make adaptive, show `queue_position` / `/v1/stats`, cancellable.
7. `sample_mode` / `thinking` depend on `llm_initialized` from `/health` → check before submit and warn.
8. `instrumental` + `lyrics: '[Instrumental]'` alignment; `track_name` target values must match server (`vocals`, `backing_vocals`, `drums`, `bass`, `guitar`, `keyboard`, `percussion`, `strings`, `synth`, `fx`, `brass`, `woodwinds`).

---

## 5. Owner Decisions Already Made (2026-12-31)

1. **React is fine with Tauri 2** — no framework change needed.
2. **Local execution** — app runs locally; user said «in barname gharare local ejra kone !! shayadam api badan bekhad amma local gharare ejra kone». Remote API is a *future optional* addition, not now.
3. **Pro / Upgrade / Credits → complete removal** (owner chose «حذف کامل»).
4. **The attached screenshots in `public/assets/aistudio/` are NOT the user's design** — they came from an AI Studio template and were deleted. Do NOT re-add them. The real design is the React/Tailwind code with the carbon & titanium palette.
5. **Owner-first control** — after roadmap v1, owner explicitly required: full user control from model downloads through post-install detection/diagnostics services, because the model runs on the user's machine and the user knows best what issues their system may have. ⇒ **No auto-download, no auto-install, no auto-start.**
6. **Write this `PROJECT_MEMORY.md`** so a model/harness change doesn't lose project context. ✅

---

## 6. Approved Roadmap (v2) — Execution Plan

### Phase 0 — Prep ✅
Clone + analyze + extract design + load Tauri skills + write this memory file.

### Phase 1 — Clean the design
- Remove Pro/Upgrade/Credits/avatar Pro/`@google/genai`/Gemini env.
- Remove "Preview Synth" fallback → explicit "Setup required" state.
- Visually preserve everything else (carbon & titanium console, 5 views).

### Phase 2 — **Setup & Control Panel** ⭐ (replaces auto-sidecar)
New `SetupView` in the same left nav (where Pro Plan card was). Step-by-step, all user-triggered:
1. **Prerequisites (read-only):** python3, uv, git, CUDA/ROCm/MPS, VRAM, free disk → «Recheck» only.
2. **Runtime env:** `.venv` presence, Python version, command preview → «Create .venv in project» / «Use existing env» (only on explicit click, exact command shown first).
3. **Model downloads:** list DiT (2B turbo/sft/base; XL 4B) + LM (0.6B/1.7B/4B) with exact GB, source (HF/ModelScope), destination path, VRAM requirement, GPU compatibility warning → per-model checkboxes, Download / **Cancel** / Remove / Change storage dir. **Default: nothing downloaded.**
4. **Detection / service control:** `acestep-api` status (Stopped/Starting/Running/Error), port 8001, host 127.0.0.1, live logs → **Start / Stop / Restart / View Logs** (never auto-start).
5. **Model load control:** `/v1/models`, `/health`, `/v1/init` (slot 1–3, DiT + LM, init_llm), `/v1/reinitialize` → Load / Unload / Switch with VRAM warning before action.
6. **Optional services:** LoRA `/v1/lora/*`, OpenRouter-compatible endpoint, Training/dataset → individual Enable/Disable.
7. **System Diagnostics / Self-Check:** real GPU/VRAM/tier detection mirroring `gpu_config.py`, HF/ModelScope reachability test (no download), port 8001 bind check, disk/model path check, pre-action risk warnings, structured action log (what command, when, result).

### Phase 3 — Tauri 2 scaffold (`src-tauri/`)
- `Cargo.toml` (tauri 2 + shell/fs/dialog plugins), `tauri.conf.json`, `capabilities/default.json` (least privilege), icons.
- **Passive commands (read-only):** `probe_environment()`, `read_ace_logs()`.
- **User-invoked commands only:** `ace_command(action)` (`start`/`stop`/`restart`/`init_model`/`download_model`/`remove_model`), `cancel_active_operation()`.
- **Transport:** `ace_request(method, path, body)` Rust proxy to `127.0.0.1:8001` (solves CORS without touching upstream).
- `setup()`: NO auto-start, NO auto-download. `on_exit`: stop service **only if this app started it**, and log it.

### Phase 4 — Wire UI to real API
- Create / Models / Lyrics Lab / Stems / Library → real endpoints (see §3 table + §4 fixes).
- Configurable file paths via Tauri dialog; local metadata persistence via Tauri store (instead of raw localStorage where appropriate).

### Phase 5 — Verify (without touching user's machine)
- `npm run lint`, `npm run build`, `cargo check`.
- Mock FastAPI for `release → poll → audio` + all Setup Panel buttons, no GPU/model needed.
- Explicit "no auto-action" test: launch app → confirm no Python process started, no file downloaded.
- Cancel operation + clean service shutdown test.

### Phase 6 — Optional later
- Remote API URL option in Setup Panel, Training/Dataset tab, 3-platform GitHub Actions build
  (Windows NSIS/MSI, macOS DMG, Linux AppImage/deb via `tauri-action@v1`, `releaseDraft: false`),
  tray icon, i18n (en/fa).

---

## 7. Hard Boundaries (do not cross)

- ❌ Do NOT install/upgrade `uv`, pip packages, or system deps on the user's machine.
- ❌ Do NOT download any model automatically; do NOT download large models at all unless user clicks.
- ❌ Do NOT auto-start `acestep-api`; do NOT modify local/system env or personal files.
- ❌ Do NOT edit upstream `ACE-Step-1.5/` core code unless explicitly needed and justified (CORS is handled by Rust proxy instead).
- ❌ Never add `Co-Authored-By: Claude` (or any AI co-author) to commits.
- ✅ All changes stay inside `/media/peditx/HDD/OpenCode/PeDitX-Music-Studio/`.
- ✅ Every potentially heavy/risky action: show exact command, size, VRAM/disk impact, risk warning, then require explicit click, and provide Cancel.

---

## 8. Environment / Tooling Notes

- `node v26.9.0`, `npm`, `cargo 1.100.0`, `rustc`, `python3` available; `uv` **not installed**.
- `ACE-Step-1.5/.venv` does **not** exist yet.
- Skills loaded: `tauri-desktop-apps`, `tauri-desktop-builder`
  (`/home/peditx/.claude/skills/...`); PeDitX system boot files read at session start.
- Current phase at time of writing: **Awaiting user's «برو» to start Phase 1 + Phase 2.**
- If a new session starts: read `AGENTS.md` + `USER-PROFILE.md` + `memory.md` (PeDitX global),
  then **this file**, then inspect `src/` before touching anything. Never assume a previous
  session implemented something — check actual files.

---

## 9. Change Log

| Date | Note |
|---|---|
| 2026-12-31 | **Deep audit round 2 (local only, same branch, NOT pushed/released):** owner demanded deeper search — GPU caps/detection, CUDA/cache on C:, playback, waveform, fake stems. Confirmed & fixed: generated-track playback never worked (server `file` already `/v1/audio?path=...`, app double-wrapped → 403); audio bytes now fetched via Rust `ace_fetch_binary` (blob playback through FX graph, real spectrum, error surfacing + retry); waveform peaks decoded from real audio (`src/lib/waveform.ts`), seeded-random waveform only on labeled DEMO tracks; GPU tier caps from `gpu_config.py` enforced in UI (`src/lib/gpuCaps.ts`: 10 GiB tier4 = 0.6B LM only, batch≤2/duration≤480 with LM, XL blocked under min VRAM, Base-only stem tasks enforced); multi-GPU nvidia-smi picks largest card, ROCm VRAM parsed, MPS only on Apple Silicon; extra cache pins (TRITON/TORCHINDUCTOR/HF_DATASETS/GRADIO/ACESTEP_TMPDIR/VLLM/XDG data+config); training outputs default under `<ace>/training/`; stems: demo tracks/stems labeled DEMO everywhere, generated tracks start with NO stems, extract/lego/complete results land as real stems with audio on the parent track, per-stem playback with mute/solo/gain/pan, real stem mix export (OfflineAudioContext), pending lanes have no fake clips, fake INITIAL_LORAS removed, fake 256 GB storage bar removed; payload fixes: vocal_language codes (fa), key_scale casing, complete sends track_classes, backing_vocals naming. Tests: `npm test` pure-logic (caps/peaks/payload/URL), lint+build green, Rust harness green; cargo check still impossible on this VM. Awaiting owner say-so for builder test build + Windows test. |
| 2026-12-31 | **Storage/backend Windows fix (local only, branch `fix/storage-backend-windows`, NOT pushed/released):** owner confirmed v0.1.1 kept everything on C: and did not connect to the backend. Fixes: child-process caches/temp/HOME/APPDATA pinned under install folder (`.cache/`, `.tmp/`, `.home/`); checkpoints_dir persisted (config merge, no overwrite); UI state in `studio-ui-state.json` in install folder instead of WebView2 localStorage (one-time migration); WebView2 profile via `WebviewWindowBuilder::data_directory(<install>/webview-data)` with config window `create:false`; NSIS `installMode: currentUser` explicit (default install dir is still %LOCALAPPDATA% on C: unless user picks another folder in installer); Windows Python detection via py launcher 3.12/3.11 → python → python3, version-verified, Store stub rejected; probe tool paths/disk-free Windows-capable (no `sh`/`df`); service stdout/stderr captured to log, `running` only after `/health` OK (120s), dead child reaped with exit code + log tail; pip/download pipes drained concurrently (was a deadlock); frontend retries /health after start (single immediate check left app disconnected); multipart cover/repaint uploads routed through Rust (`ace_request_multipart`) because Tauri origin `http://tauri.localhost` fails ACE-Step CORS; CSP `media-src` for backend audio; catalog downloaded/loaded defaults false; VRAM from real probe. Awaiting owner's Windows test before any push/release. |
| 2026-12-31 | File created: full context, ACE-Step API facts, UI inventory, owner decisions, approved roadmap v2, hard boundaries. |
| 2026-12-31 | **Authorship credit fixed** per owner: `PeDitX Music Studio` is created by **PeDitX**; ACE-Step 1.5 is credited only as the **AI core / engine** («هستهٔ هوش مصنوعی»), never as the author/creator of the app. Restored original good English README from commit `610a2a9` and rebuilt `README-Fa.md` as its exact 1:1 mirror (verified identical counts: 23 headings, 4 tables, 28 rows, 4 images, 3 code blocks, 20 bullets, 9 numbered, 10 quote lines, 10 separators, 8 URLs). Persian has no non-ASCII internal anchors (mobile-safe). |
| 2026-12-31 | Exact 1:1 README mirror: `README.md` (English) and `README-Fa.md` (Persian) now have identical structure — verified equal counts for headings (23), tables (8), table rows (28), images (4), code blocks (3), bullets (22), numbered items (9), quotes (4), separators (9) and 7 identical external URLs. Both pure Markdown (mobile-safe), cross-linked with EN/FA language bar. |
| 2026-12-31 | Mobile crash fix: `README-Fa.md` rewritten as **pure Markdown** (0 raw HTML tags, no non-ASCII heading anchors like `#نصب-ویندوز` that crash GitHub mobile renderer); added a clear EN/FA language bar at top and bottom of both READMEs. |
| 2026-12-31 | Language split per owner: `README.md` = **English** (GitHub default), `README-Fa.md` = **Persian**, cross-linked at top. Both carry PX icon, 3 HD 1600×1000 screenshots, offline/local-hardware emphasis, install-folder rule, 4-step setup, capabilities, two-repo CI, and ACE-Step credit. |
| 2026-12-31 | Full `README.md` (Persian) added: PX icon, 3 HD 1600×1000 screenshots (Create / Stems Studio / Lyrics Lab, captured via headless Chrome using `?view=` deep-link added to `App.tsx`), offline & local-hardware emphasis, install-folder rule, 4-step post-install setup, capabilities, two-repo CI, and explicit credit/thanks to ACE-Step 1.5 (ACE Studio & StepFun). Pushed to `peditx/peditx-music-studio`. |
| 2026-12-31 | `v0.1.1` released & verified (run `52859205980`): `PeDitX.Music.Studio_0.1.1_x64-setup.exe` (7.72 MB, sha256 `4b3df38d…`), bundles ACE-Step engine, zero writes outside chosen install folder. `v0.1.0` superseded. |
| 2026-12-31 | Owner rule: everything must live strictly inside the user-chosen install folder. Bundled slim ACE-Step engine (9.9 MB) as Tauri resource; replaced `%APPDATA%`/compile-time paths with `INSTALL_DIR` = `resource_dir()`; version bumped to `0.1.1` for release. |
| 2026-12-31 | Windows release `v0.1.0` verified: `PeDitX.Music.Studio_0.1.0_x64-setup.exe` (6.13 MB) on `peditx/peditx-music-studio`, builder run `52854850255` fully green. |
| 2026-12-31 | Windows packaging: added `ace_root`/`pick_ace_root` (user-selectable ACE-Step install dir, persisted in `studio-config.json`) and `icon.ico` in bundle; created `peditx/peditx-music-studio` (source) + `peditxos-passwall/peditx-music-studio-builder` (builder, `PEDITX_TOKEN` set) per two-repo compile skill; dispatched `build-and-release -f tag=v0.1.0`. |
| 2026-12-31 | Final cleanup: removed last `__dirname` in `vite.config.ts` alias (now `import.meta.dirname` everywhere → zero Vite warnings); stopped test mock FastAPI so port 8001 is free for the real `acestep-api`; relaunched clean `npm run tauri:dev` with all fixes (GTK dark dropdowns, original P icon, TrainingView). |
| 2026-12-31 | «All remaining» → Training & Dataset Builder fully implemented (`TrainingView.tsx`, `trainingApi.ts`) against real `/v1/dataset/*` + `/v1/training/*` endpoints; removed fake `uv run acestep-train` / `/api/lora/dataset/scan` panel from `ModelsView`; Score/LRC documented as Gradio-only (no REST endpoint, not faked). Mock API extended → 28/28 passed; live TrainingView connection + scan verified; lint/build/cargo test/release all green. |
| 2026-12-31 | Logo correction per owner: **do NOT touch `PedItxLogo.tsx` (sidebar mark)** — restored exact original 32×32 P monogram (small, no tile/border). Regenerated `src-tauri/icons/icon.svg` + all PNG/ICO/favicon from that **same original P** scaled 2× on a carbon tile (OS icon only), fixing the earlier fake "PX" icon. Owner wants the original design preserved, not replaced. |
| 2026-12-31 | Unified in-app logo with OS app icon: `PedItxLogo.tsx` now renders the exact `icon.svg` PX monogram (64×64 viewBox, carbon tile + titanium border + P + tail + red signal dot) so sidebar mark and window/taskbar/installer icon are identical. Cleaned Vite `__dirname` warning using `import.meta.dirname`. Final `npm run lint`, `npm run build`, `cargo check` (0 warnings), `cargo build --release` all green. |
| 2026-12-31 | «すべて کامل کن» → Phase 3–5 finished: exact upstream CLI alignment, sequential multi-model downloads, native Save/Open dialogs, real LoRA/status sync, fixed WebKitGTK dark dropdowns + real PX app icon, `EngineState::default` fix, full verification suite (lint/build/cargo check/test/debug/release/mock API 13-13/live UI flow/live Tauri/no auto-actions). `PROJECT_MEMORY.md` updated as final source of truth. |
| 2026-12-31 | «برو» → Phase 1+2 implemented: removed Pro/Credits/`@google/genai`/Preview Synth; added `SetupView.tsx` (6-step owner-controlled panel + confirm dialog + cancel), `src/lib/tauriBridge.ts`, `src-tauri/` Rust backend (probe/status/logs/ace_command/cancel/ace_request/pick_directory), `aceApi.ts` routed through Rust proxy + `/v1/dataset/scan` fix, `timeSignature` restricted to `4/4|3/4|6/8`. `.npmrc` with `legacy-peer-deps=true` (Vite 8 peer conflict). `npm run lint`, `npm run build`, `cargo check` green. |

---

## 10. Implemented Files & Current State (as of 2026-12-31)

### New / Modified
- `package.json` — renamed `peditx-music-studio`, removed `express`, `dotenv`, `@google/genai`; added `@tauri-apps/api`, plugins dialog/fs/shell, `@tauri-apps/cli`; scripts `tauri:dev`, `tauri:build`.
- `.npmrc` — `legacy-peer-deps=true` (required for Vite 8 + esbuild peer range).
- `.gitignore` — added `src-tauri/target`, `src-tauri/gen`, `engine-control.log`, `ACE-Step-1.5/.venv`.
- `src/lib/tauriBridge.ts` — IPC bridge; `aceRequest` proxy (Rust command if desktop, direct fetch fallback in browser dev); `probeEnvironment`, `getServiceStatus`, `readAceLogs`, `runAceCommand`, `cancelActiveOperation`, `pickDirectory`.
- `src/lib/aceApi.ts` — all JSON calls go through `aceFetch` → `aceRequest` (no CORS); multipart still native fetch; `/api/lora/dataset/scan` → `/v1/dataset/scan`; `checkAceHealth` now returns `llmInitialized`; added `getAceStats`.
- `src/types/studio.ts` — added `'setup'` to `ViewRoute`; removed `'5/4'` from `timeSignature`.
- `src/components/SetupView.tsx` — **new**: 6 panels (Prerequisites / Runtime Env / Model Downloads / Service Control / Model Loading / Self-Check), status strip, live log, explicit confirmation modal showing exact command/size/VRAM/risk, Cancel button, optional custom API URL (not default).
- `src/App.tsx` — added `Setup & Control` nav + `setup` route; Engine card routes to Setup and shows `Running`/`Stopped` (no "Preview"); removed fake Preview Synth generation; `handleGenerate` checks `/health` + `llm_initialized` before submitting and polls with `/v1/stats` feedback.
- `src-tauri/Cargo.toml`, `build.rs`, `tauri.conf.json`, `capabilities/default.json`, `icons/icon.png`, `src/main.rs`, `src/lib.rs` — Tauri 2 scaffold. Rust `EngineState` holds `Mutex<Option<Child>>`, `AtomicBool started_by_app`, `Arc<AtomicBool cancel>`, log ring buffer + `engine-control.log`.
  - Commands: `probe_environment` (read-only: python/uv/git/.venv/GPU via `nvidia-smi`/tier/disk), `ace_service_status`, `read_ace_logs`, `cancel_active_operation`, `pick_directory`, `ace_command` (start/stop/restart service, create venv, download_model, remove_model, init_model, test_download_source, test_port), `ace_request` (blocking reqwest proxy to local API).
  - `setup()` does **nothing**; `on_exit` (`RunEvent::ExitRequested`) stops child **only if `started_by_app`**.
  - Note: Tauri 2.13 uses `Builder::build(ctx).run(|app, event| ...)`; `Builder::on_exit` does not exist.

### Verification performed
- `npm run lint` → clean
- `npm run build` → clean (`dist/index.html`, CSS 53 kB, JS 427 kB)
- `cargo check` → clean (1 harmless dead_code warning for `DownloadModelItem.vram_min_gb`/`category`)
- No Python process started, no model downloaded, no system packages installed.

### Completed Phase 3–5 fixes (final)
- **Exact upstream CLI alignment** (`acestep/model_downloader.py`, `acestep/api/server_cli.py`):
  - `model_downloader` has **no `--source`**; Rust sets `ACESTEP_DOWNLOAD_SOURCE` env and passes `--model <id>`, `--dir <checkpoints_dir>`, plus `--skip-main` for `lm`/`dit-xl`.
  - `api_server` started with `--no-init` (lazy model load; user explicitly loads via Setup → Model Loading → `/v1/init`). `--host 127.0.0.1 --port 8001` are defaults.
  - Sequential multi-model download queue `download_models` with per-item cancel support.
  - Native folder picker (`pick_directory`) stores user-selected checkpoints dir in `EngineState` and passes it to downloader/server via `--dir` / `ACESTEP_CHECKPOINTS_DIR`.
- **Real LoRA control**: `loraControl` / `getLoraStatus` wired to `/v1/lora/load|unload|scale|status`; `handleRefreshModels` reads `/v1/models` `is_loaded` and `/v1/lora/status`.
- **ModelsView honesty**: `Select & Load` → `Select for Session` + separate `Init` button that routes to Setup → Model Loading; Download/Remove route to Setup with explicit confirmation (no fake `downloaded: true`).
- **Native project Save/Open**: `save_project_file` / `open_project_file` Tauri commands with native file dialogs; JSON snapshot of tracks/params/songTitle.
- **Default API URL** migrated to `http://127.0.0.1:8001` (no IPv6 `localhost` ambiguity).
- **Tauri/WebKitGTK dropdown fix**: `color-scheme: dark` on `:root` + explicit dark `select`, `select option`, `optgroup`, autofill styles in `src/index.css`; `GTK_THEME=Adwaita:dark` set in `main.rs` before GTK init; `theme: "Dark"` in `tauri.conf.json`.
- **Real PX app icon**: generated from `PedItxLogo.tsx` SVG (`src-tauri/icons/icon.svg`) → `icon.png` (512), `32x32.png`, `128x128.png`, `256x256.png`, `512x512.png`, `icon.ico`, `public/favicon.png` (P monogram, titanium tail, red signal dot).
- **EngineState::default()** now reports `"stopped"` and explicit message (fixed failing unit test).
- `aceRequest` browser fallback catches network errors → `{ok:false,status:0}` instead of unhandled rejection; SetupView shows clear browser-vs-desktop badge and never freezes on failed probe.

### Verification results (all green)
| Check | Result |
|---|---|
| `npm run lint` (tsc --noEmit) | ✅ clean |
| `npm run build` (Vite 8) | ✅ clean |
| `cargo check` | ✅ clean, 0 warnings |
| `cargo test --lib` | ✅ 4/4 passed |
| `cargo build` (debug) | ✅ |
| `cargo build --release` | ✅ (10m 13s, 0 warnings) |
| Mock FastAPI `verify_ace_api.mjs` | ✅ 13/13 endpoints |
| Live browser UI → `/health` → `/release_task` → `/query_result` → `/v1/audio` | ✅ audio/mpeg served |
| Live `npm run tauri:dev` | ✅ window launched, no console errors |
| No auto-actions (no Python ACE-Step proc / no `.venv` / no checkpoints / no log) | ✅ verified |

### Training / Dataset / Analysis (added in final pass)
- New `TrainingView.tsx` (nav item `Training`) + `src/lib/trainingApi.ts`, wired to real REST endpoints through the Rust proxy:
  - **Dataset Builder**: `/v1/dataset/scan|load|save|samples|sample/{idx} (GET/PUT)|auto_label_async|auto_label_status|preprocess_async|preprocess_status`, sample caption/lyrics/BPM/key/time-signature editing, native folder picker.
  - **Train LoRA**: `/v1/training/start` with exact upstream `StartTrainingRequest` fields (rank, alpha, dropout, lr, epochs, batch, grad accum, save_every_n_epochs, shift, seed, output_dir, use_fp8, gradient_checkpointing).
  - **Train LoKr**: `/v1/training/start_lokr` with exact `StartLoKRTrainingRequest` fields.
  - **Shared**: `/v1/training/status` (live polling with loss history, log, ETA, error), `/stop`, `/load_tensor_info`, `/export`.
- **Removed fake training UI** from `ModelsView.tsx` (`POST /api/lora/dataset/scan` + nonexistent `uv run acestep-train` CLI generator) → replaced with `Open Training Console →` link.
- **Score & LRC**: upstream exposes them ONLY in the Gradio Python handler (`acestep/ui/gradio/events/results/scoring.py`, `lrc_utils.py`), **no REST endpoint**. Per `AGENTS.md` Feature Gating, they are NOT fake-implemented or exposed; documented here as Gradio-only.
- Mock FastAPI extended to cover all Training/Dataset endpoints → **28/28 checks passed**; live UI `Training` view verified connecting and scanning against mock with zero console errors.

### ⚖️ Install-folder containment rule (owner, 2026-12-31)
> The user picks an install folder at Windows setup (e.g. `E:\AI`, or any path).
> **EVERYTHING the app owns must live inside that exact folder — nothing outside it.**
> No `%APPDATA%`, no `C:` writes, no compile-time `CARGO_MANIFEST_DIR` paths.
>
> Implementation (`v0.1.1`):
> - Slim ACE-Step 1.5 Python engine source (9.9 MB: `acestep/`, `openrouter/`, `requirements.txt`, `pyproject.toml`, `cli.py`, `.env.example`, tests stripped) bundled via `tauri.conf.json` `bundle.resources` → `<install-dir>\ace-step`.
> - Rust `INSTALL_DIR` OnceLock initialized in `setup()` from `app.path().resource_dir()` (installed app = user-chosen folder; dev = `<workspace>/src-tauri`). `studio-config.json` and `engine-control.log` written there.
> - `ace_dir_default()` = `<install-dir>\ace-step` when bundled, else dev `ACE-Step-1.5`.
> - `.venv` → `<install-dir>\ace-step\.venv`; pip packages inside it; default checkpoints → `<install-dir>\ace-step\checkpoints`.
> - Only OS-level prerequisites (WebView2, Python interpreter, CUDA driver) live outside by nature of the OS; user can also override ACE-Step/checkpoints folders via native dialogs.

### Windows packaging (two-repo compile skill, 2026-12-31)
- **Critical Windows fix**: `EngineState.ace_root` + `pick_ace_root` (`studio-config.json` persisted) lets the user select their own ACE-Step 1.5 installation folder via native dialog. All Rust commands (`create_venv`, `start_service`, `download_model`, `probe_environment`, `checkpoints_dir` default) now use `state.ace_dir()` instead of a hardcoded sibling of the app exe. Exposed in Setup → 2 · Runtime Env as «Choose ACE-Step folder». Without this the installed Windows app would never find `.venv`/engine.
- `tauri.conf.json` bundle icons include `icons/icon.png` + `icons/icon.ico` (PX monogram).
- Source repo: **`peditx/peditx-music-studio`** (public; 50 files, excludes `ACE-Step-1.5/`, `node_modules/`, `dist/`, `src-tauri/target/`, `studio-config.json`, no PATs; ships `.github/workflows/build.yml` + `PROJECT_MEMORY.md`).
- Builder repo: **`peditxos-passwall/peditx-music-studio-builder`** (public; `.github/workflows/build.yml` only, secret `PEDITX_TOKEN` set, checks out source, `npm ci && npm run build`, `cargo install tauri-cli --version "^2" --locked`, `cargo tauri build`, releases NSIS `.exe` on `peditx/peditx-music-studio`).
- Version `0.1.0` in both `Cargo.toml` and `tauri.conf.json`; dispatched `build-and-release -f tag=v0.1.0` (no git tag pushed by us; release created by workflow).
- **v0.1.0** (run `52854850255`, 16m2s): `PeDitX.Music.Studio_0.1.0_x64-setup.exe` (6,132,664 bytes) — superseded because config/log still targeted compile-time path.
- **v0.1.1 ✅ CURRENT** (run `52859205980`, 3m15s, all steps green): release `v0.1.1` on `peditx/peditx-music-studio` with asset **`PeDitX.Music.Studio_0.1.1_x64-setup.exe`** (7,723,673 bytes, sha256 `4b3df38d44eaaf76d931d366879c57a991e806fe4916c3e5a47f1eed16779226`). Bundles the 9.9 MB slim ACE-Step engine; everything writes strictly inside the user-chosen install folder. Only harmless annotation: Node 20 deprecated on actions runners.
- Commits have **no `Co-Authored-By`** (owner rule).

### Remaining (requires user action / hardware)
- `uv` not installed; `.venv` not created; no model downloaded — all intentionally left for the user via Setup & Control Panel with explicit confirmation.
- Live GPU model load & real audio generation require the user to create `.venv`, download a model, and start the service from the Setup panel.
- Score/LRC if ever wanted: would require either running Gradio alongside or adding two opt-in endpoints to a local fork of ACE-Step (not done, upstream untouched).

### Round-2 supplement (same day, after parallel audits landed)
- Engine patches (bundled ACE-Step, documented here): checkpoints dir resolution now honors ACESTEP_CHECKPOINTS_DIR in model_init_service, llm_readiness, runtime_helpers, sample_format_routes, startup_model_init, model_service_routes (auto-download/inventory previously ignored the user-chosen folder and could re-download GBs into ace-step/checkpoints); INT8 tier default now actually passed as quantization="int8_weight_only" (env ACESTEP_QUANTIZATION overrides).
- Service spawn env: ACESTEP_PROJECT_ROOT, ACESTEP_LM_BACKEND=pt (nano-vllm not installed; vLLM selector now disabled/honest), ACESTEP_OFFLOAD_DIT_TO_CPU=true under 20 GB, persisted ACESTEP_DOWNLOAD_SOURCE. Python detection prefers 3.11 (flash-attn wheel is cp311-only).
- TrainingView folder picker no longer repoints checkpoints_dir (new non-persisting pick_folder command). Exports (audio/mix/lyrics) save via native dialog defaulting to <install>/outputs instead of WebView2 Downloads on C:. Generated audio pinned to <install>/outputs (ACESTEP_TMPDIR), not .tmp. HOMEDRIVE/HOMEPATH/PYTHONUSERBASE/UV dirs pinned. RemoveModel checks checkpoints/<id> and checkpoints/<category>/<id>.
- UI: tier5 boundary 15.5 GB, LM catalog minimums aligned to tiers (0.6B 7, 1.7B 13, 4B 21), Models hardware recommendations corrected + 10 GB tier added, core cards show downloaded state honestly, VRAM-unknown fit state, Setup VRAM one decimal + C: install warning, repeat toggle no longer pauses playback, auto-advance to next track, API key forwarded on audio fetch.

### Stem Chat + editing + auto mix/master + FX rack (2026-12-31, local only, unreleased)
- **Stem Chat** (`src/lib/stemChat.ts`, `src/components/StemChatPanel.tsx`): local FA/EN command parser, no cloud/LM. Lego/complete/extract/repaint with confirmation card (instrument, exact prompt, model, GPU tier), honest blockers (real audio, backend health, Base model for lego/extract/complete, VRAM, gpuCaps duration), runs in place from Stems, progress + real backend errors in chat, result lands as a real stem lane, regenerate keeps previous stem as a muted take. Per-track history persisted in install-folder UI state. 12 engine classes; santur/tar/piano/etc. mapped to nearest class with original name in prompt. Timing requests are whole-track honest (model cannot start at second N; trim/silence via editing afterwards).
- **Non-destructive clip editing** (`src/lib/clipEdit.ts`, `src/lib/dsp.ts`): segment lists persisted in UI state, originals never modified. Selection drag + numeric range, beat snap, split, cut/copy/paste (ripple insert + paste end), duplicate/loop, lift vs ripple delete, trim edges (drag handles), move clips (drag), fade in/out, clip gain, reverse, normalize (measured peak), silence, undo/redo + shortcuts (Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z, X/C/V, S, Delete, Shift+Delete ripple). Pitch in semitones+cents without duration change via WSOLA time-stretch + cubic resample (pure TS; quality is serviceable, not studio-grade — large shifts will artifact), tempo/time-stretch per clip from same DSP. Playback and Export Mix render the edited timeline (OfflineAudioContext); waveform slices follow edits. Main track can be added as an editable lane referencing the same audio.
- **Auto mix/master** (`src/lib/autoMix.ts`, DSP in `src/lib/dsp.ts`): ACE-Step has no mix/master capability — this is app-side DSP, labeled as such. K-weighted gated LUFS approximation (BS.1770), sample/true-peak approximation (4x oversampling), RMS/crest, FFT band energies. Role-based gain staging, pan spread with manual pans kept and reported, cleanup EQ (high-pass, measured de-mud/presence), per-lane compression, vocal ducking envelope, default FX sends per role. Master: warmth EQ, glue compression, limiter (DynamicsCompressor + lookahead peak limiter in render; not mastering-grade true-peak), targets Streaming -14 / Loud -9 / Dynamic -16 LUFS, ceiling -1 dBTP, before/after LUFS+peak report, A/B bypass, export with or without master. Settings persisted per track in install-folder UI state; auto mix undoable via edit stack.
- **Per-lane FX rack + send buses** (`src/lib/fx.ts`, `src/lib/fxGraph.ts`): reorderable/bypassable/removable inserts rendered identically live and in Export Mix — 4-band EQ, compressor, gate (envelope approximation), de-esser (band-split approximation), saturation (WaveShaper 4x oversample), chorus, flanger, phaser, tremolo, mid/side widener, telephone/lo-fi. Shared reverb bus (room/hall/plate/cathedral generated IRs, size/decay/pre-delay/damping) + tempo-synced delay bus (1/4, 1/8, dotted 1/8, 1/16, ping-pong, feedback filter), per-lane send amounts. Role presets (pop vocal, rock guitar, warm piano, punchy drums, deep bass, airy strings, telephone) + user presets persisted. Generated IRs are not Lexicon-grade; no VST hosting.
- Chat covers all four layers in FA/EN (add/extract/mixer, edit, mix/master, FX) with parser tests. Verification this round: `npm test` (parser, segment ops, pitch length/frequency, LUFS/peak of known sine, limiter ceiling, auto-mix planning, IR decay, tempo delay, preset/reorder/bypass), `npm run lint`, `npm run build` green. Rust untouched this round; real ACE-Step generation quality and Windows/GPU behavior still require PeDram's test. Nothing pushed or released.
