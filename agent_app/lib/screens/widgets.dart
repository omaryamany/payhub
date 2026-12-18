import 'package:flutter/material.dart';

import '../core/api_client.dart';
import '../config.dart';
import '../theme.dart';

const brand = AppColors.brand;
const goodColor = AppColors.good;
const badColor = AppColors.bad;
const warnColor = AppColors.warn;

String errorText(Object e) => e is ApiException ? e.message : 'حصل خطأ غير متوقع';

void showError(BuildContext context, Object e) => showErrorText(context, errorText(e));

void showErrorText(BuildContext context, String msg) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(msg), backgroundColor: badColor));
}

void showOk(BuildContext context, String msg) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(msg), backgroundColor: goodColor));
}

// ------------------------------------------------------------------ status
class StatusChip extends StatelessWidget {
  const StatusChip(this.status, {super.key, this.small = false, this.request = false});
  final String status;
  final bool small;

  /// طلب شحن (بيتراجع من الحسابات) مش عملية دفع (بتتأكد مع الشركة)
  final bool request;
  @override
  Widget build(BuildContext context) {
    final (label, color) = switch (status) {
      'SUCCESS' => ('ناجحة', goodColor),
      'FAILED' => ('فاشلة', badColor),
      'APPROVED' => ('تمت الموافقة', goodColor),
      'REJECTED' => ('مرفوض', badColor),
      'PENDING' when request => ('قيد المراجعة', warnColor),
      _ => ('قيد التأكيد', warnColor),
    };
    return Container(
      padding: EdgeInsets.symmetric(horizontal: small ? 8 : 10, vertical: small ? 0 : 2),
      decoration: BoxDecoration(color: color.withValues(alpha: .1), borderRadius: BorderRadius.circular(20)),
      child: Text(label, style: TextStyle(color: color, fontWeight: FontWeight.w700, fontSize: small ? 11 : 12)),
    );
  }
}

// ------------------------------------------------------------------ services
class ServiceAvatar extends StatelessWidget {
  const ServiceAvatar({super.key, required this.code, required this.kind, this.size = 48, this.logo});
  final String code;
  final String kind;
  final double size;
  final String? logo;
  @override
  Widget build(BuildContext context) {
    final look = ServiceLook.of(code, kind);
    // مربع بلون الجهة وأيقونة بيضا: واضح على أي خلفية (بدل أيقونة ملونة على لون فاتح منها)
    final fallback = Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(size * .3),
        gradient: LinearGradient(
          begin: Alignment.topRight,
          end: Alignment.bottomLeft,
          colors: [Color.lerp(look.color, Colors.white, .14)!, look.color],
        ),
      ),
      child: Icon(look.icon, color: Colors.white, size: size * .5),
    );
    return logo == null ? fallback : LogoImage(sha: logo!, size: size, fallback: fallback);
  }
}

/// عنوان الصفحة في التابات (تحت الهيدر الثابت): أيقونة + عنوان + وصف
class PageHeading extends StatelessWidget implements PreferredSizeWidget {
  const PageHeading({super.key, required this.icon, required this.title, this.subtitle, this.color = brand, this.action});
  final IconData icon;
  final String title;
  final String? subtitle;
  final Color color;
  final Widget? action;

  @override
  Size get preferredSize => const Size.fromHeight(84);

  @override
  Widget build(BuildContext context) => Container(
        color: AppColors.bg,
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
        child: Row(children: [
          Container(
            width: 50,
            height: 50,
            decoration: BoxDecoration(
              color: color,
              borderRadius: BorderRadius.circular(16),
              boxShadow: [BoxShadow(color: color.withValues(alpha: .28), blurRadius: 14, offset: const Offset(0, 6))],
            ),
            child: Icon(icon, color: Colors.white, size: 25),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700, height: 1.25)),
              if (subtitle != null)
                Text(subtitle!, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 13, color: AppColors.text2, height: 1.35)),
            ]),
          ),
          ?action,
        ]),
      );
}

/// لوجو مرفوع من لوحة الإدارة (بالبصمة) — ولو ما اتحملش يرجع للشكل الافتراضي
class LogoImage extends StatelessWidget {
  const LogoImage({super.key, required this.sha, required this.size, required this.fallback});
  final String sha;
  final double size;
  final Widget fallback;
  @override
  Widget build(BuildContext context) => Container(
        width: size,
        height: size,
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(size * .28),
          border: Border.all(color: AppColors.border),
        ),
        clipBehavior: Clip.antiAlias,
        child: Image.network(
          '${AppConfig.apiBase}/catalog-logos/$sha',
          fit: BoxFit.contain,
          errorBuilder: (_, _, _) => fallback,
          frameBuilder: (_, child, frame, sync) => sync || frame != null ? child : const SizedBox(),
        ),
      );
}

