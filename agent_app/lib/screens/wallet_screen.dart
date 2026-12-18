import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/models.dart';
import '../core/session.dart';
import '../theme.dart';
import 'image_pick.dart';
import 'widgets.dart';

Future<void> showTopupSheet(BuildContext context) =>
    showModalBottomSheet<void>(context: context, isScrollControlled: true, builder: (_) => const _TopupSheet());

class WalletTab extends StatefulWidget {
  const WalletTab({super.key});
  @override
  State<WalletTab> createState() => _WalletTabState();
}

class _WalletTabState extends State<WalletTab> {
  final List<Map<String, dynamic>> _lines = [];
  List<TopupReq> _topups = const [];
  int? _next;
  bool _loading = false;
  bool _done = false;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _reload();
    dataChanged.addListener(_reload);
  }

  @override
  void dispose() {
    dataChanged.removeListener(_reload);
    super.dispose();
  }

  Future<void> _reload() async {
    _lines.clear();
    _next = null;
    _done = false;
    await Future.wait([_more(), _loadTopups(), Session.instance.refreshMe().catchError((_) {})]);
  }

  Future<void> _loadTopups() async {
    try {
      final r = await Session.instance.api.get('/agent/v1/topup-requests');
      if (mounted) setState(() => _topups = (r['items'] as List).map((e) => TopupReq(e as Map<String, dynamic>)).toList());
    } catch (_) {}
  }

  Future<void> _more() async {
    if (_loading || _done) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final r = await Session.instance.api.get('/agent/v1/wallet/statement${_next != null ? '?before=$_next' : ''}');
      if (!mounted) return;
      setState(() {
        _lines.addAll((r['items'] as List).cast<Map<String, dynamic>>());
        _next = (r['nextBefore'] as num?)?.toInt();
        _done = _next == null;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _topup() => showTopupSheet(context);

  @override
  Widget build(BuildContext context) {
    final pending = _topups.where((t) => t.status == 'PENDING').toList();
    final recentDecided = _topups.where((t) => t.status != 'PENDING').take(3).toList();

    final groups = <(String, List<Map<String, dynamic>>)>[];
    for (final l in _lines) {
      final d = dayLabel(l['at'] as String);
      if (groups.isEmpty || groups.last.$1 != d) groups.add((d, []));
      groups.last.$2.add(l);
    }

    return Scaffold(
      appBar: const PageHeading(icon: Icons.account_balance_wallet_rounded, title: 'المحفظة', subtitle: 'الرصيد وطلبات الشحن وكشف الحساب', color: Color(0xFF067647)),
      body: RefreshIndicator(
        onRefresh: _reload,
        child: NotificationListener<ScrollNotification>(
          onNotification: (n) {
            if (n.metrics.pixels > n.metrics.maxScrollExtent - 300) _more();
            return false;
          },
          child: ListView(physics: const AlwaysScrollableScrollPhysics(), padding: const EdgeInsets.only(bottom: 24), children: [
            const _BalanceCard(),
            const SizedBox(height: 12),
            Padding(
              padding: AppSpace.page,
              child: FilledButton.icon(onPressed: _topup, icon: const Icon(Icons.add_card_rounded), label: const Text('طلب شحن رصيد')),
            ),
            if (pending.isNotEmpty || recentDecided.isNotEmpty) ...[
              const SectionTitle('طلبات الشحن'),
              Panel(
                padding: EdgeInsets.zero,
                child: Column(children: [
                  for (final (i, t) in [...pending, ...recentDecided].indexed) ...[
                    if (i > 0) const Divider(indent: 72),
                    _TopupRow(t: t),
                  ],
                ]),
              ),
            ],
            const SectionTitle('كشف الحساب'),
            for (final (day, lines) in groups) ...[
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 4, 20, 6),
                child: Text(day, style: const TextStyle(fontWeight: FontWeight.w700, color: AppColors.text2, fontSize: 13)),
              ),
              Panel(
                padding: EdgeInsets.zero,
                child: Column(children: [
                  for (var j = 0; j < lines.length; j++) ...[
                    if (j > 0) const Divider(indent: 72),
                    _StatementRow(line: lines[j]),
                  ],
                ]),
              ),
              const SizedBox(height: 10),
            ],
            if (_error != null) ErrorRetry(error: _error!, onRetry: _more),
            if (_loading) const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator())),
            if (!_loading && _error == null && _lines.isEmpty) const EmptyState(icon: Icons.account_balance_wallet_outlined, text: 'لسه مفيش حركات على المحفظة'),
          ]),
        ),
      ),
    );
  }
}

