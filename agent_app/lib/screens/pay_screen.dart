import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:uuid/uuid.dart';

import '../core/api_client.dart';
import '../core/models.dart';
import '../core/session.dart';
import 'widgets.dart';

/// تنفيذ خدمة: إدخال رقم العميل → (استعلام لو فاتورة) → المبلغ → تأكيد بالـ PIN → إيصال
class PayScreen extends StatefulWidget {
  const PayScreen({super.key, required this.service});
  final ServiceItem service;
  @override
  State<PayScreen> createState() => _PayScreenState();
}

class _PayScreenState extends State<PayScreen> {
  final _form = GlobalKey<FormState>();
  final _account = TextEditingController();
  final _amount = TextEditingController();
  Map<String, dynamic>? _inquiry;
  bool _busy = false;

  /// مفتاح العملية بيتولد مرة واحدة لكل محاولة دفع، ويتبعت هو نفسه لو حصل
  /// انقطاع وعدنا المحاولة → السيرفر يرجع نفس العملية بدل ما يخصم مرتين
  String? _idempotencyKey;

  ServiceItem get s => widget.service;

  Future<void> _inquire() async {
    if (!_form.currentState!.validate()) return;
    setState(() => _busy = true);
    try {
      final r = await Session.instance.api.postSigned('/agent/v1/inquiry', {'serviceCode': s.code, 'billingAccount': _account.text.trim()});
      setState(() => _inquiry = r);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  int? get _amountPiasters => s.requiresInquiry ? (_inquiry?['amountDue'] as num?)?.toInt() : toPiasters(_amount.text);

  Future<void> _pay() async {
    if (!_form.currentState!.validate()) return;
    final amount = _amountPiasters;
    if (amount == null) return;
    final total = amount + s.fee;
    final me = Session.instance.me;
    if (me != null && total > me.balance) {
      showError(context, ApiException(422, 'INSUFFICIENT_BALANCE', 'رصيد المحفظة مش كفاية'));
      return;
    }

    final confirmed = await _confirm(amount);
    if (confirmed != true || !mounted) return;
    final pin = await askPin(context);
    if (pin == null || !mounted) return;

    _idempotencyKey ??= const Uuid().v4();
    setState(() => _busy = true);
    try {
      final body = {
        'serviceCode': s.code,
        'billingAccount': _account.text.trim(),
        'amount': amount,
        'pin': pin,
        if (_inquiry != null) 'inquiryToken': _inquiry!['inquiryToken'],
      };
      Map<String, dynamic> r;
      try {
        r = await Session.instance.api.postSigned('/agent/v1/payments', body, headers: {'idempotency-key': _idempotencyKey!});
      } on ApiException catch (e) {
        if (!e.isNetwork) rethrow;
        // النت قطع: نعيد بنفس المفتاح مرة واحدة (آمن — مفيش خصم مزدوج)
        await Future<void>.delayed(const Duration(seconds: 2));
        r = await Session.instance.api.postSigned('/agent/v1/payments', body, headers: {'idempotency-key': _idempotencyKey!});
      }
      _idempotencyKey = null;
      try { await Session.instance.refreshMe(); } catch (_) {}
      if (!mounted) return;
      await Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => ReceiptScreen(tx: TxView(r))));
    } on ApiException catch (e) {
      // خطأ نهائي من السيرفر (مش شبكة) = العملية ما اتعملتش → مفتاح جديد للمحاولة الجاية
      if (!e.isNetwork) _idempotencyKey = null;
      if (mounted) {
        showError(context, e.isNetwork
            ? ApiException(0, 'NETWORK', 'مش متأكدين العملية تمت ولا لأ. راجع "العمليات" قبل ما تحاول تاني.')
            : e);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<bool?> _confirm(int amount) {
    return showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('تأكيد العملية'),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          _row('الخدمة', s.name),
          _row(s.inputLabel, _account.text, ltr: true),
          if (_inquiry?['customerName'] != null) _row('اسم العميل', _inquiry!['customerName'] as String),
          _row('المبلغ', money(amount)),
          if (s.fee > 0) _row('رسوم الخدمة', money(s.fee)),
          const Divider(),
          _row('الإجمالي من العميل', money(amount + s.fee), bold: true),
          _row('عمولتك', money(s.commissionFor(amount))),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('إلغاء')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('تأكيد')),
        ],
      ),
    );
  }

  Widget _row(String k, String v, {bool ltr = false, bool bold = false}) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 3),
        child: Row(children: [
          Expanded(child: Text(k, style: const TextStyle(color: Colors.black54))),
          Text(v, textDirection: ltr ? TextDirection.ltr : null, style: TextStyle(fontWeight: bold ? FontWeight.bold : FontWeight.w500)),
        ]),
      );

  @override
  Widget build(BuildContext context) {
    final needsInquiry = s.requiresInquiry && _inquiry == null;
    return Scaffold(
      appBar: AppBar(title: Text(s.name)),
      body: Form(
        key: _form,
        child: ListView(padding: const EdgeInsets.all(20), children: [
          TextFormField(
            controller: _account,
            enabled: _inquiry == null,
            keyboardType: TextInputType.number,
            textDirection: TextDirection.ltr,
            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
            decoration: InputDecoration(labelText: s.inputLabel, prefixIcon: const Icon(Icons.numbers)),
            validator: (v) => s.inputRegex.hasMatch(v?.trim() ?? '') ? null : '${s.inputLabel} غير صحيح',
          ),
          const SizedBox(height: 16),
          if (s.requiresInquiry && _inquiry != null) _InquiryCard(inquiry: _inquiry!, onReset: () => setState(() => _inquiry = null)),
          if (!s.requiresInquiry) ...[
            TextFormField(
              controller: _amount,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              textDirection: TextDirection.ltr,
              decoration: InputDecoration(labelText: 'المبلغ (ج.م)', helperText: 'من ${money(s.minAmount)} إلى ${money(s.maxAmount)}'),
              validator: (v) {
                final p = toPiasters(v ?? '');
                if (p == null) return 'مبلغ غير صحيح';
                if (p < s.minAmount || p > s.maxAmount) return 'المبلغ خارج الحدود';
                return null;
              },
            ),
            const SizedBox(height: 8),
            Wrap(spacing: 8, children: [10, 20, 50, 100, 200].map((v) => ActionChip(label: Text('$v ج'), onPressed: () => _amount.text = '$v')).toList()),
          ],
          const SizedBox(height: 24),
          LoadingButton(label: needsInquiry ? 'استعلام عن الفاتورة' : 'دفع', busy: _busy, onPressed: needsInquiry ? _inquire : _pay),
        ]),
      ),
    );
  }
}

