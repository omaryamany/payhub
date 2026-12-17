-- 007: سجل رسائل SMS (مزود حقيقي: SMSala)
-- نص الرسالة نفسه ما بيتخزنش أبدًا (فيه كلمات سر مؤقتة وأكواد تفعيل) — بس النوع والحالة والرقم مقنّع.
-- الحالة بتتحدث من تقرير الوصول (DLR) اللي المزود بيبعته على callback موقّع.

CREATE TABLE IF NOT EXISTS sms_messages (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  provider        VARCHAR(20) NOT NULL,
  purpose         ENUM('OTP','PASSWORD','TEST','NOTICE') NOT NULL,
  phone_masked    VARCHAR(20) NOT NULL,
  phone_hash      BINARY(32) NOT NULL,
  status          ENUM('SENDING','SUBMITTED','FAILED','DELIVERED','UNDELIVERED','EXPIRED','REJECTED','UNKNOWN') NOT NULL DEFAULT 'SENDING',
  provider_msg_id VARCHAR(64) NULL,
  error           VARCHAR(255) NULL,
  parts           TINYINT UNSIGNED NULL,
  latency_ms      INT UNSIGNED NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  INDEX idx_sms_created (created_at),
  INDEX idx_sms_status (status, created_at),
  INDEX idx_sms_provider_msg (provider, provider_msg_id)
) ENGINE=InnoDB;

INSERT IGNORE INTO role_permissions (role_id, permission)
SELECT r.id, x.p FROM roles r JOIN (
  SELECT 'SUPER_ADMIN' AS c, 'sms.manage' AS p UNION ALL
  SELECT 'OPERATIONS', 'sms.view' UNION ALL
  SELECT 'SUPER_ADMIN', 'sms.view'
) x ON x.c = r.code;
