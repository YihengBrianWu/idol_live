#!/bin/bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
umask 077
mkdir -p data

printf '请输入 OpenAI API 密钥，按回车保存。输入时不会显示字符。\n'
IFS= read -rs weekend_idol_key
printf '\n'
if [[ ! "$weekend_idol_key" =~ ^sk-[A-Za-z0-9_-]+$ ]]; then
  printf '没有识别到有效的 API 密钥格式。按回车关闭。\n'
  IFS= read -r _ || true
  exit 1
fi

weekend_idol_key_tmp=$(mktemp 'data/.openai-key.XXXXXX')
trap 'rm -f -- "$weekend_idol_key_tmp"' EXIT
printf '%s\n' "$weekend_idol_key" > "$weekend_idol_key_tmp"
unset weekend_idol_key
mv -- "$weekend_idol_key_tmp" data/.openai-key
printf 'OpenAI API 密钥已保存到本机。按回车关闭。\n'
IFS= read -r _ || true
