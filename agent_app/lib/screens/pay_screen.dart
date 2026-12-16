import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:share_plus/share_plus.dart';
import 'package:uuid/uuid.dart';

import '../core/api_client.dart';
import '../core/catalog_store.dart';
import '../core/models.dart';
import '../core/session.dart';
import '../theme.dart';
import 'widgets.dart';

/// تنفيذ خدمة: رقم العميل → (استعلام لو فاتورة) → المبلغ → مراجعة → PIN → إيصال
class PayScreen extends StatefulWidget {
  const PayScreen({super.key, required this.service, this.account});
  final ServiceItem service;
  final String? account;
  @override
  State<PayScreen> createState() => _PayScreenState();
}

class _PayScreenState extends State<PayScreen> {
  final _form = GlobalKey<FormState>();
  late final _account = TextEditingController(text: widget.account);
  final _amount = TextEditingController();
  Map<String, dynamic>? _inquiry;
  bool _busy = false;

  /// مفتاح العملية بيتولد مرة واحدة لكل محاولة دفع، ويتبعت هو نفسه لو حصل
  /// انقطاع وعدنا المحاولة → السيرفر يرجع نفس العملية بدل ما يخصم مرتين
  String? _idempotencyKey;

  ServiceItem get s => widget.service;

  @override
  void initState() {
    super.initState();
    _amount.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _account.dispose();
    _amount.dispose();
    super.dispose();
  }

  String get _kindLabel => switch (s.kind) { 'BILL' => 'دفع فاتورة', 'VOUCHER' => 'كارت شحن', _ => 'شحن رصيد' };

  String get _commissionLabel {
    if (s.commissionBp > 0) {
      final pct = s.commissionBp / 100;
      return 'عمولتك ${pct.toStringAsFixed(s.commissionBp % 100 == 0 ? 0 : 1)}٪${s.commissionFixed > 0 ? ' + ${money(s.commissionFixed)}' : ''}';
    }
    return s.commissionFixed > 0 ? 'عمولتك ${money(s.commissionFixed)}' : '';
  }

  /// المبالغ السريعة اللي تقع جوه حدود الخدمة
  List<int> get _presets {
    const all = [10, 20, 50, 100, 200, 500, 1000];
    return all.where((v) => v * 100 >= s.minAmount && v * 100 <= s.maxAmount).take(6).toList();
  }

  int? get _amountPiasters => s.requiresInquiry ? (_inquiry?['amountDue'] as num?)?.toInt() : toPiasters(_amount.text);

  bool get _amountValid {
    final a = _amountPiasters;
    return a != null && a >= s.minAmount && a <= s.maxAmount;
  }

  Future<void> _inquire() async {
    if (!_form.currentState!.validate()) return;
    FocusScope.of(context).unfocus();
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

  Future<void> _review() async {
    if (!_form.currentState!.validate()) return;
    FocusScope.of(context).unfocus();
    final amount = _amountPiasters;
    if (amount == null) return;
    final total = amount + s.fee;
    final me = Session.instance.me;
    if (me != null && total > me.balance) {
      return showErrorText(context, 'رصيد المحفظة مش كفاية — محتاج ${money(total)} ورصيدك ${money(me.balance)}');
    }
    if (me != null && amount > me.perTxnLimit) {
      return showErrorText(context, 'المبلغ أكبر من حد العملية الواحدة (${money(me.perTxnLimit)})');
    }
    final ok = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (_) => _ConfirmSheet(
        service: s,
        account: _account.text.trim(),
        customer: _inquiry?['customerName'] as String?,
        amount: amount,
      ),
    );
    if (ok != true || !mounted) return;
    final pin = await askPin(context, title: 'أدخل الرقم السري', subtitle: 'لتأكيد دفع ${money(total)}');
    if (pin == null || !mounted) return;
    await _pay(amount, pin);
  }