class _InquiryCard extends StatelessWidget {
  const _InquiryCard({required this.inquiry, required this.onReset});
  final Map<String, dynamic> inquiry;
  final VoidCallback onReset;
  @override
  Widget build(BuildContext context) => Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Text('الفاتورة المستحقة', style: TextStyle(color: Colors.black54)),
            Text(money(inquiry['amountDue'] as num), style: const TextStyle(fontSize: 26, fontWeight: FontWeight.bold, color: brand)),
            if (inquiry['customerName'] != null) Text('العميل: ${inquiry['customerName']}'),
            if (inquiry['dueDate'] != null) Text('تاريخ الاستحقاق: ${inquiry['dueDate']}'),
            Align(alignment: AlignmentDirectional.centerEnd, child: TextButton(onPressed: onReset, child: const Text('رقم تاني'))),
          ]),
        ),
      );
}

class ReceiptScreen extends StatelessWidget {
  const ReceiptScreen({super.key, required this.tx});
  final TxView tx;

  @override
  Widget build(BuildContext context) {
    final (icon, color, title) = switch (tx.status) {
      'SUCCESS' => (Icons.check_circle, goodColor, 'العملية تمت بنجاح'),
      'FAILED' => (Icons.cancel, badColor, 'العملية فشلت — المبلغ رجع لمحفظتك'),
      _ => (Icons.hourglass_top, warnColor, 'العملية قيد التأكيد مع المزود'),
    };
    Widget row(String k, String v, {bool ltr = false}) => Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Row(children: [Expanded(child: Text(k, style: const TextStyle(color: Colors.black54))), Text(v, textDirection: ltr ? TextDirection.ltr : null)]),
        );
    return Scaffold(
      appBar: AppBar(title: const Text('الإيصال')),
      body: ListView(padding: const EdgeInsets.all(20), children: [
        Icon(icon, size: 72, color: color),
        const SizedBox(height: 8),
        Text(title, textAlign: TextAlign.center, style: TextStyle(fontSize: 18, color: color, fontWeight: FontWeight.bold)),
        if (tx.status == 'PENDING')
          const Padding(
            padding: EdgeInsets.only(top: 8),
            child: Text('ما تكررش العملية. النظام بيتابع مع المزود تلقائيًا، ولو فشلت المبلغ هيرجع لمحفظتك.', textAlign: TextAlign.center),
          ),
        const SizedBox(height: 20),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(children: [
              row('رقم العملية', tx.ref, ltr: true),
              row('الخدمة', tx.serviceName),
              row('رقم العميل', tx.account, ltr: true),
              row('المبلغ', money(tx.amount)),
              if (tx.fee > 0) row('الرسوم', money(tx.fee)),
              row('الإجمالي', money(tx.total)),
              if (tx.providerRef != null) row('مرجع المزود', tx.providerRef!, ltr: true),
              row('التاريخ', dateText(tx.createdAt)),
              if (tx.shopName != null) row('الوكيل', '${tx.shopName} (${tx.agentCode})'),
            ]),
          ),
        ),
        const SizedBox(height: 16),
        OutlinedButton.icon(onPressed: () => Navigator.pop(context), icon: const Icon(Icons.home), label: const Text('الرئيسية')),
      ]),
    );
  }
}
