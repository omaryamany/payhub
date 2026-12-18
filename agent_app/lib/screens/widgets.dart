import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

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
    final fallback = Container(
      width: size,
      height: size,
      decoration: BoxDecoration(color: look.color.withValues(alpha: .12), borderRadius: BorderRadius.circular(size * .32)),
      child: Icon(look.icon, color: look.color, size: size * .52),
    );
    return logo == null ? fallback : LogoImage(sha: logo!, size: size, fallback: fallback);
  }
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
  const SectionTitle(this.title, {super.key, this.action, this.onAction});
  final String title;
  final String? action;
  final VoidCallback? onAction;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 20, 8, 8),
        child: Row(children: [
          Expanded(child: Text(title, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700))),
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

// ------------------------------------------------------------------ PIN pad
/// إدخال الرقم السري بلوحة أرقام خاصة بالتطبيق (مش كيبورد الموبايل):
/// الأرقام ما بتعديش على أي كيبورد خارجي، ومفيش اقتراحات أو حفظ.
Future<String?> askPin(BuildContext context, {String title = 'أدخل الرقم السري للتأكيد', String? subtitle}) {
  return showModalBottomSheet<String>(
    context: context,
    isScrollControlled: true,
    builder: (ctx) => _PinSheet(title: title, subtitle: subtitle),
  );
}

class _PinSheet extends StatefulWidget {
  const _PinSheet({required this.title, this.subtitle});
  final String title;
  final String? subtitle;
  @override
  State<_PinSheet> createState() => _PinSheetState();
}

class _PinSheetState extends State<_PinSheet> {
  String _pin = '';

  void _tap(String d) {
    if (_pin.length >= 6) return;
    HapticFeedback.selectionClick();
    setState(() => _pin += d);
    if (_pin.length == 6) {
      final v = _pin;
      Future.delayed(const Duration(milliseconds: 120), () {
        if (mounted) Navigator.pop(context, v);
      });
    }
  }

  void _back() {
    if (_pin.isEmpty) return;
    setState(() => _pin = _pin.substring(0, _pin.length - 1));
  }

  @override
  Widget build(BuildContext context) {
    Widget key(String label, {VoidCallback? onTap, Widget? child, bool blank = false}) => Expanded(
          child: Padding(
            padding: const EdgeInsets.all(6),
            child: Material(
              color: blank ? Colors.transparent : AppColors.bg,
              borderRadius: BorderRadius.circular(16),
              child: InkWell(
                borderRadius: BorderRadius.circular(16),
                onTap: onTap,
                child: SizedBox(height: 58, child: Center(child: child ?? Text(label, style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w700)))),
              ),
            ),
          ),
        );
    Widget row(List<String> ds) => Row(children: ds.map((d) => key(d, onTap: () => _tap(d))).toList());

    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 16),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Container(
            width: 52,
            height: 52,
            decoration: BoxDecoration(color: brand.withValues(alpha: .1), shape: BoxShape.circle),
            child: const Icon(Icons.lock_rounded, color: brand),
          ),
          const SizedBox(height: 10),
          Text(widget.title, style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700)),
          if (widget.subtitle != null) Text(widget.subtitle!, style: const TextStyle(color: AppColors.text2)),
          const SizedBox(height: 18),
          Directionality(
            textDirection: TextDirection.ltr,
            child: Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: List.generate(6, (i) {
                final filled = i < _pin.length;
                return AnimatedContainer(
                  duration: const Duration(milliseconds: 120),
                  margin: const EdgeInsets.symmetric(horizontal: 7),
                  width: 16,
                  height: 16,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: filled ? brand : Colors.transparent,
                    border: Border.all(color: filled ? brand : AppColors.text2.withValues(alpha: .5), width: 1.6),
                  ),
                );
              }),
            ),
          ),
          const SizedBox(height: 18),
          Directionality(
            textDirection: TextDirection.ltr,
            child: Column(children: [
              row(['1', '2', '3']),
              row(['4', '5', '6']),
              row(['7', '8', '9']),
              Row(children: [
                key('', blank: true, child: const SizedBox()),
                key('0', onTap: () => _tap('0')),
                key('', onTap: _back, child: const Icon(Icons.backspace_outlined), blank: true),
              ]),
            ]),
          ),
        ]),
      ),
    );
  }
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
