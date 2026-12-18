-- تسجيل التاجر بنفسه من التطبيق:
--   1) كود تأكيد على رقمه  2) بيانات المحل  3) الطلب يروح للمراجعة (PENDING_KYC)
-- الجدول بيحفظ بصمات بس (رقم الموبايل والكود والتوكن) — مفيش بيانات مقروءة.
CREATE TABLE agent_signup_challenges (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  phone_hash   BINARY(32) NOT NULL,
  code_hash    BINARY(32) NOT NULL,
  token_hash   BINARY(32) NULL,
  attempts     TINYINT UNSIGNED NOT NULL DEFAULT 0,
  expires_at   DATETIME(3) NOT NULL,
  verified_at  DATETIME(3) NULL,
  consumed_at  DATETIME(3) NULL,
  agent_id     INT UNSIGNED NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_signup_phone (phone_hash, created_at),
  UNIQUE KEY uq_signup_token (token_hash),
  CONSTRAINT fk_signup_agent FOREIGN KEY (agent_id) REFERENCES agents (id)
) ENGINE=InnoDB;

-- مين سجّل الوكيل: موظف من اللوحة ولا التاجر نفسه من التطبيق
ALTER TABLE agents ADD COLUMN signup_source ENUM('ADMIN','SELF') NOT NULL DEFAULT 'ADMIN' AFTER created_by;
