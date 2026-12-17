-- إعدادات مزود الرسائل من لوحة الإدارة (بدل متغيرات البيئة).
-- صف واحد بس (id = 1). مفيش صف = النظام بيستخدم متغيرات البيئة كقيم احتياطية.
-- التوكن متشفر (AES-256-GCM) وما بيرجعش للوحة أبدًا — آخر 4 حروف بس للتعرّف عليه.
CREATE TABLE IF NOT EXISTS sms_settings (
  id           TINYINT UNSIGNED NOT NULL PRIMARY KEY,
  driver       ENUM('console','smsala') NOT NULL,
  sender_id    VARCHAR(11) NULL,
  base_url     VARCHAR(120) NOT NULL,
  token_enc    VARBINARY(1024) NULL,
  token_last4  CHAR(4) NULL,
  updated_by   INT UNSIGNED NOT NULL,
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_smss_admin FOREIGN KEY (updated_by) REFERENCES admin_users(id),
  CONSTRAINT chk_smss_single CHECK (id = 1),
  CONSTRAINT chk_smss_ready CHECK (driver = 'console' OR (sender_id IS NOT NULL AND token_enc IS NOT NULL))
) ENGINE=InnoDB;