  Future<void> _pay(int amount, String pin) async {
    _idempotencyKey ??= const Uuid().v4();
    setState(() => _busy = true);
    _showProcessing();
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
      dataChanged.value++;
      try {
        await Session.instance.refreshMe();
      } catch (_) {}
      if (!mounted) return;
      Navigator.pop(context); // شاشة الانتظار
      await Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => ReceiptScreen(tx: TxView(r))));
    } on ApiException catch (e) {
      // خطأ نهائي من السيرفر (مش شبكة) = العملية ما اتعملتش → مفتاح جديد للمحاولة الجاية
      if (!e.isNetwork) _idempotencyKey = null;
      if (mounted) {
        Navigator.pop(context);
        showErrorText(context, e.isNetwork ? 'مش متأكدين العملية تمت ولا لأ. راجع "العمليات" قبل ما تحاول تاني.' : e.message);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _showProcessing() {
    showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (_) => const PopScope(
        canPop: false,
        child: Dialog(
          child: Padding(
            padding: EdgeInsets.symmetric(vertical: 28, horizontal: 24),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              SizedBox(width: 44, height: 44, child: CircularProgressIndicator(strokeWidth: 3)),
              SizedBox(height: 18),
              Text('جاري تنفيذ العملية…', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
              SizedBox(height: 4),
              Text('ما تقفلش التطبيق', style: TextStyle(color: AppColors.text2)),
            ]),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final needsInquiry = s.requiresInquiry && _inquiry == null;
    final amount = _amountPiasters;
    return Scaffold(
      appBar: AppBar(title: Text(_kindLabel)),
      body: Form(
        key: _form,
        child: ListView(padding: const EdgeInsets.only(top: 4, bottom: 24), children: [
          Panel(
            child: Row(children: [
              ServiceAvatar(code: s.code, kind: s.kind, size: 52),
              const SizedBox(width: 14),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(s.name, style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700)),
                  if (_commissionLabel.isNotEmpty)
                    Text(_commissionLabel, style: const TextStyle(color: goodColor, fontSize: 13, fontWeight: FontWeight.w600)),
                ]),
              ),
            ]),
          ),
          const SizedBox(height: 16),
          Padding(
            padding: AppSpace.page,
            child: TextFormField(
              controller: _account,
              enabled: _inquiry == null && !_busy,
              autofocus: widget.account == null,
              keyboardType: TextInputType.number,
              textDirection: TextDirection.ltr,
              textAlign: TextAlign.center,
              style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700, letterSpacing: 1.5),
              inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(30)],
              decoration: InputDecoration(
                labelText: s.inputLabel,
                floatingLabelAlignment: FloatingLabelAlignment.center,
                prefixIcon: const Icon(Icons.dialpad_rounded),
                suffixIcon: _inquiry == null
                    ? IconButton(
                        tooltip: 'لصق',
                        icon: const Icon(Icons.content_paste_rounded),
                        onPressed: () async {
                          final d = await Clipboard.getData(Clipboard.kTextPlain);
                          final digits = (d?.text ?? '').replaceAll(RegExp(r'[^0-9]'), '');
                          if (digits.isNotEmpty) _account.text = digits;
                        },
                      )
                    : null,
              ),
              validator: (v) => s.inputRegex.hasMatch(v?.trim() ?? '') ? null : '${s.inputLabel} غير صحيح',
            ),
          ),
          const SizedBox(height: 16),
          if (s.requiresInquiry && _inquiry != null)
            _InquiryCard(inquiry: _inquiry!, onReset: () => setState(() => _inquiry = null)),
          if (s.requiresInquiry && _inquiry == null)
            const Padding(
              padding: EdgeInsets.symmetric(horizontal: 20),
              child: Text('اكتب الرقم واضغط "استعلام" عشان نجيب قيمة الفاتورة واسم العميل.', style: TextStyle(color: AppColors.text2, fontSize: 13)),
            ),
          if (!s.requiresInquiry) ...[
            Padding(
              padding: AppSpace.page,
              child: TextFormField(
                controller: _amount,
                enabled: !_busy,
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                textDirection: TextDirection.ltr,
                textAlign: TextAlign.center,
                style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700),
                inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9.]')), LengthLimitingTextInputFormatter(9)],
                decoration: InputDecoration(
                  labelText: 'المبلغ',
                  floatingLabelAlignment: FloatingLabelAlignment.center,
                  suffixText: 'ج.م',
                  suffixStyle: const TextStyle(fontSize: 15, color: AppColors.text2),
                  helperText: 'من ${moneyShort(s.minAmount)} لحد ${moneyShort(s.maxAmount)}',
                ),
                validator: (v) {
                  final p = toPiasters(v ?? '');
                  if (p == null) return 'اكتب مبلغ صحيح';
                  if (p < s.minAmount || p > s.maxAmount) return 'المبلغ لازم يكون من ${moneyShort(s.minAmount)} لحد ${moneyShort(s.maxAmount)}';
                  return null;
                },
              ),
            ),
            const SizedBox(height: 10),
            Padding(
              padding: AppSpace.page,
              child: Wrap(spacing: 8, runSpacing: 8, alignment: WrapAlignment.center, children: [
                for (final v in _presets)
                  ChoiceChip(
                    label: Text('$v ج'),
                    showCheckmark: false,
                    selected: _amount.text == '$v',
                    onSelected: (_) => _amount.text = '$v',
                  ),
              ]),
            ),
          ],
          if (_amountValid && amount != null) ...[
            const SizedBox(height: 16),
            Panel(
              child: Column(children: [
                KV('المبلغ', money(amount)),
                if (s.fee > 0) KV('رسوم الخدمة', money(s.fee)),
                const DashedDivider(),
                KV('تحصّل من العميل', money(amount + s.fee), bold: true),
                KV('عمولتك', '+ ${money(s.commissionFor(amount))}', color: goodColor),
              ]),
            ),
          ],
        ]),
      ),
      bottomNavigationBar: SafeArea(
        child: Container(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
          decoration: const BoxDecoration(color: AppColors.surface, border: Border(top: BorderSide(color: AppColors.border))),
          child: ListenableBuilder(
            listenable: Session.instance,
            builder: (_, _) {
              final me = Session.instance.me;
              return Column(mainAxisSize: MainAxisSize.min, children: [
                if (me != null)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: Text('رصيدك ${money(me.balance)}', style: const TextStyle(fontSize: 12.5, color: AppColors.text2)),
                  ),
                LoadingButton(
                  label: needsInquiry ? 'استعلام' : 'متابعة',
                  icon: needsInquiry ? Icons.search_rounded : Icons.arrow_back_rounded,
                  busy: _busy,
                  onPressed: needsInquiry ? _inquire : _review,
                ),
              ]);
            },
          ),
        ),
      ),
    );
  }
}

