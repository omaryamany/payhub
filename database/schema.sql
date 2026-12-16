-- =====================================================================
--  PayHub — مخطط قاعدة البيانات (MySQL 8.0.16+ / 8.4 LTS)
--
--  قواعد عامة:
--   * كل المبالغ BIGINT بالقرش (1 جنيه = 100 قرش). ممنوع FLOAT/DOUBLE للفلوس.
--   * العمولات بالـ basis points (bp): 100bp = 1%.
--   * البيانات الشخصية (الرقم القومي، التليفون، العنوان، رقم العميل) مشفرة
--     AES-256-GCM من التطبيق (*_enc)، ومعاها HMAC (*_hash) للبحث بدون فك تشفير.
--   * دفتر الحسابات والـ audit log "append-only": triggers تمنع التعديل والحذف.
-- =====================================================================

SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE DATABASE IF NOT EXISTS payhub
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
USE payhub;

-- ---------------------------------------------------------------------
-- 1) الإدارة والصلاحيات
-- ---------------------------------------------------------------------
CREATE TABLE roles (
  id            SMALLINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code          VARCHAR(40)  NOT NULL UNIQUE,
  name_ar       VARCHAR(100) NOT NULL,
  is_system     BOOLEAN      NOT NULL DEFAULT FALSE,
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB;

CREATE TABLE role_permissions (
  role_id       SMALLINT UNSIGNED NOT NULL,
  permission    VARCHAR(60) NOT NULL,
  PRIMARY KEY (role_id, permission),
  CONSTRAINT fk_rp_role FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE admin_users (
  id                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  email               VARCHAR(190) NOT NULL UNIQUE,
  full_name           VARCHAR(120) NOT NULL,
  password_hash       VARCHAR(255) NOT NULL,            -- argon2id
  totp_secret_enc     VARBINARY(512) NULL,              -- مشفر
  totp_enabled        BOOLEAN NOT NULL DEFAULT FALSE,
  totp_last_step      BIGINT UNSIGNED NULL,             -- منع إعادة استخدام نفس الكود
  role_id             SMALLINT UNSIGNED NOT NULL,
  status              ENUM('ACTIVE','DISABLED') NOT NULL DEFAULT 'ACTIVE',
  failed_logins       SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  locked_until        DATETIME(3) NULL,
  must_change_password BOOLEAN NOT NULL DEFAULT TRUE,
  password_changed_at DATETIME(3) NULL,
  last_login_at       DATETIME(3) NULL,
  last_login_ip       VARCHAR(45) NULL,
  allowed_ips         JSON NULL,                        -- اختياري: قائمة IPs مسموحة
  created_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_admin_role FOREIGN KEY (role_id) REFERENCES roles(id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 2) الوكلاء (المحلات) وأجهزتهم
-- ---------------------------------------------------------------------
CREATE TABLE commission_tiers (
  id          SMALLINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code        VARCHAR(40) NOT NULL UNIQUE,
  name_ar     VARCHAR(100) NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB;

CREATE TABLE agents (
  id                    INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code                  CHAR(8) NOT NULL UNIQUE,              -- رقم الوكيل الظاهر
  shop_name             VARCHAR(150) NOT NULL,
  owner_name_enc        VARBINARY(512) NOT NULL,
  national_id_enc       VARBINARY(256) NOT NULL,
  national_id_hash      BINARY(32) NOT NULL UNIQUE,
  phone_enc             VARBINARY(256) NOT NULL,
  phone_hash            BINARY(32) NOT NULL UNIQUE,
  phone_last4           CHAR(4) NOT NULL,
  address_enc           VARBINARY(1024) NULL,
  commercial_reg_enc    VARBINARY(256) NULL,
  governorate           VARCHAR(60) NOT NULL,
  city                  VARCHAR(80) NOT NULL,
  tier_id               SMALLINT UNSIGNED NOT NULL,
  status                ENUM('PENDING_KYC','ACTIVE','SUSPENDED','CLOSED') NOT NULL DEFAULT 'PENDING_KYC',
  kyc_reviewed_by       INT UNSIGNED NULL,
  kyc_reviewed_at       DATETIME(3) NULL,
  daily_limit           BIGINT UNSIGNED NOT NULL DEFAULT 5000000,  -- 50,000 ج
  per_txn_limit         BIGINT UNSIGNED NOT NULL DEFAULT 1000000,  -- 10,000 ج
  password_hash         VARCHAR(255) NULL,
  pin_hash              VARCHAR(255) NULL,
  pin_failed            SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  pin_locked_until      DATETIME(3) NULL,
  failed_logins         SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  locked_until          DATETIME(3) NULL,
  max_devices           TINYINT UNSIGNED NOT NULL DEFAULT 1,
  created_by            INT UNSIGNED NULL,
  created_at            DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at            DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_agent_tier FOREIGN KEY (tier_id) REFERENCES commission_tiers(id),
  CONSTRAINT fk_agent_kyc_by FOREIGN KEY (kyc_reviewed_by) REFERENCES admin_users(id),
  CONSTRAINT fk_agent_created_by FOREIGN KEY (created_by) REFERENCES admin_users(id),
  CONSTRAINT chk_agent_limits CHECK (per_txn_limit <= daily_limit),
  INDEX idx_agent_status (status),
  INDEX idx_agent_geo (governorate, city)
) ENGINE=InnoDB;

-- كل جهاز بيولد زوج مفاتيح Ed25519 جوه التطبيق؛ السيرفر بيخزن المفتاح العام بس
-- وكل طلب مالي لازم يكون موقّع بالمفتاح الخاص (منع سرقة التوكن وإعادة الإرسال).
CREATE TABLE agent_devices (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  agent_id        INT UNSIGNED NOT NULL,
  device_uid      CHAR(36) NOT NULL,
  public_key      VARCHAR(64) NOT NULL,             -- Ed25519 public key (base64url)
  model           VARCHAR(120) NULL,
  os_version      VARCHAR(60) NULL,
  app_version     VARCHAR(30) NULL,
  status          ENUM('PENDING','ACTIVE','REVOKED') NOT NULL DEFAULT 'PENDING',
  approved_at     DATETIME(3) NULL,
  revoked_at      DATETIME(3) NULL,
  revoked_reason  VARCHAR(255) NULL,
  last_seen_at    DATETIME(3) NULL,
  last_ip         VARCHAR(45) NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_device (agent_id, device_uid),
  CONSTRAINT fk_device_agent FOREIGN KEY (agent_id) REFERENCES agents(id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 3) الجلسات، OTP، ومنع إعادة الإرسال (Replay)
-- ---------------------------------------------------------------------
CREATE TABLE sessions (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  subject_type    ENUM('ADMIN','AGENT') NOT NULL,
  subject_id      INT UNSIGNED NOT NULL,
  device_id       INT UNSIGNED NULL,
  family_id       CHAR(36) NOT NULL,                 -- لكشف إعادة استخدام refresh token
  token_hash      BINARY(32) NOT NULL UNIQUE,        -- SHA-256 للتوكن، التوكن نفسه لا يُخزن
  ip              VARCHAR(45) NULL,
  user_agent      VARCHAR(255) NULL,
  expires_at      DATETIME(3) NOT NULL,
  rotated_at      DATETIME(3) NULL,
  revoked_at      DATETIME(3) NULL,
  revoke_reason   VARCHAR(60) NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_sess_subject (subject_type, subject_id),
  INDEX idx_sess_family (family_id)
) ENGINE=InnoDB;

CREATE TABLE otp_challenges (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  subject_type    ENUM('ADMIN','AGENT') NOT NULL,
  subject_id      INT UNSIGNED NOT NULL,
  purpose         ENUM('DEVICE_BINDING','PASSWORD_RESET','PIN_RESET') NOT NULL,
  code_hash       BINARY(32) NOT NULL,
  context         JSON NULL,
  attempts        TINYINT UNSIGNED NOT NULL DEFAULT 0,
  expires_at      DATETIME(3) NOT NULL,
  consumed_at     DATETIME(3) NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_otp_subject (subject_type, subject_id, purpose)
) ENGINE=InnoDB;

CREATE TABLE request_nonces (
  nonce       CHAR(36) NOT NULL PRIMARY KEY,
  device_id   INT UNSIGNED NOT NULL,
  expires_at  DATETIME(3) NOT NULL,
  INDEX idx_nonce_exp (expires_at)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 4) المزودين والخدمات والعمولات
-- ---------------------------------------------------------------------
CREATE TABLE providers (
  id              SMALLINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code            VARCHAR(30) NOT NULL UNIQUE,         -- MOCK, FAWRY, AMAN ...
  name            VARCHAR(100) NOT NULL,
  adapter         VARCHAR(40) NOT NULL,                -- اسم الـ adapter في الكود
  config_enc      VARBINARY(4096) NULL,                -- بيانات الدخول مشفرة
  status          ENUM('ACTIVE','DISABLED') NOT NULL DEFAULT 'ACTIVE',
  timeout_ms      INT UNSIGNED NOT NULL DEFAULT 20000,
  low_float_alert BIGINT UNSIGNED NOT NULL DEFAULT 10000000,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB;

CREATE TABLE service_categories (
  id          SMALLINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code        VARCHAR(40) NOT NULL UNIQUE,
  name_ar     VARCHAR(100) NOT NULL,
  name_en     VARCHAR(100) NOT NULL,
  icon        VARCHAR(60) NULL,
  sort_order  SMALLINT NOT NULL DEFAULT 0,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE
) ENGINE=InnoDB;

CREATE TABLE services (
  id                SMALLINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code              VARCHAR(50) NOT NULL UNIQUE,
  category_id       SMALLINT UNSIGNED NOT NULL,
  name_ar           VARCHAR(120) NOT NULL,
  name_en           VARCHAR(120) NOT NULL,
  kind              ENUM('TOPUP','BILL','VOUCHER') NOT NULL,
  requires_inquiry  BOOLEAN NOT NULL DEFAULT FALSE,
  input_label_ar    VARCHAR(80) NOT NULL,
  input_regex       VARCHAR(120) NOT NULL,
  min_amount        BIGINT UNSIGNED NOT NULL DEFAULT 100,
  max_amount        BIGINT UNSIGNED NOT NULL DEFAULT 1000000,
  customer_fee      BIGINT UNSIGNED NOT NULL DEFAULT 0,
  status            ENUM('ACTIVE','DISABLED') NOT NULL DEFAULT 'ACTIVE',
  sort_order        SMALLINT NOT NULL DEFAULT 0,
  created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_service_cat FOREIGN KEY (category_id) REFERENCES service_categories(id),
  CONSTRAINT chk_service_amounts CHECK (min_amount > 0 AND min_amount <= max_amount)
) ENGINE=InnoDB;

-- ربط الخدمة بالمزود: نفس الخدمة ممكن تتقدم من أكتر من مزود (للتوجيه والاحتياطي)
CREATE TABLE provider_services (
  id                      INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  provider_id             SMALLINT UNSIGNED NOT NULL,
  service_id              SMALLINT UNSIGNED NOT NULL,
  provider_service_code   VARCHAR(80) NOT NULL,
  commission_bp           INT UNSIGNED NOT NULL DEFAULT 0,   -- عمولتنا من المزود
  commission_fixed        BIGINT UNSIGNED NOT NULL DEFAULT 0,
  priority                SMALLINT NOT NULL DEFAULT 100,    -- الأقل = الأول
  status                  ENUM('ACTIVE','DISABLED') NOT NULL DEFAULT 'ACTIVE',
  UNIQUE KEY uq_ps (provider_id, service_id),
  CONSTRAINT fk_ps_provider FOREIGN KEY (provider_id) REFERENCES providers(id),
  CONSTRAINT fk_ps_service  FOREIGN KEY (service_id)  REFERENCES services(id)
) ENGINE=InnoDB;

-- عمولة الوكيل حسب الشريحة والخدمة
CREATE TABLE tier_commissions (
  tier_id           SMALLINT UNSIGNED NOT NULL,
  service_id        SMALLINT UNSIGNED NOT NULL,
  agent_bp          INT UNSIGNED NOT NULL DEFAULT 0,
  agent_fixed       BIGINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (tier_id, service_id),
  CONSTRAINT fk_tc_tier    FOREIGN KEY (tier_id)    REFERENCES commission_tiers(id),
  CONSTRAINT fk_tc_service FOREIGN KEY (service_id) REFERENCES services(id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 5) دفتر الحسابات (Double-entry Ledger)
-- ---------------------------------------------------------------------
CREATE TABLE ledger_accounts (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code            VARCHAR(60) NOT NULL UNIQUE,     -- AGENT_WALLET:12, PROVIDER_FLOAT:1, HOLD ...
  name            VARCHAR(150) NOT NULL,
  type            ENUM('ASSET','LIABILITY','INCOME','EXPENSE','EQUITY') NOT NULL,
  normal_side     ENUM('D','C') NOT NULL,
  owner_type      ENUM('SYSTEM','AGENT','PROVIDER') NOT NULL,
  owner_id        INT UNSIGNED NULL,
  currency        CHAR(3) NOT NULL DEFAULT 'EGP',
  balance         BIGINT NOT NULL DEFAULT 0,
  allow_negative  BOOLEAN NOT NULL DEFAULT FALSE,
  version         BIGINT UNSIGNED NOT NULL DEFAULT 0,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_owner (owner_type, owner_id, type),
  -- خط الدفاع الأخير: محفظة الوكيل أو رصيد المزود مستحيل يبقى بالسالب
  CONSTRAINT chk_balance_non_negative CHECK (allow_negative OR balance >= 0)
) ENGINE=InnoDB;

CREATE TABLE journal_entries (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  entry_type      ENUM('AGENT_TOPUP','PROVIDER_FUNDING','PAYMENT_HOLD','PAYMENT_SETTLE',
                       'PAYMENT_RELEASE','AGENT_COMMISSION','ADJUSTMENT','REVERSAL') NOT NULL,
  reference_type  VARCHAR(40) NOT NULL,
  reference_id    BIGINT UNSIGNED NOT NULL,
  description     VARCHAR(255) NULL,
  created_by_type ENUM('SYSTEM','ADMIN','AGENT') NOT NULL,
  created_by_id   INT UNSIGNED NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  -- نفس القيد ما يتكررش لنفس المرجع (حماية من التنفيذ المزدوج)
  UNIQUE KEY uq_entry_ref (entry_type, reference_type, reference_id),
  INDEX idx_je_created (created_at)
) ENGINE=InnoDB;

CREATE TABLE journal_lines (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  entry_id        BIGINT UNSIGNED NOT NULL,
  account_id      INT UNSIGNED NOT NULL,
  direction       ENUM('D','C') NOT NULL,
  amount          BIGINT UNSIGNED NOT NULL,
  balance_after   BIGINT NOT NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_jl_entry   FOREIGN KEY (entry_id)   REFERENCES journal_entries(id),
  CONSTRAINT fk_jl_account FOREIGN KEY (account_id) REFERENCES ledger_accounts(id),
  CONSTRAINT chk_jl_amount CHECK (amount > 0),
  INDEX idx_jl_account (account_id, id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 6) العمليات (Transactions)
-- ---------------------------------------------------------------------
CREATE TABLE transactions (
  id                      BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_ref              CHAR(16) NOT NULL UNIQUE,
  agent_id                INT UNSIGNED NOT NULL,
  device_id               INT UNSIGNED NOT NULL,
  service_id              SMALLINT UNSIGNED NOT NULL,
  provider_id             SMALLINT UNSIGNED NOT NULL,
  idempotency_key         CHAR(36) NOT NULL,
  request_hash            BINARY(32) NOT NULL,
  billing_account_enc     VARBINARY(256) NOT NULL,
  billing_account_hash    BINARY(32) NOT NULL,
  billing_account_masked  VARCHAR(40) NOT NULL,
  amount                  BIGINT UNSIGNED NOT NULL,
  customer_fee            BIGINT UNSIGNED NOT NULL DEFAULT 0,
  provider_commission     BIGINT UNSIGNED NOT NULL DEFAULT 0,
  agent_commission        BIGINT UNSIGNED NOT NULL DEFAULT 0,
  status                  ENUM('HELD','SENT','SUCCESS','FAILED','UNKNOWN','MANUAL_REVIEW','REVERSED')
                            NOT NULL DEFAULT 'HELD',
  provider_ref            VARCHAR(80) NULL,
  provider_code           VARCHAR(40) NULL,
  provider_message        VARCHAR(255) NULL,
  inquiry_ref             VARCHAR(80) NULL,
  status_checks           SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  next_check_at           DATETIME(3) NULL,
  created_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  completed_at            DATETIME(3) NULL,
  UNIQUE KEY uq_idem (agent_id, idempotency_key),
  CONSTRAINT fk_tx_agent    FOREIGN KEY (agent_id)    REFERENCES agents(id),
  CONSTRAINT fk_tx_device   FOREIGN KEY (device_id)   REFERENCES agent_devices(id),
  CONSTRAINT fk_tx_service  FOREIGN KEY (service_id)  REFERENCES services(id),
  CONSTRAINT fk_tx_provider FOREIGN KEY (provider_id) REFERENCES providers(id),
  CONSTRAINT chk_tx_amount CHECK (amount > 0 AND agent_commission <= provider_commission),
  INDEX idx_tx_agent_time (agent_id, created_at),
  INDEX idx_tx_status_check (status, next_check_at),
  INDEX idx_tx_billing (billing_account_hash),
  INDEX idx_tx_created (created_at)
) ENGINE=InnoDB;

CREATE TABLE transaction_events (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  transaction_id  BIGINT UNSIGNED NOT NULL,
  from_status     VARCHAR(20) NULL,
  to_status       VARCHAR(20) NOT NULL,
  note            VARCHAR(255) NULL,
  actor_type      ENUM('SYSTEM','ADMIN','AGENT') NOT NULL DEFAULT 'SYSTEM',
  actor_id        INT UNSIGNED NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_te_tx FOREIGN KEY (transaction_id) REFERENCES transactions(id),
  INDEX idx_te_tx (transaction_id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 7) شحن المحافظ وتمويل المزودين (Maker-Checker: اللي بيطلب غير اللي بيوافق)
-- ---------------------------------------------------------------------
CREATE TABLE wallet_topups (
  id                INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  agent_id          INT UNSIGNED NOT NULL,
  amount            BIGINT UNSIGNED NOT NULL,
  method            ENUM('BANK_TRANSFER','INSTAPAY','CASH_DEPOSIT','COLLECTOR') NOT NULL,
  external_ref      VARCHAR(80) NOT NULL,
  notes             VARCHAR(255) NULL,
  status            ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING',
  requested_by_type ENUM('ADMIN','AGENT') NOT NULL,
  requested_by_id   INT UNSIGNED NOT NULL,
  decided_by        INT UNSIGNED NULL,
  decided_at        DATETIME(3) NULL,
  decision_note     VARCHAR(255) NULL,
  created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_topup_ref (method, external_ref),   -- نفس التحويل ما يتسجلش مرتين
  CONSTRAINT fk_wt_agent FOREIGN KEY (agent_id) REFERENCES agents(id),
  CONSTRAINT fk_wt_decider FOREIGN KEY (decided_by) REFERENCES admin_users(id),
  CONSTRAINT chk_wt_amount CHECK (amount > 0),
  INDEX idx_wt_status (status, created_at)
) ENGINE=InnoDB;

CREATE TABLE provider_fundings (
  id                INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  provider_id       SMALLINT UNSIGNED NOT NULL,
  amount            BIGINT UNSIGNED NOT NULL,
  external_ref      VARCHAR(80) NOT NULL,
  notes             VARCHAR(255) NULL,
  status            ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING',
  requested_by      INT UNSIGNED NOT NULL,
  decided_by        INT UNSIGNED NULL,
  decided_at        DATETIME(3) NULL,
  created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_pf_ref (provider_id, external_ref),
  CONSTRAINT fk_pf_provider FOREIGN KEY (provider_id) REFERENCES providers(id),
  CONSTRAINT fk_pf_req FOREIGN KEY (requested_by) REFERENCES admin_users(id),
  CONSTRAINT fk_pf_dec FOREIGN KEY (decided_by) REFERENCES admin_users(id),
  CONSTRAINT chk_pf_amount CHECK (amount > 0)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 8) التسوية مع المزودين
-- ---------------------------------------------------------------------
CREATE TABLE reconciliation_runs (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  provider_id     SMALLINT UNSIGNED NOT NULL,
  business_date   DATE NOT NULL,
  status          ENUM('RUNNING','MATCHED','MISMATCHES','FAILED') NOT NULL DEFAULT 'RUNNING',
  our_count       INT UNSIGNED NOT NULL DEFAULT 0,
  our_total       BIGINT NOT NULL DEFAULT 0,
  provider_count  INT UNSIGNED NOT NULL DEFAULT 0,
  provider_total  BIGINT NOT NULL DEFAULT 0,
  mismatch_count  INT UNSIGNED NOT NULL DEFAULT 0,
  started_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at     DATETIME(3) NULL,
  UNIQUE KEY uq_recon (provider_id, business_date),
  CONSTRAINT fk_rr_provider FOREIGN KEY (provider_id) REFERENCES providers(id)
) ENGINE=InnoDB;

CREATE TABLE reconciliation_items (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  run_id          INT UNSIGNED NOT NULL,
  transaction_id  BIGINT UNSIGNED NULL,
  provider_ref    VARCHAR(80) NULL,
  issue           ENUM('MISSING_AT_PROVIDER','MISSING_AT_US','AMOUNT_MISMATCH','STATUS_MISMATCH') NOT NULL,
  our_amount      BIGINT NULL,
  provider_amount BIGINT NULL,
  resolved        BOOLEAN NOT NULL DEFAULT FALSE,
  resolved_by     INT UNSIGNED NULL,
  resolution_note VARCHAR(255) NULL,
  CONSTRAINT fk_ri_run FOREIGN KEY (run_id) REFERENCES reconciliation_runs(id),
  INDEX idx_ri_run (run_id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 9) سجل التدقيق (Audit Log) — سلسلة hash لكشف أي تلاعب
-- ---------------------------------------------------------------------
CREATE TABLE audit_logs (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  actor_type    ENUM('SYSTEM','ADMIN','AGENT') NOT NULL,
  actor_id      INT UNSIGNED NULL,
  action        VARCHAR(60) NOT NULL,
  target_type   VARCHAR(40) NULL,
  target_id     VARCHAR(40) NULL,
  ip            VARCHAR(45) NULL,
  user_agent    VARCHAR(255) NULL,
  metadata      JSON NULL,               -- ممنوع بيانات شخصية هنا
  prev_hash     BINARY(32) NOT NULL,
  hash          BINARY(32) NOT NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_audit_actor (actor_type, actor_id, created_at),
  INDEX idx_audit_target (target_type, target_id),
  INDEX idx_audit_action (action, created_at)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 10) Triggers: منع التعديل والحذف على الجداول المحاسبية والتدقيق
-- ---------------------------------------------------------------------
DELIMITER $$
CREATE TRIGGER trg_jl_no_update BEFORE UPDATE ON journal_lines FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'journal_lines is append-only'$$
CREATE TRIGGER trg_jl_no_delete BEFORE DELETE ON journal_lines FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'journal_lines is append-only'$$
CREATE TRIGGER trg_je_no_update BEFORE UPDATE ON journal_entries FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'journal_entries is append-only'$$
CREATE TRIGGER trg_je_no_delete BEFORE DELETE ON journal_entries FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'journal_entries is append-only'$$
CREATE TRIGGER trg_audit_no_update BEFORE UPDATE ON audit_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_logs is append-only'$$
CREATE TRIGGER trg_audit_no_delete BEFORE DELETE ON audit_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_logs is append-only'$$
CREATE TRIGGER trg_te_no_update BEFORE UPDATE ON transaction_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'transaction_events is append-only'$$
CREATE TRIGGER trg_te_no_delete BEFORE DELETE ON transaction_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'transaction_events is append-only'$$
DELIMITER ;
