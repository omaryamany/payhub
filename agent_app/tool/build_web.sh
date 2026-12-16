#!/usr/bin/env bash
# بناء نسخة الويب من تطبيق الوكلاء وتجهيزها في ../agent_web (السيرفر بيعرضها على /app)
set -euo pipefail
cd "$(dirname "$0")/.."
flutter build web --release --no-web-resources-cdn --pwa-strategy=none --no-source-maps \
  --base-href /app/ --dart-define=API_BASE=/api
rm -rf ../agent_web
cp -r build/web ../agent_web
# ملفات مش محتاجينها في نسخة JS: رموز الديبج ومحرك skwasm
find ../agent_web -name '*.symbols' -delete
rm -f ../agent_web/canvaskit/skwasm*
du -sh ../agent_web