class _InquiryCard extends StatelessWidget {
  const _InquiryCard({required this.inquiry, required this.onReset});
  final Map<String, dynamic> inquiry;
  final VoidCallback onReset;
  @override
  Widget build(BuildContext context) => Panel(
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            const Icon(Icons.description_outlined, color: brand, size: 20),
            const SizedBox(width: 8),
            const Expanded(child: Text('الفاتورة المستحقة', style: TextStyle(fontWeight: FontWeight.w700))),
            TextButton(onPressed: onReset, child: const Text('تغيير الرقم')),
          ]),
          Text(money(inquiry['amountDue'] as num), style: const TextStyle(fontSize: 28, fontWeight: FontWeight.w700, color: brand)),
          const SizedBox(height: 6),
          if (inquiry['customerName'] != null) KV('اسم العميل', inquiry['customerName'] as String),
          if (inquiry['dueDate'] != null) KV('تاريخ الاستحقاق', inquiry['dueDate'] as String, ltr: true),
        ]),
      );
}

/// مراجعة قبل الدفع — آخر فرصة للتاجر يتأكد من الرقم والمبلغ
class _ConfirmSheet extends StatelessWidget {
  const _ConfirmSheet({required this.service, required this.account, required this.amount, this.customer});
  final ServiceItem service;
  final String account;
  final String? customer;
  final int amount;