class _BalanceCard extends StatelessWidget {
  const _BalanceCard();
  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: Listenable.merge([Session.instance, hideBalance]),
        builder: (_, _) {
          final me = Session.instance.me;
          final hidden = hideBalance.value;
          return Container(
            margin: AppSpace.page,
            padding: const EdgeInsets.all(20),
            decoration: BoxDecoration(
              gradient: const LinearGradient(begin: Alignment.topRight, end: Alignment.bottomLeft, colors: [AppColors.brandDark, AppColors.brand]),
              borderRadius: BorderRadius.circular(20),
            ),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Text('الرصيد المتاح', style: TextStyle(color: Colors.white.withValues(alpha: .78))),
                const Spacer(),
                IconButton(
                  tooltip: hidden ? 'إظهار الرصيد' : 'إخفاء الرصيد',
                  visualDensity: VisualDensity.compact,
                  onPressed: () => hideBalance.value = !hidden,
                  icon: Icon(hidden ? Icons.visibility_outlined : Icons.visibility_off_outlined, color: Colors.white70, size: 20),
                ),
              ]),
              Text(me == null ? '—' : (hidden ? '• • • • • •' : money(me.balance)),
                  style: const TextStyle(color: Colors.white, fontSize: 30, fontWeight: FontWeight.w700)),
              const SizedBox(height: 10),
              if (me != null)
                Text('حد العملية الواحدة ${moneyShort(me.perTxnLimit)} • الحد اليومي ${moneyShort(me.dailyLimit)}',
                    style: TextStyle(color: Colors.white.withValues(alpha: .7), fontSize: 12)),
            ]),
          );
        },
      );
}

class _TopupRow extends StatelessWidget {
  const _TopupRow({required this.t});
  final TopupReq t;
  @override
  Widget build(BuildContext context) {
    final (icon, color) = switch (t.status) {
      'APPROVED' => (Icons.check_rounded, goodColor),
      'REJECTED' => (Icons.close_rounded, badColor),
      _ => (Icons.schedule_rounded, warnColor),
    };
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
      child: Row(children: [
        Container(
          width: 44,
          height: 44,
          decoration: BoxDecoration(color: color.withValues(alpha: .1), borderRadius: BorderRadius.circular(14)),
          child: Icon(icon, color: color),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Flexible(child: Text('${t.methodLabel} • ${t.ref}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600))),
              if (t.hasReceipt) ...[
                const SizedBox(width: 6),
                const Tooltip(message: 'الإيصال مرفق', child: Icon(Icons.attach_file_rounded, size: 16, color: AppColors.text2)),
              ],
            ]),
            Text(t.status == 'REJECTED' && (t.note ?? '').isNotEmpty ? 'السبب: ${t.note}' : dateText(t.createdAt),
                maxLines: 2, style: const TextStyle(fontSize: 12.5, color: AppColors.text2)),
          ]),
        ),
        const SizedBox(width: 8),
        Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
          Text(money(t.amount), style: const TextStyle(fontWeight: FontWeight.w700)),
          const SizedBox(height: 4),
          StatusChip(t.status, small: true, request: true),
        ]),
      ]),
    );
  }
}

