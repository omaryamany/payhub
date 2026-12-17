-- 004: الشكاوى والنزاعات على العمليات
--
-- الدورة: OPEN → INVESTIGATING → (REFUND_PENDING → RESOLVED) أو RESOLVED أو REJECTED
--  * الشكوى بتتفتح على عملية ناجحة بس (الفاشلة فلوسها رجعت تلقائي، والمعلقة ليها مسار "حل يدوي")
--  * شكوى مفتوحة واحدة بس لكل عملية (open_tx unique)
--  * رد المبلغ بيتعمل كطلب تسوية محفظة (wallet_adjustments) — يعني لازم موظف تاني يوافق
--  * dispute_events: كل خطوة متسجلة بمين وإمتى

CREATE TABLE IF NOT EXISTS disputes (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  transaction_id   BIGINT UNSIGNED NOT NULL,
  agent_id         INT UNSIGNED NOT NULL,
  reason           ENUM('NOT_RECEIVED','WRONG_ACCOUNT','WRONG_AMOUNT','DUPLICATE','OTHER') NOT NULL,
  description      VARCHAR(500) NOT NULL,
  status           ENUM('OPEN','INVESTIGATING','REFUND_PENDING','RESOLVED','REJECTED') NOT NULL DEFAULT 'OPEN',
  outcome          ENUM('REFUND','NO_ACTION') NULL,
  opened_by_type   ENUM('AGENT','ADMIN') NOT NULL,
  opened_by_id     INT UNSIGNED NOT NULL,
  assigned_to      INT UNSIGNED NULL,
  adjustment_id    INT UNSIGNED NULL,
  resolution_note  VARCHAR(500) NULL,
  open_tx          BIGINT UNSIGNED AS (IF(status IN ('OPEN','INVESTIGATING','REFUND_PENDING'), transaction_id, NULL)) STORED,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  resolved_at      DATETIME(3) NULL,
  UNIQUE KEY uq_dispute_open (open_tx),
  INDEX idx_dispute_status (status, created_at),
  INDEX idx_dispute_agent (agent_id, created_at),
  INDEX idx_dispute_tx (transaction_id),
  INDEX idx_dispute_adj (adjustment_id),
  CONSTRAINT fk_dp_tx FOREIGN KEY (transaction_id) REFERENCES transactions(id),
  CONSTRAINT fk_dp_agent FOREIGN KEY (agent_id) REFERENCES agents(id),
  CONSTRAINT fk_dp_assignee FOREIGN KEY (assigned_to) REFERENCES admin_users(id),
  CONSTRAINT fk_dp_adj FOREIGN KEY (adjustment_id) REFERENCES wallet_adjustments(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS dispute_events (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  dispute_id   INT UNSIGNED NOT NULL,
  actor_type   ENUM('SYSTEM','ADMIN','AGENT') NOT NULL,
  actor_id     INT UNSIGNED NULL,
  action       VARCHAR(40) NOT NULL,
  note         VARCHAR(500) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_de_dispute (dispute_id, id),
  CONSTRAINT fk_de_dispute FOREIGN KEY (dispute_id) REFERENCES disputes(id)
) ENGINE=InnoDB;

INSERT IGNORE INTO role_permissions (role_id, permission)
SELECT r.id, x.p FROM roles r JOIN (
  SELECT 'SUPER_ADMIN' AS c, 'disputes.view' AS p UNION ALL
  SELECT 'SUPER_ADMIN', 'disputes.manage' UNION ALL
  SELECT 'OPERATIONS', 'disputes.view' UNION ALL
  SELECT 'OPERATIONS', 'disputes.manage' UNION ALL
  SELECT 'SUPPORT', 'disputes.view' UNION ALL
  SELECT 'SUPPORT', 'disputes.manage' UNION ALL
  SELECT 'FINANCE', 'disputes.view' UNION ALL
  SELECT 'AUDITOR', 'disputes.view'
) x ON x.c = r.code;
