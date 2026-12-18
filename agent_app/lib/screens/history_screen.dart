import 'package:flutter/material.dart';

import '../core/catalog_store.dart';
import '../core/models.dart';
import '../core/session.dart';
import '../theme.dart';
import 'pay_screen.dart';
import 'widgets.dart';

/// سطر عملية: أيقونة الخدمة، الرقم، الوقت، المبلغ والحالة
class TxTile extends StatelessWidget {
  const TxTile({super.key, required this.tx, this.onChanged});
  final TxView tx;
  final VoidCallback? onChanged;

  @override
  Widget build(BuildContext context) {
    final failed = tx.status == 'FAILED';
    return InkWell(
      onTap: () async {
        try {
          final fresh = await Session.instance.api.get('/agent/v1/payments/${tx.ref}');
          if (!context.mounted) return;
          await Navigator.push(context, MaterialPageRoute(builder: (_) => ReceiptScreen(tx: TxView(fresh), fromHistory: true)));
          onChanged?.call();
        } catch (e) {
          if (context.mounted) showError(context, e);
        }
      },
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        child: Row(children: [
          ServiceAvatar(code: tx.serviceCode, kind: CatalogStore.instance.kindOf(tx.serviceCode), size: 44),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(tx.serviceName, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600)),
              const SizedBox(height: 2),
              Row(children: [
                Text(tx.account, textDirection: TextDirection.ltr, style: const TextStyle(fontSize: 12.5, color: AppColors.text2, fontFeatures: tabular)),
                const Text('  •  ', style: TextStyle(fontSize: 12.5, color: AppColors.text2)),
                Text(timeText(tx.createdAt), style: const TextStyle(fontSize: 12.5, color: AppColors.text2)),
              ]),
            ]),
          ),
          const SizedBox(width: 8),
          Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
            Text(
              money(tx.total),
              style: TextStyle(
                fontWeight: FontWeight.w700,
                fontSize: 15,
                fontFeatures: tabular,
                color: failed ? AppColors.text2 : AppColors.text,
                decoration: failed ? TextDecoration.lineThrough : null,
              ),
            ),
            const SizedBox(height: 4),
            StatusChip(tx.status, small: true),
          ]),
        ]),
      ),
    );
  }
}

class HistoryTab extends StatefulWidget {
  const HistoryTab({super.key});
  @override
  State<HistoryTab> createState() => _HistoryTabState();
}

class _HistoryTabState extends State<HistoryTab> {
  static const _filters = [(null, 'الكل'), ('SUCCESS', 'ناجحة'), ('FAILED', 'فاشلة'), ('PENDING', 'قيد التأكيد')];

  final List<TxView> _items = [];
  String? _status;
  int? _next;
  bool _loading = false;
  bool _done = false;
  Object? _error;
  int _gen = 0; // لتجاهل ردود طلبات قديمة بعد تغيير الفلتر

  @override
  void initState() {
    super.initState();
    _more(reset: true);
    dataChanged.addListener(_onChanged);
  }

  void _onChanged() => _more(reset: true);

  @override
  void dispose() {
    dataChanged.removeListener(_onChanged);
    super.dispose();
  }

  Future<void> _more({bool reset = false}) async {
    if (!reset && (_loading || _done)) return;
    final gen = reset ? ++_gen : _gen;
    setState(() {
      _loading = true;
      _error = null;
      if (reset) {
        _items.clear();
        _next = null;
        _done = false;
      }
    });
    try {
      final q = <String>[if (_status != null) 'status=$_status', if (_next != null) 'before=$_next'];
      final r = await Session.instance.api.get('/agent/v1/payments${q.isEmpty ? '' : '?${q.join('&')}'}');
      if (gen != _gen || !mounted) return;
      setState(() {
        _items.addAll((r['items'] as List).map((e) => TxView(e as Map<String, dynamic>)));
        _next = (r['nextBefore'] as num?)?.toInt();
        _done = _next == null;
      });
    } catch (e) {
      if (gen == _gen && mounted) setState(() => _error = e);
    } finally {
      if (gen == _gen && mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    // تجميع العمليات حسب اليوم: كل يوم في كارت
    final groups = <(String, List<TxView>)>[];
    for (final t in _items) {
      final d = dayLabel(t.createdAt);
      if (groups.isEmpty || groups.last.$1 != d) groups.add((d, []));
      groups.last.$2.add(t);
    }

    return Scaffold(
      appBar: const PageHeading(icon: Icons.history_rounded, title: 'السجل', subtitle: 'عمليات اليوم والأرشيف'),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 4),
          child: SegmentedTabs(
            labels: [for (final (_, label) in _filters) label],
            index: _filters.indexWhere((f) => f.$1 == _status),
            onChanged: (i) {
              final value = _filters[i].$1;
              if (_status == value) return;
              _status = value;
              _more(reset: true);
            },
          ),
        ),
        Expanded(
          child: RefreshIndicator(
            onRefresh: () => _more(reset: true),
            child: NotificationListener<ScrollNotification>(
              onNotification: (n) {
                if (n.metrics.pixels > n.metrics.maxScrollExtent - 300) _more();
                return false;
              },
              child: ListView.builder(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.only(bottom: 24),
                itemCount: groups.length + 1,
                itemBuilder: (context, i) {
                  if (i == groups.length) {
                    if (_error != null) return ErrorRetry(error: _error!, onRetry: () => _more(reset: _items.isEmpty));
                    if (_loading) return const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator()));
                    if (_items.isEmpty) {
                      return EmptyState(
                        icon: Icons.receipt_long_outlined,
                        text: _status == null ? 'لسه مفيش عمليات' : 'مفيش عمليات بالحالة دي',
                      );
                    }
                    return const SizedBox(height: 8);
                  }
                  final (day, txs) = groups[i];
                  final ok = txs.where((t) => t.status == 'SUCCESS').fold<int>(0, (a, t) => a + t.total);
                  return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    Padding(
                      padding: const EdgeInsets.fromLTRB(20, 16, 20, 6),
                      child: Row(children: [
                        Expanded(child: Text(day, style: const TextStyle(fontWeight: FontWeight.w700, color: AppColors.text, fontSize: 13.5))),
                        if (ok > 0) Text('ناجح ${money(ok)}', style: const TextStyle(color: AppColors.text2, fontSize: 12.5, fontWeight: FontWeight.w600, fontFeatures: tabular)),
                      ]),
                    ),
                    Panel(
                      padding: EdgeInsets.zero,
                      child: Column(children: [
                        for (var j = 0; j < txs.length; j++) ...[
                          if (j > 0) const Divider(indent: 72),
                          TxTile(tx: txs[j], onChanged: () => _more(reset: true)),
                        ],
                      ]),
                    ),
                  ]);
                },
              ),
            ),
          ),
        ),
      ]),
    );
  }
}
