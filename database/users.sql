-- =====================================================================
--  مستخدمي قاعدة البيانات بأقل صلاحيات (Least Privilege)
--  غيّر كلمات السر! ونفّذ الملف ده بحساب root مرة واحدة بس.
-- =====================================================================
USE payhub;

-- 1) مستخدم التطبيق: لا DROP ولا ALTER ولا GRANT. ولا DELETE إلا على جداول مؤقتة.
CREATE USER IF NOT EXISTS 'payhub_app'@'%' IDENTIFIED BY 'CHANGE_ME_app_password'
  REQUIRE SSL;  -- في التطوير المحلي ممكن تشيل REQUIRE SSL
GRANT SELECT, INSERT, UPDATE ON payhub.* TO 'payhub_app'@'%';
GRANT DELETE ON payhub.request_nonces TO 'payhub_app'@'%';
GRANT DELETE ON payhub.otp_challenges TO 'payhub_app'@'%';

-- 2) مستخدم التقارير/المراجعة: قراءة بس
CREATE USER IF NOT EXISTS 'payhub_readonly'@'%' IDENTIFIED BY 'CHANGE_ME_ro_password'
  REQUIRE SSL;
GRANT SELECT ON payhub.* TO 'payhub_readonly'@'%';

-- 3) مستخدم الـ migrations: يُستخدم وقت النشر فقط، مش من التطبيق
CREATE USER IF NOT EXISTS 'payhub_migrator'@'%' IDENTIFIED BY 'CHANGE_ME_migrator_password'
  REQUIRE SSL;
GRANT ALL PRIVILEGES ON payhub.* TO 'payhub_migrator'@'%';

FLUSH PRIVILEGES;
