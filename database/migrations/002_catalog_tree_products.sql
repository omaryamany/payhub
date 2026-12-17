-- 002: كتالوج شجري (قسم ← قسم فرعي) + فئات ثابتة للخدمات (كروت شحن، باقات، كروت ألعاب)
--
--  * service_categories.parent_id: القسم ممكن يبقى جوه قسم تاني (أقصى عمق 3 — بيتأكد منه الكود)
--  * services.pricing:
--      RANGE    = الوكيل بيكتب المبلغ بين min و max (شحن رصيد مفتوح)
--      PRODUCTS = الوكيل بيختار فئة من قايمة ثابتة (كارت 10/15/25 ج، باقة شهرية...)
--  * service_products: الفئات نفسها، وسعر كل فئة هو المبلغ اللي بيتخصم
--  * provider_products: كود الفئة عند كل مزود (لو مختلف عن كود الفئة عندنا)
--  * transactions.product_id + receipt_enc: الفئة اللي اتباعت، وبيانات الإيصال من المزود
--    (الرقم السري للكارت مثلًا) متشفرة — ما بتتخزنش نص صريح أبدًا

ALTER TABLE service_categories
  ADD COLUMN parent_id SMALLINT UNSIGNED NULL AFTER id,
  ADD COLUMN description_ar VARCHAR(255) NULL AFTER name_en,
  ADD CONSTRAINT fk_cat_parent FOREIGN KEY (parent_id) REFERENCES service_categories(id),
  ADD INDEX idx_cat_parent (parent_id, sort_order);

ALTER TABLE services
  ADD COLUMN pricing ENUM('RANGE','PRODUCTS') NOT NULL DEFAULT 'RANGE' AFTER kind,
  ADD COLUMN description_ar VARCHAR(255) NULL AFTER name_en;

CREATE TABLE IF NOT EXISTS service_products (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  service_id      SMALLINT UNSIGNED NOT NULL,
  code            VARCHAR(50) NOT NULL,
  name_ar         VARCHAR(120) NOT NULL,
  name_en         VARCHAR(120) NOT NULL,
  description_ar  VARCHAR(255) NULL,                 -- مثلًا: "صلاحية 30 يوم • 3000 ميجا"
  price           BIGINT UNSIGNED NOT NULL,          -- بالقرش: المبلغ اللي بيتخصم (قبل رسوم العميل)
  status          ENUM('ACTIVE','DISABLED') NOT NULL DEFAULT 'ACTIVE',
  sort_order      SMALLINT NOT NULL DEFAULT 0,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_product_code (service_id, code),
  INDEX idx_product_service (service_id, status, sort_order),
  CONSTRAINT fk_product_service FOREIGN KEY (service_id) REFERENCES services(id),
  CONSTRAINT chk_product_price CHECK (price > 0)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS provider_products (
  provider_id            SMALLINT UNSIGNED NOT NULL,
  product_id             INT UNSIGNED NOT NULL,
  provider_product_code  VARCHAR(80) NULL,          -- NULL = نفس كود الفئة عندنا
  PRIMARY KEY (provider_id, product_id),
  CONSTRAINT fk_pp_provider FOREIGN KEY (provider_id) REFERENCES providers(id),
  CONSTRAINT fk_pp_product FOREIGN KEY (product_id) REFERENCES service_products(id)
) ENGINE=InnoDB;

ALTER TABLE transactions
  ADD COLUMN product_id INT UNSIGNED NULL AFTER service_id,
  ADD COLUMN receipt_enc VARBINARY(2048) NULL AFTER inquiry_ref,
  ADD CONSTRAINT fk_tx_product FOREIGN KEY (product_id) REFERENCES service_products(id);
