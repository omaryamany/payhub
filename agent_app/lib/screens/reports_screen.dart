import 'package:flutter/material.dart';

import '../core/models.dart';
import '../core/session.dart';
import '../theme.dart';
import 'widgets.dart';

/// التقارير: مبيعات وعمولة النهارده والشهر، الحد اليومي، ومبيعات آخر 7 أيام
class ReportsScreen extends StatefulWidget {
  const ReportsScreen({super.key});
  @override
  State<ReportsScreen> createState() => _ReportsScreenState();
}

class _ReportsScreenState extends State<ReportsScreen> {
  Summary? _s;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final r = await Session.instance.api.get('/agent/v1/summary');
      if (mounted) {
        setState(() {
          _s = Summary(r);
          _error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = _s;
    return Scaffold(
      appBar: AppBar(title: const Text('التقارير')),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(physics: const AlwaysScrollableScrollPhysics(), padding: const EdgeInsets.only(bottom: 28), children: [
          if (s == null && _error != null) ErrorRetry(error: _error!, onRetry: _load),
          if (s == null && _error == null) const Padding(padding: EdgeInsets.all(48), child: Center(child: CircularProgressIndicator())),
          if (s != null) ...[
            const SectionTitle('النهارده', icon: Icons.today_rounded),
            Padding(
              padding: AppSpace.page,
              child: Column(children: [
                Row(children: [
                  Expanded(child: StatTile(label: 'المبيعات', value: moneyShort(s.todayAmount), icon: Icons.point_of_sale_rounded)),
                  const SizedBox(width: 10),
                  Expanded(child: StatTile(label: 'عمولتك', value: moneyShort(s.todayCommission), color: goodColor, icon: Icons.savings_rounded)),
                ]),
                const SizedBox(height: 10),
                Row(children: [
                  Expanded(child: StatTile(label: 'عمليات ناجحة', value: '${s.todayCount}', icon: Icons.check_circle_outline_rounded)),
                  const SizedBox(width: 10),
                  Expanded(child: StatTile(label: 'عمولة الشهر', value: moneyShort(s.monthCommission), color: goodColor, icon: Icons.calendar_month_rounded, sub: '${s.monthCount} عملية الشهر ده')),
                ]),
              ]),
            ),
            const SectionTitle('الحد اليومي', icon: Icons.speed_rounded),
            _LimitCard(s: s),
            const SectionTitle('مبيعات آخر 7 أيام', icon: Icons.bar_chart_rounded),
            _WeekChart(s: s),
          ],
        ]),
      ),
    );
  }
}

class _LimitCard extends StatelessWidget {
  const _LimitCard({required this.s});
  final Summary s;
  @override
  Widget build(BuildContext context) {
    final used = s.dailyLimit == 0 ? 0.0 : s.usedToday / s.dailyLimit;
    return Panel(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          const Expanded(child: Text('المتبقي النهارده', style: TextStyle(color: AppColors.text2))),
          Text(moneyShort(s.remainingToday), style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 17, fontFeatures: tabular)),
        ]),
        const SizedBox(height: 10),
        Meter(value: used, color: used > .85 ? warnColor : brand, height: 10),
        const SizedBox(height: 8),
        Text('استخدمت ${moneyShort(s.usedToday)} من ${moneyShort(s.dailyLimit)}', style: const TextStyle(fontSize: 12.5, color: AppColors.text2)),
      ]),
    );
  }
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
    if (week.isEmpty) return const Panel(child: EmptyState(icon: Icons.bar_chart_rounded, text: 'لسه مفيش مبيعات'));
    final maxV = week.map((d) => d.amount).fold<int>(0, (a, b) => a > b ? a : b);
    final last = week.length - 1;
    final sel = _sel ?? last;
    final d = week[sel];
    const plotH = 110.0;
    return Panel(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Expanded(child: Text(money(d.amount), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700, fontFeatures: tabular))),
          Text(sel == last ? 'النهارده' : weekdayShort(d.day), style: const TextStyle(fontSize: 13, color: AppColors.text2, fontWeight: FontWeight.w600)),
        ]),
        Text('${d.count} عملية • عمولة ${moneyShort(d.commission)}', style: const TextStyle(fontSize: 12.5, color: AppColors.text2)),
        const SizedBox(height: 16),
        Semantics(
          label: 'مبيعات آخر 7 أيام: ${week.map((w) => '${weekdayShort(w.day)} ${moneyShort(w.amount)}').join('، ')}',
          child: SizedBox(
            height: plotH + 24,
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
      ]),
    );
  }
}
