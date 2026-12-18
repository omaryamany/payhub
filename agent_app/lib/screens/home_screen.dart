import 'package:flutter/material.dart';

import '../core/announcements_store.dart';
import '../core/catalog_store.dart';
import '../core/models.dart';
import '../core/session.dart';
import '../theme.dart';
import 'catalog_screens.dart';
import 'favorites_screen.dart';
import 'history_screen.dart';
import 'notifications_screen.dart';
import 'pay_screen.dart';
import 'profile_screen.dart';
import 'services_screens.dart';
import 'wallet_screen.dart';
import 'widgets.dart';

/// رقم التاب المفتوح — أي شاشة تقدر تنقل لتاب تاني (مثلاً من "حسابي" لكشف الحساب)
final homeTab = ValueNotifier<int>(0);

/// الهيكل الثابت: هيدر فيه اسم المحل والرصيد فوق كل التابات + شريط سفلي عائم
class HomeShell extends StatefulWidget {
  const HomeShell({super.key});
  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  @override
  void initState() {
    super.initState();
    homeTab.value = 0;
    CatalogStore.instance.load();
    AnnouncementsStore.instance.load();
  }

  static const _tabs = [
    (Icons.grid_view_outlined, Icons.grid_view_rounded, 'الخدمات'),
    (Icons.receipt_long_outlined, Icons.receipt_long_rounded, 'السجل'),
    (Icons.star_outline_rounded, Icons.star_rounded, 'المفضلة'),
    (Icons.account_balance_wallet_outlined, Icons.account_balance_wallet_rounded, 'المحفظة'),
    (Icons.person_outline_rounded, Icons.person_rounded, 'حسابي'),
  ];

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<int>(
      valueListenable: homeTab,
      builder: (context, tab, _) => PopScope(
        // زرار الرجوع من أي تاب بيرجع للخدمات الأول بدل ما يقفل التطبيق
        canPop: tab == 0,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop) homeTab.value = 0;
        },
        child: Scaffold(
          appBar: AppHeader(onWallet: () => homeTab.value = 3),
          body: IndexedStack(index: tab, children: const [
            HomeTab(),
            HistoryTab(),
            FavoritesTab(),
            WalletTab(),
            ProfileTab(),
          ]),
          bottomNavigationBar: _BottomBar(
            index: tab,
            tabs: _tabs,
            onTap: (i) => homeTab.value = i,
          ),
        ),
      ),
    );
  }
}

// ======================================================================= الهيدر
/// شريط علوي ثابت: لوجو، اسم المحل والرصيد (يتخفي)، الإشعارات، والبحث
class AppHeader extends StatelessWidget implements PreferredSizeWidget {
  const AppHeader({super.key, required this.onWallet});
  final VoidCallback onWallet;

  @override
  Size get preferredSize => const Size.fromHeight(78);

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    return Container(
      padding: EdgeInsets.fromLTRB(12, top + 10, 12, 12),
      decoration: const BoxDecoration(
        gradient: LinearGradient(begin: Alignment.topRight, end: Alignment.bottomLeft, colors: [AppColors.brandDark, AppColors.brandDeep, AppColors.brand]),
        boxShadow: [BoxShadow(color: Color(0x33081A3A), blurRadius: 16, offset: Offset(0, 4))],
      ),
      child: Row(children: [
        const BrandMark(size: 46, light: true),
        const SizedBox(width: 10),
        Expanded(child: _BalancePill(onTap: onWallet)),
        const SizedBox(width: 10),
        ListenableBuilder(
          listenable: AnnouncementsStore.instance,
          builder: (context, _) {
            final n = AnnouncementsStore.instance.unread;
            return _HeaderButton(
              icon: Icons.notifications_none_rounded,
              tooltip: n > 0 ? 'الإشعارات، $n جديد' : 'الإشعارات',
              badge: n,
              onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const NotificationsScreen())),
            );
          },
        ),
        const SizedBox(width: 8),
        _HeaderButton(
          icon: Icons.search_rounded,
          tooltip: 'ابحث عن خدمة',
          onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const ServiceSearchScreen())),
        ),
      ]),
    );
  }
}

