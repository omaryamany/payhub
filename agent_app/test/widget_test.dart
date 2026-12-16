import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:payhub_agent/core/models.dart';
import 'package:payhub_agent/screens/pay_screen.dart';
import 'package:payhub_agent/screens/widgets.dart';
import 'package:payhub_agent/theme.dart';

Widget _app(Widget child) => MaterialApp(
      theme: buildTheme(),
      home: Directionality(textDirection: TextDirection.rtl, child: child),
    );

void main() {
  setUpAll(() => initializeDateFormatting('ar'));

  testWidgets('PIN pad returns the six digits typed', (tester) async {
    String? result;
    await tester.pumpWidget(_app(Builder(
      builder: (context) => Scaffold(
        body: TextButton(onPressed: () async => result = await askPin(context), child: const Text('open')),
      ),
    )));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    for (final d in ['4', '7', '1', '9', '0', '3']) {
      await tester.tap(find.text(d));
      await tester.pump();
    }
    await tester.pumpAndSettle();
    expect(result, '471903');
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
    expect(moneyShort(150000).contains('١٬٥٠٠') || moneyShort(150000).contains('1,500'), isTrue);
  });
}
