import 'package:flutter/foundation.dart' show ChangeNotifier;

import 'models.dart';
import 'session.dart';

/// مفضلة التاجر — بتتحمل مرة وتتحدث بعد أي إضافة أو حذف
class FavoritesStore extends ChangeNotifier {
  FavoritesStore._();
  static final instance = FavoritesStore._();

  List<Favorite> items = const [];
  bool loaded = false;
  Object? error;

  Future<void> load({bool force = false}) async {
    if (loaded && !force) return;
    try {
      final r = await Session.instance.api.get('/agent/v1/favorites');
      items = (r['items'] as List).map((e) => Favorite(e as Map<String, dynamic>)).toList();
      loaded = true;
      error = null;
    } catch (e) {
      error = e;
    }
    notifyListeners();
  }

  Favorite? find(String serviceCode, String account) {
    for (final f in items) {
      if (f.serviceCode == serviceCode && f.account == account) return f;
    }
    return null;
  }

  Future<void> add(String serviceCode, String account, {String? label}) async {
    await Session.instance.api.post('/agent/v1/favorites', {
      'serviceCode': serviceCode,
      'account': account,
      if (label != null && label.trim().isNotEmpty) 'label': label.trim(),
    });
    await load(force: true);
  }

  Future<void> rename(int id, String? label) async {
    await Session.instance.api.post('/agent/v1/favorites/$id/rename', {'label': (label?.trim().isEmpty ?? true) ? null : label!.trim()});
    await load(force: true);
  }

  Future<void> remove(int id) async {
    await Session.instance.api.post('/agent/v1/favorites/$id/delete', {});
    items = items.where((f) => f.id != id).toList();
    notifyListeners();
  }

  void clear() {
    items = const [];
    loaded = false;
    error = null;
  }
}
