-- 005: تسوية يومية مع كشف المزود (Reconciliation)
--
-- الجداول موجودة من schema.sql؛ هنا بنكمّلها:
--  * أكتر من تشغيل لنفس المزود ونفس اليوم (لو الكشف اتصلح واتشغل تاني) — كل تشغيل بيتحفظ
--  * مصدر الكشف (ملف مرفوع أو API المزود)، ومين شغّله
--  * كل اختلاف بيتسجل بحالتنا وحالة المزود والمرجع، وبيتقفل بملاحظة

ALTER TABLE reconciliation_runs ADD INDEX idx_recon_provider_date (provider_id, business_date, id);
ALTER TABLE reconciliation_runs DROP INDEX uq_recon;
ALTER TABLE reconciliation_runs
  ADD COLUMN source ENUM('UPLOAD','PROVIDER_API') NOT NULL DEFAULT 'UPLOAD' AFTER status,
  ADD COLUMN file_name VARCHAR(160) NULL AFTER source,
  ADD COLUMN matched_count INT UNSIGNED NOT NULL DEFAULT 0 AFTER provider_total,
  ADD COLUMN created_by INT UNSIGNED NULL AFTER mismatch_count,
  ADD CONSTRAINT fk_rr_admin FOREIGN KEY (created_by) REFERENCES admin_users(id);

ALTER TABLE reconciliation_items
  ADD COLUMN public_ref VARCHAR(40) NULL AFTER transaction_id,
  ADD COLUMN our_status VARCHAR(20) NULL AFTER provider_amount,
  ADD COLUMN provider_status VARCHAR(20) NULL AFTER our_status,
  ADD COLUMN resolved_at DATETIME(3) NULL AFTER resolved_by,
  ADD INDEX idx_ri_open (resolved, run_id),
  ADD CONSTRAINT fk_ri_tx FOREIGN KEY (transaction_id) REFERENCES transactions(id),
  ADD CONSTRAINT fk_ri_admin FOREIGN KEY (resolved_by) REFERENCES admin_users(id);

INSERT IGNORE INTO role_permissions (role_id, permission)
SELECT r.id, x.p FROM roles r JOIN (
  SELECT 'SUPER_ADMIN' AS c, 'reconciliation.view' AS p UNION ALL
  SELECT 'SUPER_ADMIN', 'reconciliation.run' UNION ALL
  SELECT 'FINANCE', 'reconciliation.view' UNION ALL
  SELECT 'FINANCE', 'reconciliation.run' UNION ALL
  SELECT 'OPERATIONS', 'reconciliation.view' UNION ALL
  SELECT 'AUDITOR', 'reconciliation.view'
) x ON x.c = r.code;