class SectionTitle extends StatelessWidget {
  const SectionTitle(this.title, {super.key, this.action, this.onAction, this.icon});
  final String title;
  final String? action;
  final VoidCallback? onAction;
  final IconData? icon;
  @override
  Widget build(BuildContext context) => Padding(
        padding: EdgeInsets.fromLTRB(16, 20, action == null ? 16 : 6, 10),
        child: Row(children: [
          if (icon != null) ...[Icon(icon, size: 18, color: brand), const SizedBox(width: 8)],
          Text(title, style: const TextStyle(fontSize: 15.5, fontWeight: FontWeight.w700)),
          const SizedBox(width: 10),
          const Expanded(child: Divider(color: AppColors.border)),
          if (action != null) TextButton(onPressed: onAction, child: Text(action!)),
        ]),
      );
}

class EmptyState extends StatelessWidget {
  const EmptyState({super.key, required this.icon, required this.text, this.action});
  final IconData icon;
  final String text;
  final Widget? action;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 40, horizontal: 24),
        child: Column(children: [
          Icon(icon, size: 48, color: AppColors.text2.withValues(alpha: .5)),
          const SizedBox(height: 10),
          Text(text, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.text2)),
          if (action != null) ...[const SizedBox(height: 12), action!],
        ]),
      );
}

class ErrorRetry extends StatelessWidget {
  const ErrorRetry({super.key, required this.error, required this.onRetry});
  final Object error;
  final VoidCallback onRetry;
  @override
  Widget build(BuildContext context) => EmptyState(
        icon: Icons.wifi_off_rounded,
        text: errorText(error),
        action: OutlinedButton.icon(onPressed: onRetry, icon: const Icon(Icons.refresh), label: const Text('حاول تاني')),
      );
}

/// سطر "اسم: قيمة" في الإيصالات والتأكيد
class KV extends StatelessWidget {
  const KV(this.k, this.v, {super.key, this.ltr = false, this.bold = false, this.color});
  final String k;
  final String v;
  final bool ltr;
  final bool bold;
  final Color? color;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(k, style: const TextStyle(color: AppColors.text2)),
          const SizedBox(width: 12),
          Expanded(
            child: Text(v,
                textAlign: TextAlign.end,
                textDirection: ltr ? TextDirection.ltr : null,
                style: TextStyle(fontWeight: bold ? FontWeight.w700 : FontWeight.w600, fontSize: bold ? 16 : 14, color: color)),
          ),
        ]),
      );
}

class DashedDivider extends StatelessWidget {
  const DashedDivider({super.key});
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: LayoutBuilder(builder: (_, c) {
          final n = (c.maxWidth / 9).floor();
          return Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: List.generate(n, (_) => Container(width: 5, height: 1.2, color: AppColors.border)));
        }),
      );
}

class LoadingButton extends StatelessWidget {
  const LoadingButton({super.key, required this.label, required this.busy, required this.onPressed, this.icon});
  final String label;
  final bool busy;
  final VoidCallback? onPressed;
  final IconData? icon;
  @override
  Widget build(BuildContext context) => FilledButton(
        onPressed: busy ? null : onPressed,
        child: busy
            ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.white))
            : Row(mainAxisSize: MainAxisSize.min, children: [if (icon != null) ...[Icon(icon, size: 20), const SizedBox(width: 8)], Text(label)]),
      );
}

// ------------------------------------------------------------------ brand
class BrandMark extends StatelessWidget {
  const BrandMark({super.key, this.size = 56, this.light = false});
  final double size;
  final bool light;
  @override
  Widget build(BuildContext context) => Container(
        width: size,
        height: size,
        decoration: BoxDecoration(
          color: light ? Colors.white : brand,
          borderRadius: BorderRadius.circular(size * .3),
          boxShadow: light ? null : [BoxShadow(color: brand.withValues(alpha: .25), blurRadius: 16, offset: const Offset(0, 6))],
        ),
        child: Icon(Icons.bolt_rounded, color: light ? brand : Colors.white, size: size * .6),
      );
}

