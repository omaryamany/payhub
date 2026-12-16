#!/usr/bin/env bash
# ⚠️ للتطوير فقط: بيمسح قاعدة payhub ويعيد إنشاءها من الصفر
# الاستخدام: ./reset-dev-db.sh  (بيفترض MySQL شغال في container اسمه payhub-mysql)
set -euo pipefail
CONTAINER="${MYSQL_CONTAINER:-payhub-mysql}"
ROOT_PW="${MYSQL_ROOT_PASSWORD:-rootdev}"
APP_PW="${APP_DB_PASSWORD:-devpass_payhub_app}"
DIR="$(cd "$(dirname "$0")" && pwd)"
mysql_exec() { docker exec -i "$CONTAINER" mysql --default-character-set=utf8mb4 -uroot -p"$ROOT_PW" "$@" 2>&1 | grep -v "Using a password" || true; }

mysql_exec -e "DROP DATABASE IF EXISTS payhub;"
mysql_exec < "$DIR/schema.sql"
mysql_exec < "$DIR/seed.sql"
# migrations (بصلاحيات root لأن مستخدم التطبيق ما عندوش ALTER)
(cd "$DIR/../backend" && DB_USER=root DB_PASSWORD="$ROOT_PW" npm run -s cli -- db-migrate)
mysql_exec -e "CREATE USER IF NOT EXISTS 'payhub_app'@'%' IDENTIFIED BY '$APP_PW';
  GRANT SELECT, INSERT, UPDATE ON payhub.* TO 'payhub_app'@'%';
  GRANT DELETE ON payhub.request_nonces TO 'payhub_app'@'%';
  GRANT DELETE ON payhub.otp_challenges TO 'payhub_app'@'%';
  FLUSH PRIVILEGES;"
echo "payhub database reset ✓"
