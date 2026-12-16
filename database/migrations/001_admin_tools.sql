-- 001: تسويات المحافظ اليدوية (بموافقة شخص تاني) + صلاحيات التقارير والتسويات

CREATE TABLE IF NOT EXISTS wallet_adjustments (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  agent_id        INT UNSIGNED NOT NULL,
  direction       ENUM('CREDIT','DEBIT') NOT NULL,       -- CREDIT = إضافة للمحفظة، DEBIT = خصم
  amount          BIGINT UNSIGNED NOT NULL,
  reason          VARCHAR(255) NOT NULL,
  transaction_id  BIGINT UNSIGNED NULL,                  -- لو التسوية بسبب عملية معينة
  status          ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING',
  requested_by    INT UNSIGNED NOT NULL,
  decided_by      INT UNSIGNED NULL,
  decided_at      DATETIME(3) NULL,
  decision_note   VARCHAR(255) NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_wa_agent FOREIGN KEY (agent_id) REFERENCES agents(id),
  CONSTRAINT fk_wa_tx FOREIGN KEY (transaction_id) REFERENCES transactions(id),
  CONSTRAINT fk_wa_req FOREIGN KEY (requested_by) REFERENCES admin_users(id),
  CONSTRAINT fk_wa_dec FOREIGN KEY (decided_by) REFERENCES admin_users(id),
  CONSTRAINT chk_wa_amount CHECK (amount > 0),
  INDEX idx_wa_status (status, created_at),
  INDEX idx_wa_agent (agent_id, created_at)
) ENGINE=InnoDB;

INSERT IGNORE INTO role_permissions (role_id, permission)
SELECT r.id, x.p FROM roles r JOIN (
  SELECT 'SUPER_ADMIN' AS c, 'adjustments.request' AS p UNION ALL
  SELECT 'SUPER_ADMIN', 'adjustments.approve' UNION ALL
  SELECT 'SUPER_ADMIN', 'reports.view' UNION ALL
  SELECT 'SUPER_ADMIN', 'reports.export' UNION ALL
  SELECT 'FINANCE', 'adjustments.request' UNION ALL
  SELECT 'FINANCE', 'adjustments.approve' UNION ALL
  SELECT 'FINANCE', 'reports.view' UNION ALL
  SELECT 'FINANCE', 'reports.export' UNION ALL
  SELECT 'OPERATIONS', 'reports.view' UNION ALL
  SELECT 'AUDITOR', 'reports.view' UNION ALL
  SELECT 'AUDITOR', 'reports.export'
) x ON x.c = r.code;
