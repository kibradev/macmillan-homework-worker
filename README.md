# StudyPilot — AI Homework Assistant

A Chrome extension (Manifest V3) that reads online exercises (built for **Macmillan Education Everywhere / Language Hub** and generic HTML forms), asks your AI model for the answers, and fills them into the page.

Everything runs locally in your browser with your own API key — no backend, no account, and it **never** clicks Check/Submit/Finish buttons.

| Before | After Quick Solve (with panel open) |
| --- | --- |
| ![Activity with the Quick Solve button](docs/screenshots/before.png) | ![Solved activity and review panel](docs/screenshots/solved-panel.png) |

## Quick Install (no Node.js needed)

1. Download the latest `.zip` from [Releases](https://github.com/kibradev/macmillan-homework-worker/releases/latest) and unzip it.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select the unzipped folder.
3. StudyPilot opens its setup tab automatically — click **Get free key** ([Google AI Studio](https://aistudio.google.com/apikey)) and paste your Gemini API key. Settings save automatically.

*(Keep the unzipped folder where it is; Chrome loads the extension from it.)*

## How to Use

- **One-click solve:** Open an activity and click **Quick Solve** (bottom-right) or press **`Alt+S`** on any homework page.
- **No key yet?** Clicking Quick Solve without a key opens a quick paste box right inside the page panel.
- **Review & edit:** Click the arrow next to Quick Solve (or open the toolbar popup / Side Panel) to run **Scan → Solve → Fill** step by step and edit any answer before filling.
- **Retry failed:** If a few fields fail, click **Retry failed** to re-try only those fields without calling the AI again.
- **Solve All (optional):** Open the panel, set *Max activities* and *Delay*, click **Solve All**, and confirm. If *Next* isn't found automatically, open Settings and click **Pick** to point at the Next button on the page.
- **Try without an account:** Open `mock/homework-mock.html` in Chrome (enable **Allow access to file URLs** in extension details) and press `Alt+S` or use the popup.

## What's Supported

- **Question types:** Fill-in-the-blank (`typein`, `markedTextInput`, `typeinGroup`, prefix/suffix hints), dropdowns, radio & checkbox lists, drag-and-drop word banks, word ordering, sentence builders, error correction (`locating`), reading passages, and listening activities (auto-loads captions/tapescripts when available).
- **AI providers:** Google Gemini (default, free tier), OpenAI, and Anthropic Claude.
- **Diagnostics:** *Diagnostic Report* and *Copy HTML* in the popup help report unsupported layouts.

## Build from Source

Requires **Node.js 18+** and Chrome/Chromium.

```bash
git clone https://github.com/kibradev/macmillan-homework-worker.git
cd macmillan-homework-worker
npm install
npm run build   # outputs dist/ (load this folder in chrome://extensions)
```

| Command | Description |
| --- | --- |
| `npm run dev` | Watch mode rebuild |
| `npm run build` | Typecheck and build to `dist/` |
| `npm run zip` | Build and create a shareable `.zip` from `dist/` |
| `npm test` | Run unit & Macmillan fixture tests |
| `npm run e2e` | Real Chrome E2E test (requires `CHROME_PATH`) |

## Privacy & Responsible Use

- **Privacy:** Page text is sent only to the AI provider you select using your own key. Keys are never logged, and enabling **Temporary mode** keeps them in `chrome.storage.session` only (erased when the browser closes).
- **Safety:** Submit, check, turn-in, finish, and grade buttons are blocked from automated clicks — always review and submit manually.
- **Note:** You are responsible for following your school's academic-integrity rules. Not affiliated with Macmillan Education.

[MIT License](LICENSE)
