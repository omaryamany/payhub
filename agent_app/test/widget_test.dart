import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:payhub_agent/core/models.dart';
import 'package:payhub_agent/screens/pay_screen.dart';
import 'package:payhub_agent/theme.dart';

Widget _app(Widget child) => MaterialApp(
      theme: buildTheme(),
      home: Directionality(textDirection: TextDirection.rtl, child: child),
    );

void main() {
  setUpAll(() => initializeDateFormatting('ar'));

  test('customer fees follow the server formula (rounded percent + fixed)', () {
    final s = ServiceItem({
      'code': 'NORTH_CAIRO_ELEC', 'name': 'كهرباء', 'kind': 'BILL', 'pricing': 'AMOUNT',
      'requiresInquiry': true, 'inputLabel': 'رقم العداد', 'inputRegex': '.*',
      'minAmount': 100, 'maxAmount': 5000000, 'fee': 0,
      'commission': {'bp': 0, 'fixed': 200},
      'fees': [
        {'name': 'رسوم الخدمة', 'kind': 'FEE', 'bp': 0, 'fixed': 350},
        {'name': 'ضريبة القيمة المضافة', 'kind': 'TAX', 'bp': 1400, 'fixed': 0},
      ],
    });
    // 14% من 123.45 ج = 17.283 ← 17.28 ج
    expect(s.feeLinesFor(12345).map((l) => l.amount).toList(), [350, 1728]);
    expect(s.feeFor(12345), 2078);
    // البند اللي قيمته صفر ما يظهرش
    expect(s.feeLinesFor(0).length, 1);
  });

  test('old servers without fee lines fall back to the flat fee', () {
    final s = ServiceItem({'code': 'X', 'name': 'x', 'kind': 'BILL', 'pricing': 'AMOUNT', 'fee': 300, 'commission': {'bp': 0, 'fixed': 0}});
    expect(s.feeFor(10000), 300);
    expect(s.feeLinesFor(10000).single.name, 'رسوم الخدمة');
  });

  testWidgets('failed receipt tells the merchant the money came back', (tester) async {
    final tx = TxView({
      'ref': 'TX-1',
      'status': 'FAILED',
      'service': {'code': 'VODAFONE_TOPUP', 'name': 'شحن فودافون'},
      'account': '01012345678',
      'amount': 5000,
      'fee': 0,
      'total': 5000,
      'commission': 0,
      'providerRef': null,
      'createdAt': '2026-12-16T10:00:00.000Z',
    });
    await tester.pumpWidget(_app(ReceiptScreen(tx: tx)));
    expect(find.text('العملية فشلت'), findsOneWidget);
    expect(find.text('المبلغ رجع لمحفظتك بالكامل.'), findsOneWidget);
    expect(find.text('عمولتك'), findsNothing);
  });

  test('money helpers', () {
    expect(toPiasters('12.5'), 1250);
    expect(moneyShort(150000), '1,500 ج');
    expect(money(123456), '1,234.56 ج.م');
  });
}
