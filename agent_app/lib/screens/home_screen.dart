import 'package:flutter/material.dart';

import '../core/catalog_store.dart';
import '../core/models.dart';
import '../core/session.dart';
import '../theme.dart';
import 'history_screen.dart';
import 'pay_screen.dart';
import 'profile_screen.dart';
import 'services_screens.dart';
import 'wallet_screen.dart';
import 'widgets.dart';

class HomeShell extends StatefulWidget {
  const HomeShell({super.key});
  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  int _tab = 0;

  @override
  void initState() {
    super.initState();
    CatalogStore.instance.load();
  }

  void _go(int i) => setState(() => _tab = i);

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: IndexedStack(index: _tab, children: [
        HomeTab(onSeeAll: () => _go(1), onWallet: () => _go(2)),
        const HistoryTab(),
        const WalletTab(),
        const ProfileTab(),
      ]),
      bottomNavigationBar: DecoratedBox(
        decoration: const BoxDecoration(border: Border(top: BorderSide(color: AppColors.border))),
        child: NavigationBar(
          selectedIndex: _tab,
          onDestinationSelected: _go,
          destinations: const [
            NavigationDestination(icon: Icon(Icons.home_outlined), selectedIcon: Icon(Icons.home_rounded), label: 'الرئيسية'),
            NavigationDestination(icon: Icon(Icons.receipt_long_outlined), selectedIcon: Icon(Icons.receipt_long_rounded), label: 'العمليات'),
            NavigationDestination(icon: Icon(Icons.account_balance_wallet_outlined), selectedIcon: Icon(Icons.account_balance_wallet_rounded), label: 'المحفظة'),
            NavigationDestination(icon: Icon(Icons.person_outline_rounded), selectedIcon: Icon(Icons.person_rounded), label: 'حسابي'),
          ],
        ),
      ),
    );
  }
}

// ======================================================================= home
class HomeTab extends StatefulWidget {
  const HomeTab({super.key, required this.onSeeAll, required this.onWallet});
  final VoidCallback onSeeAll;
  final VoidCallback onWallet;
  @override
  State<HomeTab> createState() => _HomeTabState();
}

