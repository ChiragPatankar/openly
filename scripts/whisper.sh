#!/bin/bash
# Start the local Whisper server the way Openly expects it: on this computer
# only, port 8178, tuned for short spoken commands.
#
#   npm run whisper                  # finds a model in ~/.cache/whisper
#   npm run whisper -- path/to/ggml-model.bin
#
# -ac 512 limits each transcription to about 10 seconds of audio. Whisper
# otherwise processes a full 30 s window even for a 1 s command, which made
# large-v3-turbo take ~5 s per command on an M4 instead of ~0.5 s.
set -euo pipefail
if ! command -v whisper-server >/dev/null; then
  echo "whisper-server not found. Install it with: brew install whisper-cpp" >&2
  exit 1
fi
model="${1:-}"
if [ -z "$model" ]; then
  for candidate in \
    ggml-large-v3-turbo.bin ggml-large-v3-turbo-q5_0.bin \
    ggml-small.bin ggml-base.bin ggml-base.en.bin; do
    if [ -f "$HOME/.cache/whisper/$candidate" ]; then
      model="$HOME/.cache/whisper/$candidate"
      break
    fi
  done
fi
if [ -z "$model" ] || [ ! -f "$model" ]; then
  echo "No Whisper model found. Download one, for example:" >&2
  echo "  mkdir -p ~/.cache/whisper && curl -L -o ~/.cache/whisper/ggml-base.bin \\" >&2
  echo "    https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin" >&2
  exit 1
fi
port="${OPENLY_WHISPER_PORT:-8178}"
threads="$(sysctl -n hw.perflevel0.physicalcpu 2>/dev/null || echo 4)"
echo "Whisper on 127.0.0.1:$port with $(basename "$model")"
# Full audio context by default: about 1.2 s per command on an M4, and it
# hears accents and noisy rooms far better. OPENLY_WHISPER_FAST=1 limits the
# context (-ac 512) for about 0.5 s less, at the cost of more mishearing.
fast=()
[ "${OPENLY_WHISPER_FAST:-0}" = "1" ] && fast=(-ac 512)
exec whisper-server -m "$model" --host 127.0.0.1 --port "$port" \
  ${fast[@]+"${fast[@]}"} -t "$threads"
