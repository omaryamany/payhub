import 'package:flutter/material.dart';

import '../core/announcements_store.dart';
import '../core/models.dart';
import '../theme.dart';
import 'widgets.dart';

/// شكل الإشعار حسب نوعه
({Color color, IconData icon, String label}) announcementLook(String level) => switch (level) {
      'WARNING' => (color: const Color(0xFFB54708), icon: Icons.warning_amber_rounded, label: 'تنبيه'),
      'PROMO' => (color: const Color(0xFF6927DA), icon: Icons.local_offer_rounded, label: 'عرض'),
      _ => (color: brand, icon: Icons.campaign_rounded, label: 'إشعار'),
    };

/// إشعارات وإعلانات الإدارة — "الكل / جديد / مقروء"
class NotificationsScreen extends StatefulWidget {
  const NotificationsScreen({super.key});
  @override
  State<NotificationsScreen> createState() => _NotificationsScreenState();
}

class _NotificationsScreenState extends State<NotificationsScreen> {
  int _filter = 0; // 0 الكل، 1 جديد، 2 مقروء

  @override
  void initState() {
    super.initState();
    AnnouncementsStore.instance.load();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('الإشعارات')),
      body: ListenableBuilder(
        listenable: AnnouncementsStore.instance,
        builder: (context, _) {
          final store = AnnouncementsStore.instance;
          final all = store.items;
          final items = switch (_filter) { 1 => all.where((a) => !a.read).toList(), 2 => all.where((a) => a.read).toList(), _ => all };
          return RefreshIndicator(
            onRefresh: store.load,
            child: ListView(physics: const AlwaysScrollableScrollPhysics(), padding: const EdgeInsets.only(bottom: 24), children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
                child: SegmentedTabs(
                  labels: ['الكل', store.unread > 0 ? 'جديد (${store.unread})' : 'جديد', 'تمت القراءة'],
                  index: _filter,
                  onChanged: (i) => setState(() => _filter = i),
                ),
              ),
              if (!store.loaded && store.error == null) const Padding(padding: EdgeInsets.all(40), child: Center(child: CircularProgressIndicator())),
              if (store.error != null && all.isEmpty) ErrorRetry(error: store.error!, onRetry: store.load),
              if (store.loaded && items.isEmpty)
                EmptyState(icon: Icons.notifications_none_rounded, text: _filter == 1 ? 'مفيش إشعارات جديدة' : 'مفيش إشعارات لسه'),
              for (final a in items) _AnnouncementCard(a: a),
            ]),
          );
        },
      ),
    );
  }
}

class _AnnouncementCard extends StatefulWidget {
  const _AnnouncementCard({required this.a});
  final Announcement a;
  @override
  State<_AnnouncementCard> createState() => _AnnouncementCardState();
}

class _AnnouncementCardState extends State<_AnnouncementCard> {
  bool _open = false;

  @override
  Widget build(BuildContext context) {
    final a = widget.a;
    final look = announcementLook(a.level);
    final long = a.body.length > 140 || '\n'.allMatches(a.body).length > 3;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
      child: Material(
        color: AppColors.surface,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(18),
          side: BorderSide(color: a.read ? AppColors.border : look.color.withValues(alpha: .45), width: a.read ? 1 : 1.4),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: () {
            AnnouncementsStore.instance.markRead(a);
            if (long) setState(() => _open = !_open);
          },
          child: Padding(
            padding: const EdgeInsets.all(14),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Row(children: [
                Container(
                  width: 38,
                  height: 38,
                  decoration: BoxDecoration(color: look.color, borderRadius: BorderRadius.circular(12)),
                  child: Icon(look.icon, color: Colors.white, size: 20),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(a.title, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
                    Text('${look.label} • ${dateText(a.at)}', style: const TextStyle(fontSize: 12, color: AppColors.text2)),
                  ]),
                ),
                if (!a.read)
                  Container(width: 9, height: 9, decoration: BoxDecoration(color: look.color, shape: BoxShape.circle)),
              ]),
              const SizedBox(height: 10),
              SelectableText(
                a.body,
                maxLines: long && !_open ? 4 : null,
                style: const TextStyle(fontSize: 14, height: 1.7, color: AppColors.text),
                onTap: () {
                  AnnouncementsStore.instance.markRead(a);
                  if (long) setState(() => _open = !_open);
                },
              ),
              if (long)
                Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: Text(_open ? 'عرض أقل' : 'اقرا الباقي', style: const TextStyle(color: brand, fontWeight: FontWeight.w700, fontSize: 13)),
                ),
            ]),
          ),
        ),
      ),
    );
  }
}
