import 'package:flutter/material.dart';

import '../core/models.dart';
import '../theme.dart';
import 'pay_screen.dart';
import 'widgets.dart';

/// تصفح الخدمات بالمربعات: قسم رئيسي ← شركة ← خدمة ← تنفيذ

void openNode(BuildContext context, CatalogNode node) {
  // قسم فيه خدمة واحدة بس ومفيهوش أقسام فرعية → على التنفيذ على طول
  if (node.children.isEmpty && node.services.length == 1) {
    Navigator.push(context, MaterialPageRoute(builder: (_) => PayScreen(service: node.services.first)));
    return;
  }
  Navigator.push(context, MaterialPageRoute(builder: (_) => NodeScreen(node: node)));
}

String _countLabel(CatalogNode n) {
  if (n.children.isNotEmpty) return '${n.children.length} ${n.children.length <= 10 ? 'جهات' : 'جهة'}';
  final c = n.services.length;
  return c == 1 ? 'خدمة واحدة' : '$c ${c <= 10 ? 'خدمات' : 'خدمة'}';
}

// ================================================================ القسم الرئيسي
/// مربع قسم رئيسي في الشاشة الرئيسية
class CategoryTile extends StatelessWidget {
  const CategoryTile({super.key, required this.node, required this.onTap});
  final CatalogNode node;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final look = CategoryLook.of(node.icon);
    final badge = Container(
          width: 52,
          height: 52,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(17),
            gradient: LinearGradient(
              begin: Alignment.topRight,
              end: Alignment.bottomLeft,
              colors: [Color.lerp(look.color, Colors.white, .18)!, look.color],
            ),
            boxShadow: [BoxShadow(color: look.color.withValues(alpha: .28), blurRadius: 12, offset: const Offset(0, 5))],
          ),
          child: Icon(look.icon, color: Colors.white, size: 27),
        );
    return _TileShell(
      onTap: onTap,
      semantics: '${node.name}، ${_countLabel(node)}',
      child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
        node.logo == null ? badge : LogoImage(sha: node.logo!, size: 52, fallback: badge),
        const SizedBox(height: 10),
        Text(node.name, textAlign: TextAlign.center, maxLines: 2, overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700, height: 1.3)),
      ]),
    );
  }
}

/// شبكة الأقسام الرئيسية — 3 مربعات في الصف
class CategoryGrid extends StatelessWidget {
  const CategoryGrid({super.key, required this.nodes});
  final List<CatalogNode> nodes;
  @override
  Widget build(BuildContext context) => GridView.builder(
        shrinkWrap: true,
        physics: const NeverScrollableScrollPhysics(),
        padding: AppSpace.page,
        itemCount: nodes.length,
        gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 3, mainAxisSpacing: 12, crossAxisSpacing: 12, childAspectRatio: .98),
        itemBuilder: (context, i) => CategoryTile(node: nodes[i], onTap: () => openNode(context, nodes[i])),
      );
}

// ================================================================ شاشة القسم
class NodeScreen extends StatelessWidget {
  const NodeScreen({super.key, required this.node});
  final CatalogNode node;

  @override
  Widget build(BuildContext context) {
    final look = CategoryLook.of(node.icon);
    final brandLook = BrandLook.of(node.code) ?? (node.logo != null ? const BrandLook(AppColors.brand, '') : null);
    return Scaffold(
      appBar: AppBar(title: Text(node.name)),
      body: ListView(padding: const EdgeInsets.only(bottom: 28), children: [
        if (brandLook != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 4),
            child: Row(children: [
              BrandBadge(code: node.code, size: 54, logo: node.logo),
              const SizedBox(width: 14),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(node.name, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
                  Text(node.description ?? 'اختار الخدمة', style: const TextStyle(color: AppColors.text2, fontSize: 13)),
                ]),
              ),
            ]),
          )
        else if (node.description != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 4),
            child: Text(node.description!, style: TextStyle(color: look.color, fontWeight: FontWeight.w600)),
          ),
        if (node.children.isNotEmpty) ...[
          const SectionTitle('اختار الجهة'),
          GridView.builder(
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            padding: AppSpace.page,
            itemCount: node.children.length,
            gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 2, mainAxisSpacing: 12, crossAxisSpacing: 12, childAspectRatio: 1.08),
            itemBuilder: (context, i) => ProviderTile(node: node.children[i], onTap: () => openNode(context, node.children[i])),
          ),
        ],
        if (node.services.isNotEmpty) ...[
          SectionTitle(node.children.isEmpty ? 'الخدمات' : 'خدمات تانية'),
          GridView.builder(
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            padding: AppSpace.page,
            itemCount: node.services.length,
            gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 2, mainAxisSpacing: 12, crossAxisSpacing: 12, childAspectRatio: 1.08),
            itemBuilder: (context, i) => ServiceCard(
              service: node.services[i],
              onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => PayScreen(service: node.services[i]))),
            ),
          ),
        ],
      ]),
    );
  }
}

