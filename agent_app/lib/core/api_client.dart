import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart' as hash;
import 'package:dio/dio.dart';
import 'package:dio/io.dart';

import '../config.dart';
import 'device_identity.dart';
import 'secure_store.dart';

class ApiException implements Exception {
  ApiException(this.status, this.code, this.message, [this.details = const {}]);
  final int status;
  final String code;
  final String message;
  final Map<String, dynamic> details;

  /// الطلب ما وصلش أو الرد ما رجعش — النتيجة غير معروفة (لازم إعادة المحاولة بنفس مفتاح العملية)
  bool get isNetwork => status == 0;

  @override
  String toString() => message;
}

/// عميل الـ API:
///  - Certificate pinning (لو البصمات متحددة وقت البناء)
///  - الـ access token في الذاكرة بس، والـ refresh token في التخزين المشفر
///  - تجديد التوكن تلقائيًا مرة واحدة عند 401
///  - طلبات موقّعة بمفتاح الجهاز للعمليات المالية
class ApiClient {
  ApiClient._() {
    _dio = Dio(BaseOptions(
      baseUrl: AppConfig.apiBase,
      connectTimeout: const Duration(seconds: 10),
      receiveTimeout: const Duration(seconds: 45),
      sendTimeout: const Duration(seconds: 15),
      validateStatus: (_) => true,
      responseType: ResponseType.plain,
    ));
    _dio.httpClientAdapter = IOHttpClientAdapter(
      createHttpClient: () => HttpClient()..badCertificateCallback = (_, _, _) => false,
      validateCertificate: (cert, host, port) {
        final pins = AppConfig.certPins;
        if (pins.isEmpty) return !AppConfig.isProductionBuild || AppConfig.apiBase.startsWith('https://');
        if (cert == null) return false;
        return pins.contains(hash.sha256.convert(cert.der).toString());
      },
    );
  }

  static final instance = ApiClient._();
  late final Dio _dio;

  String? _accessToken;
  Future<bool>? _refreshing;
  void Function()? onSessionExpired;

  bool get hasSession => _accessToken != null;

  void setTokens(String access, String refresh) {
    _accessToken = access;
    SecureStore.instance.write(SecureStore.kRefreshToken, refresh);
  }

  Future<void> clearTokens() async {
    _accessToken = null;
    await SecureStore.instance.delete(SecureStore.kRefreshToken);
  }

  // ------------------------------------------------------------------ public
  Future<Map<String, dynamic>> get(String path) => _send('GET', path);

  /// طلب بدون تسجيل دخول (login / otp / refresh)
  Future<Map<String, dynamic>> postPublic(String path, Map<String, dynamic> body) =>
      _send('POST', path, body: body, auth: false);

  Future<Map<String, dynamic>> post(String path, Map<String, dynamic> body) =>
      _send('POST', path, body: body);

  /// طلب موقّع بمفتاح الجهاز (الدفع، الاستعلام، شحن المحفظة، تغيير الـ PIN)
  Future<Map<String, dynamic>> postSigned(String path, Map<String, dynamic> body, {Map<String, String>? headers}) =>
      _send('POST', path, body: body, signed: true, extraHeaders: headers);

  Future<bool> tryRestoreSession() async {
    final rt = await SecureStore.instance.read(SecureStore.kRefreshToken);
    if (rt == null) return false;
    return _refresh();
  }

  // ------------------------------------------------------------------ internals
  Future<Map<String, dynamic>> _send(
    String method,
    String path, {
    Map<String, dynamic>? body,
    bool auth = true,
    bool signed = false,
    Map<String, String>? extraHeaders,
    bool retried = false,
  }) async {
    final device = await DeviceIdentity.load();
    final raw = body == null ? null : jsonEncode(body);
    final headers = <String, String>{
      'x-device-id': device.uid,
      if (auth && _accessToken != null) 'authorization': 'Bearer $_accessToken',
      ...?extraHeaders,
    };
    if (signed) {
      final fullPath = Uri.parse('${AppConfig.apiBase}$path').path;
      headers.addAll(await device.signHeaders(method, fullPath, raw ?? ''));
    }

    Response<String> res;
    try {
      res = await _dio.request<String>(
        path,
        data: raw,
        options: Options(method: method, headers: headers, contentType: raw == null ? null : 'application/json'),
      );
    } on DioException {
      throw ApiException(0, 'NETWORK', 'مفيش اتصال بالإنترنت أو السيرفر مش بيرد');
    }

    final status = res.statusCode ?? 0;
    final data = (res.data == null || res.data!.isEmpty) ? <String, dynamic>{} : jsonDecode(res.data!) as Map<String, dynamic>;

    if (status == 401 && auth && !retried && _accessToken != null && (data['error']?['code'] == 'UNAUTHORIZED')) {
      if (await _refresh()) {
        return _send(method, path, body: body, auth: auth, signed: signed, extraHeaders: extraHeaders, retried: true);
      }
    }
    if (status >= 200 && status < 300) return data;

    final err = (data['error'] as Map<String, dynamic>?) ?? {};
    if (status == 401 && auth && err['code'] == 'UNAUTHORIZED') {
      await clearTokens();
      onSessionExpired?.call();
    }
    throw ApiException(status, err['code']?.toString() ?? 'ERROR', err['message']?.toString() ?? 'حصل خطأ', err);
  }

  Future<bool> _refresh() {
    return _refreshing ??= () async {
      try {
        final rt = await SecureStore.instance.read(SecureStore.kRefreshToken);
        if (rt == null) return false;
        final device = await DeviceIdentity.load();
        final r = await _send('POST', '/agent/v1/auth/refresh', body: {'refreshToken': rt, 'deviceUid': device.uid}, auth: false);
        setTokens(r['accessToken'] as String, r['refreshToken'] as String);
        return true;
      } catch (_) {
        await clearTokens();
        return false;
      } finally {
        Future.microtask(() => _refreshing = null);
      }
    }();
  }
}
