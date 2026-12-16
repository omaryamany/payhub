-- =====================================================================
--  بيانات أساسية: الأدوار، الحسابات المحاسبية للنظام، مزود تجريبي، خدمات أمثلة
--  ⚠️ العمولات والأكواد هنا أمثلة للتطوير فقط؛ القيم الحقيقية من عقد المزود.
--  أول مدير بيتعمل بالأمر:  npm run cli -- create-admin  (من مجلد backend)
-- =====================================================================
USE payhub;

INSERT INTO roles (id, code, name_ar, is_system) VALUES
  (1, 'SUPER_ADMIN', 'مدير النظام', TRUE),
  (2, 'FINANCE',     'المالية',     TRUE),
  (3, 'OPERATIONS',  'العمليات',    TRUE),
  (4, 'SUPPORT',     'الدعم الفني', TRUE),
  (5, 'AUDITOR',     'المراجعة',    TRUE);

-- SUPER_ADMIN: كل الصلاحيات
INSERT INTO role_permissions (role_id, permission) VALUES
  (1,'dashboard.view'),(1,'agents.view'),(1,'agents.create'),(1,'agents.update'),(1,'agents.kyc'),
  (1,'agents.view_pii'),(1,'devices.manage'),(1,'topups.view'),(1,'topups.request'),(1,'topups.approve'),
  (1,'providers.view'),(1,'providers.manage'),(1,'providers.fund_request'),(1,'providers.fund_approve'),
  (1,'services.view'),(1,'services.manage'),(1,'transactions.view'),(1,'transactions.resolve'),
  (1,'ledger.view'),(1,'audit.view'),(1,'admins.manage');

INSERT INTO role_permissions (role_id, permission) VALUES
  (2,'dashboard.view'),(2,'agents.view'),(2,'topups.view'),(2,'topups.request'),(2,'topups.approve'),
  (2,'providers.view'),(2,'providers.fund_request'),(2,'providers.fund_approve'),(2,'transactions.view'),
  (2,'ledger.view'),
  (3,'dashboard.view'),(3,'agents.view'),(3,'agents.create'),(3,'agents.update'),(3,'agents.kyc'),
  (3,'agents.view_pii'),(3,'devices.manage'),(3,'topups.view'),(3,'topups.request'),(3,'services.view'),
  (3,'transactions.view'),(3,'transactions.resolve'),
  (4,'dashboard.view'),(4,'agents.view'),(4,'transactions.view'),(4,'topups.view'),
  (5,'dashboard.view'),(5,'agents.view'),(5,'topups.view'),(5,'providers.view'),(5,'services.view'),
  (5,'transactions.view'),(5,'ledger.view'),(5,'audit.view');

INSERT INTO commission_tiers (id, code, name_ar) VALUES
  (1, 'STANDARD', 'عادي'),
  (2, 'GOLD',     'ذهبي');

-- حسابات النظام
INSERT INTO ledger_accounts (code, name, type, normal_side, owner_type, owner_id, allow_negative) VALUES
  ('SYS:BANK',                     'حسابات البنك للشركة',     'ASSET',     'D', 'SYSTEM', NULL, TRUE),
  ('SYS:HOLD',                     'مبالغ محجوزة لعمليات جارية', 'LIABILITY', 'C', 'SYSTEM', NULL, FALSE),
  ('SYS:COMMISSION_INCOME',        'إيراد العمولات من المزودين', 'INCOME',    'C', 'SYSTEM', NULL, FALSE),
  ('SYS:AGENT_COMMISSION_EXPENSE', 'عمولات الوكلاء',          'EXPENSE',   'D', 'SYSTEM', NULL, FALSE),
  ('SYS:ADJUSTMENTS',              'تسويات يدوية',            'EQUITY',    'C', 'SYSTEM', NULL, TRUE);

-- مزود تجريبي (Mock) للتطوير والاختبار
INSERT INTO providers (id, code, name, adapter, status, timeout_ms) VALUES
  (1, 'MOCK', 'مزود تجريبي', 'mock', 'ACTIVE', 8000);
