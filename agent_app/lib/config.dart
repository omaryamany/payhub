/// إعدادات وقت البناء (بتتحدد بـ --dart-define، مش متخزنة في الكود):
///
///   flutter build apk --release --obfuscate --split-debug-info=build/symbols \
///     --dart-define=API_BASE=https://api.example.com/api \
///     --dart-define=CERT_PINS=SHA256_HEX_1,SHA256_HEX_2
class AppConfig {
  static const apiBase = String.fromEnvironment('API_BASE', defaultValue: 'http://10.0.2.2:3000/api');

  /// بصمات SHA-256 لشهادات السيرفر المسموحة (Certificate Pinning).
  /// حط الشهادة الحالية + الاحتياطية عشان التجديد ما يقفلش التطبيق.
  static const _pins = String.fromEnvironment('CERT_PINS');
  static List<String> get certPins =>
      _pins.isEmpty ? const [] : _pins.split(',').map((e) => e.trim().toLowerCase()).toList();

  static const appVersion = '0.1.0';

  /// الخروج التلقائي لو التطبيق فضل في الخلفية المدة دي
  static const backgroundLockAfter = Duration(minutes: 5);

  static bool get isProductionBuild => const bool.fromEnvironment('dart.vm.product');
}