  @override
  Widget build(BuildContext context) {
    final total = amount + service.fee;
    final me = Session.instance.me;
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 16),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Text('راجع العملية', textAlign: TextAlign.center, style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
          const SizedBox(height: 16),
          Row(children: [
            ServiceAvatar(code: service.code, kind: service.kind, size: 44),
            const SizedBox(width: 12),
            Expanded(child: Text(service.name, style: const TextStyle(fontWeight: FontWeight.w700))),
          ]),
          const SizedBox(height: 12),
          Container(
            padding: const EdgeInsets.symmetric(vertical: 14),
            decoration: BoxDecoration(color: AppColors.bg, borderRadius: BorderRadius.circular(14)),
            child: Column(children: [
              Text(service.inputLabel, style: const TextStyle(color: AppColors.text2, fontSize: 12.5)),
              Text(account, textDirection: TextDirection.ltr, style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w700, letterSpacing: 1.5)),
              if (customer != null) Text(customer!, style: const TextStyle(color: AppColors.text2)),
            ]),
          ),
          const SizedBox(height: 8),
          KV('المبلغ', money(amount)),
          if (service.fee > 0) KV('رسوم الخدمة', money(service.fee)),
          KV('عمولتك', '+ ${money(service.commissionFor(amount))}', color: goodColor),
          const DashedDivider(),
          KV('الإجمالي (يتخصم من محفظتك)', money(total), bold: true),
          if (me != null) KV('رصيدك بعد العملية', money(me.balance - total + service.commissionFor(amount))),
          const SizedBox(height: 16),
          FilledButton.icon(onPressed: () => Navigator.pop(context, true), icon: const Icon(Icons.lock_rounded, size: 19), label: const Text('تأكيد ودفع')),
          const SizedBox(height: 8),
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('رجوع وتعديل')),
        ]),
      ),
    );
  }
}

// ======================================================================= receipt
class ReceiptScreen extends StatelessWidget {
  const ReceiptScreen({super.key, required this.tx, this.fromHistory = false});
  final TxView tx;
  final bool fromHistory;

  String _shareText() {
    final status = switch (tx.status) { 'SUCCESS' => 'ناجحة ✅', 'FAILED' => 'فاشلة ❌', _ => 'قيد التأكيد ⏳' };
    return [
      'إيصال PayHub',
      if (tx.shopName != null) 'الوكيل: ${tx.shopName}',
      'الخدمة: ${tx.serviceName}',
      'رقم العميل: ${tx.account}',
      'المبلغ: ${money(tx.amount)}',
      if (tx.fee > 0) 'الرسوم: ${money(tx.fee)}',
      'الإجمالي: ${money(tx.total)}',
      'الحالة: $status',
      'رقم العملية: ${tx.ref}',
      if (tx.providerRef != null) 'مرجع المزود: ${tx.providerRef}',
      'التاريخ: ${dateText(tx.createdAt)}',
    ].join('\n');
  }

