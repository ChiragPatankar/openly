# Openly test data

> Adapted from the [Opensky](https://github.com/saadkamal/opensky) documentation by Saad Kamal (MIT). Measurements, and “I” or “my”, refer to that project’s author.

[Methods and limits](../latency.md) · [Scoring code](../../scripts/results.js) · [Original screenshots](screenshots/) · [Local setup](../local.md)

Run `npm run results` from the project root. No API calls or model downloads. Each JSONL file has one JSON object per line. Times are milliseconds. In the pointing files, `point` is in 0–1000 coordinates and `box` is in original PNG pixels. The original `hit` flags use the first version of the test, which misplaced the checkbox. The scorer applies the [corrected reference rectangle](../latency.md#pointing-at-controls) without changing the logs. An unanswered question counts as a miss.

- [Voice scroll with ChatGPT connected](scroll-chatgpt.jsonl) and [local Whisper alone](scroll-local.jsonl) record the first changed pixels in an offscreen Electron window. Each file has one setup row, a warm-up and ten alternating scrolls. [How to reproduce the test](../fast-voice.md#run-the-test).
- [Gemini Live](gemini.jsonl) transcribes the eight setup and first-action measurements from the [original table](../latency.md#raw-timings).
- [Local overlay](overlay.jsonl) records all 20 warm submissions in order.
- Whisper [first pass](whisper.jsonl) and [repeat](whisper-repeat.jsonl) include one first request before each set of five warm requests.
- MiniCPM [initial](minicpm-start.jsonl), [warm](minicpm-warm.jsonl), [Memory Saver](minicpm-saver.jsonl) and [repeat](minicpm-saver-repeat.jsonl) share the same changing-circle test. Memory figures are KiB.
- Original PNGs with [Qwen3-VL 2B](qwen3-vl-2b.jsonl), [4B](qwen3-vl-4b.jsonl), [8B](qwen3-vl-8b.jsonl), [Gemma 3 4B](gemma3-4b.jsonl) and [Studio Qwen4](studio-qwen4.jsonl). The [earlier 4B run](qwen3-vl-4b-repeat.jsonl) illustrates run-to-run variation.

## Smaller screenshots

I tried resizing each image and saving it as a JPEG at quality 78. Each run made seven separate requests. The tests ran at different times on a working Mac. These results don’t isolate the cost of resizing.

| Model | Long edge | Median | Corrected hits |
| --- | ---: | ---: | ---: |
| [Qwen3-VL 2B](qwen-2b-480.jsonl) | 480 | 1,919 ms | 6/7 |
| [Qwen3-VL 2B](qwen-2b-640.jsonl) | 640 | 2,023 ms | 7/7 |
| [Qwen3-VL 4B](qwen-4b-480.jsonl) | 480 | 3,130 ms | 7/7 |
| [Qwen3-VL 4B](qwen-4b-640.jsonl) | 640 | 2,867 ms | 7/7 |
| [Qwen4 35B-A3B, 10 GB Memory Saver](studio-qwen4-saver.jsonl) | 640 | 16,149 ms | 7/7 |

The 2B model at 480 pixels didn’t give a usable point for **Skip for now**. I included that attempt in both the timing and the score. A separate fully loaded Studio run lost its connection during warm-up, before any valid point. It has no timing in the table.

## Numbered controls (December 2026)

Measured by Openly's maintainer, not Opensky's. [`scripts/controls-e2e.js`](../../scripts/controls-e2e.js) asks Qwen3-VL 2B (Ollama, M4 with 16 GB) to press 12 Calculator buttons from plain requests such as “Make the number negative”, and scores which button each answer would hit. Nothing is clicked. Each pass runs the same 12 requests with the screenshot alone, then with Openly’s numbered list of the window’s controls.

| Run | Screenshot only | With numbered controls |
| --- | ---: | ---: |
| Old reply example (before the fix) | 0/12 | 0/12 |
| New reply example, 1440 px | 7/12 | 10/12 |
| New reply example, 1440 px, no image reuse | 3/12 | 9/12 |
| New reply example, 1024 px, no image reuse | 3/12 | 8/12 |

With the old prompt, the model copied the example reply (`"short final answer"`) and never acted. Numbered controls won every run. Results vary a lot from run to run with a model this small, so treat single runs as rough. Reading a new 1440 px screenshot took the 2B model about 4 s of the time on its own.
