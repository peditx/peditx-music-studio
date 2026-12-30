<p align="center">
  <img src="docs/icon.png" width="96" alt="PeDitX Music Studio" />
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>فارسی</strong>
</p>

<h1 align="center">PeDitX Music Studio</h1>

<p align="center">
  <strong>ایستگاه کاری دسکتاپ محلی برای ساخت موسیقی با ACE-Step 1.5</strong>
</p>

<p align="center">
  <a href="#نصب-ویندوز">نصب</a> ·
  <a href="#قابلیت‌ها">قابلیت‌ها</a> ·
  <a href="#راه‌اندازی-پس-از-نصب">راه‌اندازی</a> ·
  <a href="#ساخت-از-روی-سورس">ساخت</a> ·
  <a href="#تشکر-و-منابع">تشکر</a>
</p>

---

## معرفی

**PeDitX Music Studio** یک اپ دسکتاپ ساخته‌شده با **Tauri 2 + React 19 + TypeScript** است که رابط کاربری حرفه‌ای «استودیو کربن/تیتانیوم» را بر روی موتور متن‌باز **[ACE-Step 1.5](https://github.com/ACE-Music/ACE-Step-1.5)** قرار می‌دهد.

> 🔒 **کاملاً آفلاین و متعلق به خودتان** — این اپ پس از نصب، **بدون نیاز به اینترنت** و **روی سخت‌افزار خودتان (GPU/CPU محلی)** کار می‌کند. مدل‌ها، وابستگی‌های Python و آهنگ‌هایتان هرگز به سرویس ابری ارسال نمی‌شوند؛ نه حساب کاربری، نه API Key، نه اعتبار (credit) و نه محدودیت تعداد آهنگ. تنها در مرحلهٔ دانلود مدل‌ها به اینترنت نیاز است و پس از آن می‌توانید کاملاً آفلاین به ساخت موسیقی ادامه دهید.

### 🖥️ از سخت‌افزار خودتان بهره می‌برد
- تشخیص واقعی GPU (CUDA / ROCm / Apple MPS / Intel XPU / CPU) و تعیین خودکار **GPU Tier** (تا `tier6b` برای ۲۰GB+) مطابق `gpu_config.py` در ACE-Step
- تنظیم هوشمند offload، کوانتیزاسیون INT8، Flash Attention و محدودیت‌های duration/batch متناسب با VRAM شما
- اجرای واقعی DiT و 5Hz LM روی کارت گرافیک خودتان، با پنل Self-Check برای مشاهدهٔ وضعیت سخت‌افزار و پورت
- **Stems Studio** برای میکس multitrack، افکت‌ها و اجرای وظایف `extract / lego / repaint / complete` روی آهنگ‌های محلی شما
- **Lyrics Lab** برای ویرایش ساختاریافتهٔ شعر (`[Verse]`, `[Chorus]`, …) و تنظیم پارامترهای نهایی قبل از ساخت

## نمایی از رابط کاربری

### Session Composer (ساخت آهنگ)
<p align="center">
  <img src="docs/screenshot.png" width="100%" alt="PeDitX Music Studio — Session Composer" />
</p>

### Multitrack Stems Studio (میکس استم‌ها)
<p align="center">
  <img src="docs/stems-studio.png" width="100%" alt="PeDitX Music Studio — Stems Studio" />
</p>

### Lyrics Lab (ویرایش شعر و تنظیم)
<p align="center">
  <img src="docs/lyrics-lab.png" width="100%" alt="PeDitX Music Studio — Lyrics Lab" />
</p>

---

## ⚖️ اصل اصلی: کنترل کامل در دست کاربر

چون موتور روی سخت‌افزار خودتان اجرا می‌شود، **اپ هیچ‌چیزی را به‌طور خودکار نصب، دانلود یا اجرا نمی‌کند**:

- ❌ نه نصب خودکار `uv` / پکیج‌های Python
- ❌ نه دانلود خودکار مدل (ده‌ها گیگابایت)
- ❌ نه استارت خودکار سرویس Python
- ✅ هر اقدام با **کلیک صریح شما**، با نمایش فرمان دقیق، حجم، نیاز VRAM و هشدار ریسک، و قابلیت **لغو (Cancel)** در هر لحظه

### 📁 قانون پوشهٔ نصب
**هر جا که موقع نصب انتخاب کنید (مثلاً `E:\AI` یا هر مسیر دلخواه)، تمام دارایی‌های اپ دقیقاً همان‌جاست:**

| دارایی | مسیر نسبت به پوشهٔ نصب |
|---|---|
| اپ + سورس موتور ACE-Step 1.5 ( bundled ) | `ace-step\` |
| محیط Python و全部 پکیج‌ها | `ace-step\.venv\` |
| تنظیمات و لاگ اپ | `studio-config.json`، `engine-control.log` |
| مدل‌های دانلودشده (پیشفرض) | `ace-step\checkpoints\` |

هیچ فایلی در `%APPDATA%`، درایو `C:` یا بیرون پوشهٔ انتخابی شما نوشته نمی‌شود. (فقط پیش‌نیازهای سطح سیستم‌عامل مانند WebView2، مفسر Python و درایور CUDA طبیعتاً توسط سیستم مدیریت می‌شوند.)

---

## قابلیت‌ها

### 🎵 ساخت و ویرایش موسیقی (ACE-Step 1.5)
| حالت | توضیح |
|---|---|
| **Simple** | توضیح طبیعی آهنگ → LM برنامه‌ریز، caption/lyrics/متادیتا را می‌سازد |
| **Custom** | کنترل کامل caption، lyrics، ژانر، حال‌وهوا، BPM، کلید، وزن، مدت (۱۰–۶۰۰ ثانیه)، batch تا ۸ |
| **Remix** (`cover`) | بازسازی سبک یک آهنگ موجود با حفظ ساختار ملودیک + تنظیم قدرت Remix |
| **Repaint** | بازتولید بازهٔ زمانی مشخصی از آهنگ (`start`/`end`) |
| **Extract / Lego / Complete** | جداسازی استم، اضافه کردن تک‌استم، تکمیل آرایش **(فقط مدل Base)** |

- **Think / 5Hz LM**: برنامه‌ریزی Chain-of-Thought، خودکار‌سازی متادیتا، بهبود caption/lyrics (`/format_input`)
- **کنترل پیشرفته DiT و LM**: inference steps، guidance scale، shift، ODE/SDE، timesteps سفارشی، ADG، CFG interval، seed، دما/top-k/top-p/CoT
- **پخش و کتابخانه**: پخش‌کننده، موج و طیف، لایک، ویرایشگر Stems، Lyrics Lab، ذخیره/بارگذاری پروژه به‌صورت JSON بومی

### ⚙️ Setup & Engine Control (مرکز فرمان)
1. **پیش‌نیازها** (فقط خواندنی): Python / uv / git / CUDA / MPS / ROCm / VRAM / فضای آزاد و تعیین GPU Tier
2. **محیط اجرا**: نمایش فرمان دقیق ساخت `.venv`، انتخاب پوشهٔ ACE-Step
3. **دانلود مدل‌ها**: لیست DiT (2B و XL 4B) و 5Hz LM (0.6B/1.7B/4B) با حجم GB، منبع HuggingFace / ModelScope، هشدار VRAM و فضا، دانلود انتخابی و لغوپذیر
4. **کنترل سرویس**: Start / Stop / Restart / لاگ زندهٔ `acestep-api` روی `127.0.0.1:8001`
5. **بارگذاری مدل**: `/v1/init` (slot 1–3، DiT + LM)، `/v1/stats`، `/health`
6. **Self-Check**: تشخیص سخت‌افزار، تست دسترسی منبع دانلود، تست پورت، ثبت لاگ اقدامات

### 🧬 Training & Dataset Builder
- **Dataset Builder**: Scan / Load / Save، Auto-Label (sync + async)، ویرایش نمونه‌ها (caption، lyrics، BPM، key، time signature)، Preprocess → tensors
- **Train LoRA / LoKr**: تمام پارامترهای واقعی upstream (rank، alpha، dropout، learning rate، epochs، gradient accumulation، FP8، DoRA/Tucker، …) + وضعیت زنده (epoch، loss، log، ETA، Stop) + Export adapter
- **LoRA Inference**: Load / Unload / Toggle / Scale / Status از طریق `/v1/lora/*`

### 🔒 معماری و امنیت
- ارتباط فرانت با سرویس Python **از طریق پراکسی Rust** → بدون مشکل CORS و بدون تغییر در کد upstream
- حداقل مجوزها در `capabilities/default.json`، CSP محدود، اتصال پیشفرض فقط به `127.0.0.1`
- هیچ کلید API، رمز یا داده‌ای در کد یا لاگ‌ها ذخیره نمی‌شود

---

## نصب ویندوز

1. آخرین نصب‌کننده را از **[Releases](https://github.com/peditx/peditx-music-studio/releases)** دریافت کنید:
   `PeDitX.Music.Studio_0.1.1_x64-setup.exe`
2. نصب‌کننده را اجرا و **پوشهٔ دلخواهتان را انتخاب کنید** (مثلاً `E:\AI`). تمام دارایی‌های اپ در همان پوشه قرار می‌گیرد.
3. اپ را باز کنید → وارد **Setup & Control** شوید و مراحل زیر را به ترتیب و با تأیید خودتان انجام دهید.

### راه‌اندازی پس از نصب (۴ مرحله)
| # | در Setup & Control | چه اتفاقی می‌افتد |
|---|---|---|
| ۱ | **2 · Runtime Env** → «Create .venv (explicit)» | ساخت `.venv` و نصب `requirements.txt` داخل پوشهٔ نصب |
| ۲ | **3 · Model Downloads** → تیک مدل دلخواه → «Download selected» | دانلود DiT (`acestep-v15-turbo` پیشنهادی ~۴.۸GB) و LM (`acestep-5Hz-lm-1.7B`) |
| ۳ | **4 · Service Control** → «Start service» | بالا آمدن `acestep-api` روی `127.0.0.1:8001` با `--no-init` |
| ۴ | **5 · Model Loading** → «Initialize model (explicit)» | بارگذاری DiT/LM متناسب با VRAM کارت گرافیکتان |

سپس به **Create** برگردید و دکمهٔ **Generate Song** بزنید 🎵

> **پیش‌نیازهای سیستم:** Python 3.11–3.12، درایور NVIDIA CUDA (یا ROCm / Apple MPS / CPU)، WebView2 (ویندوز ۱۱ پیش‌نصب است).  
> **توصیه VRAM:** ≤6GB → DiT turbo بدون LM · 8–16GB → turbo + LM 0.6B/1.7B · ≥20GB → XL 4B + LM 1.7B/4B.

---

## ساخت از روی سورس

### توسعهٔ محلی (Linux / macOS / Windows)
```bash
git clone https://github.com/peditx/peditx-music-studio.git
cd peditx-music-studio
npm install
npm run tauri:dev
```

### بیلد رسمی ویندوز (دو-ریپو CI)
سورس در `peditx/peditx-music-studio` و کامپایل منحصراً روی GitHub Actions در `peditxos-passwall/peditx-music-studio-builder` انجام می‌شود (هیچ کامپایل محلی برای توزیع):

```bash
gh auth switch --user peditxos-passwall
gh workflow run build-and-release \
  --repo peditxos-passwall/peditx-music-studio-builder \
  -f tag=v0.1.1
```

### بررسی‌های استاتیک / تست
```bash
npm run lint        # tsc --noEmit
npm run build       # Vite production bundle
cargo check         # src-tauri
cargo test --lib    # Rust unit tests
```

---

## ساختار پروژه

| مسیر | نقش |
|---|---|
| `src/` | رابط React + TypeScript (Create، Stems Studio، Lyrics Lab، Models، Library، Training، Setup & Control) |
| `src/lib/aceApi.ts`، `trainingApi.ts`، `tauriBridge.ts` | کلاینت REST و پل IPC به Rust |
| `src-tauri/src/lib.rs` | بک‌اند Rust: پراکسی HTTP، تشخیص محیط/GPU، مدیریت سرویس و دانلود، Save/Open بومی |
| `src-tauri/resources/ace-step/` | سورس سبک موتور ACE-Step 1.5 (همراه نصب‌کننده) |
| `src-tauri/icons/` | آیکون PX (SVG / PNG / ICO) |
| `PROJECT_MEMORY.md` | سند حافظهٔ کامل پروژه برای ادامه کار در sessionهای جدید |

### Endpointهای مورد استفاده
`/health`, `/v1/models`, `/v1/model_inventory`, `/v1/init`, `/v1/reinitialize`, `/v1/stats`, `/v1/audio`, `/release_task`, `/query_result`, `/format_input`, `/create_random_sample`, `/v1/create_sample`, `/v1/lora/*`, `/v1/dataset/*`, `/v1/training/*`

---

## تشکر و منابع 🙏

این اپ مدیون **[ACE-Step 1.5](https://github.com/ACE-Music/ACE-Step-1.5)** است — پروژهٔ متن‌باز فوق‌العادهٔ **ACE Studio و StepFun** برای تولید موسیقی با معماری هیبریدی 5Hz LM + DiT، با لایسنس MIT. سپاسگزاریم از تیم ACE-Music که امکان اجرای محلی موسیقی با کیفیت استودیویی را فراهم کردند.

- [گیت‌هاب ACE-Step 1.5](https://github.com/ACE-Music/ACE-Step-1.5) · [مستندات API](https://github.com/ACE-Music/ACE-Step-1.5/blob/main/docs/en/API.md) · [راهنمای Gradio](https://github.com/ACE-Music/ACE-Step-1.5/blob/main/docs/en/GRADIO_GUIDE.md)
- [مقالهٔ فنی (arXiv)](https://arxiv.org/abs/2602.00744) · [Hugging Face](https://huggingface.co/ACE-Step/Ace-Step1.5)

> نکته: **Score و LRC** در ACE-Step 1.5 فقط از طریق پایتون/Gradio در دسترس‌اند و REST endpoint ندارند؛ این اپ آن‌ها را به‌صورت جعلی نمایش نمی‌دهد.

---

## لایسنس

MIT — همانند لایسنس [ACE-Step 1.5](https://github.com/ACE-Music/ACE-Step-1.5/blob/main/LICENSE). استفاده از آن به‌همراه رعایت اصول اخلاقی و قانونی ذکرشده در مستندات ACE-Step (اصالت اثر، افشای استفاده از AI و احترام به حقوق آثار دارای کپی‌رایت) توصیه می‌شود.
