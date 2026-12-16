import 'dart:io';

import 'package:crypto/crypto.dart' as hash;
import 'package:dio/dio.dart';
import 'package:dio/io.dart';

import '../config.dart';

/// على الموبايل: Certificate pinning لو البصمات متحددة وقت البناء
void configureAdapter(Dio dio) {
  dio.httpClientAdapter = IOHttpClientAdapter(
    createHttpClient: () =>
        HttpClient()..badCertificateCallback = (_, _, _) => false,
    validateCertificate: (cert, host, port) {
      final pins = AppConfig.certPins;
      if (pins.isEmpty) {
        return !AppConfig.isProductionBuild ||
            AppConfig.apiBase.startsWith('https://');
      }
      if (cert == null) return false;
      return pins.contains(hash.sha256.convert(cert.der).toString());
    },
  );
}
