-- لوجوهات الأقسام والخدمات (بتترفع من لوحة الإدارة وتتخزن في القاعدة — البناء على هوستنجر بيمسح الملفات)
-- اللوجو بيتعرض بالبصمة (sha256) فالرابط بيتغير لوحده لما اللوجو يتغير. القديم بيتقفل (is_active = 0) مش بيتمسح.
CREATE TABLE IF NOT EXISTS catalog_logos (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_type  ENUM('CATEGORY','SERVICE') NOT NULL,
  owner_id    SMALLINT UNSIGNED NOT NULL,
  mime        VARCHAR(20) NOT NULL,
  size_bytes  INT UNSIGNED NOT NULL,
  sha256      BINARY(32) NOT NULL,
  content     MEDIUMBLOB NOT NULL,
  is_active   TINYINT(1) NOT NULL DEFAULT 1,
  created_by  INT UNSIGNED NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_logo_owner (owner_type, owner_id, is_active),
  INDEX idx_logo_sha (sha256),
  CONSTRAINT fk_logo_admin FOREIGN KEY (created_by) REFERENCES admin_users(id)
) ENGINE=InnoDB;

-- مفضلة التاجر: خدمة + رقم عميل + اسم اختياري. الرقم متشفر، والحذف = is_active = 0
CREATE TABLE IF NOT EXISTS agent_favorites (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  agent_id      INT UNSIGNED NOT NULL,
  service_id    SMALLINT UNSIGNED NOT NULL,
  account_enc   VARBINARY(512) NOT NULL,
  account_hash  BINARY(32) NOT NULL,
  label         VARCHAR(40) NULL,
  is_active     TINYINT(1) NOT NULL DEFAULT 1,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_fav (agent_id, service_id, account_hash),
  INDEX idx_fav_agent (agent_id, is_active),
  CONSTRAINT fk_fav_agent FOREIGN KEY (agent_id) REFERENCES agents(id),
  CONSTRAINT fk_fav_service FOREIGN KEY (service_id) REFERENCES services(id)
) ENGINE=InnoDB;

-- آخر الأرقام لكل خدمة: بتتجاب من عمليات التاجر نفسه
CREATE INDEX idx_tx_agent_service ON transactions (agent_id, service_id, id);
