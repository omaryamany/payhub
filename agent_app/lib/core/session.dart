import 'package:flutter/foundation.dart';

import '../config.dart';
import 'api_client.dart';
import 'device_identity.dart';
import 'models.dart';

enum SessionStage { loading, loggedOut, otp, setup, home }

/// حالة الدخول للتطبيق كله
class Session extends ChangeNotifier {
  Session._() {
    api.onSessionExpired = () {
      _stage = SessionStage.loggedOut;
      me = null;
      notifyListeners();
    };
  }
  static final instance = Session._();

  final api = ApiClient.instance;
  SessionStage _stage = SessionStage.loading;
  SessionStage get stage => _stage;
  Me? me;
  int? _challengeId;
  String? phoneHint;
  DateTime? _backgroundedAt;

  Future<void> bootstrap() async {
    final ok = await api.tryRestoreSession();
    if (ok) {
      try {
        await refreshMe();
        _stage = SessionStage.home;
      } on ApiException catch (e) {
        _stage = e.code == 'SETUP_REQUIRED' ? SessionStage.setup : SessionStage.loggedOut;
      }
    } else {
      _stage = SessionStage.loggedOut;
    }
    notifyListeners();
  }

  Future<void> login(String phone, String password) async {
    final device = await DeviceIdentity.load();
    final r = await api.postPublic('/agent/v1/auth/login', {
      'phone': phone,
      'password': password,
      'deviceUid': device.uid,
      'publicKey': device.publicKey,
      'appVersion': AppConfig.appVersion,
      ...await DeviceIdentity.describe(),
    });
    await _handleAuth(r);
  }

  Future<void> verifyOtp(String code) async {
    final device = await DeviceIdentity.load();
    final r = await api.postPublic('/agent/v1/auth/verify-otp', {
      'challengeId': _challengeId,
      'code': code,
      'deviceUid': device.uid,
    });
    await _handleAuth(r);
  }

  /// أول دخول: كلمة سر جديدة بدل المؤقتة (الرقم السري للعمليات اتلغى)
  Future<void> completeSetup(String newPassword) async {
    final r = await api.postSigned('/agent/v1/auth/setup', {'newPassword': newPassword});
    await _handleAuth(r);
  }

  Future<void> _handleAuth(Map<String, dynamic> r) async {
    switch (r['next']) {
      case 'OTP':
        _challengeId = (r['challengeId'] as num).toInt();
        phoneHint = r['phoneHint'] as String?;
        _stage = SessionStage.otp;
      case 'SETUP':
        api.setTokens(r['accessToken'] as String, r['refreshToken'] as String);
        _stage = SessionStage.setup;
      case 'HOME':
        api.setTokens(r['accessToken'] as String, r['refreshToken'] as String);
        await refreshMe();
        _stage = SessionStage.home;
    }
    notifyListeners();
  }

  Future<void> refreshMe() async {
    me = Me(await api.get('/agent/v1/me'));
    notifyListeners();
  }

  void backToLogin() {
    _stage = SessionStage.loggedOut;
    notifyListeners();
  }

  Future<void> logout() async {
    try {
      await api.post('/agent/v1/auth/logout', {});
    } catch (_) {}
    await api.clearTokens();
    me = null;
    _stage = SessionStage.loggedOut;
    notifyListeners();
  }

  // قفل تلقائي لو التطبيق فضل في الخلفية فترة طويلة
  void onPaused() => _backgroundedAt = DateTime.now();
  void onResumed() {
    final at = _backgroundedAt;
    _backgroundedAt = null;
    if (at != null && _stage == SessionStage.home && DateTime.now().difference(at) > AppConfig.backgroundLockAfter) {
      logout();
    }
  }
}
