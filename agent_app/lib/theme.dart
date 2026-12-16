import 'package:flutter/material.dart';

/// هوية التطبيق: ألوان، خط Cairo، وأشكال موحدة
class AppColors {
  static const brand = Color(0xFF1757AC);
  static const brandDark = Color(0xFF0B1F3A);
  static const bg = Color(0xFFF4F6FA);
  static const surface = Colors.white;
  static const text = Color(0xFF14171F);
  static const text2 = Color(0xFF667085);
  static const border = Color(0xFFE6E8EE);
  static const good = Color(0xFF0A7D3E);
  static const bad = Color(0xFFC62F30);
  static const warn = Color(0xFF9A6200);
}

class AppSpace {
  static const page = EdgeInsets.symmetric(horizontal: 16);
  static const radius = 16.0;
}

ThemeData buildTheme() {
  final scheme = ColorScheme.fromSeed(
    seedColor: AppColors.brand,
    primary: AppColors.brand,
    surface: AppColors.surface,
    error: AppColors.bad,
  );
  final base = ThemeData(useMaterial3: true, colorScheme: scheme, fontFamily: 'Cairo');
  final radius = BorderRadius.circular(14);
  return base.copyWith(
    scaffoldBackgroundColor: AppColors.bg,
    textTheme: base.textTheme.apply(bodyColor: AppColors.text, displayColor: AppColors.text),
    appBarTheme: const AppBarTheme(
      backgroundColor: AppColors.bg,
      foregroundColor: AppColors.text,
      elevation: 0,
      scrolledUnderElevation: 0,
      centerTitle: true,
      titleTextStyle: TextStyle(fontFamily: 'Cairo', fontSize: 18, fontWeight: FontWeight.w700, color: AppColors.text),
    ),
    cardTheme: CardThemeData(
      color: AppColors.surface,
      elevation: 0,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppSpace.radius), side: const BorderSide(color: AppColors.border)),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: const Size.fromHeight(52),
        shape: RoundedRectangleBorder(borderRadius: radius),
        textStyle: const TextStyle(fontFamily: 'Cairo', fontSize: 16, fontWeight: FontWeight.w700),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        minimumSize: const Size.fromHeight(48),
        shape: RoundedRectangleBorder(borderRadius: radius),
        side: const BorderSide(color: AppColors.border),
        textStyle: const TextStyle(fontFamily: 'Cairo', fontSize: 15, fontWeight: FontWeight.w600),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: AppColors.surface,
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
      border: OutlineInputBorder(borderRadius: radius, borderSide: const BorderSide(color: AppColors.border)),
      enabledBorder: OutlineInputBorder(borderRadius: radius, borderSide: const BorderSide(color: AppColors.border)),
      focusedBorder: OutlineInputBorder(borderRadius: radius, borderSide: const BorderSide(color: AppColors.brand, width: 1.6)),
      errorBorder: OutlineInputBorder(borderRadius: radius, borderSide: const BorderSide(color: AppColors.bad)),
      labelStyle: const TextStyle(color: AppColors.text2),
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: AppColors.surface,
      indicatorColor: AppColors.brand.withValues(alpha: .12),
      elevation: 0,
      height: 68,
      labelTextStyle: WidgetStateProperty.resolveWith((s) => TextStyle(
            fontFamily: 'Cairo', fontSize: 12,
            fontWeight: s.contains(WidgetState.selected) ? FontWeight.w700 : FontWeight.w500,
            color: s.contains(WidgetState.selected) ? AppColors.brand : AppColors.text2,
          )),
      iconTheme: WidgetStateProperty.resolveWith((s) => IconThemeData(color: s.contains(WidgetState.selected) ? AppColors.brand : AppColors.text2)),
    ),
    chipTheme: base.chipTheme.copyWith(
      side: const BorderSide(color: AppColors.border),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      labelStyle: const TextStyle(fontFamily: 'Cairo', fontWeight: FontWeight.w600),
    ),
    snackBarTheme: SnackBarThemeData(behavior: SnackBarBehavior.floating, shape: RoundedRectangleBorder(borderRadius: radius)),
    bottomSheetTheme: const BottomSheetThemeData(
      backgroundColor: AppColors.surface,
      showDragHandle: true,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(24))),
    ),
    dividerTheme: const DividerThemeData(color: AppColors.border, space: 1),
  );
}

/// شكل كل خدمة: لون + أيقونة (من غير لوجوهات الشركات)
class ServiceLook {
  const ServiceLook(this.color, this.icon);
  final Color color;
  final IconData icon;

  static ServiceLook of(String code, String kind) {
    if (code.startsWith('VODAFONE')) return ServiceLook(const Color(0xFFD81E1E), kind == 'BILL' ? Icons.receipt_long : Icons.smartphone);
    if (code.startsWith('ORANGE')) return ServiceLook(const Color(0xFFF07800), kind == 'BILL' ? Icons.receipt_long : Icons.smartphone);
    if (code.startsWith('ETISALAT')) return const ServiceLook(Color(0xFF0E8A4F), Icons.smartphone);
    if (code.startsWith('WE_INTERNET')) return const ServiceLook(Color(0xFF5B2C8F), Icons.wifi);
    if (code.startsWith('WE')) return const ServiceLook(Color(0xFF5B2C8F), Icons.smartphone);
    if (code.contains('ELECTRIC')) return const ServiceLook(Color(0xFFE0A100), Icons.bolt);
    if (code.contains('GAS')) return const ServiceLook(Color(0xFF2F6FE0), Icons.local_fire_department);
    if (code.contains('WATER')) return const ServiceLook(Color(0xFF0E9BB5), Icons.water_drop);
    if (kind == 'VOUCHER') return const ServiceLook(Color(0xFFC2185B), Icons.style);
    if (kind == 'BILL') return const ServiceLook(AppColors.brand, Icons.receipt_long);
    return const ServiceLook(AppColors.brand, Icons.payments);
  }

  static IconData category(String? icon) => switch (icon) {
        'phone' => Icons.smartphone,
        'receipt' => Icons.receipt_long,
        'bolt' => Icons.bolt,
        'card' => Icons.style,
        _ => Icons.grid_view_rounded,
      };
}
