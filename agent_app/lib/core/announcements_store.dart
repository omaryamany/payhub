import 'package:flutter/foundation.dart' show ChangeNotifier;

import 'models.dart';
import 'session.dart';

/// إشعارات وإعلانات الإدارة للتاجر — عدد غير المقروء بيظهر على الجرس في الهيدر
class AnnouncementsStore extends ChangeNotifier {
  AnnouncementsStore._();
  static final instance = AnnouncementsStore._();

  List<Announcement> items = const [];
  bool loaded = false;
  Object? error;

  int get unread => items.where((a) => !a.read).length;

  Future<void> load() async {
    try {
      final r = await Session.instance.api.get('/agent/v1/announcements');
      items = (r['items'] as List).map((e) => Announcement(e as Map<String, dynamic>)).toList();
      loaded = true;
      error = null;
    } catch (e) {
      error = e;
    }
    notifyListeners();
  }

  /// بيتعلّم مقروء على السيرفر — ولو فشل مش مشكلة (هيتعلّم المرة الجاية)
  Future<void> markRead(Announcement a) async {
    if (a.read) return;
    items = [for (final x in items) x.id == a.id ? Announcement({...x.json, 'read': true}) : x];
    notifyListeners();
    try {
      await Session.instance.api.post('/agent/v1/announcements/${a.id}/read', {});
    } catch (_) {}
  }

  void clear() {
    items = const [];
    loaded = false;
    error = null;
  }
}
