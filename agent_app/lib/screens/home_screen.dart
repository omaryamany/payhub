import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/models.dart';
import '../core/session.dart';
import 'pay_screen.dart';
import 'widgets.dart';

class HomeShell extends StatefulWidget {
  const HomeShell({super.key});
  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  int _tab = 0;
  @override
  Widget build(BuildContext context) {
    final pages = [const ServicesTab(), const HistoryTab(), const WalletTab()];
    return Scaffold(
      appBar: AppBar(
        title: ListenableBuilder(
          listenable: Session.instance,
          builder: (_, _) => Text(Session.instance.me?.shopName ?? 'PayHub'),
        ),
        actions: [
          IconButton(
            tooltip: 'تسجيل خروج',
            icon: const Icon(Icons.logout),
            onPressed: () async {
              final ok = await showDialog<bool>(context: context, builder: (c) => AlertDialog(
                title: const Text('تسجيل خروج؟'),
                actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('لا')), FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('خروج'))],
              ));
              if (ok == true) await Session.instance.logout();
            },
          ),
        ],
      ),
      body: pages[_tab],
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tab,
        onDestinationSelected: (i) => setState(() => _tab = i),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.apps), label: 'الخدمات'),
          NavigationDestination(icon: Icon(Icons.receipt_long), label: 'العمليات'),
          NavigationDestination(icon: Icon(Icons.account_balance_wallet), label: 'المحفظة'),
        ],
      ),
    );
  }
}

class BalanceCard extends StatelessWidget {
  const BalanceCard({super.key});
  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Session.instance,
      builder: (_, _) {
        final me = Session.instance.me;
        return Container(
          margin: const EdgeInsets.all(16),
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(
            gradient: const LinearGradient(colors: [Color(0xFF10233F), brand]),
            borderRadius: BorderRadius.circular(16),
          ),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Text('رصيد المحفظة', style: TextStyle(color: Colors.white70)),
            const SizedBox(height: 4),
            Text(me == null ? '—' : money(me.balance), style: const TextStyle(color: Colors.white, fontSize: 30, fontWeight: FontWeight.bold)),
            const SizedBox(height: 8),
            Text(me == null ? '' : 'وكيل ${me.code} • شريحة ${me.tier}', style: const TextStyle(color: Colors.white70, fontSize: 12)),
          ]),
        );
      },
    );
  }
}

class ServicesTab extends StatefulWidget {
  const ServicesTab({super.key});
  @override
  State<ServicesTab> createState() => _ServicesTabState();
}

class _ServicesTabState extends State<ServicesTab> {
  late Future<List<Category>> _catalog = _load();

  Future<List<Category>> _load() async {
    final r = await Session.instance.api.get('/agent/v1/catalog');
    return (r['items'] as List).map((e) => Category(e as Map<String, dynamic>)).toList();
  }

  @override
  Widget build(BuildContext context) {
    return RefreshIndicator(
      onRefresh: () async {
        await Session.instance.refreshMe();
        setState(() => _catalog = _load());
        await _catalog;
      },
      child: FutureBuilder<List<Category>>(
        future: _catalog,
        builder: (context, snap) => ListView(children: [
          const BalanceCard(),
          if (snap.hasError) Padding(padding: const EdgeInsets.all(16), child: Text(errorText(snap.error!), style: const TextStyle(color: badColor))),
          if (!snap.hasData && !snap.hasError) const Padding(padding: EdgeInsets.all(32), child: Center(child: CircularProgressIndicator())),
          for (final c in snap.data ?? <Category>[]) ...[
            Padding(padding: const EdgeInsets.fromLTRB(16, 12, 16, 4), child: Text(c.name, style: Theme.of(context).textTheme.titleMedium)),
            GridView.count(
              crossAxisCount: 3,
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              padding: const EdgeInsets.symmetric(horizontal: 12),
              childAspectRatio: 1.05,
              children: c.services.map((s) => _ServiceTile(service: s)).toList(),
            ),
          ],
        ]),
      ),
    );
  }
}

