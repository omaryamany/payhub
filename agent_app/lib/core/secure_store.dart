import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// تخزين مشفر:
///  - Android: Keystore (AES-GCM) — البيانات مربوطة بالجهاز ومش بتتعمل لها backup
///  - iOS: Keychain بإتاحة "unlocked this device only" (مش بتتنقل لجهاز تاني في الـ backup)
class SecureStore {
  SecureStore._();
  static final instance = SecureStore._();

  final _s = const FlutterSecureStorage(
    aOptions: AndroidOptions(),
    iOptions: IOSOptions(accessibility: KeychainAccessibility.unlocked_this_device),
  );

  static const kDeviceUid = 'device_uid';
  static const kDeviceSeed = 'device_ed25519_seed';
  static const kRefreshToken = 'refresh_token';

  Future<String?> read(String key) => _s.read(key: key);
  Future<void> write(String key, String value) => _s.write(key: key, value: value);
  Future<void> delete(String key) => _s.delete(key: key);
}
