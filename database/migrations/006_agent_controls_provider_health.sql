-- 006: التحكم في الوكلاء + جاهزية المزودين
--
-- الوكلاء:
--  * agent_service_overrides: قفل خدمة لوكيل معين، أو عمولة خاصة ليه بدل عمولة الشريحة
--  * agent_documents: مستندات KYC (بطاقة، سجل، صورة المحل...) — مشفرة جوه القاعدة نفسها
--    (الاستضافة بتمسح ملفات السيرفر مع كل نشر، فالقاعدة هي المكان الآمن الوحيد)
--  * الآجل: محفظة الوكيل ممكن تنزل تحت الصفر لحد overdraft_limit بس، وأي تغيير في الحد
--    بيحتاج موافقة موظف تاني (agent_credit_changes)
--  * announcements: رسائل وإعلانات بتظهر في تطبيق الوكيل (للكل / شريحة / محافظة / وكلاء بعينهم)
--
-- المزودين:
--  * قاطع الدائرة (circuit breaker): لو نسبة الردود المش مفهومة (timeouts) عدّت حد معين
--    المزود بيتشال من التوجيه مؤقتًا وبيرجع لوحده بعد فترة التهدئة
--  * رصيدنا الحقيقي عند المزود + آخر اختبار اتصال + سجل أحداث لكل مزود
--  * زمن رد المزود ونتيجة الإرسال على كل عملية (لحساب صحة المزود)