class _BalancePill extends StatelessWidget {
  const _BalancePill({required this.onTap});
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: Listenable.merge([Session.instance, hideBalance]),
        builder: (context, _) {
          final me = Session.instance.me;
          final hidden = hideBalance.value;
          return Semantics(
            button: true,
            label: me == null ? 'الرصيد' : '${me.shopName}، الرصيد ${hidden ? 'مخفي' : money(me.balance)}',
            excludeSemantics: true,
            child: Material(
              color: Colors.white.withValues(alpha: .1),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: BorderSide(color: Colors.white.withValues(alpha: .14))),
              child: InkWell(
                borderRadius: BorderRadius.circular(16),
                onTap: onTap,
                onLongPress: () => hideBalance.value = !hidden,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 5, 6, 5),
                  child: Row(children: [
                    Expanded(
                      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text(me?.shopName ?? '', maxLines: 1, overflow: TextOverflow.ellipsis,
                            style: TextStyle(color: Colors.white.withValues(alpha: .88), fontSize: 12.5, fontWeight: FontWeight.w500, height: 1.3)),
                        Row(children: [
                          const Icon(Icons.account_balance_wallet_rounded, size: 17, color: AppColors.accent),
                          const SizedBox(width: 6),
                          Flexible(
                            child: FittedBox(
                              fit: BoxFit.scaleDown,
                              alignment: AlignmentDirectional.centerStart,
                              child: Text(
                                me == null ? '—' : (hidden ? '• • • • •' : amountText(me.balance)),
                                style: const TextStyle(color: AppColors.accent, fontSize: 19, fontWeight: FontWeight.w700, height: 1.25, fontFeatures: tabular),
                              ),
                            ),
                          ),
                          if (me != null && !hidden) ...[
                            const SizedBox(width: 4),
                            Text('ج.م', style: TextStyle(color: Colors.white.withValues(alpha: .8), fontSize: 11.5, fontWeight: FontWeight.w600)),
                          ],
                        ]),
                      ]),
                    ),
                    IconButton(
                      tooltip: hidden ? 'إظهار الرصيد' : 'إخفاء الرصيد',
                      visualDensity: VisualDensity.compact,
                      onPressed: () => hideBalance.value = !hidden,
                      icon: Icon(hidden ? Icons.visibility_outlined : Icons.visibility_off_outlined, color: Colors.white.withValues(alpha: .82), size: 19),
                    ),
                  ]),
                ),
              ),
            ),
          );
        },
      );
}

class _HeaderButton extends StatelessWidget {
  const _HeaderButton({required this.icon, required this.tooltip, required this.onTap, this.badge = 0});
  final IconData icon;
  final String tooltip;
  final VoidCallback onTap;
  final int badge;
  @override
  Widget build(BuildContext context) => Tooltip(
        message: tooltip,
        child: Material(
          color: Colors.white.withValues(alpha: .1),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: BorderSide(color: Colors.white.withValues(alpha: .14))),
          child: InkWell(
            borderRadius: BorderRadius.circular(14),
            onTap: onTap,
            child: SizedBox(
              width: 46,
              height: 46,
              child: Stack(alignment: Alignment.center, clipBehavior: Clip.none, children: [
                Icon(icon, color: Colors.white, size: 24),
                if (badge > 0)
                  PositionedDirectional(
                    top: 7,
                    end: 7,
                    child: Container(
                      constraints: const BoxConstraints(minWidth: 17),
                      padding: const EdgeInsets.symmetric(horizontal: 4),
                      height: 17,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(color: const Color(0xFFE5484D), borderRadius: BorderRadius.circular(9), border: Border.all(color: AppColors.brandDeep, width: 1.5)),
                      child: Text(badge > 9 ? '9+' : '$badge', style: const TextStyle(color: Colors.white, fontSize: 10, fontWeight: FontWeight.w700, height: 1.1)),
                    ),
                  ),
              ]),
            ),
          ),
        ),
      );
}

// ======================================================================= الشريط السفلي
class _BottomBar extends StatelessWidget {
  const _BottomBar({required this.index, required this.tabs, required this.onTap});
  final int index;
  final List<(IconData, IconData, String)> tabs;
  final ValueChanged<int> onTap;

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.paddingOf(context).bottom;
    return Padding(
      padding: EdgeInsets.fromLTRB(12, 4, 12, bottom > 0 ? bottom : 10),
      child: Container(
        height: 68,
        padding: const EdgeInsets.all(6),
        decoration: BoxDecoration(
          gradient: const LinearGradient(begin: Alignment.topRight, end: Alignment.bottomLeft, colors: [AppColors.brandDark, AppColors.brandDeep]),
          borderRadius: BorderRadius.circular(22),
          boxShadow: const [BoxShadow(color: Color(0x40081A3A), blurRadius: 20, offset: Offset(0, 8))],
        ),
        child: Row(children: [
          for (var i = 0; i < tabs.length; i++)
            Expanded(
              child: Semantics(
                selected: i == index,
                button: true,
                label: tabs[i].$3,
                excludeSemantics: true,
                child: InkWell(
                  borderRadius: BorderRadius.circular(16),
                  onTap: () => onTap(i),
                  child: AnimatedContainer(
                    duration: const Duration(milliseconds: 180),
                    decoration: BoxDecoration(
                      color: i == index ? Colors.white.withValues(alpha: .13) : Colors.transparent,
                      borderRadius: BorderRadius.circular(16),
                    ),
                    child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                      Icon(i == index ? tabs[i].$2 : tabs[i].$1, size: 23, color: i == index ? AppColors.accent : Colors.white.withValues(alpha: .72)),
                      const SizedBox(height: 2),
                      Text(tabs[i].$3,
                          style: TextStyle(
                            fontSize: 11.5,
                            height: 1.2,
                            fontWeight: i == index ? FontWeight.w700 : FontWeight.w500,
                            color: i == index ? Colors.white : Colors.white.withValues(alpha: .72),
                          )),
                    ]),
                  ),
                ),
              ),
            ),
        ]),
      ),
    );
  }
}

