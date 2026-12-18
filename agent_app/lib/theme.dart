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
    final b = BrandLook.of(code);
    if (b != null) {
      final icon = switch (kind) { 'BILL' => Icons.receipt_long, 'VOUCHER' => Icons.style, _ => Icons.smartphone };
      return ServiceLook(b.color == const Color(0xFF1A1A1A) ? const Color(0xFFE00800) : b.color, icon);
    }
    if (kind == 'VOUCHER') return const ServiceLook(Color(0xFFC2185B), Icons.style);
    if (kind == 'BILL') return const ServiceLook(AppColors.brand, Icons.receipt_long);
    return const ServiceLook(AppColors.brand, Icons.payments);
  }

  static IconData category(String? icon) => CategoryLook.of(icon).icon;
}

/// شكل مربع القسم الرئيسي: لون + أيقونة حسب حقل icon اللي بيتحدد من لوحة الإدارة
class CategoryLook {
  const CategoryLook(this.color, this.icon);
  final Color color;
  final IconData icon;

  static CategoryLook of(String? icon) => switch (icon) {
        'phone' => const CategoryLook(Color(0xFF1757AC), Icons.send_to_mobile_rounded),
        'card' => const CategoryLook(Color(0xFFC2185B), Icons.style_rounded),
        'signal' => const CategoryLook(Color(0xFF6D28D9), Icons.signal_cellular_alt_rounded),
        'coins' => const CategoryLook(Color(0xFFB7791F), Icons.toll_rounded),
        'receipt' => const CategoryLook(Color(0xFF0F766E), Icons.receipt_long_rounded),
        'wifi' => const CategoryLook(Color(0xFF2563EB), Icons.wifi_rounded),
        'bolt' => const CategoryLook(Color(0xFFD97706), Icons.bolt_rounded),
        'wallet' => const CategoryLook(Color(0xFF059669), Icons.account_balance_wallet_rounded),
        'games' => const CategoryLook(Color(0xFF7C3AED), Icons.sports_esports_rounded),
        'school' => const CategoryLook(Color(0xFF0369A1), Icons.school_rounded),
        'shield' => const CategoryLook(Color(0xFF475569), Icons.verified_user_rounded),
        'heart' => const CategoryLook(Color(0xFFDC2626), Icons.volunteer_activism_rounded),
        'tv' => const CategoryLook(Color(0xFFBE123C), Icons.live_tv_rounded),
        'bank' => const CategoryLook(Color(0xFF334155), Icons.account_balance_rounded),
        'bus' => const CategoryLook(Color(0xFF0891B2), Icons.directions_bus_rounded),
        _ => const CategoryLook(AppColors.brand, Icons.grid_view_rounded),
      };
}

/// هوية الشركة/الجهة في المربعات: لون + اسم مختصر بدل اللوجو
/// (اللوجوهات الحقيقية هتترفع من لوحة الإدارة بعد كده)
class BrandLook {
  const BrandLook(this.color, this.mark, {this.ink = Colors.white});
  final Color color;
  final String mark;
  final Color ink;

  static BrandLook? of(String code) {
    final c = code.toUpperCase();
    if (c.contains('VODAFONE')) return const BrandLook(Color(0xFFE60000), 'vodafone');
    if (c.contains('ORANGE')) return const BrandLook(Color(0xFFFF7900), 'orange', ink: Colors.black);
    if (c.contains('ETISALAT')) return const BrandLook(Color(0xFF1A1A1A), 'e&');
    if (c.contains('WE_') || c.endsWith('_WE') || c == 'WE') return const BrandLook(Color(0xFF5B2C8F), 'WE');
    if (c.contains('NORTH_CAIRO')) return const BrandLook(Color(0xFFD97706), 'شمال');
    if (c.contains('SOUTH_CAIRO')) return const BrandLook(Color(0xFFB45309), 'جنوب');
    if (c.contains('ALEX_ELEC')) return const BrandLook(Color(0xFFCA8A04), 'إسكندرية');
    if (c.contains('GAS')) return const BrandLook(Color(0xFF2F6FE0), 'غاز');
    if (c.contains('WATER')) return const BrandLook(Color(0xFF0E9BB5), 'مياه');
    if (c.contains('PUBG')) return const BrandLook(Color(0xFFF2A900), 'PUBG', ink: Colors.black);
    if (c.contains('FREEFIRE')) return const BrandLook(Color(0xFFFF5722), 'FF');
    if (c.contains('PLAYSTATION')) return const BrandLook(Color(0xFF003791), 'PS');
    if (c.contains('GOOGLE')) return const BrandLook(Color(0xFF01875F), 'Play');
    if (c.contains('ITUNES') || c.contains('APPLE')) return const BrandLook(Color(0xFF111111), 'iTunes');
    if (c.contains('SHAHID')) return const BrandLook(Color(0xFF00A651), 'شاهد');
    if (c.contains('WATCHIT')) return const BrandLook(Color(0xFF1C1C3C), 'WATCH IT');
    if (c.contains('INSTAPAY')) return const BrandLook(Color(0xFF4A1D96), 'InstaPay');
    if (c.contains('MISR_KHEIR')) return const BrandLook(Color(0xFF0F766E), 'مصر الخير');
    if (c.contains('FOOD_BANK')) return const BrandLook(Color(0xFFEA580C), 'بنك الطعام');
    if (c.contains('UNIV')) return const BrandLook(Color(0xFF0369A1), 'جامعات');
    if (c.contains('SCHOOL')) return const BrandLook(Color(0xFF0E7490), 'مدارس');
    if (c.contains('VALU')) return const BrandLook(Color(0xFF00B2A9), 'valU');
    if (c.contains('CONTACT')) return const BrandLook(Color(0xFF0B3B8C), 'Contact');
    if (c.contains('NOOR')) return const BrandLook(Color(0xFF1E3A8A), 'NOOR');
    return null;
  }
}