  @override
  Widget build(BuildContext context) {
    final (icon, color, title) = switch (tx.status) {
      'SUCCESS' => (Icons.check_rounded, goodColor, 'العملية تمت بنجاح'),
      'FAILED' => (Icons.close_rounded, badColor, 'العملية فشلت'),
      _ => (Icons.hourglass_top_rounded, warnColor, 'العملية قيد التأكيد'),
    };
    final service = CatalogStore.instance.find(tx.serviceCode);
    return Scaffold(
      appBar: AppBar(
        title: const Text('الإيصال'),
        automaticallyImplyLeading: fromHistory,
        actions: [
          if (tx.status == 'PENDING')
            IconButton(
              tooltip: 'تحديث الحالة',
              icon: const Icon(Icons.refresh_rounded),
              onPressed: () async {
                try {
                  final fresh = TxView(await Session.instance.api.get('/agent/v1/payments/${tx.ref}'));
                  if (!context.mounted) return;
                  if (fresh.status == 'PENDING') return showOk(context, 'لسه بنأكد مع الشركة… جرّب كمان شوية');
                  dataChanged.value++;
                  await Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => ReceiptScreen(tx: fresh, fromHistory: fromHistory)));
                } catch (e) {
                  if (context.mounted) showError(context, e);
                }
              },
            ),
          IconButton(tooltip: 'مشاركة', icon: const Icon(Icons.share_outlined), onPressed: () => SharePlus.instance.share(ShareParams(text: _shareText()))),
        ],
      ),
      body: ListView(padding: const EdgeInsets.fromLTRB(0, 8, 0, 24), children: [
        Center(
          child: Container(
            width: 76,
            height: 76,
            decoration: BoxDecoration(color: color.withValues(alpha: .12), shape: BoxShape.circle),
            child: Icon(icon, size: 44, color: color),
          ),
        ),
        const SizedBox(height: 12),
        Text(title, textAlign: TextAlign.center, style: TextStyle(fontSize: 18, color: color, fontWeight: FontWeight.w700)),
        const SizedBox(height: 2),
        Text(money(tx.total), textAlign: TextAlign.center, style: const TextStyle(fontSize: 30, fontWeight: FontWeight.w700)),
        if (tx.status == 'FAILED')
          const Padding(
            padding: EdgeInsets.fromLTRB(32, 6, 32, 0),
            child: Text('المبلغ رجع لمحفظتك بالكامل.', textAlign: TextAlign.center, style: TextStyle(color: AppColors.text2)),
          ),
        if (tx.status == 'PENDING')
          Container(
            margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: warnColor.withValues(alpha: .08), borderRadius: BorderRadius.circular(12)),
            child: const Text('ما تكررش العملية. النظام بيتابع مع الشركة تلقائيًا، ولو فشلت المبلغ هيرجع لمحفظتك.',
                textAlign: TextAlign.center, style: TextStyle(color: warnColor, fontSize: 13)),
          ),
        const SizedBox(height: 20),
        Panel(
          child: Column(children: [
            Row(children: [
              ServiceAvatar(code: tx.serviceCode, kind: CatalogStore.instance.kindOf(tx.serviceCode), size: 40),
              const SizedBox(width: 12),
              Expanded(child: Text(tx.serviceName, style: const TextStyle(fontWeight: FontWeight.w700))),
              StatusChip(tx.status),
            ]),
            const DashedDivider(),
            KV('رقم العميل', tx.account, ltr: true),
            KV('المبلغ', money(tx.amount)),
            if (tx.fee > 0) KV('الرسوم', money(tx.fee)),
            KV('الإجمالي', money(tx.total), bold: true),
            if (tx.status == 'SUCCESS' && tx.commission > 0) KV('عمولتك', '+ ${money(tx.commission)}', color: goodColor),
            const DashedDivider(),
            KV('رقم العملية', tx.ref, ltr: true),
            if (tx.providerRef != null) KV('مرجع الشركة', tx.providerRef!, ltr: true),
            KV('التاريخ', dateText(tx.createdAt)),
          ]),
        ),
        const SizedBox(height: 16),
        Padding(
          padding: AppSpace.page,
          child: Row(children: [
            Expanded(
              child: OutlinedButton.icon(
                onPressed: () => SharePlus.instance.share(ShareParams(text: _shareText())),
                icon: const Icon(Icons.share_outlined, size: 19),
                label: const Text('مشاركة'),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: OutlinedButton.icon(
                onPressed: () {
                  Clipboard.setData(ClipboardData(text: tx.ref));
                  showOk(context, 'تم نسخ رقم العملية');
                },
                icon: const Icon(Icons.copy_rounded, size: 19),
                label: const Text('نسخ الرقم'),
              ),
            ),
          ]),
        ),
        const SizedBox(height: 10),
        if (service != null)
          Padding(
            padding: AppSpace.page,
            child: FilledButton.icon(
              onPressed: () => Navigator.pushReplacement(
                context,
                MaterialPageRoute(builder: (_) => PayScreen(service: service, account: tx.status == 'FAILED' ? tx.account : null)),
              ),
              icon: const Icon(Icons.add_rounded),
              label: Text(tx.status == 'FAILED' ? 'حاول تاني' : 'عملية جديدة'),
            ),
          ),
        if (!fromHistory)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
            child: TextButton(onPressed: () => Navigator.pop(context), child: const Text('رجوع للرئيسية')),
          ),
      ]),
    );
  }
}