INSERT INTO ledger_accounts (code, name, type, normal_side, owner_type, owner_id, allow_negative) VALUES
  ('PROVIDER_FLOAT:1', 'رصيد مقدم - مزود تجريبي', 'ASSET', 'D', 'PROVIDER', 1, TRUE);
-- ملحوظة: رصيد المزود عندنا "مرآة" لرصيدنا الحقيقي عنده؛ المصدر الأصلي هو المزود نفسه.
-- مسموح يبقى سالب في الدفاتر (عشان عملية نجحت عند المزود ما تتعلقش)، والنظام بينبه
-- لما الرصيد يقل عن low_float_alert، والتوجيه ما يبعتش لمزود رصيده مش كفاية.

INSERT INTO service_categories (id, code, name_ar, name_en, icon, sort_order) VALUES
  (1, 'MOBILE',    'شحن موبايل',        'Mobile top-up', 'phone',    1),
  (2, 'BILLS',     'فواتير موبايل وإنترنت', 'Bills',      'receipt',  2),
  (3, 'UTILITIES', 'كهرباء وغاز ومياه',  'Utilities',     'bolt',     3);

INSERT INTO services (id, code, category_id, name_ar, name_en, kind, requires_inquiry, input_label_ar, input_regex, min_amount, max_amount, sort_order) VALUES
  (1, 'VODAFONE_TOPUP',  1, 'شحن فودافون',   'Vodafone top-up',  'TOPUP', FALSE, 'رقم الموبايل', '^010[0-9]{8}$', 500, 500000, 1),
  (2, 'ETISALAT_TOPUP',  1, 'شحن اتصالات',   'e& top-up',        'TOPUP', FALSE, 'رقم الموبايل', '^011[0-9]{8}$', 500, 500000, 2),
  (3, 'ORANGE_TOPUP',    1, 'شحن أورنج',     'Orange top-up',    'TOPUP', FALSE, 'رقم الموبايل', '^012[0-9]{8}$', 500, 500000, 3),
  (4, 'WE_TOPUP',        1, 'شحن WE',        'WE top-up',        'TOPUP', FALSE, 'رقم الموبايل', '^015[0-9]{8}$', 500, 500000, 4),
  (5, 'WE_INTERNET',     2, 'فاتورة إنترنت WE', 'WE Internet bill', 'BILL', TRUE, 'رقم التليفون الأرضي', '^0[2-9][0-9]{7,8}$', 100, 2000000, 1),
  (6, 'ELECTRICITY_BILL',3, 'فاتورة كهرباء', 'Electricity bill', 'BILL',  TRUE,  'رقم العداد', '^[0-9]{8,16}$', 100, 5000000, 1);

-- عمولة المزود (أمثلة): شحن 1.5% — فواتير 2 جنيه ثابت
INSERT INTO provider_services (provider_id, service_id, provider_service_code, commission_bp, commission_fixed, priority) VALUES
  (1, 1, 'M-VF',   150, 0, 10), (1, 2, 'M-ET', 150, 0, 10), (1, 3, 'M-OR', 150, 0, 10), (1, 4, 'M-WE', 150, 0, 10),
  (1, 5, 'M-WEI',  0, 200, 10), (1, 6, 'M-ELEC', 0, 200, 10);

-- عمولة الوكيل حسب الشريحة: عادي 1% و 1 جنيه — ذهبي 1.2% و 1.5 جنيه
INSERT INTO tier_commissions (tier_id, service_id, agent_bp, agent_fixed) VALUES
  (1,1,100,0),(1,2,100,0),(1,3,100,0),(1,4,100,0),(1,5,0,100),(1,6,0,100),
  (2,1,120,0),(2,2,120,0),(2,3,120,0),(2,4,120,0),(2,5,0,150),(2,6,0,150);

-- هاش البداية لسلسلة الـ audit (genesis)
INSERT INTO audit_logs (actor_type, action, prev_hash, hash, metadata)
VALUES ('SYSTEM', 'system.genesis', UNHEX(REPEAT('00',32)), UNHEX(SHA2('genesis',256)), JSON_OBJECT('v',1));
