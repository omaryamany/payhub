import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/api_client.dart';

const brand = Color(0xFF1757AC);
const goodColor = Color(0xFF0A7D1C);
const badColor = Color(0xFFC62F30);
const warnColor = Color(0xFF8A5A00);

String errorText(Object e) => e is ApiException ? e.message : 'حصل خطأ غير متوقع';

void showError(BuildContext context, Object e) {
  ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(errorText(e)), backgroundColor: badColor));
}

class StatusChip extends StatelessWidget {
  const StatusChip(this.status, {super.key});
  final String status;
  @override
  Widget build(BuildContext context) {
    final (label, color) = switch (status) {
      'SUCCESS' => ('ناجحة', goodColor),
      'FAILED' => ('فاشلة', badColor),
      'APPROVED' => ('تمت الموافقة', goodColor),
      'REJECTED' => ('مرفوض', badColor),
      _ => ('قيد التأكيد', warnColor),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 2),
      decoration: BoxDecoration(color: color.withValues(alpha: .1), borderRadius: BorderRadius.circular(20)),
      child: Text(label, style: TextStyle(color: color, fontWeight: FontWeight.w600, fontSize: 12)),
    );
  }
}

/// إدخال PIN من 6 أرقام في bottom sheet. بيرجع الـ PIN أو null لو اتلغى.
Future<String?> askPin(BuildContext context, {String title = 'أدخل الرقم السري للتأكيد'}) {
  return showModalBottomSheet<String>(
    context: context,
    isScrollControlled: true,
    builder: (ctx) => Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(ctx).viewInsets.bottom),
      child: _PinSheet(title: title),
    ),
  );
}

class _PinSheet extends StatefulWidget {
  const _PinSheet({required this.title});
  final String title;
  @override
  State<_PinSheet> createState() => _PinSheetState();
}

class _PinSheetState extends State<_PinSheet> {
  final _c = TextEditingController();
  @override
  void dispose() {
    _c.clear();
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const Icon(Icons.lock_outline, size: 36, color: brand),
          const SizedBox(height: 8),
          Text(widget.title, style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 16),
          TextField(
            controller: _c,
            autofocus: true,
            obscureText: true,
            enableSuggestions: false,
            autocorrect: false,
            keyboardType: TextInputType.number,
            textAlign: TextAlign.center,
            maxLength: 6,
            style: const TextStyle(fontSize: 28, letterSpacing: 16),
            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
            decoration: const InputDecoration(counterText: ''),
            onChanged: (v) {
              if (v.length == 6) Navigator.pop(context, v);
            },
          ),
        ]),
      ),
    );
  }
}

class LoadingButton extends StatelessWidget {
  const LoadingButton({super.key, required this.label, required this.busy, required this.onPressed});
  final String label;
  final bool busy;
  final VoidCallback? onPressed;
  @override
  Widget build(BuildContext context) => SizedBox(
        width: double.infinity,
        height: 50,
        child: FilledButton(
          onPressed: busy ? null : onPressed,
          child: busy ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.white)) : Text(label),
        ),
      );
}
