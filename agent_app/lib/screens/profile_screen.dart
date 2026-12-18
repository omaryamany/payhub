import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../config.dart';
import '../core/catalog_store.dart';
import '../core/models.dart';
import '../core/session.dart';
import '../theme.dart';
import 'home_screen.dart';
import 'notifications_screen.dart';
import 'reports_screen.dart';
import 'wallet_screen.dart';
import 'widgets.dart';

/// حسابي: ملخص الحساب، اختصارات (التقارير، كشف الحساب…)، وإجراءات
class ProfileTab extends StatelessWidget {
  const ProfileTab({super.key});

  Future<void> _logout(BuildContext context) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('تسجيل الخروج؟'),
        content: const Text('هتحتاج رقم الموبايل وكلمة السر عشان تدخل تاني.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('إلغاء')),
          TextButton(onPressed: () => Navigator.pop(c, true), style: TextButton.styleFrom(foregroundColor: badColor), child: const Text('خروج')),
        ],
      ),
    );
    if (ok == true) await Session.instance.logout();
  }

  Future<void> _refreshBalance(BuildContext context) async {
    try {
      await Session.instance.refreshMe();
      dataChanged.value++;
      if (context.mounted) showOk(context, 'تم تحديث الرصيد');
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }

  Future<void> _refreshCatalog(BuildContext context) async {
    await CatalogStore.instance.load(force: true);
    if (!context.mounted) return;
    final err = CatalogStore.instance.error;
    err == null ? showOk(context, 'تم تحديث قائمة الخدمات') : showError(context, err);
  }

  void _showInfo(BuildContext context, Me me) => showModalBottomSheet<void>(
        context: context,
        builder: (c) => SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              const Text('بيانات المحل', textAlign: TextAlign.center, style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
              const SizedBox(height: 12),
              KV('اسم المحل', me.shopName),
              KV('كود التاجر', me.code, ltr: true),
              KV('الشريحة', me.tier),
              if (me.phoneLast4 != null) KV('الموبايل', '•••• ${me.phoneLast4}', ltr: true),
              if (me.governorate != null) KV('العنوان', [me.city, me.governorate].whereType<String>().join(' — ')),
              const Divider(height: 24),
              KV('حد العملية الواحدة', money(me.perTxnLimit)),
              KV('الحد اليومي', money(me.dailyLimit)),
              if (me.creditLimit > 0) KV('حد الآجل', money(me.creditLimit)),
              const SizedBox(height: 8),
              const Text('لتعديل أي بيانات كلّم الدعم — التعديل بيتراجع من الإدارة.', textAlign: TextAlign.center, style: TextStyle(fontSize: 12.5, color: AppColors.text2)),
            ]),
          ),
        ),
      );

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: const PageHeading(icon: Icons.person_rounded, title: 'حسابي', subtitle: 'ملخص الحساب والاختصارات', color: AppColors.brandDeep),
      body: ListenableBuilder(
        listenable: Listenable.merge([Session.instance, hideBalance]),
        builder: (context, _) {
          final me = Session.instance.me;
          if (me == null) return const SizedBox();
          final hidden = hideBalance.value;
          String m(int v) => hidden ? '• • • •' : moneyShort(v);
          return ListView(padding: const EdgeInsets.only(bottom: 24), children: [
            // ---- كارت المحل
            Panel(
              child: Row(children: [
                Container(
                  width: 52,
                  height: 52,
                  decoration: BoxDecoration(color: brand.withValues(alpha: .1), borderRadius: BorderRadius.circular(16)),
                  child: const Icon(Icons.storefront_rounded, color: brand, size: 27),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(me.shopName, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 16.5, fontWeight: FontWeight.w700)),
                    Text('الشريحة: ${me.tier}', style: const TextStyle(color: AppColors.text2, fontSize: 13)),
                  ]),
                ),
                OutlinedButton.icon(
                  style: OutlinedButton.styleFrom(minimumSize: const Size(0, 38), padding: const EdgeInsets.symmetric(horizontal: 12)),
                  onPressed: () {
                    Clipboard.setData(ClipboardData(text: me.code));
                    showOk(context, 'تم نسخ كود التاجر');
                  },
                  icon: const Icon(Icons.copy_rounded, size: 16),
                  label: Text(me.code, textDirection: TextDirection.ltr, style: const TextStyle(fontFeatures: tabular)),
                ),
              ]),
            ),

            // ---- ملخص الحساب
            const SectionTitle('ملخص الحساب', icon: Icons.dashboard_rounded),
            Padding(
              padding: AppSpace.page,
              child: Row(children: [
                Expanded(child: StatTile(label: 'الرصيد', value: m(me.balance), color: me.balance < 0 ? badColor : brand, icon: Icons.account_balance_wallet_rounded)),
                const SizedBox(width: 10),
                Expanded(
                  child: me.creditLimit > 0
                      ? StatTile(label: 'المتاح بالآجل', value: m(me.available), icon: Icons.handshake_rounded, sub: 'حد الآجل ${moneyShort(me.creditLimit)}')
                      : StatTile(label: 'حد العملية', value: moneyShort(me.perTxnLimit), icon: Icons.speed_rounded, sub: 'الحد اليومي ${moneyShort(me.dailyLimit)}'),
                ),
              ]),
            ),

            // ---- اختصارات
            const SectionTitle('اختصارات', icon: Icons.apps_rounded),
            Padding(
              padding: AppSpace.page,
              child: GridView.count(
                crossAxisCount: 3,
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                mainAxisSpacing: 10,
                crossAxisSpacing: 10,
                childAspectRatio: 1.08,
                children: [
                  _Shortcut(icon: Icons.pie_chart_rounded, color: const Color(0xFF1650A8), label: 'التقارير',
                      onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const ReportsScreen()))),
                  _Shortcut(icon: Icons.receipt_long_rounded, color: const Color(0xFFC2410C), label: 'السجل', onTap: () => homeTab.value = 1),
                  _Shortcut(icon: Icons.add_card_rounded, color: const Color(0xFF067647), label: 'شحن الرصيد', onTap: () => showTopupSheet(context)),
                  _Shortcut(icon: Icons.account_balance_rounded, color: const Color(0xFF0E7490), label: 'كشف الحساب', onTap: () => homeTab.value = 3),
                  _Shortcut(icon: Icons.notifications_rounded, color: const Color(0xFF6927DA), label: 'الإشعارات',
                      onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const NotificationsScreen()))),
                  _Shortcut(icon: Icons.badge_rounded, color: const Color(0xFF0F172A), label: 'بياناتي', onTap: () => _showInfo(context, me)),
                ],
              ),
            ),

            // ---- إجراءات
            const SectionTitle('إجراءات', icon: Icons.bolt_rounded),
            _Action(icon: Icons.sync_rounded, color: goodColor, title: 'تحديث الرصيد', subtitle: 'جلب الرصيد من السيرفر', onTap: () => _refreshBalance(context)),
            _Action(icon: Icons.layers_rounded, color: brand, title: 'تحديث قائمة الخدمات', subtitle: 'إعادة تحميل الخدمات والأسعار', onTap: () => _refreshCatalog(context)),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
              child: Material(
                color: AppColors.surface,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18), side: const BorderSide(color: AppColors.border)),
                child: SwitchListTile(
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
                  secondary: _ActionIcon(icon: Icons.visibility_off_rounded, color: AppColors.text2),
                  title: const Text('إخفاء الرصيد', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
                  subtitle: const Text('الرصيد يظهر نقط لحد ما تضغط عليه', style: TextStyle(fontSize: 12.5, color: AppColors.text2)),
                  value: hidden,
                  onChanged: (v) => hideBalance.value = v,
                ),
              ),
            ),
            _Action(icon: Icons.logout_rounded, color: badColor, title: 'تسجيل الخروج', subtitle: 'الخروج من الحساب على الجهاز ده', onTap: () => _logout(context)),

            const SectionTitle('نصايح مهمة', icon: Icons.shield_rounded),
            const Panel(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                _Tip('ما تديش كلمة السر أو كود التفعيل لأي حد، حتى لو قال إنه من الشركة.'),
                _Tip('لو عملية فضلت "قيد التأكيد" ما تكررهاش — النظام بيتابعها لوحده.'),
                _Tip('اتأكد من رقم العميل والمبلغ قبل التأكيد، العمليات الناجحة ما بترجعش.'),
              ]),
            ),
            const SizedBox(height: 16),
            const Center(child: Text('PayHub • إصدار ${AppConfig.appVersion}', style: TextStyle(color: AppColors.text2, fontSize: 12))),
          ]);
        },
      ),
    );
  }
}