class _HomeTabState extends State<HomeTab> {
  Summary? _summary;
  List<TxView>? _recent;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
    dataChanged.addListener(_load);
  }

  @override
  void dispose() {
    dataChanged.removeListener(_load);
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final r = await Future.wait([
        Session.instance.api.get('/agent/v1/summary'),
        Session.instance.api.get('/agent/v1/payments'),
        Session.instance.refreshMe().then((_) => <String, dynamic>{}),
      ]);
      if (!mounted) return;
      setState(() {
        _summary = Summary(r[0]);
        _recent = (r[1]['items'] as List).take(5).map((e) => TxView(e as Map<String, dynamic>)).toList();
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _refresh() => Future.wait([_load(), CatalogStore.instance.load(force: true)]);

  Future<void> _openPay(ServiceItem s) async {
    await Navigator.push(context, MaterialPageRoute(builder: (_) => PayScreen(service: s)));
  }

  @override
  Widget build(BuildContext context) {
    final s = _summary;
    return RefreshIndicator(
      onRefresh: _refresh,
      child: CustomScrollView(slivers: [
        SliverToBoxAdapter(child: _Header(onTopup: () => showTopupSheet(context), onStatement: widget.onWallet)),
        if (_error != null && s == null) SliverToBoxAdapter(child: ErrorRetry(error: _error!, onRetry: _load)),
        if (s != null) ...[
          SliverToBoxAdapter(child: _TodayStats(s: s)),
          SliverToBoxAdapter(child: _WeekChart(s: s)),
        ] else if (_error == null)
          const SliverToBoxAdapter(child: Padding(padding: EdgeInsets.all(32), child: Center(child: CircularProgressIndicator()))),
        SliverToBoxAdapter(
          child: ListenableBuilder(
            listenable: CatalogStore.instance,
            builder: (context, _) {
              final store = CatalogStore.instance;
              if (store.categories.isEmpty) {
                if (store.error != null) return ErrorRetry(error: store.error!, onRetry: () => store.load(force: true));
                return const SizedBox(height: 120, child: Center(child: CircularProgressIndicator()));
              }
              final quick = (s?.topServices ?? const <String>[]).map(store.find).whereType<ServiceItem>().toList();
              return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                const SizedBox(height: 16),
                Padding(
                  padding: AppSpace.page,
                  child: _SearchBox(onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const ServiceSearchScreen()))),
                ),
                if (quick.isNotEmpty) ...[
                  const SectionTitle('الأكثر استخدامًا'),
                  Panel(
                    padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 6),
                    child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      for (final q in quick) Expanded(child: ServiceTile(service: q, onTap: () => _openPay(q))),
                      for (var i = quick.length; i < 4; i++) const Expanded(child: SizedBox()),
                    ]),
                  ),
                ],
                for (final c in store.categories) ...[
                  SectionTitle(
                    c.name,
                    action: c.services.length > 8 ? 'الكل' : null,
                    onAction: () => Navigator.push(context, MaterialPageRoute(builder: (_) => CategoryScreen(category: c))),
                  ),
                  Panel(
                    padding: const EdgeInsets.fromLTRB(6, 14, 6, 4),
                    child: ServiceGrid(services: c.services.take(8).toList(), onTap: _openPay),
                  ),
                ],
              ]);
            },
          ),
        ),
        if (_recent != null) ...[
          SliverToBoxAdapter(child: SectionTitle('آخر العمليات', action: _recent!.isEmpty ? null : 'عرض الكل', onAction: widget.onSeeAll)),
          SliverToBoxAdapter(
            child: _recent!.isEmpty
                ? const Panel(child: EmptyState(icon: Icons.receipt_long_outlined, text: 'لسه ما عملتش عمليات. اختار خدمة من فوق وابدأ.'))
                : Panel(
                    padding: EdgeInsets.zero,
                    child: Column(children: [
                      for (var i = 0; i < _recent!.length; i++) ...[
                        if (i > 0) const Divider(indent: 72),
                        TxTile(tx: _recent![i], onChanged: _load),
                      ],
                    ]),
                  ),
          ),
        ],
        const SliverToBoxAdapter(child: SizedBox(height: 28)),
      ]),
    );
  }
}

class _Header extends StatelessWidget {
  const _Header({required this.onTopup, required this.onStatement});
  final VoidCallback onTopup;
  final VoidCallback onStatement;

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    return Container(
      padding: EdgeInsets.fromLTRB(20, top + 14, 20, 22),
      decoration: const BoxDecoration(
        gradient: LinearGradient(begin: Alignment.topRight, end: Alignment.bottomLeft, colors: [AppColors.brandDark, AppColors.brand]),
        borderRadius: BorderRadius.vertical(bottom: Radius.circular(28)),
      ),
      child: ListenableBuilder(
        listenable: Listenable.merge([Session.instance, hideBalance]),
        builder: (context, _) {
          final me = Session.instance.me;
          final hidden = hideBalance.value;
          return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              CircleAvatar(
                radius: 21,
                backgroundColor: Colors.white.withValues(alpha: .16),
                child: const Icon(Icons.storefront_rounded, color: Colors.white, size: 22),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(_greeting(), style: TextStyle(color: Colors.white.withValues(alpha: .75), fontSize: 12.5)),
                  Text(me?.shopName ?? '', maxLines: 1, overflow: TextOverflow.ellipsis,
                      style: const TextStyle(color: Colors.white, fontSize: 16.5, fontWeight: FontWeight.w700)),
                ]),
              ),
              if (me != null)
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                  decoration: BoxDecoration(color: Colors.white.withValues(alpha: .14), borderRadius: BorderRadius.circular(20)),
                  child: Text('كود ${me.code}', style: const TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w600)),
                ),
            ]),
            const SizedBox(height: 22),
            Row(children: [
              Text('رصيد المحفظة', style: TextStyle(color: Colors.white.withValues(alpha: .78))),
              const SizedBox(width: 4),
              IconButton(
                tooltip: hidden ? 'إظهار الرصيد' : 'إخفاء الرصيد',
                visualDensity: VisualDensity.compact,
                onPressed: () => hideBalance.value = !hidden,
                icon: Icon(hidden ? Icons.visibility_outlined : Icons.visibility_off_outlined, color: Colors.white70, size: 20),
              ),
            ]),
            AnimatedSwitcher(
              duration: const Duration(milliseconds: 180),
              child: Text(
                me == null ? '—' : (hidden ? '• • • • • •' : money(me.balance)),
                key: ValueKey(hidden),
                style: const TextStyle(color: Colors.white, fontSize: 32, fontWeight: FontWeight.w700, height: 1.25),
              ),
            ),
            const SizedBox(height: 18),
            Row(children: [
              Expanded(child: _HeaderButton(icon: Icons.add_card_rounded, label: 'شحن الرصيد', onTap: onTopup, primary: true)),
              const SizedBox(width: 10),
              Expanded(child: _HeaderButton(icon: Icons.receipt_rounded, label: 'كشف الحساب', onTap: onStatement)),
            ]),
          ]);
        },
      ),
    );
  }

  static String _greeting() => DateTime.now().hour < 12 ? 'صباح الخير' : 'مساء الخير';
}

