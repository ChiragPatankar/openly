<p align="center">
  <img src="assets/icon.png" width="112" alt="Openly icon" />
</p>

<h1 align="center">Openly</h1>

<p align="center">
  <b>Show your Mac a task once. Then just say its name.</b><br />
  A voice and text agent for your desktop that runs on your own computer, with a privacy switch that's enforced in code.
</p>

<p align="center">
  <a href="https://openly-ebon.vercel.app">Website</a> ·
  <a href="LICENSE">MIT license</a> ·
  macOS (Apple silicon) · Windows and Linux: partial ·
  Beta
</p>

---

<p align="center">
  <img src="docs/openly-demo.gif" width="560" alt="Openly's island: you say “watch me”, it records four clicks as steps, you say “done”, then “do send report to Alex” runs the skill with each step checked off." />
</p>

## Why Openly

**Teach it once.** Say “watch me”, do a task the way you always do, and say “done”. Openly turns your clicks into a named skill. Later, say “do weekly report” and it runs the steps again. It finds each button **by its name** (through macOS accessibility) or **by its picture**, so it still works when a window moves or a layout shifts. If it can't find a button, it stops. It never clicks blindly.

**Private mode, on by default.** Openly runs on local models ([Ollama](https://ollama.com) for vision, [whisper.cpp](https://github.com/ggml-org/whisper.cpp) for voice). With Private mode on, every connection that would leave your computer is refused before a byte is sent: model APIs, WebSockets, update checks, even a web page loaded in one of the app's windows. Settings show exactly what was blocked.

## How it works

| You say or type                                                    | Openly                                                                                                                     |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `watch me` (or `watch me do weekly report`)                        | Starts watching. Each click gets a numbered marker.                                                                        |
| `done`                                                             | Opens a review window: delete or reorder steps, add typing, keys or waits, name the skill.                                 |
| `do weekly report` (or just `weekly report`)                       | Asks once, then replays it step by step.                                                                                   |
| `do send report to Alex`                                           | Runs a skill with a blank. Name it `send report to {person}` and type `Hi {person}` in a step, and Openly fills in “Alex”. |
| `show me weekly report`                                            | A dry run: labels each step’s button on screen and lists the steps, without clicking or typing anything.                   |
| `list my skills` · `forget weekly report`                          | Manages saved skills.                                                                                                      |
| `scroll down` · `open calculator` · `close it` · `press primary+t` | Built-in commands. Instant, no model needed.                                                                               |
| `what does this error mean?`                                       | Sends a screenshot to your **local** vision model.                                                                         |
| `message Alex saying I'm on my way`                                | Opens WhatsApp, finds the chat named Alex and types the message. You press Return to send. No model needed.                |
| `open calculator and add 5 and 3`                                  | Presses AC, 5, +, 3, = in Calculator by button name. No model needed.                                                      |
| `open Safari and search for the weather`                           | Opens Safari locally, then the model handles the rest. It picks buttons from a numbered list Openly reads from macOS.      |

**Blanks.** Put a word in braces in a skill's name, like `send report to {person}`, and use the same `{person}` in a typing step. Say “do send report to Alex” and it types “Alex” there. Up to five blanks per skill, and capitals are kept as you say them.

**What's recorded.** For each click: where it was, the name and role of the control under it, a 64 × 64 picture of that spot, and which app was in front. **Keystrokes are not recorded.** Openly notices that you typed something and asks you in the review what it should type. Skills are JSON files in Openly's own folder on your Mac.

**Safety.** While teaching, every other command is ignored, so a stray word can't click anything. Each replay asks for confirmation first. Moving the mouse, typing, or pressing <kbd>Esc</kbd> stops it immediately.

## Private mode

On by default. Turn it off in **Settings → Preferences** if you want a cloud model.

- Only loopback addresses (`127.0.0.1`, `localhost`, `::1`) and local files are allowed. Lookalike hosts such as `127.0.0.1.evil.com` and other computers on your network are refused.
- It covers `fetch`, Node's `http`/`https` (so WebSocket clients and the updater too) and every request made by the app's windows or Electron's network module.
- Cloud connections can't be selected, update checks are off, and Settings lists what was blocked, for example _“Blocked 3 outside connections: github.com, api.openai.com. Nothing left this computer.”_

Run `npm run test:private` to watch the app try each route against outside hosts. Every attempt is refused, and Ollama on your computer still answers.

## Download

**[Openly 0.8.0 for Mac](https://github.com/ChiragPatankar/openly/releases/latest)** (Apple silicon, beta). It isn't notarized yet: after the first launch, open **System Settings → Privacy & Security** and click **Open Anyway**. For local AI and voice, install Ollama and whisper.cpp as shown below.

## Get started (macOS, from source)

You'll need [Node.js](https://nodejs.org) 22.13+ and [Homebrew](https://brew.sh).

```sh
brew install ollama whisper-cpp
brew services start ollama
ollama pull qwen3-vl:2b-instruct          # vision model, about 2 GB

git clone https://github.com/ChiragPatankar/openly.git
cd openly
npm ci
node node_modules/electron/install.js     # downloads the Electron runtime
```

For voice, put a whisper.cpp model in `~/.cache/whisper` (for example [`ggml-base.bin`](https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin), or `ggml-large-v3-turbo.bin` for better accuracy) and start the local server:

```sh
npm run whisper
```

It listens only on this computer: about 1.3 s per command with `large-v3-turbo` on an M4. Set `OPENLY_WHISPER_FAST=1` for about 0.7 s, at some cost in accuracy.

Check that everything is in place:

```sh
npm run doctor
```

Then launch Openly:

```sh
npm run start:mac
```

`start:mac` launches the app so macOS asks permission for Openly itself, not your terminal. Allow **Screen Recording**, **Accessibility** and **Microphone** for _Electron_ in System Settings → Privacy & Security, then run it again. Press <kbd>Ctrl</kbd> + <kbd>Space</kbd> to open the bar.

More setup detail: [local models](docs/local.md) · [built-in commands](docs/commands.md) · [Linux](docs/linux.md).

## Status

Openly is a beta. It's built and tested on macOS with Apple silicon.

- Teach it once works on macOS and partly on Windows. It isn't available on Linux yet.
- Drags and scroll gestures aren't recorded yet. Add them as steps in the review window.
- Builds aren't signed or notarized yet, so macOS warns the first time you open a downloaded copy.

## Development

```sh
npm test               # unit tests
npm run check          # formatting + unit tests
npm run test:private   # Private mode against the real app's network routes
npm run test:teach     # teach and replay a skill in the real app (moves your pointer for ~20 s)
```

Teach it once lives in [`app/teach.js`](app/teach.js) (intents, click detection, picture matching, skill files) and [`app/teacher.js`](app/teacher.js) (recording, review and replay). Private mode is [`app/private.js`](app/private.js).

## Credits

Openly is built on **[Opensky](https://github.com/saadkamal/opensky)** by **Saad Kamal and Opensky contributors**, released under the MIT license. Opensky provides the desktop control, voice pipeline, safety review, local model support and most of the app. Openly adds Teach it once, Private mode and the local-first defaults. Thank you!

## License

[MIT](LICENSE). The original Opensky copyright notice is kept, as the license requires.
