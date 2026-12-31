<p align="center">
  <img src="docs/icon.png" width="96" alt="PeDitX Music Studio" />
</p>

<h1 align="center">PeDitX Music Studio</h1>

<p align="center">
  <strong>A local desktop workstation for music generation with ACE-Step 1.5</strong>
</p>

<p align="center">
  <a href="README-Fa.md">فارسی</a> ·
  <a href="#install">Install</a> ·
  <a href="#features">Features</a> ·
  <a href="#first-run-setup">First-run setup</a> ·
  <a href="#build-from-source">Build</a> ·
  <a href="#credits">Credits</a>
</p>

---

## Overview

**PeDitX Music Studio** is a **Tauri 2 + React 19 + TypeScript** desktop app that brings a
professional "carbon & titanium" studio interface to the open-source
**[ACE-Step 1.5](https://github.com/ACE-Music/ACE-Step-1.5)** music generation engine.

> 🔒 **Fully offline, running on your own hardware** — after installation, it works with **no
> internet connection** and uses **your local GPU/CPU**. Prompts, models and generated audio are
> never sent to any cloud service. No account, no API key, no credits, no generation limits.
> Internet is needed only once to download model checkpoints; after that you are completely offline.

### 🖥️ Powered by your machine
- Real hardware detection (CUDA via nvidia-smi / ROCm / Apple Silicon MPS / CPU) with automatic **GPU Tier**
  classification following ACE-Step's `gpu_config.py`; duration, batch and LM choices are capped per tier
  (e.g. 10 GB = tier4: 0.6B LM only, max 2 takes with LM). Intel XPU is supported by the engine
  but not yet probed by the app
- CPU offload and INT8 quantization defaults come from the engine's tier config; Flash Attention
  depends on the installed torch/flash-attn build for your GPU
- Real local execution of the DiT and 5Hz LM planners, with a built-in Self-Check panel
- **Stems Studio** for multitrack mixing, effects, and `extract / lego / repaint / complete` tasks
- **Lyrics Lab** for structured lyrics editing (`[Verse]`, `[Chorus]`, …) and final generation tuning

---

## Interface Gallery

### Session Composer
<p align="center">
  <img src="docs/screenshot.png" width="100%" alt="PeDitX Music Studio — Session Composer" />
</p>

### Multitrack Stems Studio
<p align="center">
  <img src="docs/stems-studio.png" width="100%" alt="PeDitX Music Studio — Stems Studio" />
</p>

### Lyrics Lab
<p align="center">
  <img src="docs/lyrics-lab.png" width="100%" alt="PeDitX Music Studio — Lyrics Lab" />
</p>

---

## ⚖️ Owner-First Control

Because the engine runs on your own machine, **the app never installs, downloads, or starts
anything automatically**:

- ❌ No automatic installation of `uv` or Python packages
- ❌ No automatic model downloads (tens of gigabytes)
- ❌ No automatic startup of the Python service
- ✅ Every action requires an **explicit click**, shows the exact command, size, VRAM requirement
  and risk warning beforehand, and can be **cancelled at any time**

### 📁 Install-folder containment
**Whatever folder you choose during Windows installation (e.g. `E:\AI`, or any path), everything
the app owns lives inside that exact folder:**

| Asset | Path relative to install folder |
|---|---|
| App + bundled ACE-Step 1.5 Python engine (9.9 MB) | `ace-step\` |
| Python virtual environment & packages | `ace-step\.venv\` |
| App config & logs | `studio-config.json`, `engine-control.log` |
| Downloaded checkpoints (default) | `ace-step\checkpoints\` |

Nothing is written to `%APPDATA%`, `C:`, or any compile-time path. (Only OS-level prerequisites
such as WebView2, the Python interpreter and GPU drivers are managed by the OS itself.)

---

## Features

### 🎵 Music Generation & Editing (ACE-Step 1.5)
| Mode | Description |
|---|---|
| **Simple** | Natural-language song description → the 5Hz LM planner generates caption, lyrics and metadata |
| **Custom** | Full control: caption, lyrics, genres, moods, BPM, key, time signature, duration (10–600 s), batch up to 8 |
| **Remix** (`cover`) | Reimagine an existing track's style while preserving its melodic structure, with adjustable remix strength |
| **Repaint** | Regenerate a selected time range (`start` / `end`) of a source audio |
| **Extract / Lego / Complete** | Isolate a stem, add one instrument layer, or complete an arrangement **(Base model only)** |

- **Think / 5Hz LM**: Chain-of-Thought planning, metadata auto-completion, caption/lyrics formatting (`/format_input`)
- **Advanced DiT & LM controls**: inference steps, guidance scale, shift, ODE/SDE, custom timesteps, ADG, CFG interval, seed, temperature / top-k / top-p / CoT toggles
- **Playback & Library**: player, waveform & spectrum, favourites, stems mixer, Lyrics Lab, native JSON project Save/Open

### ⚙️ Setup & Engine Control
1. **Prerequisites** (read-only): Python / uv / git / CUDA / MPS / ROCm / VRAM / free disk / GPU tier
2. **Runtime Env**: exact `.venv` creation command, optional folder override
3. **Model Downloads**: DiT (2B & XL 4B) and 5Hz LM (0.6B / 1.7B / 4B) with exact GB sizes,
   Hugging Face / ModelScope source, VRAM & disk warnings, per-model selection and cancel
4. **Service Control**: Start / Stop / Restart / live logs of `acestep-api` on `127.0.0.1:8001`
5. **Model Loading**: `/v1/init` (slots 1–3, DiT + LM), `/v1/stats`, `/health`
6. **Self-Check**: hardware/tier detection, download-source reachability, local port check, action log

### 🧬 Training & Dataset Builder
- **Dataset Builder**: Scan / Load / Save, Auto-Label (sync + async), sample editing
  (caption, lyrics, BPM, key, time signature), Preprocess → tensors
- **Train LoRA / LoKr**: all real upstream parameters (rank, alpha, dropout, learning rate, epochs,
  gradient accumulation, FP8, DoRA/Tucker, …), live status (epoch, loss, log, ETA, Stop), Export adapter
- **LoRA Inference**: Load / Unload / Toggle / Scale / Status via `/v1/lora/*`

### 🔒 Architecture & Security
- Frontend ↔ Python service goes through a **Rust HTTP proxy** — no CORS issues and no patches to upstream
- Least-privilege Tauri capabilities, strict CSP, loopback-only default (`127.0.0.1`)
- No API keys, passwords or user data embedded in code or logs

---

## Install (Windows)

1. Download the latest NSIS installer from **[Releases](https://github.com/peditx/peditx-music-studio/releases)**:
   `PeDitX.Music.Studio_0.1.1_x64-setup.exe`
2. Run it and **choose any install folder** (e.g. `E:\AI`). All app assets stay inside that folder.
3. Launch the app and open **Setup & Control**.

### First-run setup (4 explicit steps)
| # | In Setup & Control | What happens |
|---|---|---|
| 1 | **2 · Runtime Env** → «Create .venv (explicit)» | Creates `.venv` and installs `requirements.txt` inside the install folder |
| 2 | **3 · Model Downloads** → select models → «Download selected» | Downloads DiT (`acestep-v15-turbo` recommended, ~4.8 GB) and LM (`acestep-5Hz-lm-1.7B`) |
| 3 | **4 · Service Control** → «Start service» | Starts `acestep-api` on `127.0.0.1:8001` with `--no-init` |
| 4 | **5 · Model Loading** → «Initialize model (explicit)» | Loads DiT/LM weights matched to your GPU's VRAM tier |

Then head to **Create** and hit **Generate Song** 🎵

> **Requirements:** Python 3.11–3.12, NVIDIA CUDA driver (or ROCm / Apple MPS / CPU),
> WebView2 (pre-installed on Windows 11).  
> **Recommended VRAM:** ≤6 GB → DiT Turbo without LM · 8–16 GB → Turbo + LM 0.6B/1.7B ·
> ≥20 GB → XL 4B + LM 1.7B/4B.

---

## Build from source

### Local development (Linux / macOS / Windows)
```bash
git clone https://github.com/peditx/peditx-music-studio.git
cd peditx-music-studio
npm install
npm run tauri:dev
```

### Official Windows build (two-repo CI)
Source lives in `peditx/peditx-music-studio`; compilation runs exclusively on GitHub Actions in
`peditxos-passwall/peditx-music-studio-builder` (no local release builds):

```bash
gh auth switch --user peditxos-passwall
gh workflow run build-and-release \
  --repo peditxos-passwall/peditx-music-studio-builder \
  -f tag=v0.1.1
```

### Static checks & tests
```bash
npm run lint        # tsc --noEmit
npm run build       # Vite production bundle
cargo check         # src-tauri
cargo test --lib    # Rust unit tests
```

---

## Project structure

| Path | Role |
|---|---|
| `src/` | React + TypeScript UI (Create, Stems Studio, Lyrics Lab, Models, Library, Training, Setup & Control) |
| `src/lib/aceApi.ts`, `trainingApi.ts`, `tauriBridge.ts` | REST clients and Rust IPC bridge |
| `src-tauri/src/lib.rs` | Rust backend: HTTP proxy, environment/GPU probe, service & download lifecycle, native Save/Open |
| `src-tauri/resources/ace-step/` | Bundled slim ACE-Step 1.5 Python engine (ships with the installer) |
| `src-tauri/icons/` | PX monogram icon (SVG / PNG / ICO) |
| `PROJECT_MEMORY.md` | Self-contained project memory for future sessions / model swaps |
| `README-Fa.md` | Persian documentation |

### Used API endpoints
`/health`, `/v1/models`, `/v1/model_inventory`, `/v1/init`, `/v1/reinitialize`, `/v1/stats`,
`/v1/audio`, `/release_task`, `/query_result`, `/format_input`, `/create_random_sample`,
`/v1/create_sample`, `/v1/lora/*`, `/v1/dataset/*`, `/v1/training/*`

---

## Credits 🙏

**PeDitX Music Studio** is created by **PeDitX** and is **powered by the ACE-Step 1.5 AI core** —
the open-source music generation foundation model by **ACE Studio and StepFun**, combining a 5Hz LM
planner with a Diffusion Transformer under the MIT license. Thanks to the ACE-Music team for
releasing this AI core and making local, commercial-grade music generation possible.

- [ACE-Step 1.5 on GitHub](https://github.com/ACE-Music/ACE-Step-1.5) ·
  [API docs](https://github.com/ACE-Music/ACE-Step-1.5/blob/main/docs/en/API.md) ·
  [Gradio guide](https://github.com/ACE-Music/ACE-Step-1.5/blob/main/docs/en/GRADIO_GUIDE.md)
- [Technical report (arXiv)](https://arxiv.org/abs/2602.00744) ·
  [Hugging Face](https://huggingface.co/ACE-Step/Ace-Step1.5)

> Note: **Score & LRC** are exposed only through ACE-Step's Python/Gradio handlers, with no REST
> endpoints; this app does not fake them.

---

## License

MIT — same as the [ACE-Step 1.5 engine](https://github.com/ACE-Music/ACE-Step-1.5/blob/main/LICENSE).
Please follow the ethical and legal guidance in ACE-Step's docs (originality, disclosure of AI
involvement, and respect for copyrighted material).

---

**English** · [فارسی](README-Fa.md)
