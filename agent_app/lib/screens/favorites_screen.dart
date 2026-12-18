import 'package:flutter/material.dart';

import '../core/catalog_store.dart';
import '../core/favorites_store.dart';
import '../core/models.dart';
import '../theme.dart';
import 'pay_screen.dart';
import 'widgets.dart';

/// حفظ رقم في المفضلة (مع اسم اختياري) أو شيله لو موجود
Future<void> toggleFavorite(BuildContext context, ServiceItem service, String account) async {
  final store = FavoritesStore.instance;
  await store.load();
  if (!context.mounted) return;
  final existing = store.find(service.code, account);
  try {
    if (existing != null) {
      final ok = await showDialog<bool>(
        context: context,
        builder: (_) => AlertDialog(
          title: const Text('شيل من المفضلة؟'),
          content: Text('${existing.label ?? account} — ${service.name}'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('لأ')),
            FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('شيله')),
          ],
        ),
      );
      if (ok != true) return;
      await store.remove(existing.id);
      if (context.mounted) showOk(context, 'اتشال من المفضلة');
      return;
    }
    final label = await askLabel(context, title: 'حفظ في المفضلة', hint: 'اسم الزبون (اختياري)');
    if (label == null) return;
    await store.add(service.code, account, label: label);
    if (context.mounted) showOk(context, 'اتحفظ في المفضلة ⭐');
  } catch (e) {
    if (context.mounted) showError(context, e);
  }
}

/// سؤال عن اسم — بيرجع null لو اتلغى، و'' لو اتساب فاضي
Future<String?> askLabel(BuildContext context, {required String title, required String hint, String? initial}) {
  final c = TextEditingController(text: initial);
  return showDialog<String>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(title),
      content: TextField(
        controller: c,
        autofocus: true,
        maxLength: 40,
        decoration: InputDecoration(hintText: hint),
        onSubmitted: (v) => Navigator.pop(ctx, v),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('إلغاء')),
        FilledButton(onPressed: () => Navigator.pop(ctx, c.text), child: const Text('حفظ')),
      ],
    ),
  );
}

class FavoritesTab extends StatefulWidget {
  const FavoritesTab({super.key});
  @override
  State<FavoritesTab> createState() => _FavoritesTabState();
}

class _FavoritesTabState extends State<FavoritesTab> {
  String _q = '';

  @override
  void initState() {
    super.initState();
    FavoritesStore.instance.load();
  }

  static String _norm(String s) => s.toLowerCase().replaceAll(RegExp('[أإآ]'), 'ا').replaceAll('ة', 'ه').replaceAll('ى', 'ي').trim();

  Future<void> _open(Favorite f) async {
    final s = CatalogStore.instance.find(f.serviceCode);
    if (s == null) return showErrorText(context, 'الخدمة دي مش متاحة دلوقتي');
    await Navigator.push(context, MaterialPageRoute(builder: (_) => PayScreen(service: s, account: f.account)));
  }

  Future<void> _menu(Favorite f) async {
    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(leading: const Icon(Icons.edit_outlined), title: const Text('تغيير الاسم'), onTap: () => Navigator.pop(ctx, 'rename')),
          ListTile(
            leading: const Icon(Icons.delete_outline_rounded, color: badColor),
            title: const Text('شيل من المفضلة', style: TextStyle(color: badColor)),
            onTap: () => Navigator.pop(ctx, 'delete'),
          ),
          const SizedBox(height: 8),
        ]),
      ),
    );
    if (!mounted || action == null) return;
    try {
      if (action == 'rename') {
        final label = await askLabel(context, title: 'اسم الزبون', hint: 'مثلًا: عم حسن', initial: f.label);
        if (label != null) await FavoritesStore.instance.rename(f.id, label);
      } else {
        await FavoritesStore.instance.remove(f.id);
        if (mounted) showOk(context, 'اتشال من المفضلة');
      }
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: const PageHeading(icon: Icons.star_rounded, title: 'المفضلة', subtitle: 'أرقام عملائك المحفوظة — لمسة وتدفع', color: Color(0xFFB54708)),
      body: ListenableBuilder(
        listenable: Listenable.merge([FavoritesStore.instance, CatalogStore.instance]),
        builder: (context, _) {
          final store = FavoritesStore.instance;
          if (!store.loaded) {
            if (store.error != null) return ErrorRetry(error: store.error!, onRetry: () => store.load(force: true));
            return const Center(child: CircularProgressIndicator());
          }
          if (store.items.isEmpty) {
            return const EmptyState(
              icon: Icons.star_outline_rounded,
              text: 'لسه مفيش أرقام في المفضلة.\nوانت بتعمل أي عملية دوس على ⭐ فوق عشان تحفظ رقم الزبون وتوصله بعد كده بلمسة.',
            );
          }
          final q = _norm(_q);
          final list = q.isEmpty
              ? store.items
              : store.items.where((f) => _norm('${f.label ?? ''} ${f.account} ${f.serviceName}').contains(q)).toList();
          return RefreshIndicator(
            onRefresh: () => store.load(force: true),
            child: ListView(padding: const EdgeInsets.only(bottom: 24), children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
                child: TextField(
                  onChanged: (v) => setState(() => _q = v),
                  decoration: const InputDecoration(hintText: 'ابحث بالاسم أو الرقم', prefixIcon: Icon(Icons.search_rounded), contentPadding: EdgeInsets.symmetric(vertical: 12)),
                ),
              ),
              if (list.isEmpty) const EmptyState(icon: Icons.search_off_rounded, text: 'مفيش نتيجة'),
              if (list.isNotEmpty)
                Panel(
                  padding: EdgeInsets.zero,
                  child: Column(children: [
                    for (var i = 0; i < list.length; i++) ...[
                      if (i > 0) const Divider(indent: 72),
                      _FavoriteRow(fav: list[i], onTap: () => _open(list[i]), onMenu: () => _menu(list[i])),
                    ],
                  ]),
                ),
            ]),
          );
        },
      ),
    );
  }
}

class _FavoriteRow extends StatelessWidget {
  const _FavoriteRow({required this.fav, required this.onTap, required this.onMenu});
  final Favorite fav;
  final VoidCallback onTap;
  final VoidCallback onMenu;
  @override
  Widget build(BuildContext context) {
    final s = CatalogStore.instance.find(fav.serviceCode);
    final available = s != null && fav.active;
    return ListTile(
      contentPadding: const EdgeInsetsDirectional.fromSTEB(16, 4, 4, 4),
      onTap: available ? onTap : null,
      onLongPress: onMenu,
      leading: ServiceAvatar(code: fav.serviceCode, kind: fav.kind, size: 44, logo: s?.logo),
      title: Text(fav.label ?? fav.account, style: const TextStyle(fontWeight: FontWeight.w700),
          textDirection: fav.label == null ? TextDirection.ltr : null, textAlign: TextAlign.start),
      subtitle: Text.rich(TextSpan(children: [
        TextSpan(text: fav.serviceName),
        if (fav.label != null) ...[
          const TextSpan(text: '  •  '),
          TextSpan(text: fav.account, style: const TextStyle(fontFeatures: [FontFeature.tabularFigures()])),
        ],
        if (!available) const TextSpan(text: '  •  مش متاحة دلوقتي', style: TextStyle(color: badColor)),
      ]), style: const TextStyle(fontSize: 12.5, color: AppColors.text2)),
      trailing: IconButton(tooltip: 'خيارات', icon: const Icon(Icons.more_vert_rounded, color: AppColors.text2), onPressed: onMenu),
    );
  }
}
