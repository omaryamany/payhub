import 'package:flutter/material.dart';

import '../core/catalog_store.dart';
import '../core/models.dart';
import '../theme.dart';
import 'pay_screen.dart';
import 'widgets.dart';

/// أيقونة خدمة + اسمها (في الشبكة والاختصارات)
class ServiceTile extends StatelessWidget {
  const ServiceTile({super.key, required this.service, required this.onTap});
  final ServiceItem service;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 2),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            ServiceAvatar(code: service.code, kind: service.kind, size: 50, logo: service.logo),
            const SizedBox(height: 6),
            Text(service.name, textAlign: TextAlign.center, maxLines: 2, overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600, height: 1.35)),
          ]),
        ),
      );
}

class ServiceGrid extends StatelessWidget {
  const ServiceGrid({super.key, required this.services, required this.onTap});
  final List<ServiceItem> services;
  final void Function(ServiceItem) onTap;
  @override
  Widget build(BuildContext context) => GridView.builder(
        shrinkWrap: true,
        physics: const NeverScrollableScrollPhysics(),
        padding: EdgeInsets.zero,
        itemCount: services.length,
        gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 4, mainAxisExtent: 104),
        itemBuilder: (_, i) => ServiceTile(service: services[i], onTap: () => onTap(services[i])),
      );
}

void openPay(BuildContext context, ServiceItem s) => Navigator.push(context, MaterialPageRoute(builder: (_) => PayScreen(service: s)));

class CategoryScreen extends StatelessWidget {
  const CategoryScreen({super.key, required this.category});
  final Category category;
  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(category.name)),
        body: ListView(padding: const EdgeInsets.only(top: 8, bottom: 24), children: [
          Panel(
            padding: const EdgeInsets.fromLTRB(6, 14, 6, 4),
            child: ServiceGrid(services: category.services, onTap: (s) => openPay(context, s)),
          ),
        ]),
      );
}

/// بحث في الخدمات بالاسم العربي أو الإنجليزي أو كود الخدمة
class ServiceSearchScreen extends StatefulWidget {
  const ServiceSearchScreen({super.key});
  @override
  State<ServiceSearchScreen> createState() => _ServiceSearchScreenState();
}

class _ServiceSearchScreenState extends State<ServiceSearchScreen> {
  String _q = '';

  static String _norm(String s) => s
      .toLowerCase()
      .replaceAll(RegExp('[أإآ]'), 'ا')
      .replaceAll('ة', 'ه')
      .replaceAll('ى', 'ي')
      .replaceAll(RegExp(r'\s+'), ' ')
      .trim();

  // كلمات شائعة بيكتبها التاجر بطريقة مختلفة عن اسم الخدمة
  static const _aliases = {
    'كهربا': 'ELECTRIC', 'كهرباء': 'ELECTRIC', 'نور': 'ELECTRIC',
    'غاز': 'GAS', 'مياه': 'WATER', 'ميه': 'WATER',
    'فودافون': 'VODAFONE', 'اورنج': 'ORANGE', 'اتصالات': 'ETISALAT', 'وي': 'WE',
    'نت': 'INTERNET', 'انترنت': 'INTERNET', 'كارت': 'CARD', 'شحن': 'TOPUP',
  };

  List<ServiceItem> _results() {
    final q = _norm(_q);
    final all = CatalogStore.instance.all.toList();
    if (q.isEmpty) return all;
    final alias = _aliases.entries.where((e) => q.contains(_norm(e.key))).map((e) => e.value).toList();
    return all.where((s) {
      if (_norm(s.name).contains(q) || s.code.toLowerCase().contains(q)) return true;
      return alias.any((a) => s.code.contains(a));
    }).toList();
  }

  @override
  Widget build(BuildContext context) {
    final results = _results();
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        centerTitle: false,
        title: Padding(
          padding: const EdgeInsetsDirectional.only(end: 12),
          child: TextField(
            autofocus: true,
            onChanged: (v) => setState(() => _q = v),
            decoration: const InputDecoration(
              hintText: 'اسم الخدمة أو الشركة',
              prefixIcon: Icon(Icons.search_rounded),
              contentPadding: EdgeInsets.symmetric(vertical: 10),
            ),
          ),
        ),
      ),
      body: results.isEmpty
          ? const EmptyState(icon: Icons.search_off_rounded, text: 'مفيش خدمة بالاسم ده')
          : ListView.separated(
              padding: const EdgeInsets.symmetric(vertical: 8),
              itemCount: results.length,
              separatorBuilder: (_, _) => const Divider(indent: 76),
              itemBuilder: (_, i) {
                final s = results[i];
                return ListTile(
                  contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 2),
                  leading: ServiceAvatar(code: s.code, kind: s.kind, size: 44, logo: s.logo),
                  title: Text(s.name, style: const TextStyle(fontWeight: FontWeight.w600)),
                  subtitle: Text(_subtitle(s), style: const TextStyle(fontSize: 12.5, color: AppColors.text2)),
                  trailing: const Icon(Icons.chevron_left_rounded, color: AppColors.text2),
                  onTap: () => Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => PayScreen(service: s))),
                );
              },
            ),
    );
  }

  static String _subtitle(ServiceItem s) {
    final c = s.commissionBp > 0 ? 'عمولتك ${(s.commissionBp / 100).toStringAsFixed(s.commissionBp % 100 == 0 ? 0 : 1)}٪' : (s.commissionFixed > 0 ? 'عمولتك ${money(s.commissionFixed)}' : '');
    final k = switch (s.kind) { 'BILL' => 'دفع فاتورة', 'VOUCHER' => 'كارت شحن', _ => 'شحن رصيد' };
    return c.isEmpty ? k : '$k • $c';
  }
}
