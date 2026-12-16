import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:payhub_agent/core/device_identity.dart';
import 'package:payhub_agent/core/models.dart';

/// متجه اختبار اتولّد بـ Node crypto (نفس اللي السيرفر بيتحقق بيه).
/// Ed25519 حتمي → نفس المفتاح + نفس الرسالة = نفس التوقيع بالظبط.
void main() {
  const seed = 7;
  const expectedPub = '6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw';
  const expectedSig = 'yVyt0wHNeZN5XX9uYbMbxAukmn/hbjdXEBe0WWDLkm28GGZuFLR02mQgjjGDF0PRDKpO9ynuKr7A4s9Nuv5aBA==';

  test('Ed25519 signature matches the server-side (Node) implementation', () async {
    final id = await DeviceIdentity.fromSeed('test-device', List.filled(32, seed));
    expect(id.publicKey, expectedPub);

    final body = jsonEncode({'serviceCode': 'VODAFONE_TOPUP', 'amount': 1000});
    final h = await id.signHeaders('POST', '/api/agent/v1/payments', body,
        ts: '1765000000000', nonce: '11111111-2222-4333-8444-555555555555');
    expect(h['x-signature'], expectedSig);
  });

  test('changing any byte of the body changes the signature', () async {
    final id = await DeviceIdentity.fromSeed('test-device', List.filled(32, seed));
    final h = await id.signHeaders('POST', '/api/agent/v1/payments', jsonEncode({'serviceCode': 'VODAFONE_TOPUP', 'amount': 100000}),
        ts: '1765000000000', nonce: '11111111-2222-4333-8444-555555555555');
    expect(h['x-signature'], isNot(expectedSig));
  });

  test('toPiasters parses money without floating-point errors', () {
    expect(toPiasters('10'), 1000);
    expect(toPiasters('10.5'), 1050);
    expect(toPiasters('0.29'), 29);
    expect(toPiasters('19,99'), 1999);
    expect(toPiasters('1.234'), isNull);
    expect(toPiasters('-5'), isNull);
    expect(toPiasters('abc'), isNull);
  });
}
