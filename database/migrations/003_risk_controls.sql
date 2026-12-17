-- 003: قواعد المخاطر ومكافحة الاحتيال
--
--  * risk_rules: قواعد بحدود قابلة للتعديل من لوحة الإدارة. كل قاعدة إما:
--      BLOCK = العملية بتترفض قبل ما يتحجز أي مبلغ
--      FLAG  = العملية بتعدي، بس بتتسجل للمراجعة
--  * risk_blocklist: أرقام ممنوع الدفع لها (بالـ blind index — من غير ما الرقم يتخزن صريح)
--  * risk_events: كل مرة قاعدة اشتغلت (منع أو تنبيه) — ده اللي فريق المخاطر بيراجعه

CREATE TABLE IF NOT EXISTS risk_rules (
  id              SMALLINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code            VARCHAR(40) NOT NULL UNIQUE,
  kind            ENUM('AGENT_VELOCITY','ACCOUNT_VELOCITY','ACCOUNT_AMOUNT','DUPLICATE','LARGE_AMOUNT') NOT NULL,
  name_ar         VARCHAR(160) NOT NULL,
  window_minutes  INT UNSIGNED NOT NULL DEFAULT 0,
  max_count       INT UNSIGNED NULL,
  max_amount      BIGINT UNSIGNED NULL,
  action          ENUM('BLOCK','FLAG') NOT NULL,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by      INT UNSIGNED NULL,
  updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_rr_admin_upd FOREIGN KEY (updated_by) REFERENCES admin_users(id),
  CONSTRAINT chk_rr_limit CHECK (max_count IS NOT NULL OR max_amount IS NOT NULL)
) ENGINE=InnoDB;

-- قيم بداية محافظة — عدّلها من صفحة "المخاطر" حسب حجم الشغل الحقيقي
INSERT IGNORE INTO risk_rules (code, kind, name_ar, window_minutes, max_count, max_amount, action) VALUES
  ('DUPLICATE_PAYMENT', 'DUPLICATE',        'نفس الوكيل دفع لنفس الرقم بنفس المبلغ خلال دقيقتين', 2,    1,    NULL,   'BLOCK'),
  ('AGENT_BURST',       'AGENT_VELOCITY',   'أكتر من 20 عملية من نفس الوكيل خلال 5 دقايق',       5,    20,   NULL,   'BLOCK'),
  ('ACCOUNT_BURST',     'ACCOUNT_VELOCITY', 'نفس الرقم اتدفع له أكتر من 5 مرات خلال ساعة (من أي وكيل)', 60, 5,  NULL,   'FLAG'),
  ('ACCOUNT_DAILY',     'ACCOUNT_AMOUNT',   'إجمالي المدفوع لنفس الرقم أكبر من 5,000 ج خلال 24 ساعة', 1440, NULL, 500000, 'FLAG'),
  ('LARGE_AMOUNT',      'LARGE_AMOUNT',     'عملية واحدة أكبر من 3,000 ج',                        0,    NULL, 300000, 'FLAG');

CREATE TABLE IF NOT EXISTS risk_blocklist (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  account_hash    BINARY(32) NOT NULL,
  account_masked  VARCHAR(40) NOT NULL,
  reason          VARCHAR(255) NOT NULL,
  created_by      INT UNSIGNED NOT NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  -- الشطب من القايمة بيتسجل (مين وإمتى وليه) بدل الحذف
  removed_by      INT UNSIGNED NULL,
  removed_at      DATETIME(3) NULL,
  removed_reason  VARCHAR(255) NULL,
  active_hash     BINARY(32) AS (IF(removed_at IS NULL, account_hash, NULL)) STORED,
  UNIQUE KEY uq_block_active (active_hash),
  INDEX idx_block_hash (account_hash),
  CONSTRAINT fk_rb_admin FOREIGN KEY (created_by) REFERENCES admin_users(id),
  CONSTRAINT fk_rb_admin_rm FOREIGN KEY (removed_by) REFERENCES admin_users(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS risk_events (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rule_code       VARCHAR(40) NOT NULL,             -- كود القاعدة، أو BLOCKLIST
  action          ENUM('BLOCK','FLAG') NOT NULL,
  agent_id        INT UNSIGNED NOT NULL,
  service_id      SMALLINT UNSIGNED NOT NULL,
  transaction_id  BIGINT UNSIGNED NULL,             -- في حالة FLAG بس (العملية اتعملت)
  account_masked  VARCHAR(40) NOT NULL,
  amount          BIGINT UNSIGNED NOT NULL,
  detail          VARCHAR(255) NULL,
  reviewed_by     INT UNSIGNED NULL,
  reviewed_at     DATETIME(3) NULL,
  review_note     VARCHAR(255) NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_re_time (created_at),
  INDEX idx_re_review (reviewed_at, created_at),
  INDEX idx_re_agent (agent_id, created_at),
  CONSTRAINT fk_re_agent FOREIGN KEY (agent_id) REFERENCES agents(id),
  CONSTRAINT fk_re_service FOREIGN KEY (service_id) REFERENCES services(id),
  CONSTRAINT fk_re_tx FOREIGN KEY (transaction_id) REFERENCES transactions(id),
  CONSTRAINT fk_re_admin FOREIGN KEY (reviewed_by) REFERENCES admin_users(id)
) ENGINE=InnoDB;

-- فحص "نفس الرقم في آخر ساعة" بيحتاج الرقم + الوقت مع بعض
ALTER TABLE transactions ADD INDEX idx_tx_billing_time (billing_account_hash, created_at);

INSERT IGNORE INTO role_permissions (role_id, permission)
SELECT r.id, x.p FROM roles r JOIN (
  SELECT 'SUPER_ADMIN' AS c, 'risk.view' AS p UNION ALL
  SELECT 'SUPER_ADMIN', 'risk.manage' UNION ALL
  SELECT 'OPERATIONS', 'risk.view' UNION ALL
  SELECT 'OPERATIONS', 'risk.manage' UNION ALL
  SELECT 'FINANCE', 'risk.view' UNION ALL
  SELECT 'AUDITOR', 'risk.view'
) x ON x.c = r.code;
