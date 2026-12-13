#!/usr/bin/env bash
set -euo pipefail
BASE=/home/jetson/mira_dashboard
DIR=$BASE/assistant
LLAMA_TAG=${LLAMA_TAG:-b4600}
WHISPER_TAG=${WHISPER_TAG:-v1.7.4}
export PATH=/usr/local/cuda/bin:$PATH
mkdir -p "$DIR/models"
cd "$DIR"

build() {
  local name=$1 url=$2 tag=$3 target=$4
  if [ ! -d "$name" ]; then
    git clone --depth 1 --branch "$tag" "$url" "$name"
  fi
  cmake -S "$name" -B "$name/build" -DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=87 -DCMAKE_BUILD_TYPE=Release
  cmake --build "$name/build" --config Release -j"${JOBS:-2}" --target "$target"
}

echo "== building llama.cpp $LLAMA_TAG (about 15-30 min)"
build llama.cpp https://github.com/ggerganov/llama.cpp.git "$LLAMA_TAG" llama-server
echo "== building whisper.cpp $WHISPER_TAG"
build whisper.cpp https://github.com/ggerganov/whisper.cpp.git "$WHISPER_TAG" whisper-server

fetch() {
  local file=$1 url=$2
  if [ ! -s "models/$file" ]; then
    curl -fL --retry 3 -o "models/$file.part" "$url"
    mv "models/$file.part" "models/$file"
  fi
}
echo "== downloading models"
fetch qwen2.5-1.5b-instruct-q4_k_m.gguf https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf
fetch qwen2.5-3b-instruct-q4_k_m.gguf https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/main/qwen2.5-3b-instruct-q4_k_m.gguf
fetch ggml-small.en.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin
fetch ggml-base.en.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin
fetch qwen2.5-0.5b-instruct-q4_k_m.gguf https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf
fetch ggml-small.en-q5_1.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en-q5_1.bin
(cd models && sha256sum ./*.gguf ./*.bin > SHA256SUMS)

echo "== done"
ls -lh "$DIR/llama.cpp/build/bin/llama-server" "$DIR/whisper.cpp/build/bin/whisper-server"
cat "$DIR/models/SHA256SUMS"