-- ------------------------------------------------------------------ الوكلاء
CREATE TABLE IF NOT EXISTS agent_service_overrides (
  agent_id     INT UNSIGNED NOT NULL,
  service_id   SMALLINT UNSIGNED NOT NULL,
  is_blocked   BOOLEAN NOT NULL DEFAULT FALSE,
  agent_bp     INT UNSIGNED NULL,
  agent_fixed  BIGINT UNSIGNED NULL,
  note         VARCHAR(255) NULL,
  updated_by   INT UNSIGNED NOT NULL,
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (agent_id, service_id),
  CONSTRAINT fk_aso_agent FOREIGN KEY (agent_id) REFERENCES agents(id),
  CONSTRAINT fk_aso_service FOREIGN KEY (service_id) REFERENCES services(id),
  CONSTRAINT fk_aso_admin FOREIGN KEY (updated_by) REFERENCES admin_users(id),
  -- العمولة الخاصة بتتسجل كاملة (نسبة + ثابت) أو مش بتتسجل خالص
  -- صف "محايد" (مش مقفول ومن غير عمولة خاصة) = رجوع لإعدادات الشريحة — مفيش DELETE لمستخدم التطبيق
  CONSTRAINT chk_aso_commission CHECK ((agent_bp IS NULL AND agent_fixed IS NULL) OR (agent_bp IS NOT NULL AND agent_fixed IS NOT NULL)),
  INDEX idx_aso_service (service_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS agent_documents (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  agent_id       INT UNSIGNED NOT NULL,
  kind           ENUM('NATIONAL_ID_FRONT','NATIONAL_ID_BACK','COMMERCIAL_REGISTER','TAX_CARD','SHOP_PHOTO','CONTRACT','OTHER') NOT NULL,
  file_name      VARCHAR(160) NOT NULL,
  mime           VARCHAR(40) NOT NULL,
  size_bytes     INT UNSIGNED NOT NULL,
  sha256         BINARY(32) NOT NULL,
  content_enc    MEDIUMBLOB NOT NULL,
  uploaded_by    INT UNSIGNED NOT NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  -- الحذف بيتسجل (مين وليه) والمحتوى بيتمسح — الصف نفسه بيفضل للمراجعة
  deleted_at     DATETIME(3) NULL,
  deleted_by     INT UNSIGNED NULL,
  delete_reason  VARCHAR(255) NULL,
  CONSTRAINT fk_ad_agent FOREIGN KEY (agent_id) REFERENCES agents(id),
  CONSTRAINT fk_ad_upl FOREIGN KEY (uploaded_by) REFERENCES admin_users(id),
  CONSTRAINT fk_ad_del FOREIGN KEY (deleted_by) REFERENCES admin_users(id),
  INDEX idx_ad_agent (agent_id, deleted_at)
) ENGINE=InnoDB;

ALTER TABLE ledger_accounts ADD COLUMN overdraft_limit BIGINT NOT NULL DEFAULT 0 AFTER allow_negative;
ALTER TABLE ledger_accounts DROP CONSTRAINT chk_balance_non_negative;
ALTER TABLE ledger_accounts
  ADD CONSTRAINT chk_overdraft_non_negative CHECK (overdraft_limit >= 0),
  -- خط الدفاع الأخير: الرصيد مستحيل ينزل تحت حد الآجل المسموح
  ADD CONSTRAINT chk_balance_floor CHECK (allow_negative OR balance + overdraft_limit >= 0);

CREATE TABLE IF NOT EXISTS agent_credit_changes (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  agent_id       INT UNSIGNED NOT NULL,
  old_limit      BIGINT NOT NULL,
  new_limit      BIGINT NOT NULL,
  reason         VARCHAR(255) NOT NULL,
  status         ENUM('PENDING','APPROVED','REJECTED','CANCELLED') NOT NULL DEFAULT 'PENDING',
  requested_by   INT UNSIGNED NOT NULL,
  decided_by     INT UNSIGNED NULL,
  decided_at     DATETIME(3) NULL,
  decision_note  VARCHAR(255) NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_acc_agent FOREIGN KEY (agent_id) REFERENCES agents(id),
  CONSTRAINT fk_acc_req FOREIGN KEY (requested_by) REFERENCES admin_users(id),
  CONSTRAINT fk_acc_dec FOREIGN KEY (decided_by) REFERENCES admin_users(id),
  CONSTRAINT chk_acc_limits CHECK (old_limit >= 0 AND new_limit >= 0 AND new_limit <> old_limit),
  INDEX idx_acc_status (status, created_at),
  INDEX idx_acc_agent (agent_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS announcements (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  title        VARCHAR(120) NOT NULL,
  body         VARCHAR(2000) NOT NULL,
  level        ENUM('INFO','WARNING','PROMO') NOT NULL DEFAULT 'INFO',
  audience     ENUM('ALL','TIER','GOVERNORATE','AGENTS') NOT NULL DEFAULT 'ALL',
  tier_id      SMALLINT UNSIGNED NULL,
  governorate  VARCHAR(60) NULL,
  starts_at    DATETIME(3) NOT NULL,
  ends_at      DATETIME(3) NULL,
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  created_by   INT UNSIGNED NOT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_ann_tier FOREIGN KEY (tier_id) REFERENCES commission_tiers(id),
  CONSTRAINT fk_ann_admin FOREIGN KEY (created_by) REFERENCES admin_users(id),
  CONSTRAINT chk_ann_target CHECK (
    (audience = 'TIER' AND tier_id IS NOT NULL AND governorate IS NULL) OR
    (audience = 'GOVERNORATE' AND governorate IS NOT NULL AND tier_id IS NULL) OR
    (audience IN ('ALL','AGENTS') AND tier_id IS NULL AND governorate IS NULL)
  ),
  INDEX idx_ann_live (is_active, starts_at)
) ENGINE=InnoDB;

-- الجمهور بيتحدد مرة واحدة وقت الإنشاء (ثابت للمراجعة) — لتغييره: أوقف الإعلان واعمل واحد جديد
CREATE TABLE IF NOT EXISTS announcement_agents (
  announcement_id  INT UNSIGNED NOT NULL,
  agent_id         INT UNSIGNED NOT NULL,
  PRIMARY KEY (announcement_id, agent_id),
  CONSTRAINT fk_aa_ann FOREIGN KEY (announcement_id) REFERENCES announcements(id),
  CONSTRAINT fk_aa_agent FOREIGN KEY (agent_id) REFERENCES agents(id),
  INDEX idx_aa_agent (agent_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS announcement_reads (
  announcement_id  INT UNSIGNED NOT NULL,
  agent_id         INT UNSIGNED NOT NULL,
  read_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (announcement_id, agent_id),
  CONSTRAINT fk_ar_ann FOREIGN KEY (announcement_id) REFERENCES announcements(id),
  CONSTRAINT fk_ar_agent FOREIGN KEY (agent_id) REFERENCES agents(id)
) ENGINE=InnoDB;

-- ------------------------------------------------------------------ المزودين
ALTER TABLE providers
  ADD COLUMN circuit_enabled      BOOLEAN NOT NULL DEFAULT TRUE AFTER low_float_alert,
  ADD COLUMN circuit_window_min   SMALLINT UNSIGNED NOT NULL DEFAULT 10 AFTER circuit_enabled,
  ADD COLUMN circuit_min_sample   SMALLINT UNSIGNED NOT NULL DEFAULT 10 AFTER circuit_window_min,
  ADD COLUMN circuit_error_pct    TINYINT UNSIGNED NOT NULL DEFAULT 50 AFTER circuit_min_sample,
  ADD COLUMN circuit_cooldown_sec INT UNSIGNED NOT NULL DEFAULT 300 AFTER circuit_error_pct,
  ADD COLUMN circuit_open_until   DATETIME(3) NULL AFTER circuit_cooldown_sec,
  ADD COLUMN circuit_since        DATETIME(3) NULL AFTER circuit_open_until,
  ADD COLUMN reported_balance     BIGINT NULL AFTER circuit_since,
  ADD COLUMN reported_balance_at  DATETIME(3) NULL AFTER reported_balance,
  ADD COLUMN last_test_at         DATETIME(3) NULL AFTER reported_balance_at,
  ADD COLUMN last_test_ok         BOOLEAN NULL AFTER last_test_at,
  ADD COLUMN last_test_message    VARCHAR(255) NULL AFTER last_test_ok,
  ADD COLUMN low_float_alerted_at DATETIME(3) NULL AFTER last_test_message,
  ADD CONSTRAINT chk_prov_circuit CHECK (circuit_window_min BETWEEN 1 AND 1440 AND circuit_min_sample >= 1
    AND circuit_error_pct BETWEEN 1 AND 100 AND circuit_cooldown_sec BETWEEN 30 AND 86400);

ALTER TABLE transactions
  ADD COLUMN send_outcome        ENUM('SUCCESS','FAILED','UNKNOWN') NULL AFTER status_checks,
  ADD COLUMN provider_latency_ms INT UNSIGNED NULL AFTER send_outcome,
  ADD INDEX idx_tx_provider_time (provider_id, created_at);

CREATE TABLE IF NOT EXISTS provider_events (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  provider_id  SMALLINT UNSIGNED NOT NULL,
  kind         ENUM('TEST','BALANCE','CIRCUIT_OPEN','CIRCUIT_CLOSE','LOW_FLOAT','FLOAT_OK','CALLBACK','CALLBACK_REJECTED','CONFIG') NOT NULL,
  ok           BOOLEAN NOT NULL,
  message      VARCHAR(255) NULL,
  actor_type   ENUM('SYSTEM','ADMIN','PROVIDER') NOT NULL DEFAULT 'SYSTEM',
  actor_id     INT UNSIGNED NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_pe_provider FOREIGN KEY (provider_id) REFERENCES providers(id),
  INDEX idx_pe_provider (provider_id, id),
  INDEX idx_pe_kind (kind, created_at)
) ENGINE=InnoDB;

-- ------------------------------------------------------------------ الصلاحيات
INSERT IGNORE INTO role_permissions (role_id, permission)
SELECT r.id, x.p FROM roles r JOIN (
  SELECT 'SUPER_ADMIN' AS c, 'agents.services' AS p UNION ALL
  SELECT 'SUPER_ADMIN', 'agents.documents' UNION ALL
  SELECT 'SUPER_ADMIN', 'credit.request' UNION ALL
  SELECT 'SUPER_ADMIN', 'credit.approve' UNION ALL
  SELECT 'SUPER_ADMIN', 'announcements.manage' UNION ALL
  SELECT 'SUPER_ADMIN', 'tiers.manage' UNION ALL
  SELECT 'FINANCE', 'credit.request' UNION ALL
  SELECT 'FINANCE', 'credit.approve' UNION ALL
  SELECT 'OPERATIONS', 'agents.services' UNION ALL
  SELECT 'OPERATIONS', 'agents.documents' UNION ALL
  SELECT 'OPERATIONS', 'credit.request' UNION ALL
  SELECT 'OPERATIONS', 'announcements.manage'
) x ON x.c = r.code;