class _Shortcut extends StatelessWidget {
  const _Shortcut({required this.icon, required this.color, required this.label, required this.onTap});
  final IconData icon;
  final Color color;
  final String label;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => Material(
        color: AppColors.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18), side: const BorderSide(color: AppColors.border)),
        child: InkWell(
          borderRadius: BorderRadius.circular(18),
          onTap: onTap,
          child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
            Container(
              width: 44,
              height: 44,
              decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(14)),
              child: Icon(icon, color: Colors.white, size: 23),
            ),
            const SizedBox(height: 8),
            Text(label, textAlign: TextAlign.center, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w700)),
          ]),
        ),
      );
}

class _ActionIcon extends StatelessWidget {
  const _ActionIcon({required this.icon, required this.color});
  final IconData icon;
  final Color color;
  @override
  Widget build(BuildContext context) => Container(
        width: 42,
        height: 42,
        decoration: BoxDecoration(color: color.withValues(alpha: .1), borderRadius: BorderRadius.circular(13)),
        child: Icon(icon, color: color, size: 22),
      );
}

class _Action extends StatelessWidget {
  const _Action({required this.icon, required this.color, required this.title, required this.subtitle, required this.onTap});
  final IconData icon;
  final Color color;
  final String title;
  final String subtitle;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
        child: Material(
          color: AppColors.surface,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18), side: const BorderSide(color: AppColors.border)),
          child: ListTile(
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
            contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
            leading: _ActionIcon(icon: icon, color: color),
            title: Text(title, style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15, color: color == badColor ? badColor : AppColors.text)),
            subtitle: Text(subtitle, style: const TextStyle(fontSize: 12.5, color: AppColors.text2)),
            trailing: const Icon(Icons.chevron_left_rounded, color: AppColors.text2),
            onTap: onTap,
          ),
        ),
      );
}

class _Tip extends StatelessWidget {
  const _Tip(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 5),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Padding(padding: EdgeInsets.only(top: 3), child: Icon(Icons.shield_outlined, size: 17, color: brand)),
          const SizedBox(width: 10),
          Expanded(child: Text(text, style: const TextStyle(fontSize: 13.5, height: 1.6))),
        ]),
      );
}