class _ServiceTile extends StatelessWidget {
  const _ServiceTile({required this.service});
  final ServiceItem service;
  IconData get _icon => switch (service.kind) { 'TOPUP' => Icons.phone_iphone, 'BILL' => Icons.receipt, _ => Icons.card_giftcard };
  @override
  Widget build(BuildContext context) => Card(
        child: InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => PayScreen(service: service))),
          child: Padding(
            padding: const EdgeInsets.all(8),
            child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
              Icon(_icon, color: brand, size: 30),
              const SizedBox(height: 6),
              Text(service.name, textAlign: TextAlign.center, maxLines: 2, style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600)),
            ]),
          ),
        ),
      );
}

// ======================================================================= history
class HistoryTab extends StatefulWidget {
  const HistoryTab({super.key});
  @override
  State<HistoryTab> createState() => _HistoryTabState();
}

class _HistoryTabState extends State<HistoryTab> {
  final List<TxView> _items = [];
  int? _next;
  bool _loading = false;
  bool _done = false;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _more();
  }

  Future<void> _more({bool reset = false}) async {
    if (_loading || (_done && !reset)) return;
    setState(() { _loading = true; _error = null; });
    try {
      final r = await Session.instance.api.get('/agent/v1/payments${!reset && _next != null ? '?before=$_next' : ''}');
      final items = (r['items'] as List).map((e) => TxView(e as Map<String, dynamic>)).toList();
      setState(() {
        if (reset) _items.clear();
        _items.addAll(items);
        _next = (r['nextBefore'] as num?)?.toInt();
        _done = _next == null;
      });
    } catch (e) {
      setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return RefreshIndicator(
      onRefresh: () => _more(reset: true),
      child: NotificationListener<ScrollNotification>(
        onNotification: (n) {
          if (n.metrics.pixels > n.metrics.maxScrollExtent - 200) _more();
          return false;
        },
        child: ListView.separated(
          itemCount: _items.length + 1,
          separatorBuilder: (_, _) => const Divider(height: 1),
          itemBuilder: (context, i) {
            if (i == _items.length) {
              if (_error != null) return Padding(padding: const EdgeInsets.all(16), child: Text(errorText(_error!)));
              if (_loading) return const Padding(padding: EdgeInsets.all(16), child: Center(child: CircularProgressIndicator()));
              if (_items.isEmpty) return const Padding(padding: EdgeInsets.all(32), child: Center(child: Text('لا توجد عمليات')));
              return const SizedBox(height: 24);
            }
            final t = _items[i];
            return ListTile(
              title: Text(t.serviceName),
              subtitle: Text('${t.account}  •  ${dateText(t.createdAt)}', textDirection: TextDirection.rtl),
              trailing: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.end, children: [
                Text(money(t.total), style: const TextStyle(fontWeight: FontWeight.bold)),
                StatusChip(t.status),
              ]),
              onTap: () async {
                final fresh = await Session.instance.api.get('/agent/v1/payments/${t.ref}');
                if (context.mounted) await Navigator.push(context, MaterialPageRoute(builder: (_) => ReceiptScreen(tx: TxView(fresh))));
              },
            );
          },
        ),
      ),
    );
  }
}

// ======================================================================= wallet
class WalletTab extends StatefulWidget {
  const WalletTab({super.key});
  @override
  State<WalletTab> createState() => _WalletTabState();
}

class _WalletTabState extends State<WalletTab> {
  late Future<Map<String, dynamic>> _stmt = Session.instance.api.get('/agent/v1/wallet/statement');