class _HeaderButton extends StatelessWidget {
  const _HeaderButton({required this.icon, required this.label, required this.onTap, this.primary = false});
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool primary;
  @override
  Widget build(BuildContext context) => Material(
        color: primary ? Colors.white : Colors.white.withValues(alpha: .14),
        borderRadius: BorderRadius.circular(14),
        child: InkWell(
          borderRadius: BorderRadius.circular(14),
          onTap: onTap,
          child: SizedBox(
            height: 46,
            child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
              Icon(icon, size: 19, color: primary ? brand : Colors.white),
              const SizedBox(width: 8),
              Text(label, style: TextStyle(color: primary ? brand : Colors.white, fontWeight: FontWeight.w700)),
            ]),
          ),
        ),
      );
}

class _TodayStats extends StatelessWidget {
  const _TodayStats({required this.s});
  final Summary s;
  @override
  Widget build(BuildContext context) {
    final used = s.dailyLimit == 0 ? 0.0 : s.usedToday / s.dailyLimit;
    return Padding(
      padding: const EdgeInsets.only(top: 16),
      child: Panel(
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Text('النهارده', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
          const SizedBox(height: 12),
          IntrinsicHeight(
            child: Row(children: [
              Expanded(child: _Stat(label: 'المبيعات', value: moneyShort(s.todayAmount))),
              const VerticalDivider(width: 20),
              Expanded(child: _Stat(label: 'عمولتك', value: moneyShort(s.todayCommission), color: goodColor)),
              const VerticalDivider(width: 20),
              Expanded(child: _Stat(label: 'عمليات ناجحة', value: '${s.todayCount}')),
            ]),
          ),
          const SizedBox(height: 16),
          Row(children: [
            const Expanded(child: Text('الحد اليومي المتبقي', style: TextStyle(fontSize: 12.5, color: AppColors.text2))),
            Text('${moneyShort(s.remainingToday)} من ${moneyShort(s.dailyLimit)}', style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600)),
          ]),
          const SizedBox(height: 6),
          Meter(value: used, color: used > .85 ? warnColor : brand),
          const SizedBox(height: 10),
          Row(children: [
            const Icon(Icons.trending_up_rounded, size: 16, color: goodColor),
            const SizedBox(width: 6),
            Text('عمولتك الشهر ده: ${money(s.monthCommission)}', style: const TextStyle(fontSize: 12.5, color: AppColors.text2)),
          ]),
        ]),
      ),
    );
  }
}

