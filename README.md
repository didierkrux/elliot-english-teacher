# Elliot

![Elliot, an elephant Meebit who teaches languages out loud](app/icons/social-card.png)

**Elliot** helps you learn a language by talking. He is a voice-only teacher played by an elephant Meebit: tap an exercise, hold the button to speak, release to send. He explains in your own language, reads the phrases you are learning in a native voice, corrects your sentences and shows words and grammar on a board. It works on a phone and installs as an app: see [Language Lessons on Your Phone](#language-lessons-on-your-phone).

| | Available now |
| --- | --- |
| **Language you learn** | English |
| **Language Elliot explains in** | French, Spanish |

More explanation languages can be added one file at a time: see [Languages](#languages). Teaching a language other than English is not built yet.

It is built on MeebCo's open-source [Walter](https://github.com/MeebCo/walter-public), an interactive 3D Meebit interface. Add `?full=1` to the address for all of Walter's tools, which the rest of this README describes.

---

## 5-Minute Quickstart

**Requirements:** Node.js `>= 20.10.0` (22 LTS recommended) and a modern browser. Works on macOS, Windows, and Linux.

```bash
git clone https://github.com/didierkrux/elliot-english-teacher.git
cd elliot-english-teacher
npm start
```

Open **[http://127.0.0.1:8799](http://127.0.0.1:8799)** in your browser.

Out of the box — with no packages installed and no API keys configured — **Meebit #5061** loads immediately on the 3D stage with:
- Built-in **Demo** brain for gestures, walking/running, bell triggers, sample charts/diagrams on the 3D monitor, and a sample Socratic tutor card
- Live **MeebMouth** lip-sync (server TTS on macOS or browser Web Speech API fallback everywhere)
- Voice input (browser Web Speech API fallback on Chrome/Edge, or native macOS transcription helper)

---

## Bundled Meebits

Six compressed 3D models (~3.2 MB total) ship directly in `assets/`: four MeebCo treasury Meebits, plus Elliot (#19522) and #11752 — **zero external CDN fetches** and instant offline startup. Both male and female MeebMouth lip-sync pose packs (`app/poses-male-high.json`, `app/poses-male-low.json`, `app/poses-female-high.json`) are included and selected automatically per head rig.

| Meebit | Role | Rig & Lip-Sync | Model File |
| --- | --- | --- | --- |
| **Meebit #5061** | Default | Male Human + MeebMouth | `assets/05061.glb` |
| **Meebit #8614** | Bundled | Male Human + MeebMouth | `assets/08614.glb` |
| **Meebit #8473** | Bundled | Female Human + MeebMouth | `assets/08473.glb` |
| **Meebit #14155** | Bundled | Female Human + MeebMouth | `assets/14155.glb` |
| **Meebit #11752** | Holder's own | Male Human + MeebMouth | `assets/11752.glb` |
| **Meebit #19522** | Elliot | Elephant, animated trunk (no MeebMouth poses) | `assets/19522.glb` |

Elliot is Meebit #19522 (`assets/19522.glb`). Set `MEEBIT_ID=19522` in `.env.local` to start with him. The models of #19522 and #11752, and the pictures of Elliot in `app/icons/`, belong to their holder and are not covered by the MIT License.

Switch between them live from the character picker in the top bar.

---

## Bring Your Own Meebit (Local Holder Setup)

If you hold a Meebit (or have a license from its holder), you can run it locally in seconds with automatic MeebMouth lip-sync:

1. Place your five-digit zero-padded GLB file directly into `assets/` (for example, `assets/01234.glb`), or set `MEEBIT_ASSETS_DIR` in `.env.local` to a local folder containing your GLB files.
2. *(Optional)* Set `MEEBIT_ID=1234` (and optionally `MEEBIT_NAME=...`) in `.env.local` to make your Meebit the default on startup.
3. *(Optional)* If you have a custom MeebMouth pose file for your Meebit, place it at `assets/poses-01234.json` (or `assets/poses-1234.json`); otherwise the server automatically selects the matching built-in male or female MeebMouth pose pack.

Any local `assets/<00000>.glb` file is auto-discovered on startup and appears automatically in the character picker as `Meebit #<id>` — no external CDN or wallet connection required. The character picker also includes optional **read-only** Ethereum `ownerOf` / `delegate.xyz` v2 holder verification (configurable via `ETH_RPC_URL`), which never requests signatures or wallet approvals.

---

## Connecting AI Brains

You can configure keys either in the in-app **Setup** dialog (saved locally to `.meebit-secrets.json` with mode `0600`) or by copying `.env.example` to `.env.local`:

```bash
cp .env.example .env.local
```

| Brain | Setup | Notes |
| --- | --- | --- |
| **Demo (No API Key)** | Ready immediately | Pure-JS local brain for moves, props, bell rules, sample monitor charts/diagrams, and tutor demo. |
| **Claude** | Signed-in **Claude Code CLI** (`claude`, auto-detected — zero API key!) **or** `ANTHROPIC_API_KEY` | Works hands-free with your signed-in Claude Code CLI subscription or via the Anthropic Messages API (`claude-sonnet-4-5`) with streaming voice, vision, and workspace tools. |
| **Gemini** | `GEMINI_API_KEY` (default `gemini-2.5-flash`) | Google AI Studio API with SSE streaming, vision, Google Search grounding, and workspace tools. |
| **OpenAI / Ollama / LM Studio / OpenRouter** | `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL` | Any OpenAI-compatible `/chat/completions` endpoint. Local endpoints (`http://127.0.0.1:11434/v1` for Ollama, `http://127.0.0.1:1234/v1` for LM Studio) work with **no API key**. |
| **Codex CLI** | Auto-detected on `PATH` (or set `CODEX_BIN`) | Uses your local Codex CLI session directly. |

On startup, the server automatically selects the first available brain in priority order (`claude` → `gemini` → `openai` → `codex` → `demo`), and you can switch brains at any time from the chat panel.

---

## Tinkering & Extending

### 1. Drive the Meebit from the CLI
Send stage actions directly from any terminal or script:

```bash
node agent.mjs wave celebrate say "Ready to build!"
```

### 2. Built-in MCP Server (Claude Desktop, Claude Code & Cursor)
Let Claude Desktop, Claude Code, Cursor, or any MCP client pilot your live 3D Meebit **voice-first** (no API key needed). Keep `npm start` open in one browser tab, then connect `mcp.mjs`:

**Claude Code CLI:**
```bash
claude mcp add meebit -- node /absolute/path/to/elliot-english-teacher/mcp.mjs
```

**Claude Desktop (`claude_desktop_config.json`) or Cursor:**
```json
{
  "mcpServers": {
    "meebit": {
      "command": "node",
      "args": ["/absolute/path/to/elliot-english-teacher/mcp.mjs"],
      "env": { "MEEBIT_URL": "http://127.0.0.1:8799" }
    }
  }
}
```

Exposed voice-first MCP tools: `meebit_speak` (default spoken reply + gesture + optional 3D monitor chart), `meebit_act`, `meebit_visual`, `meebit_observe`, `meebit_switch`, and `meebit_stop`.

### 3. HTTP Stage & Agent API
Connect your own Python script, MCP server, webhook, or custom agent over localhost HTTP:

- **`POST /act`** — run stage moves, speak a line, or update the 3D monitor
  ```bash
  curl -X POST http://127.0.0.1:8799/act \
    -H 'Content-Type: application/json' \
    -d '{"onBell":false,"moves":["wave","speak"],"line":"Hello from curl!","delivery":"moving"}'
  ```
- **`GET /observe`** — inspect the current stage state (position, facing, beacon, active character, speech status)
- **`POST /event`** — trigger a live alert banner and spoken notification (great for CI, build watchers, or test runners)

### 4. Programmatic JavaScript SDK
Embed or extend the stage in your own Node.js project:

```js
import { createServer } from './server.mjs'

const app = createServer({
  port: 8799,
  // Optional: supply custom profile, hooks, extra routes, or speech adapters
})
```

On the browser side, `app/stage-core.js` exports `createStageCore()` for building custom 3D scenes, controls, or interactive apps on top of the same Meebit rig and MeebMouth runtime.

### 5. Customize Default Meebit & Name
In `.env.local`:

```env
MEEBIT_ID=8473
MEEBIT_NAME=Studio Assistant
```

---

## Experimental: Joining Google Meet as a 3D Tile

This is an early, hackable setup we built so a 3D Meebit can join a live Google Meet call as its own video participant, listen on a wake word (`"Hey Walter"`), and talk back with live lip-sync. It is rough around the edges on purpose — use it as a starting point, adapt it for Zoom or Discord, or point your coding agent at `meet.mjs` and `app/wake.js` to extend it.

### How our 2-tile setup works (macOS example)
1. **Virtual Camera (OBS):** Install [OBS Studio](https://obsproject.com/). Walter includes a ready-made Browser Source scene at [`obs/Walter_Webcam.json`](obs/Walter_Webcam.json) pointing to `http://127.0.0.1:8799/?webcam=1` (a clean head-and-shoulders mirror that stays in sync with lip-sync, mood, and gestures). Click **Meet → Copy OBS Browser Source URL** or let **Join Meet** auto-install the scene and start OBS Virtual Camera.
2. **Virtual Audio Cables:**
   - **macOS:** Install both virtual cables (`brew install blackhole-2ch blackhole-16ch`, then restart CoreAudio or reboot). Optionally run `npm run build:macos` to compile `macos/PlayDevice.swift` (`work/play_device`) for direct CoreAudio output routing.
   - **Windows:** Install [VB-Cable](https://vb-audio.com/Cable/) (or VoiceMeeter) and pick the virtual devices in **Meet → Audio Routing**.
3. **2-Tile Call Routing:**
   - Join the Google Meet call normally in **your** browser (your real camera + headphones/mic).
   - Click **Join Meet** (or **Meet → Dial In**) in Walter to open a separate Chrome profile (`~/.walter-meet-chrome-profile`) for your Meebit's tile.
   - In the Meebit's Google Meet window, pick **Camera:** `OBS Virtual Camera`, **Microphone:** `BlackHole 16ch`, **Speaker:** `BlackHole 2ch`.
   - In Walter's **Meet** dialog, set **Listen from:** `BlackHole 2ch`, **Speak to:** `BlackHole 16ch`, turn on **Meeting Mode**, and click **Test Voice → Meet Mic**.
4. **Live Call Guardrail:** While Meeting Mode is active, Walter only responds when addressed by the wake phrase (default `"hey walter"`, plus an optional follow-up window) and blocks unapproved memory writes or workspace commands from call audio.

---

## Language Lessons on Your Phone

The page is a voice-only language course: tap an exercise, hold the button to speak, release to send. Add `?full=1` to the address to get every tool and setting back.

To use it away from your desk, this Mac stays the server and a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) gives it an `https` address, which phones require for the microphone. Claude (through the signed-in Claude Code CLI), the voices and speech recognition all keep running on the Mac.

**You need:** macOS with the native helpers built (`npm run build:macos`), a domain on Cloudflare, and `cloudflared` (`brew install cloudflared`).

1. Sign in and create the tunnel, once:

   ```bash
   cloudflared tunnel login
   cloudflared tunnel create lessons
   cloudflared tunnel route dns lessons lessons.example.com
   ```

2. Add the address and an access code of at least 8 characters to `.env.local`. Give the code only to people who may use your Claude account:

   ```bash
   PUBLIC_ORIGIN=https://lessons.example.com
   ACCESS_CODE=<YOUR_CODE>
   ```

3. Start the app and the tunnel, each in its own terminal:

   ```bash
   npm start
   cloudflared tunnel run --url http://127.0.0.1:8799 lessons
   ```

4. Open the address on your phone, then enter your name and the access code. To install the app, use **Share → Add to Home Screen** in Safari, or **Install app** in Chrome's menu. On iPhone, the installed app may ask for your name again: add your personal code, shown under **Leaderboard**, to get your place back.

### Learners

- **Access code:** learners who enter it talk on your Claude account. There is no limit on how many. Change `ACCESS_CODE` and restart to close that access; they keep their progress and enter the new code. Places opened before this was added are tied to the code in use at the first start, so start once before changing it.
- **Own API key:** anyone else can enter their own Claude API key, and Anthropic bills them. The key stays in their browser. Your Mac passes it on and never saves or logs it.
- **Demo:** without either, visitors can look around but not talk.
- **How long things last:** each browser keeps its own conversation until its data is cleared (Safari may clear it after 7 days without a visit, unless the app is on the Home Screen). Level and remembered facts are kept on the Mac and deleted after 90 days without a visit.
- **Leaderboard:** anyone with the address can see learners' names, skill levels, number of spoken answers and days. Remembered facts and conversations are not shown.
- **Lost access:** open the leaderboard on the Mac itself to read a learner's personal code. They enter it with their name to get their progress back.
- **Another device:** enter the same name and the personal code shown under **Leaderboard**. With an API key, enter the key again there.
- **Token use:** each reply's token count is saved under `usage` in `work/turns.jsonl`.
- **Versions:** the home screen shows the version and what changed. For a new version, add it at the top of `app/changelog.js` and set the same number in `package.json`.
- **Removing someone:** open the leaderboard on the Mac itself and choose **Remove**.
- **Recorded text:** `work/turns.jsonl` on the Mac keeps what learners say, as text, until you delete it.

### Languages

Each learner picks the language Elliot explains in, on the home screen or when entering their name. The first visit follows the browser's language, and the choice is remembered on that device. After an update that adds a language, run `npm run build:macos` again so the speech helper recognises it better.

To add an explanation language:

1. Copy `app/lang/es.js` (screen text and exercises) and `languages/es.mjs` (teaching rules, typical mistakes, voice and pronunciation), and translate them.
2. List the new language in `app/i18n.js`, `app/main.js` (`Mic:` labels), `app/listen.js`, `listen.mjs` and `speech.mjs`.
3. Add its lines to `app/changelog.js`, then run `npm test`.

### A Natural Voice

By default Elliot uses the voices built into macOS. For a much more natural voice that speaks every language of the course, run this once and restart (needs Python 3.10+ and about 2.5 GB in `work/voice`):

```bash
npm run build:voice
```

Elliot speaks with Paul, from Kyutai's [Pocket TTS](https://huggingface.co/kyutai/pocket-tts-without-voice-cloning) (models CC BY 4.0; the voice comes from speaker p259 of the [VCTK corpus](https://datashare.ed.ac.uk/handle/10283/3443), CC BY 4.0). It needs about 1.7 GB of memory. If Paul is missing or fails, [Supertonic 3](https://huggingface.co/Supertone/supertonic-3) takes over (code MIT, model OpenRAIL-M, whose terms require saying that the speech is machine generated), then the macOS voices. Everything runs on your Mac.

Optional settings in `.env.local`: `ELLIOT_VOICE` (default `paul`; `M1` to `M5` or `F1` to `F5` for a Supertonic voice; `off` for the macOS voices) and `ELLIOT_VOICE_STEPS` (Supertonic only, default `8`; lower is faster, higher is finer).

**Good to know**
- The Mac must stay awake and online. `caffeinate -s npm start` prevents sleep while it is plugged in.
- Five wrong codes block a visitor for 15 minutes.
- The public address only serves the lesson. Commands, projects, memories, wallet, Meet and settings answer only on the Mac, and the AI runs without tools.
- Without both settings, only the Mac itself can open the app.
- Shared links show Elliot's picture and description (`app/icons/social-card.png`). Use `app/icons/avatar.png` as the profile picture on social accounts.
- The page is open to anyone who has the address. To let other people in, use an Anthropic API key instead of your Claude subscription ([terms](https://code.claude.com/docs/en/legal-and-compliance)).

---

## Optional macOS Native Helpers

Everything works cross-platform without compiling anything. On macOS, you can optionally compile the native Swift helpers (`macos/Speak.swift`, `macos/Transcribe.swift`, `macos/Planner.swift`) for enhanced local voice synthesis and on-device transcription:

```bash
npm run build:macos
```

Each helper builds best-effort using your installed Xcode or Command Line Tools so `Speak.swift` compiles cleanly even on macOS 14/15.

---

## Tests & Smoke Check

```bash
npm test       # Offline unit test suite (zero network, zero API keys)
npm run smoke  # Live local HTTP smoke check against server.mjs
```

---

## Rights & License

The MIT License covers this repository's code, Bailey's motions (`app/motions/`), and the MeebMouth pose packs (`app/poses-*.json`). Third-party open-source dependencies bundled in `app/vendor/` are MIT-licensed; see [NOTICE](NOTICE) for full attributions.

The Meebit 3D models (`assets/*.glb`) and character artwork remain subject to the [Meebits License Terms](https://meebits.com/legal/license).

**Unauthorized commercial use of a Meebit is prohibited.** For each Meebit in your project, check which permission applies:

- **You own it.** You may use it commercially and license others to use it under the [Meebits License Terms](https://meebits.com/legal/license).
- **You have a license from the holder.** Use the Meebit only as that license allows. A holder can hire a creator or license a brand to use their Meebit in a project.
- **It is explicitly available for public use.** Follow the public-use terms. Public use is **noncommercial only**. It does not authorize ads, sponsorships, brand promotions, paid client work, merchandise, or monetized content — including ads that are free to watch.

If none of these permissions applies, do not use the Meebit. Downloading a model, animating it with MeebMouth, or modifying it with AI gives you no rights to the artwork.

Meebits and MeebCo SVG logos, wordmarks, and brand marks are trademarks of MeebCo and are **excluded from the MIT License**.

### License

[MIT](LICENSE) — for the code, motions, and MeebMouth poses.
