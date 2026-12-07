#!/bin/sh
set -eu

HOME_DIR="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
MODEL_DIR="$HOME_DIR/data/dictate-voice/models"
MODEL="$MODEL_DIR/ggml-small.bin"
URL="https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin"
SHA256="1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b"

verify() {
  [ -f "$1" ] && [ "$(sha256sum "$1" | cut -d' ' -f1)" = "$SHA256" ]
}

mkdir -p "$MODEL_DIR"

if verify "$MODEL"; then
  echo "Modelo já instalado e íntegro: $MODEL"
  exit 0
fi

partial="$MODEL.part"
trap 'rm -f "$partial"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "Baixando ggml-small.bin (cerca de 465 MiB)..."
curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fL --retry 3 -o "$partial" "$URL"

if ! verify "$partial"; then
  echo "sha256 diferente do esperado; download descartado." >&2
  exit 1
fi

mv "$partial" "$MODEL"
trap - EXIT
echo "Modelo instalado: $MODEL"