class _StatementRow extends StatelessWidget {
  const _StatementRow({required this.line});
  final Map<String, dynamic> line;
  @override
  Widget build(BuildContext context) {
    final amount = line['amount'] as num;
    final credit = amount >= 0;
    final type = line['type'] as String? ?? '';
    final icon = switch (type) {
      'AGENT_TOPUP' => Icons.add_card_rounded,
      'AGENT_COMMISSION' => Icons.percent_rounded,
      'PAYMENT_RELEASE' => Icons.undo_rounded,
      'ADJUSTMENT' => Icons.tune_rounded,
      _ => credit ? Icons.south_west_rounded : Icons.north_east_rounded,
    };
    final color = credit ? goodColor : AppColors.text2;
    final title = switch (type) {
      'PAYMENT_HOLD' => 'دفع عملية',
      'AGENT_COMMISSION' => 'عمولة عملية',
      'PAYMENT_RELEASE' => 'استرجاع عملية فاشلة',
      'AGENT_TOPUP' => 'شحن رصيد المحفظة',
      'ADJUSTMENT' => credit ? 'تسوية لصالحك' : 'تسوية خصم',
      _ => line['description'] as String? ?? '',
    };
    // رقم العملية من الوصف (لو موجود) عشان التاجر يطابقه مع الإيصال
    final ref = RegExp(r'TX[0-9A-Z]{8,}').firstMatch(line['description'] as String? ?? '')?.group(0);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 11),
      child: Row(children: [
        Container(
          width: 44,
          height: 44,
          decoration: BoxDecoration(color: (credit ? goodColor : AppColors.text2).withValues(alpha: .08), borderRadius: BorderRadius.circular(14)),
          child: Icon(icon, color: color, size: 21),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5)),
            Text(ref == null ? timeText(line['at'] as String) : '${timeText(line['at'] as String)} • $ref',
                maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12, color: AppColors.text2)),
          ]),
        ),
        const SizedBox(width: 8),
        Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
          Text('${credit ? '+' : '−'} ${money(amount.abs())}', style: TextStyle(fontWeight: FontWeight.w700, color: credit ? goodColor : AppColors.text)),
          Text('الرصيد ${money(line['balanceAfter'] as num)}', style: const TextStyle(fontSize: 11.5, color: AppColors.text2)),
        ]),
      ]),
    );
  }
}

// ======================================================================= topup request
class _TopupSheet extends StatefulWidget {
  const _TopupSheet();
  @override
  State<_TopupSheet> createState() => _TopupSheetState();
}

class _TopupSheetState extends State<_TopupSheet> {
  final _form = GlobalKey<FormState>();
  final _amount = TextEditingController();
  final _ref = TextEditingController();
  String _method = 'INSTAPAY';
  bool _busy = false;
  PickedImage? _receipt;
  bool _tried = false;

  @override
  void dispose() {
    _amount.dispose();
    _ref.dispose();
    super.dispose();
  }

  Future<void> _pickReceipt() async {
    final img = await pickImage(context, title: 'صورة إيصال الإيداع');
    if (img != null && mounted) setState(() => _receipt = img);
  }

  static const _methods = [
    ('INSTAPAY', 'InstaPay', Icons.bolt_rounded),
    ('BANK_TRANSFER', 'تحويل بنكي', Icons.account_balance_rounded),
    ('CASH_DEPOSIT', 'إيداع نقدي', Icons.payments_rounded),
  ];

