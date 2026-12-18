import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:share_plus/share_plus.dart';
import 'package:uuid/uuid.dart';

import '../core/api_client.dart';
import '../core/catalog_store.dart';
import '../core/favorites_store.dart';
import '../core/models.dart';
import '../core/session.dart';
import '../theme.dart';
import 'favorites_screen.dart';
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
  ProductItem? _product;
  List<RecentAccount> _recent = const [];
  bool _busy = false;

  /// مفتاح العملية بيتولد مرة واحدة لكل محاولة دفع، ويتبعت هو نفسه لو حصل
  /// انقطاع وعدنا المحاولة → السيرفر يرجع نفس العملية بدل ما يخصم مرتين
  String? _idempotencyKey;

  ServiceItem get s => widget.service;

  @override
  void initState() {
    super.initState();
    _amount.addListener(() => setState(() {}));
    _account.addListener(() => setState(() {}));
    _loadRecent();
    FavoritesStore.instance.load();
  }

  /// آخر الأرقام اللي اتعمل عليها الخدمة دي — لو فشلت مش مشكلة
  Future<void> _loadRecent() async {
    try {
      final r = await Session.instance.api.get('/agent/v1/recent-accounts?service=${Uri.encodeQueryComponent(s.code)}');
      if (mounted) setState(() => _recent = (r['items'] as List).map((e) => RecentAccount(e as Map<String, dynamic>)).toList());
    } catch (_) {}
  }

  bool get _accountValid => s.inputRegex.hasMatch(_account.text.trim());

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

  int? get _amountPiasters => s.hasProducts
      ? _product?.price
      : s.requiresInquiry ? (_inquiry?['amountDue'] as num?)?.toInt() : toPiasters(_amount.text);

  bool get _amountValid {
    final a = _amountPiasters;
    if (s.hasProducts) return a != null;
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
    if (amount == null) {
      if (s.hasProducts) showErrorText(context, 'اختار الفئة الأول');
      return;
    }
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
        if (_product != null) 'productCode': _product!.code,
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
      await Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => ReceiptScreen(tx: TxView(r), account: _account.text.trim())));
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
      appBar: AppBar(title: Text(_kindLabel), actions: [
        ListenableBuilder(
          listenable: FavoritesStore.instance,
          builder: (context, _) {
            final fav = _accountValid ? FavoritesStore.instance.find(s.code, _account.text.trim()) : null;
            return IconButton(
              tooltip: fav != null ? 'في المفضلة' : 'حفظ الرقم في المفضلة',
              onPressed: _accountValid ? () => toggleFavorite(context, s, _account.text.trim()) : null,
              icon: Icon(fav != null ? Icons.star_rounded : Icons.star_outline_rounded, color: fav != null ? const Color(0xFFE0A100) : null),
            );
          },
        ),
      ]),
      body: Form(
        key: _form,
        child: ListView(padding: const EdgeInsets.only(top: 4, bottom: 24), children: [
          Panel(
            child: Row(children: [
              ServiceAvatar(code: s.code, kind: s.kind, size: 52, logo: s.logo),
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
          if (_inquiry == null && !_busy) _QuickAccounts(
            service: s,
            recent: _recent,
            selected: _account.text.trim(),
            onPick: (a) => _account.text = a,
          ),
          const SizedBox(height: 16),
          if (s.requiresInquiry && _inquiry != null)
            _InquiryCard(inquiry: _inquiry!, onReset: () => setState(() => _inquiry = null)),
          if (s.requiresInquiry && _inquiry == null)
            const Padding(
              padding: EdgeInsets.symmetric(horizontal: 20),
              child: Text('اكتب الرقم واضغط "استعلام" عشان نجيب قيمة الفاتورة واسم العميل.', style: TextStyle(color: AppColors.text2, fontSize: 13)),
            ),
          if (s.hasProducts) ...[
            const Padding(
              padding: EdgeInsets.fromLTRB(20, 0, 20, 10),
              child: Text('اختار الفئة', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
            ),
            GridView.builder(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              padding: AppSpace.page,
              itemCount: s.products.length,
              gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 3, mainAxisSpacing: 10, crossAxisSpacing: 10, childAspectRatio: 1.05),
              itemBuilder: (_, i) => _ProductTile(
                product: s.products[i],
                selected: _product?.code == s.products[i].code,
                onTap: _busy ? null : () => setState(() => _product = s.products[i]),
              ),
            ),
          ],
          if (!s.requiresInquiry && !s.hasProducts) ...[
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

/// مربع فئة: السعر كبير والاسم تحته — المختار بلون البراند
class _ProductTile extends StatelessWidget {
  const _ProductTile({required this.product, required this.selected, required this.onTap});
  final ProductItem product;
  final bool selected;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) {
    final egp = product.price / 100;
    final big = egp == egp.roundToDouble() ? egp.toStringAsFixed(0) : egp.toStringAsFixed(2);
    return Semantics(
      selected: selected,
      button: true,
      label: '${product.name}، ${money(product.price)}',
      excludeSemantics: true,
      child: Material(
        color: selected ? brand : AppColors.surface,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(16),
          side: BorderSide(color: selected ? brand : AppColors.border, width: selected ? 1.6 : 1),
        ),
        child: InkWell(
          borderRadius: BorderRadius.circular(16),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.all(8),
            child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
              Row(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.baseline, textBaseline: TextBaseline.alphabetic, children: [
                Text(big, style: TextStyle(fontSize: 24, fontWeight: FontWeight.w700, color: selected ? Colors.white : AppColors.text)),
                const SizedBox(width: 3),
                Text('ج', style: TextStyle(fontSize: 13, color: selected ? Colors.white70 : AppColors.text2)),
              ]),
              const SizedBox(height: 2),
              Text(product.name, textAlign: TextAlign.center, maxLines: 2, overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 11.5, height: 1.25, color: selected ? Colors.white.withValues(alpha: .85) : AppColors.text2)),
            ]),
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
  const ReceiptScreen({super.key, required this.tx, this.fromHistory = false, this.account});
  final TxView tx;
  /// الرقم كامل (بعد الدفع مباشرة بس) — عشان "حفظ في المفضلة"
  final String? account;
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
            if (tx.productName != null) KV('الفئة', tx.productName!),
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
        if (service != null && account != null && tx.status != 'FAILED')
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
            child: ListenableBuilder(
              listenable: FavoritesStore.instance,
              builder: (context, _) {
                final fav = FavoritesStore.instance.find(service.code, account!);
                return OutlinedButton.icon(
                  onPressed: fav != null ? null : () => toggleFavorite(context, service, account!),
                  icon: Icon(fav != null ? Icons.star_rounded : Icons.star_outline_rounded, size: 20, color: const Color(0xFFE0A100)),
                  label: Text(fav != null ? 'محفوظ في المفضلة${fav.label != null ? ' باسم ${fav.label}' : ''}' : 'حفظ الرقم في المفضلة'),
                );
              },
            ),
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

/// اختصارات الأرقام: المفضلة الأول (⭐) وبعدها آخر الأرقام — لمسة واحدة وتتكتب
class _QuickAccounts extends StatelessWidget {
  const _QuickAccounts({required this.service, required this.recent, required this.selected, required this.onPick});
  final ServiceItem service;
  final List<RecentAccount> recent;
  final String selected;
  final void Function(String) onPick;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: FavoritesStore.instance,
        builder: (context, _) {
          final favs = FavoritesStore.instance.items.where((f) => f.serviceCode == service.code).toList();
          final favAccounts = favs.map((f) => f.account).toSet();
          final chips = <({String account, String? label, bool star, String? sub})>[
            for (final f in favs) (account: f.account, label: f.label, star: true, sub: null),
            for (final r in recent)
              if (!favAccounts.contains(r.account))
                (account: r.account, label: null, star: false, sub: r.count > 1 ? '${r.count} مرات' : null),
          ];
          if (chips.isEmpty) return const SizedBox(height: 4);
          return Padding(
            padding: const EdgeInsets.only(top: 12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 20),
                child: Text(favs.isNotEmpty ? 'المفضلة وآخر الأرقام' : 'آخر الأرقام', style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: AppColors.text2)),
              ),
              const SizedBox(height: 8),
              SizedBox(
                height: 56,
                child: ListView.separated(
                  scrollDirection: Axis.horizontal,
                  padding: AppSpace.page,
                  itemCount: chips.length,
                  separatorBuilder: (_, _) => const SizedBox(width: 8),
                  itemBuilder: (_, i) {
                    final c = chips[i];
                    final on = c.account == selected;
                    return Semantics(
                      button: true,
                      selected: on,
                      label: '${c.star ? 'مفضلة: ' : ''}${c.label ?? ''} ${c.account}',
                      excludeSemantics: true,
                      child: Material(
                        color: on ? brand.withValues(alpha: .08) : AppColors.surface,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: BorderSide(color: on ? brand : AppColors.border, width: on ? 1.5 : 1)),
                        child: InkWell(
                          borderRadius: BorderRadius.circular(14),
                          onTap: () => onPick(c.account),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 12),
                            child: Row(mainAxisSize: MainAxisSize.min, children: [
                              Icon(c.star ? Icons.star_rounded : Icons.history_rounded, size: 18, color: c.star ? const Color(0xFFE0A100) : AppColors.text2),
                              const SizedBox(width: 8),
                              Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.start, children: [
                                if (c.label != null) Text(c.label!, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700, height: 1.2)),
                                Text(c.account, textDirection: TextDirection.ltr,
                                    style: TextStyle(fontSize: c.label != null ? 11.5 : 14, fontWeight: c.label != null ? FontWeight.w500 : FontWeight.w700,
                                        color: c.label != null ? AppColors.text2 : AppColors.text, letterSpacing: .5, height: 1.2)),
                                if (c.sub != null) Text(c.sub!, style: const TextStyle(fontSize: 10.5, color: AppColors.text2, height: 1.2)),
                              ]),
                            ]),
                          ),
                        ),
                      ),
                    );
                  },
                ),
              ),
            ]),
          );
        },
      );
}