/// كارت أبيض بحواف ناعمة وحشو موحد
class Panel extends StatelessWidget {
  const Panel({super.key, required this.child, this.padding = const EdgeInsets.all(16), this.margin = const EdgeInsets.symmetric(horizontal: 16), this.onTap});
  final Widget child;
  final EdgeInsetsGeometry padding;
  final EdgeInsetsGeometry margin;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) => Padding(
        padding: margin,
        child: Material(
          color: AppColors.surface,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppSpace.radius), side: const BorderSide(color: AppColors.border)),
          clipBehavior: Clip.antiAlias,
          child: InkWell(onTap: onTap, child: Padding(padding: padding, child: child)),
        ),
      );
}

/// شريط تقدم بسيط (حد يومي مثلاً)
class Meter extends StatelessWidget {
  const Meter({super.key, required this.value, this.color = brand, this.height = 8});
  final double value;
  final Color color;
  final double height;
  @override
  Widget build(BuildContext context) => ClipRRect(
        borderRadius: BorderRadius.circular(height),
        child: LinearProgressIndicator(
          value: value.clamp(0, 1).toDouble(),
          minHeight: height,
          backgroundColor: AppColors.border,
          valueColor: AlwaysStoppedAnimation(color),
        ),
      );
}

/// إخفاء/إظهار الرصيد على مستوى التطبيق كله
final hideBalance = ValueNotifier<bool>(false);

/// بيزيد بعد أي عملية دفع أو طلب شحن → الشاشات المفتوحة تحدث بياناتها
final dataChanged = ValueNotifier<int>(0);

/// تابات فلترة بشكل كبسولة (الكل / جديد / ...) — بتتمرر بالعرض لو كتير
class SegmentedTabs extends StatelessWidget {
  const SegmentedTabs({super.key, required this.labels, required this.index, required this.onChanged});
  final List<String> labels;
  final int index;
  final ValueChanged<int> onChanged;

  @override
  Widget build(BuildContext context) {
    Widget item(int i) => Semantics(
          selected: i == index,
          button: true,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => onChanged(i),
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 160),
              padding: const EdgeInsets.symmetric(horizontal: 14),
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: i == index ? AppColors.surface : Colors.transparent,
                borderRadius: BorderRadius.circular(20),
                boxShadow: i == index ? const [BoxShadow(color: Color(0x1A0F172A), blurRadius: 8, offset: Offset(0, 2))] : null,
              ),
              child: Text(labels[i],
                  maxLines: 1,
                  style: TextStyle(fontSize: 14, fontWeight: i == index ? FontWeight.w700 : FontWeight.w500, color: i == index ? AppColors.text : AppColors.text2)),
            ),
          ),
        );
    return Container(
      height: 46,
      padding: const EdgeInsets.all(4),
      decoration: BoxDecoration(color: const Color(0xFFE8EDF5), borderRadius: BorderRadius.circular(24)),
      child: labels.length <= 4
          ? Row(children: [for (var i = 0; i < labels.length; i++) Expanded(child: item(i))])
          : ListView(scrollDirection: Axis.horizontal, children: [for (var i = 0; i < labels.length; i++) item(i)]),
    );
  }
}

/// مربع رقم في ملخص (الرصيد، العمولة…): العنوان صغير والرقم كبير وواضح
class StatTile extends StatelessWidget {
  const StatTile({super.key, required this.label, required this.value, this.color = AppColors.text, this.icon, this.sub});
  final String label;
  final String value;
  final Color color;
  final IconData? icon;
  final String? sub;
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 14),
        decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(18), border: Border.all(color: AppColors.border)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            if (icon != null) ...[Icon(icon, size: 16, color: AppColors.text2), const SizedBox(width: 6)],
            Expanded(child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12.5, color: AppColors.text2, fontWeight: FontWeight.w500))),
          ]),
          const SizedBox(height: 6),
          FittedBox(
            fit: BoxFit.scaleDown,
            alignment: AlignmentDirectional.centerStart,
            child: Text(value, style: TextStyle(fontSize: 21, fontWeight: FontWeight.w700, color: color, height: 1.2, fontFeatures: tabular)),
          ),
          if (sub != null) ...[
            const SizedBox(height: 2),
            Text(sub!, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 11.5, color: AppColors.text2)),
          ],
        ]),
      );
}