  Future<void> _submit() async {
    setState(() => _tried = true);
    final ok = _form.currentState!.validate();
    if (!ok) return;
    if (_receipt == null) return showErrorText(context, 'ارفق صورة إيصال الإيداع أو التحويل');
    setState(() => _busy = true);
    try {
      await Session.instance.api.postSigned('/agent/v1/topup-requests', {
        'amount': toPiasters(_amount.text),
        'method': _method,
        'externalRef': _ref.text.trim(),
        'receipt': {'contentBase64': _receipt!.base64, 'fileName': _receipt!.name},
      });
      if (!mounted) return;
      Navigator.pop(context);
      dataChanged.value++;
      showOk(context, 'تم إرسال الطلب — هيتراجع من الحسابات ويتضاف لرصيدك');
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 0, 20, MediaQuery.viewInsetsOf(context).bottom + 20),
      child: Form(
        key: _form,
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            const Text('طلب شحن رصيد', style: TextStyle(fontSize: 19, fontWeight: FontWeight.w700)),
            const SizedBox(height: 4),
            const Text('حوّل أو أودع المبلغ في حساب الشركة الأول، وبعدين اكتب رقم المرجع وارفق صورة الإيصال.', style: TextStyle(color: AppColors.text2, height: 1.5)),
            const SizedBox(height: 16),
            Row(children: [
              for (final (value, label, icon) in _methods)
                Expanded(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4),
                    child: _MethodCard(label: label, icon: icon, selected: _method == value, onTap: () => setState(() => _method = value)),
                  ),
                ),
            ]),
            const SizedBox(height: 16),
            TextFormField(
              controller: _amount,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              textDirection: TextDirection.ltr,
              inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9.]'))],
              decoration: const InputDecoration(labelText: 'المبلغ', suffixText: 'ج.م'),
              validator: (v) => (toPiasters(v ?? '') ?? 0) <= 0 ? 'اكتب مبلغ صحيح' : null,
            ),
            const SizedBox(height: 8),
            Wrap(spacing: 8, children: [
              for (final v in [1000, 2000, 5000, 10000])
                ActionChip(label: Text('$v ج'), onPressed: () => setState(() => _amount.text = '$v')),
            ]),
            const SizedBox(height: 12),
            TextFormField(
              controller: _ref,
              textDirection: TextDirection.ltr,
              inputFormatters: [LengthLimitingTextInputFormatter(80)],
              decoration: const InputDecoration(labelText: 'رقم مرجع التحويل', prefixIcon: Icon(Icons.tag_rounded)),
              validator: (v) => (v ?? '').trim().length < 3 ? 'اكتب رقم المرجع' : null,
            ),
            const SizedBox(height: 14),
            Row(children: [
              const Icon(Icons.receipt_rounded, size: 18, color: AppColors.text2),
              const SizedBox(width: 6),
              const Expanded(child: Text('صورة إيصال الإيداع / التحويل', style: TextStyle(fontWeight: FontWeight.w700))),
              if (_receipt != null) Text(_receipt!.sizeLabel, style: const TextStyle(fontSize: 12, color: AppColors.text2)),
            ]),
            const SizedBox(height: 8),
            SizedBox(
              height: 150,
              child: ImageSlot(
                label: 'إيصال الإيداع',
                hint: 'صوّر الإيصال أو اختار سكرين شوت التحويل',
                icon: Icons.receipt_long_rounded,
                image: _receipt,
                error: _tried && _receipt == null,
                onPick: _busy ? null : _pickReceipt,
                onClear: _busy ? null : () => setState(() => _receipt = null),
              ),
            ),
            const SizedBox(height: 6),
            const Text('الإيصال بيتشفر وبيشوفه موظف الحسابات بس عشان يطابق التحويل.', style: TextStyle(fontSize: 12, color: AppColors.text2)),
            const SizedBox(height: 20),
            LoadingButton(label: 'إرسال الطلب', busy: _busy, onPressed: _submit),
          ]),
        ),
      ),
    );
  }
}

class _MethodCard extends StatelessWidget {
  const _MethodCard({required this.label, required this.icon, required this.selected, required this.onTap});
  final String label;
  final IconData icon;
  final bool selected;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => Material(
        color: selected ? brand.withValues(alpha: .08) : AppColors.surface,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: BorderSide(color: selected ? brand : AppColors.border, width: selected ? 1.6 : 1),
        ),
        child: InkWell(
          borderRadius: BorderRadius.circular(14),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: Column(children: [
              Icon(icon, color: selected ? brand : AppColors.text2),
              const SizedBox(height: 4),
              Text(label, style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: selected ? brand : AppColors.text)),
            ]),
          ),
        ),
      );
}
