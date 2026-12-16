import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart' as hash;
import 'package:cryptography/cryptography.dart';
import 'package:device_info_plus/device_info_plus.dart';
import 'package:flutter/foundation.dart' show TargetPlatform, defaultTargetPlatform, kIsWeb, visibleForTesting;
import 'package:uuid/uuid.dart';

import 'secure_store.dart';

/// هوية الجهاز:
///  - device UID عشوائي (مش IMEI ولا أي معرف حقيقي للجهاز — خصوصية)
///  - زوج مفاتيح Ed25519 بيتولد على الجهاز، والمفتاح الخاص ما بيخرجش منه أبدًا
///  - كل طلب مالي بيتوقع بالمفتاح الخاص، والسيرفر بيتحقق بالمفتاح العام
///    → لو حد سرق التوكن من غير الجهاز، ما يقدرش يعمل أي عملية
class DeviceIdentity {
  DeviceIdentity._(this.uid, this._keyPair, this.publicKey);

  final String uid;
  final SimpleKeyPair _keyPair;

  /// المفتاح العام base64url بدون padding (صيغة JWK اللي السيرفر مستنيها)
  final String publicKey;

  static final _algo = Ed25519();
  static DeviceIdentity? _cached;

  static Future<DeviceIdentity> load() async {
    if (_cached != null) return _cached!;
    final store = SecureStore.instance;
    var uid = await store.read(SecureStore.kDeviceUid);
    var seedB64 = await store.read(SecureStore.kDeviceSeed);
    if (uid == null || seedB64 == null) {
      uid = const Uuid().v4();
      final rnd = Random.secure();
      seedB64 = base64Encode(List<int>.generate(32, (_) => rnd.nextInt(256)));
      await store.write(SecureStore.kDeviceUid, uid);
      await store.write(SecureStore.kDeviceSeed, seedB64);
    }
    return _cached = await fromSeed(uid, base64Decode(seedB64));
  }

  @visibleForTesting
  static Future<DeviceIdentity> fromSeed(String uid, List<int> seed) async {
    final kp = await _algo.newKeyPairFromSeed(seed);
    final pub = await kp.extractPublicKey();
    return DeviceIdentity._(uid, kp, base64Url.encode(pub.bytes).replaceAll('=', ''));
  }

  /// نص الرسالة اللي بتتوقع — لازم يطابق السيرفر حرف بحرف (common/auth/guards.ts)
  static String signingMessage(String method, String path, String ts, String nonce, String body) =>
      '$method\n$path\n$ts\n$nonce\n${hash.sha256.convert(utf8.encode(body))}';

  /// التوقيع على: METHOD \n PATH \n TIMESTAMP \n NONCE \n SHA256(body)
  Future<Map<String, String>> signHeaders(String method, String path, String body,
      {@visibleForTesting String? ts, @visibleForTesting String? nonce}) async {
    ts ??= DateTime.now().millisecondsSinceEpoch.toString();
    nonce ??= const Uuid().v4();
    final message = utf8.encode(signingMessage(method, path, ts, nonce, body));
    final sig = await _algo.sign(message, keyPair: _keyPair);
    return {
      'x-timestamp': ts,
      'x-nonce': nonce,
      'x-signature': base64Encode(sig.bytes),
    };
  }

  static Future<Map<String, String>> describe() async {
    final info = DeviceInfoPlugin();
    try {
      if (kIsWeb) {
        final w = await info.webBrowserInfo;
        return {'model': 'متصفح ${w.browserName.name}', 'osVersion': 'Web'};
      }
      if (defaultTargetPlatform == TargetPlatform.android) {
        final a = await info.androidInfo;
        return {'model': '${a.manufacturer} ${a.model}', 'osVersion': 'Android ${a.version.release}'};
      }
      if (defaultTargetPlatform == TargetPlatform.iOS) {
        final i = await info.iosInfo;
        return {'model': i.modelName, 'osVersion': 'iOS ${i.systemVersion}'};
      }
    } catch (_) {}
    return {};
  }

  /// مسح هوية الجهاز (عند إلغاء ربط الجهاز)
  static Future<void> wipe() async {
    _cached = null;
    await SecureStore.instance.delete(SecureStore.kDeviceSeed);
    await SecureStore.instance.delete(SecureStore.kDeviceUid);
    await SecureStore.instance.delete(SecureStore.kRefreshToken);
  }
}