/// مربع جهة/شركة (فودافون، أورنج، كهرباء شمال القاهرة…)
class ProviderTile extends StatelessWidget {
  const ProviderTile({super.key, required this.node, required this.onTap});
  final CatalogNode node;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => _TileShell(
        onTap: onTap,
        semantics: '${node.name}، ${_countLabel(node)}',
        accent: BrandLook.of(node.code)?.color,
        child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
          BrandBadge(code: node.code, size: 64, fallbackIcon: node.icon, logo: node.logo),
          const SizedBox(height: 12),
          Text(node.name, textAlign: TextAlign.center, maxLines: 2, overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700, height: 1.3)),
          const SizedBox(height: 2),
          Text(_countLabel(node), style: const TextStyle(fontSize: 12, color: AppColors.text2)),
        ]),
      );
}

/// مربع خدمة: الاسم + العمولة أو عدد الفئات
class ServiceCard extends StatelessWidget {
  const ServiceCard({super.key, required this.service, required this.onTap});
  final ServiceItem service;
  final VoidCallback onTap;

  String get _commission {
    final s = service;
    if (s.commissionBp > 0) return 'عمولة ${(s.commissionBp / 100).toStringAsFixed(s.commissionBp % 100 == 0 ? 0 : 1)}٪';
    if (s.commissionFixed > 0) return 'عمولة ${moneyShort(s.commissionFixed)}';
    return '';
  }

  @override
  Widget build(BuildContext context) {
    final s = service;
    final sub = s.hasProducts ? '${s.products.length} فئات' : (s.kind == 'BILL' ? 'استعلام ودفع' : 'أي مبلغ');
    return _TileShell(
      onTap: onTap,
      semantics: '${s.name}، $sub $_commission',
      accent: BrandLook.of(s.code)?.color,
      child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
        ServiceAvatar(code: s.code, kind: s.kind, size: 52, logo: s.logo),
        const SizedBox(height: 10),
        Text(s.name, textAlign: TextAlign.center, maxLines: 2, overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w700, height: 1.3)),
        const SizedBox(height: 4),
        Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          Text(sub, style: const TextStyle(fontSize: 11.5, color: AppColors.text2)),
          if (_commission.isNotEmpty) ...[
            const SizedBox(width: 6),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
              decoration: BoxDecoration(color: AppColors.good.withValues(alpha: .1), borderRadius: BorderRadius.circular(8)),
              child: Text(_commission, style: const TextStyle(fontSize: 10.5, color: AppColors.good, fontWeight: FontWeight.w700)),
            ),
          ],
        ]),
      ]),
    );
  }
}

/// "لوجو" الجهة: مربع بلونها واسمها المختصر — لحد ما اللوجوهات الحقيقية تترفع من اللوحة
class BrandBadge extends StatelessWidget {
  const BrandBadge({super.key, required this.code, this.size = 56, this.fallbackIcon, this.logo});
  final String code;
  final double size;
  final String? fallbackIcon;
  final String? logo;
  @override
  Widget build(BuildContext context) {
    if (logo != null) return LogoImage(sha: logo!, size: size, fallback: BrandBadge(code: code, size: size, fallbackIcon: fallbackIcon));
    final b = BrandLook.of(code);
    if (b == null) {
      final look = CategoryLook.of(fallbackIcon);
      return Container(
        width: size,
        height: size,
        decoration: BoxDecoration(color: look.color.withValues(alpha: .12), borderRadius: BorderRadius.circular(size * .28)),
        child: Icon(look.icon, color: look.color, size: size * .5),
      );
    }
    return Container(
      width: size,
      height: size,
      padding: EdgeInsets.all(size * .12),
      decoration: BoxDecoration(
        color: b.color,
        borderRadius: BorderRadius.circular(size * .28),
        boxShadow: [BoxShadow(color: b.color.withValues(alpha: .25), blurRadius: 10, offset: const Offset(0, 4))],
      ),
      alignment: Alignment.center,
      child: FittedBox(
        fit: BoxFit.scaleDown,
        child: Text(b.mark, style: TextStyle(color: b.ink, fontWeight: FontWeight.w700, fontSize: size * .3, letterSpacing: -.3, height: 1.1)),
      ),
    );
  }
}

/// غلاف المربع: كارت أبيض بحافة ناعمة، وخط لون الجهة تحت
class _TileShell extends StatelessWidget {
  const _TileShell({required this.child, required this.onTap, required this.semantics, this.accent});
  final Widget child;
  final VoidCallback onTap;
  final String semantics;
  final Color? accent;
  @override
  Widget build(BuildContext context) => Semantics(
        button: true,
        label: semantics,
        excludeSemantics: true,
        child: Material(
          color: AppColors.surface,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20), side: const BorderSide(color: AppColors.border)),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: onTap,
            child: Stack(children: [
              Positioned.fill(child: Padding(padding: const EdgeInsets.fromLTRB(8, 10, 8, 10), child: child)),
              if (accent != null)
                Positioned(left: 28, right: 28, bottom: 0, child: Container(height: 3, decoration: BoxDecoration(color: accent, borderRadius: const BorderRadius.vertical(top: Radius.circular(3))))),
            ]),
          ),
        ),
      );
}
