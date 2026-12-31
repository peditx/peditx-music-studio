![PeDitX Music Studio](docs/icon.png)

# PeDitX Music Studio

**English** · [فارسی](README-Fa.md)

**A local desktop workstation for music generation with ACE-Step 1.5**

---

## Overview

**PeDitX Music Studio** is a desktop app built with **Tauri 2 + React 19 + TypeScript** that places the professional "carbon & titanium" studio interface on top of the open-source **[ACE-Step 1.5](https://github.com/ACE-Music/ACE-Step-1.5)** engine.

> 🔒 **Fully offline and yours** — after installation, the app works **without any internet connection** and **on your own hardware (local GPU/CPU)**. Models, Python dependencies and your songs are never sent to any cloud service; no account, no API key, no credits and no generation limits. Internet is needed only once when downloading model checkpoints; after that you can work completely offline.

### Powered by your own hardware

- Real GPU detection (CUDA / ROCm / Apple MPS / Intel XPU / CPU) with automatic **GPU Tier** classification (up to `tier6b` for 20 GB+), following ACE-Step's `gpu_config.py`
- Adaptive offload, INT8 quantization, Flash Attention and duration/batch limits matched to your VRAM
- Real local execution of DiT and 5Hz LM on your own graphics card, with a Self-Check panel for hardware and port status
- **Stems Studio** for multitrack mixing, effects, and `extract / lego / repaint / complete` tasks on your local audio
- **Lyrics Lab** for structured lyrics editing (`[Verse]`, `[Chorus]`, …) and final generation tuning

---

## Interface Gallery

### Session Composer — Song creation

![Session Composer](docs/screenshot.png)

### Multitrack Stems Studio — Stem mixing

![Stems Studio](docs/stems-studio.png)

### Lyrics Lab — Lyrics editing & arrangement

![Lyrics Lab](docs/lyrics-lab.png)

---

## Owner-First Control

Because the engine runs on your own machine, **the app never installs, downloads, or starts anything automatically**:

- No automatic installation of `uv` or Python packages
- No automatic model downloads (tens of gigabytes)
- No automatic startup of the Python service
- Every action requires an **explicit click**, shows the exact command, size, VRAM requirement and risk warning, and can be **cancelled at any time**

### Install-folder containment

**Whatever folder you choose during installation (e.g. `E:\AI`, or any path), everything the app owns lives inside that exact folder:**

| Asset | Path relative to install folder |
|---|---|
| App + ACE-Step 1.5 engine source | `ace-step\` |
| Python environment & packages | `ace-step\.venv\` |
| App config & logs | `studio-config.json`, `engine-control.log` |
| Downloaded checkpoints (default) | `ace-step\checkpoints\` |

Nothing is written to `%APPDATA%`, `C:`, or outside your chosen folder. (Only OS-level prerequisites such as WebView2, the Python interpreter and CUDA drivers are managed by the OS itself.)

---

## Features

### Music Generation & Editing (ACE-Step 1.5)

| Mode | Description |
|---|---|
| **Simple** | Natural-language song description ← the LM planner creates caption, lyrics and metadata |
| **Custom** | Full control: caption, lyrics, genres, moods, BPM, key, time signature, duration (10–600 s), batch up to 8 |
| **Remix** (`cover`) | Reimagine an existing track's style while preserving its melodic structure + adjustable remix strength |
| **Repaint** | Regenerate a selected time range (`start` / `end`) of a source audio |
| **Extract / Lego / Complete** | Isolate a stem, add one instrument layer, or complete an arrangement **(Base model only)** |

- **Think / 5Hz LM**: Chain-of-Thought planning, metadata auto-completion, caption/lyrics formatting (`/format_input`)
- **Advanced DiT & LM controls**: inference steps, guidance scale, shift, ODE/SDE, custom timesteps, ADG, CFG interval, seed, temperature / top-k / top-p / CoT
- **Playback & Library**: player, waveform & spectrum, favourites, Stems editor, Lyrics Lab, native JSON project Save/Open

### Setup & Engine Control (Command Center)

1. **Prerequisites** (read-only): Python / uv / git / CUDA / MPS / ROCm / VRAM / free disk / GPU Tier
2. **Runtime Env**: exact `.venv` command preview, ACE-Step folder selection
3. **Model Downloads**: DiT (2B & XL 4B) and 5Hz LM (0.6B / 1.7B / 4B) with GB sizes, Hugging Face / ModelScope source, VRAM & disk warnings, selectable and cancellable downloads
4. **Service Control**: Start / Stop / Restart / live logs of `acestep-api` on `127.0.0.1:8001`
5. **Model Loading**: `/v1/init` (slots 1–3, DiT + LM), `/v1/stats`, `/health`
6. **Self-Check**: hardware/tier detection, download-source reachability, local port check, action log

### Training & Dataset Builder

- **Dataset Builder**: Scan / Load / Save, Auto-Label (sync + async), sample editing, Preprocess → tensors
- **Train LoRA / LoKr**: all real upstream parameters + live status (epoch, loss, log, ETA, Stop) + Export adapter
- **LoRA Inference**: Load / Unload / Toggle / Scale / Status via `/v1/lora/*`

### Architecture & Security

- Frontend ↔ Python service goes through a **Rust HTTP proxy** — no CORS issues, no patches to upstream
- Least-privilege `capabilities/default.json`, strict CSP, loopback-only default (`127.0.0.1`)
- No API keys, passwords or user data stored in code or logs

---

## Windows Install

1. Get the latest installer from **[Releases](https://github.com/peditx/peditx-music-studio/releases)**: `PeDitX.Music.Studio_0.1.1_x64-setup.exe`
2. Run it and **choose any folder** (e.g. `E:\AI`). All app assets stay inside that folder.
3. Open the app → **Setup & Control**.

### First-run setup (4 steps)

| # | In Setup & Control | What happens |
|---|---|---|
| 1 | **2 · Runtime Env** → Create .venv | Creates `.venv` and installs `requirements.txt` inside the install folder |
| 2 | **3 · Model Downloads** → select models → Download selected | Downloads DiT (`acestep-v15-turbo`, ~4.8 GB) and LM (`acestep-5Hz-lm-1.7B`) |
| 3 | **4 · Service Control** → Start service | Starts `acestep-api` on `127.0.0.1:8001` |
| 4 | **5 · Model Loading** → Initialize model | Loads DiT/LM weights matched to your GPU's VRAM |

Then go to **Create** and press **Generate Song** 🎵

> **Requirements:** Python 3.11–3.12, NVIDIA CUDA driver (or ROCm / Apple MPS / CPU), WebView2.
> **Recommended VRAM:** ≤6 GB → DiT Turbo without LM · 8–16 GB → Turbo + LM 0.6B/1.7B · ≥20 GB → XL 4B + LM 1.7B/4B.

---

## Build from Source

### Local development

```bash
git clone https://github.com/peditx/peditx-music-studio.git
cd peditx-music-studio
npm install
npm run tauri:dev
```

### Official Windows build (two-repo CI)

```bash
gh auth switch --user peditxos-passwall
gh workflow run build-and-release \
  --repo peditxos-passwall/peditx-music-studio-builder \
  -f tag=v0.1.1
```

### Checks

```bash
npm run lint
npm run build
cargo check
cargo test --lib
```

---

## Project Structure

| Path | Role |
|---|---|
| `src/` | React + TypeScript UI (Create, Stems, Lyrics, Models, Library, Training, Setup) |
| `src/lib/` | REST clients and Rust IPC bridge |
| `src-tauri/src/lib.rs` | Rust backend: HTTP proxy, environment/GPU probe, service & download lifecycle, native Save/Open |
| `src-tauri/resources/ace-step/` | Bundled slim ACE-Step 1.5 Python engine (ships with the installer) |
| `src-tauri/icons/` | PX monogram icon (SVG / PNG / ICO) |
| `PROJECT_MEMORY.md` | Self-contained project memory for new sessions |
| `README-Fa.md` | Persian documentation |

---

## Credits & Resources

This app stands on the shoulders of **[ACE-Step 1.5](https://github.com/ACE-Music/ACE-Step-1.5)** — the outstanding open-source music foundation model by **ACE Studio and StepFun**, combining a 5Hz LM planner with a Diffusion Transformer under the MIT license. Thank you to the ACE-Music team for making local, commercial-grade music generation possible for everyone.

- [ACE-Step 1.5 on GitHub](https://github.com/ACE-Music/ACE-Step-1.5)
- [API documentation](https://github.com/ACE-Music/ACE-Step-1.5/blob/main/docs/en/API.md)
- [Technical report (arXiv)](https://arxiv.org/abs/2602.00744)
- [Hugging Face](https://huggingface.co/ACE-Step/Ace-Step1.5)

> Note: **Score & LRC** are exposed only through ACE-Step's Python/Gradio handlers, with no REST endpoints; this app does not fake them.

---

## License

MIT — same as [ACE-Step 1.5](https://github.com/ACE-Music/ACE-Step-1.5/blob/main/LICENSE).

**English** · [فارسی](README-Fa.md)
