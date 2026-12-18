-- 012: مستندات التاجر من التطبيق + إيصال الإيداع مع طلب شحن المحفظة
--
--  * agent_documents.uploaded_by بقى يقبل NULL = التاجر رفعه بنفسه من التطبيق
--    (صورة البطاقة وش وضهر وقت التسجيل) — أي مستند من اللوحة لسه لازم يبقى عليه اسم الموظف.
--  * wallet_topup_receipts: صورة إيصال الإيداع/التحويل اللي التاجر بيرفقها مع طلب الشحن،
--    مشفرة جوه القاعدة (البناء على هوستنجر بيمسح public_html، فمفيش ملفات على الديسك).
--    جدول لوحده عشان قايمة الطلبات ما تسحبش الصور معاها.

ALTER TABLE agent_documents MODIFY uploaded_by INT UNSIGNED NULL;

CREATE TABLE IF NOT EXISTS wallet_topup_receipts (
  topup_id      INT UNSIGNED PRIMARY KEY,
  file_name     VARCHAR(160) NOT NULL,
  mime          VARCHAR(40) NOT NULL,
  size_bytes    INT UNSIGNED NOT NULL,
  sha256        BINARY(32) NOT NULL,
  content_enc   MEDIUMBLOB NOT NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_wtr_topup FOREIGN KEY (topup_id) REFERENCES wallet_topups(id)
) ENGINE=InnoDB;

-- "الوكيل" بقى اسمه "التاجر" في كل الواجهات: النصوص المتخزنة في القاعدة كمان
UPDATE risk_rules SET name_ar = REPLACE(name_ar, 'وكيل', 'تاجر') WHERE name_ar LIKE '%وكيل%';
UPDATE ledger_accounts SET name = REPLACE(name, 'محفظة وكيل', 'محفظة تاجر') WHERE owner_type = 'AGENT' AND name LIKE 'محفظة وكيل%';