  @override
  Widget build(BuildContext context) {
    return RefreshIndicator(
      onRefresh: () async {
        await Session.instance.refreshMe();
        setState(() => _stmt = Session.instance.api.get('/agent/v1/wallet/statement'));
      },
      child: ListView(children: [
        const BalanceCard(),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: Row(children: [
            Expanded(child: FilledButton.icon(onPressed: () => _topup(context), icon: const Icon(Icons.add), label: const Text('طلب شحن رصيد'))),
            const SizedBox(width: 8),
            Expanded(child: OutlinedButton.icon(onPressed: () => _changePin(context), icon: const Icon(Icons.pin), label: const Text('تغيير الرقم السري'))),
          ]),
        ),
        const Padding(padding: EdgeInsets.fromLTRB(16, 20, 16, 4), child: Text('كشف الحساب', style: TextStyle(fontWeight: FontWeight.bold))),
        FutureBuilder<Map<String, dynamic>>(
          future: _stmt,
          builder: (_, snap) {
            if (snap.hasError) return Padding(padding: const EdgeInsets.all(16), child: Text(errorText(snap.error!)));
            if (!snap.hasData) return const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator()));
            final items = snap.data!['items'] as List;
            if (items.isEmpty) return const Padding(padding: EdgeInsets.all(24), child: Center(child: Text('لا توجد حركات')));
            return Column(children: [
              for (final raw in items)
                ListTile(
                  dense: true,
                  title: Text(raw['description'] as String? ?? ''),
                  subtitle: Text(dateText(raw['at'] as String)),
                  trailing: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.end, children: [
                    Text(money(raw['amount'] as num), textDirection: TextDirection.ltr,
                        style: TextStyle(color: (raw['amount'] as num) < 0 ? badColor : goodColor, fontWeight: FontWeight.bold)),
                    Text('الرصيد ${money(raw['balanceAfter'] as num)}', style: const TextStyle(fontSize: 11, color: Colors.black54)),
                  ]),
                ),
            ]);
          },
        ),
      ]),
    );
  }

  Future<void> _topup(BuildContext context) async {
    await showModalBottomSheet<void>(context: context, isScrollControlled: true, builder: (_) => const _TopupSheet());
  }

  Future<void> _changePin(BuildContext context) async {
    final current = await askPin(context, title: 'الرقم السري الحالي');
    if (current == null || !context.mounted) return;
    final next = await askPin(context, title: 'الرقم السري الجديد');
    if (next == null || !context.mounted) return;
    final again = await askPin(context, title: 'أكد الرقم السري الجديد');
    if (again == null || !context.mounted) return;
    if (again != next) return showError(context, Exception('mismatch'));
    try {
      await Session.instance.api.postSigned('/agent/v1/auth/change-pin', {'currentPin': current, 'newPin': next});
      if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('تم تغيير الرقم السري')));
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }
}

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

  Future<void> _submit() async {
    if (!_form.currentState!.validate()) return;
    setState(() => _busy = true);
    try {
      await Session.instance.api.postSigned('/agent/v1/topup-requests', {
        'amount': toPiasters(_amount.text),
        'method': _method,
        'externalRef': _ref.text.trim(),
      });
      if (!mounted) return;
      Navigator.pop(context);
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('تم إرسال الطلب — هيتراجع من المالية ويتضاف لرصيدك')));
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 20, 20, MediaQuery.of(context).viewInsets.bottom + 20),
      child: Form(
        key: _form,
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text('طلب شحن رصيد', style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: 4),
          const Text('حوّل المبلغ لحساب الشركة الأول، وبعدين اكتب رقم مرجع التحويل.', style: TextStyle(color: Colors.black54)),
          const SizedBox(height: 16),
          SegmentedButton<String>(
            segments: const [
              ButtonSegment(value: 'INSTAPAY', label: Text('InstaPay')),
              ButtonSegment(value: 'BANK_TRANSFER', label: Text('تحويل بنكي')),
              ButtonSegment(value: 'CASH_DEPOSIT', label: Text('إيداع')),
            ],
            selected: {_method},
            onSelectionChanged: (v) => setState(() => _method = v.first),
          ),
          const SizedBox(height: 12),
          TextFormField(
            controller: _amount,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            textDirection: TextDirection.ltr,
            decoration: const InputDecoration(labelText: 'المبلغ (ج.م)'),
            validator: (v) => (toPiasters(v ?? '') ?? 0) <= 0 ? 'مبلغ غير صحيح' : null,
          ),
          TextFormField(
            controller: _ref,
            textDirection: TextDirection.ltr,
            inputFormatters: [LengthLimitingTextInputFormatter(80)],
            decoration: const InputDecoration(labelText: 'رقم مرجع التحويل'),
            validator: (v) => (v ?? '').trim().length < 3 ? 'مطلوب' : null,
          ),
          const SizedBox(height: 16),
          LoadingButton(label: 'إرسال', busy: _busy, onPressed: _submit),
        ]),
      ),
    );
  }
}
