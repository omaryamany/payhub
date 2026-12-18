import 'package:flutter/foundation.dart' show ChangeNotifier;

import 'models.dart';
import 'session.dart';

/// كتالوج الخدمات المتاحة للوكيل — بيتحمل مرة ويتشارك بين الشاشات
class CatalogStore extends ChangeNotifier {
  CatalogStore._();
  static final instance = CatalogStore._();

  List<Category> categories = const [];
  /// الشجرة: الأقسام الرئيسية وجواها الشركات/الأقسام الفرعية
  List<CatalogNode> roots = const [];
  Object? error;
  bool loading = false;
  Future<void>? _inflight;

  Iterable<ServiceItem> get all => categories.expand((c) => c.services);

  ServiceItem? find(String code) {
    for (final s in all) {
      if (s.code == code) return s;
    }
    return null;
  }

  /// نوع الخدمة لأيقونتها حتى لو الخدمة اتقفلت بعد العملية
  String kindOf(String code) => find(code)?.kind ?? (code.contains('BILL') ? 'BILL' : 'TOPUP');

  Future<void> load({bool force = false}) {
    if (!force && categories.isNotEmpty) return Future.value();
    return _inflight ??= () async {
      loading = true;
      error = null;
      notifyListeners();
      try {
        final r = await Session.instance.api.get('/agent/v1/catalog');
        categories = (r['items'] as List).map((e) => Category(e as Map<String, dynamic>)).toList();
        roots = ((r['tree'] as List?) ?? const [])
            .map((e) => CatalogNode(e as Map<String, dynamic>))
            .where((n) => !n.isEmpty)
            .toList();
        // سيرفر قديم من غير شجرة: كل قسم يبقى عقدة لوحده
        if (roots.isEmpty) roots = categories.map((c) => CatalogNode({...c.json, 'children': const []})).toList();
      } catch (e) {
        error = e;
      } finally {
        loading = false;
        _inflight = null;
        notifyListeners();
      }
    }();
  }

  void clear() {
    categories = const [];
    roots = const [];
    error = null;
  }
}
