import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../config.dart';
import '../core/models.dart';
import '../core/session.dart';
import '../theme.dart';
import 'widgets.dart';

class ProfileTab extends StatelessWidget {
  const ProfileTab({super.key});

  Future<void> _changePin(BuildContext context) async {
    final current = await askPin(context, title: 'الرقم السري الحالي');
    if (current == null || !context.mounted) return;
    final next = await askPin(context, title: 'الرقم السري الجديد', subtitle: '6 أرقام مش متكررة ولا متسلسلة');
    if (next == null || !context.mounted) return;
    final again = await askPin(context, title: 'أكد الرقم السري الجديد');
    if (again == null || !context.mounted) return;
    if (again != next) return showErrorText(context, 'الرقمين مش زي بعض، جرّب تاني');
    try {
      await Session.instance.api.postSigned('/agent/v1/auth/change-pin', {'currentPin': current, 'newPin': next});
      if (context.mounted) showOk(context, 'تم تغيير الرقم السري');
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }

  Future<void> _logout(BuildContext context) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('تسجيل الخروج؟'),
        content: const Text('هتحتاج كلمة السر عشان تدخل تاني.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('إلغاء')),
          TextButton(onPressed: () => Navigator.pop(c, true), style: TextButton.styleFrom(foregroundColor: badColor), child: const Text('خروج')),
        ],
      ),
    );
    if (ok == true) await Session.instance.logout();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('حسابي')),
      body: ListenableBuilder(
        listenable: Session.instance,
        builder: (context, _) {
          final me = Session.instance.me;
          if (me == null) return const SizedBox();
          return ListView(padding: const EdgeInsets.only(bottom: 32), children: [
            Panel(
              child: Row(children: [
                Container(
                  width: 56,
                  height: 56,
                  decoration: BoxDecoration(color: brand.withValues(alpha: .1), borderRadius: BorderRadius.circular(18)),
                  child: const Icon(Icons.storefront_rounded, color: brand, size: 28),
                ),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(me.shopName, style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700)),
                    const SizedBox(height: 2),
                    Text('الشريحة: ${me.tier}', style: const TextStyle(color: AppColors.text2, fontSize: 13)),
                  ]),
                ),
                OutlinedButton.icon(
                  style: OutlinedButton.styleFrom(minimumSize: const Size(0, 38), padding: const EdgeInsets.symmetric(horizontal: 12)),
                  onPressed: () {
                    Clipboard.setData(ClipboardData(text: me.code));
                    showOk(context, 'تم نسخ كود الوكيل');
                  },
                  icon: const Icon(Icons.copy_rounded, size: 16),
                  label: Text(me.code, textDirection: TextDirection.ltr),
                ),
              ]),
            ),
            const SectionTitle('حدود الحساب'),
            Panel(
              child: Column(children: [
                KV('رصيد المحفظة', money(me.balance), bold: true),
                const Divider(),
                KV('الحد اليومي', money(me.dailyLimit)),
                KV('حد العملية الواحدة', money(me.perTxnLimit)),
              ]),
            ),
            const SectionTitle('الأمان'),
            Panel(
              padding: EdgeInsets.zero,
              child: Column(children: [
                _Item(icon: Icons.pin_outlined, title: 'تغيير الرقم السري (PIN)', onTap: () => _changePin(context)),
                const Divider(indent: 56),
                ValueListenableBuilder(
                  valueListenable: hideBalance,
                  builder: (_, hidden, _) => SwitchListTile(
                    secondary: const Icon(Icons.visibility_off_outlined, color: AppColors.text2),
                    title: const Text('إخفاء الرصيد في الرئيسية', style: TextStyle(fontWeight: FontWeight.w600, fontSize: 14.5)),
                    value: hidden,
                    onChanged: (v) => hideBalance.value = v,
                  ),
                ),
              ]),
            ),
            const SectionTitle('نصايح مهمة'),
            const Panel(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                _Tip('ما تديش الرقم السري أو كود التفعيل لأي حد، حتى لو قال إنه من الشركة.'),
                _Tip('لو عملية فضلت "قيد التأكيد" ما تكررهاش — النظام بيتابعها لوحده.'),
                _Tip('اتأكد من رقم العميل قبل الدفع، العمليات الناجحة ما بترجعش.'),
              ]),
            ),
            const SizedBox(height: 16),
            Panel(
              padding: EdgeInsets.zero,
              child: _Item(icon: Icons.logout_rounded, title: 'تسجيل الخروج', color: badColor, onTap: () => _logout(context)),
            ),
            const SizedBox(height: 16),
            const Center(child: Text('PayHub • إصدار ${AppConfig.appVersion}', style: TextStyle(color: AppColors.text2, fontSize: 12))),
          ]);
        },
      ),
    );
  }
}

class _Item extends StatelessWidget {
  const _Item({required this.icon, required this.title, required this.onTap, this.color});
  final IconData icon;
  final String title;
  final VoidCallback onTap;
  final Color? color;
  @override
  Widget build(BuildContext context) => ListTile(
        leading: Icon(icon, color: color ?? AppColors.text2),
        title: Text(title, style: TextStyle(fontWeight: FontWeight.w600, fontSize: 14.5, color: color)),
        trailing: color == null ? const Icon(Icons.chevron_left_rounded, color: AppColors.text2) : null,
        onTap: onTap,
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
          Expanded(child: Text(text, style: const TextStyle(fontSize: 13, height: 1.55))),
        ]),
      );
}
