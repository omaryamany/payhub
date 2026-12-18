-- 011: رسوم على العميل بالبنود + إلغاء الرقم السري للعمليات + سجل تجهيز الكتالوج
--
-- الرسوم على العميل (service_fees):
--   كل خدمة ليها بنود (ضريبة قيمة مضافة، رسوم خدمة، ...)، كل بند نسبة من المبلغ أو مبلغ ثابت (أو الاتنين).
--   kind = TAX → بيتقيد في "ضرائب ورسوم مستحقة التوريد" (مش إيراد)، FEE → إيراد للشركة.
--   الحذف = is_active = 0 (مستخدم التطبيق ما عندوش DELETE).
--   الرسوم الثابتة القديمة (services.customer_fee) بتتنقل لبند "رسوم خدمة" والعمود بيتصفّر.
--
-- العملية بتحفظ الرسوم كما اتحسبت وقتها: customer_fee (الإجمالي) + fee_tax (جزء الضريبة) + fee_breakdown (البنود).
--
-- الرقم السري (PIN) اتلغى: "لازم يجهّز حسابه" بقت معتمدة على must_change_password
-- (كلمة سر مؤقتة لسه ما اتغيرتش) بدل وجود PIN.

CREATE TABLE IF NOT EXISTS service_fees (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  service_id  SMALLINT UNSIGNED NOT NULL,
  name_ar     VARCHAR(60) NOT NULL,
  kind        ENUM('TAX','FEE') NOT NULL DEFAULT 'FEE',
  fee_bp      INT UNSIGNED NOT NULL DEFAULT 0,          -- نسبة من المبلغ بالـ basis points (1400 = 14%)
  fee_fixed   BIGINT UNSIGNED NOT NULL DEFAULT 0,       -- مبلغ ثابت بالقرش
  sort_order  SMALLINT NOT NULL DEFAULT 0,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_by  INT UNSIGNED NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_fee_service (service_id, is_active, sort_order),
  CONSTRAINT fk_fee_service FOREIGN KEY (service_id) REFERENCES services(id),
  CONSTRAINT fk_fee_admin FOREIGN KEY (created_by) REFERENCES admin_users(id),
  CONSTRAINT chk_fee_value CHECK (fee_bp <= 5000 AND (fee_bp > 0 OR fee_fixed > 0))
) ENGINE=InnoDB;

INSERT INTO service_fees (service_id, name_ar, kind, fee_bp, fee_fixed, sort_order)
  SELECT id, 'رسوم خدمة', 'FEE', 0, customer_fee, 10 FROM services WHERE customer_fee > 0;
UPDATE services SET customer_fee = 0 WHERE customer_fee > 0;

ALTER TABLE transactions
  ADD COLUMN fee_tax BIGINT UNSIGNED NOT NULL DEFAULT 0 AFTER customer_fee,
  ADD COLUMN fee_breakdown JSON NULL AFTER fee_tax;

INSERT IGNORE INTO ledger_accounts (code, name, type, normal_side, owner_type, owner_id, allow_negative)
  VALUES ('SYS:TAX_PAYABLE', 'ضرائب ورسوم مستحقة التوريد', 'LIABILITY', 'C', 'SYSTEM', NULL, FALSE);

-- الوكيل لازم يغيّر كلمة السر المؤقتة قبل أي عملية
ALTER TABLE agents ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT TRUE AFTER pin_hash;
-- اللي عمل PIN قبل كده يبقى جهّز حسابه خلاص
UPDATE agents SET must_change_password = (pin_hash IS NULL);

-- بيانات الكتالوج اللي بيضيفها السيستم مرة واحدة (زي خدمات السوق المصري) — عشان ما تتضافش تاني لو الموظف غيّرها
CREATE TABLE IF NOT EXISTS catalog_seed_runs (
  name        VARCHAR(60) PRIMARY KEY,
  applied_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  added       JSON NULL
) ENGINE=InnoDB;