// ======================================================================= الخدمات (الرئيسية)
/// الصفحة الرئيسية = الخدمات بس: الأكثر استخدامًا + كل الأقسام.
/// التقارير والإحصائيات في "حسابي ← التقارير"، والعمليات في "السجل".
class HomeTab extends StatefulWidget {
  const HomeTab({super.key});
  @override
  State<HomeTab> createState() => _HomeTabState();
}

class _HomeTabState extends State<HomeTab> {
  List<String> _top = const [];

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
        Session.instance.refreshMe().then((_) => <String, dynamic>{}),
      ]);
      if (mounted) setState(() => _top = Summary(r[0]).topServices);
    } catch (_) {
      // الأكثر استخدامًا مش أساسي — الخدمات نفسها من الكتالوج
    }
  }

  Future<void> _refresh() => Future.wait([_load(), CatalogStore.instance.load(force: true), AnnouncementsStore.instance.load()]);

  @override
  Widget build(BuildContext context) {
    return RefreshIndicator(
      onRefresh: _refresh,
      child: ListenableBuilder(
        listenable: Listenable.merge([CatalogStore.instance, AnnouncementsStore.instance]),
        builder: (context, _) {
          final store = CatalogStore.instance;
          if (store.roots.isEmpty) {
            return ListView(physics: const AlwaysScrollableScrollPhysics(), children: [
              if (store.error != null)
                ErrorRetry(error: store.error!, onRetry: () => store.load(force: true))
              else
                const SizedBox(height: 240, child: Center(child: CircularProgressIndicator())),
            ]);
          }
          final quick = _top.map(store.find).whereType<ServiceItem>().take(4).toList();
          final notice = AnnouncementsStore.instance.items.where((a) => !a.read).firstOrNull;
          return ListView(physics: const AlwaysScrollableScrollPhysics(), padding: const EdgeInsets.only(bottom: 20), children: [
            if (notice != null) _NoticeStrip(a: notice),
            if (quick.isNotEmpty) ...[
              const SectionTitle('الأكثر استخدامًا', icon: Icons.bolt_rounded),
              Panel(
                padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 6),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  for (final q in quick)
                    Expanded(child: ServiceTile(service: q, onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => PayScreen(service: q))))),
                  for (var i = quick.length; i < 4; i++) const Expanded(child: SizedBox()),
                ]),
              ),
            ],
            const SectionTitle('كل الخدمات', icon: Icons.grid_view_rounded),
            CategoryGrid(nodes: store.roots),
          ]);
        },
      ),
    );
  }
}

/// آخر إشعار مش مقروء فوق الخدمات — بيفتح صفحة الإشعارات
class _NoticeStrip extends StatelessWidget {
  const _NoticeStrip({required this.a});
  final Announcement a;
  @override
  Widget build(BuildContext context) {
    final look = announcementLook(a.level);
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 0),
      child: Material(
        color: look.color.withValues(alpha: .08),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: BorderSide(color: look.color.withValues(alpha: .25))),
        child: InkWell(
          borderRadius: BorderRadius.circular(16),
          onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const NotificationsScreen())),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 10, 8, 10),
            child: Row(children: [
              Container(
                width: 36,
                height: 36,
                decoration: BoxDecoration(color: look.color, borderRadius: BorderRadius.circular(11)),
                child: Icon(look.icon, color: Colors.white, size: 20),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(a.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14)),
                  Text(a.body.replaceAll('\n', ' '), maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12.5, color: AppColors.text2)),
                ]),
              ),
              const Icon(Icons.chevron_left_rounded, color: AppColors.text2),
            ]),
          ),
        ),
      ),
    );
  }
}
