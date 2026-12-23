#!/bin/zsh
# OpenAI gpt-4o-transcribe로 음성 파일을 한국어 전사해 같은 이름의 .txt로 저장
# 사용법: ./transcribe.sh 파일.mp3 [파일2.mp3 ...]
# 키: 환경변수 OPENAI_API_KEY, 없으면 이 폴더의 .env 에서 읽음
set -e
cd "${0:A:h}"
[ -z "$OPENAI_API_KEY" ] && [ -f .env ] && source .env
[ -z "$OPENAI_API_KEY" ] && { echo "OPENAI_API_KEY가 없습니다 (.env 또는 환경변수)"; exit 1; }

for f in "$@"; do
  out="${f%.*}.전사.txt"
  echo "전사 중: $f"
  curl -sS --fail-with-body https://api.openai.com/v1/audio/transcriptions \
    -H "Authorization: Bearer $OPENAI_API_KEY" \
    -F model=gpt-4o-transcribe -F language=ko -F response_format=text \
    -F "file=@$f" -o "$out"
  echo "저장: $out ($(wc -m < "$out" | tr -d ' ')자)"
done