class _Stat extends StatelessWidget {
  const _Stat({required this.label, required this.value, this.color});
  final String label;
  final String value;
  final Color? color;
  @override
  Widget build(BuildContext context) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(label, style: const TextStyle(fontSize: 12, color: AppColors.text2)),
        const SizedBox(height: 2),
        FittedBox(
          fit: BoxFit.scaleDown,
          alignment: AlignmentDirectional.centerStart,
          child: Text(value, style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: color)),
        ),
      ]);
}

/// مبيعات آخر 7 أيام: عمود لكل يوم، والضغط على اليوم يظهر تفاصيله فوق
class _WeekChart extends StatefulWidget {
  const _WeekChart({required this.s});
  final Summary s;
  @override
  State<_WeekChart> createState() => _WeekChartState();
}

class _WeekChartState extends State<_WeekChart> {
  int? _sel;

  @override
  Widget build(BuildContext context) {
    final week = widget.s.week;
    if (week.isEmpty) return const SizedBox();
    final maxV = week.map((d) => d.amount).fold<int>(0, (a, b) => a > b ? a : b);
    final last = week.length - 1;
    final sel = _sel ?? last;
    final d = week[sel];
    const plotH = 96.0;
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Panel(
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            const Expanded(child: Text('مبيعات آخر 7 أيام', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15))),
            Text(sel == last ? 'النهارده' : weekdayShort(d.day), style: const TextStyle(fontSize: 12.5, color: AppColors.text2)),
          ]),
          const SizedBox(height: 4),
          Text.rich(TextSpan(children: [
            TextSpan(text: money(d.amount), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
            TextSpan(text: '   ${d.count} عملية • عمولة ${moneyShort(d.commission)}', style: const TextStyle(fontSize: 12.5, color: AppColors.text2)),
          ])),
          const SizedBox(height: 14),
          Semantics(
            label: 'مبيعات آخر 7 أيام: ${week.map((w) => '${weekdayShort(w.day)} ${moneyShort(w.amount)}').join('، ')}',
            child: SizedBox(
              height: plotH + 24,
              child: Directionality(
                // الأيام بالترتيب من اليمين للشمال زي القراءة، والنهارده آخر عمود
                textDirection: TextDirection.rtl,
                child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
                  for (var i = 0; i < week.length; i++)
                    Expanded(
                      child: GestureDetector(
                        behavior: HitTestBehavior.opaque,
                        onTap: () => setState(() => _sel = i),
                        child: Column(mainAxisAlignment: MainAxisAlignment.end, children: [
                          AnimatedContainer(
                            duration: const Duration(milliseconds: 250),
                            width: 22,
                            height: maxV == 0 ? 3 : (week[i].amount / maxV * plotH).clamp(3, plotH).toDouble(),
                            decoration: BoxDecoration(
                              color: i == sel ? brand : brand.withValues(alpha: .28),
                              borderRadius: const BorderRadius.vertical(top: Radius.circular(4)),
                            ),
                          ),
                          Container(height: 1, color: AppColors.border),
                          const SizedBox(height: 4),
                          Text(
                            i == last ? 'اليوم' : weekdayShort(week[i].day),
                            style: TextStyle(fontSize: 11, color: i == sel ? AppColors.text : AppColors.text2, fontWeight: i == sel ? FontWeight.w700 : FontWeight.w500),
                          ),
                        ]),
                      ),
                    ),
                ]),
              ),
            ),
          ),
        ]),
      ),
    );
  }
}

class _SearchBox extends StatelessWidget {
  const _SearchBox({required this.onTap});
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => Material(
        color: AppColors.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: const BorderSide(color: AppColors.border)),
        child: InkWell(
          borderRadius: BorderRadius.circular(14),
          onTap: onTap,
          child: const SizedBox(
            height: 50,
            child: Row(children: [
              SizedBox(width: 14),
              Icon(Icons.search_rounded, color: AppColors.text2),
              SizedBox(width: 10),
              Text('ابحث عن خدمة… فودافون، كهربا، غاز', style: TextStyle(color: AppColors.text2)),
            ]),
          ),
        ),
      );
}
