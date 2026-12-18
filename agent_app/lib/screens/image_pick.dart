import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../theme.dart';
import 'widgets.dart';

/// صورة اتختارت (بطاقة، إيصال إيداع) — جاهزة للرفع base64
class PickedImage {
  PickedImage(this.bytes, this.name);
  final Uint8List bytes;
  final String name;
  String get base64 => base64Encode(bytes);
  String get sizeLabel => bytes.length >= 1024 * 1024 ? '${(bytes.length / 1024 / 1024).toStringAsFixed(1)} م.ب' : '${(bytes.length / 1024).ceil()} ك.ب';
}

/// أقصى حجم بعد التصغير (السيرفر بيقبل لحد 2 ميجا للبطاقة و3 للإيصال)
const maxUploadBytes = 2 * 1024 * 1024;

/// اختيار صورة من الكاميرا أو المعرض، بتتصغّر على الموبايل قبل الرفع (أسرع وأوفر في الباقة)
Future<PickedImage?> pickImage(BuildContext context, {required String title}) async {
  final source = await showModalBottomSheet<ImageSource>(
    context: context,
    builder: (ctx) => SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(title, textAlign: TextAlign.center, style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700)),
          const SizedBox(height: 4),
          const Text('صوّر في مكان منوّر، والصورة كلها باينة ومقروءة', textAlign: TextAlign.center, style: TextStyle(color: AppColors.text2, fontSize: 13)),
          const SizedBox(height: 16),
          Row(children: [
            Expanded(child: _SourceButton(icon: Icons.photo_camera_rounded, label: 'الكاميرا', onTap: () => Navigator.pop(ctx, ImageSource.camera))),
            const SizedBox(width: 12),
            Expanded(child: _SourceButton(icon: Icons.photo_library_rounded, label: 'من الصور', onTap: () => Navigator.pop(ctx, ImageSource.gallery))),
          ]),
        ]),
      ),
    ),
  );
  if (source == null) return null;
  try {
    final x = await ImagePicker().pickImage(source: source, maxWidth: 1600, maxHeight: 1600, imageQuality: 80);
    if (x == null) return null;
    final bytes = await x.readAsBytes();
    if (bytes.length > maxUploadBytes) {
      if (context.mounted) showErrorText(context, 'الصورة كبيرة قوي — صوّرها تاني من مسافة أقرب');
      return null;
    }
    return PickedImage(bytes, x.name);
  } catch (_) {
    if (context.mounted) showErrorText(context, source == ImageSource.camera ? 'مش قادرين نفتح الكاميرا — اسمح للتطبيق باستخدامها من الإعدادات' : 'مش قادرين نفتح الصور');
    return null;
  }
}

class _SourceButton extends StatelessWidget {
  const _SourceButton({required this.icon, required this.label, required this.onTap});
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => Material(
        color: AppColors.surface2,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: const BorderSide(color: AppColors.border)),
        child: InkWell(
          borderRadius: BorderRadius.circular(16),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 18),
            child: Column(children: [
              Icon(icon, color: brand, size: 30),
              const SizedBox(height: 6),
              Text(label, style: const TextStyle(fontWeight: FontWeight.w700)),
            ]),
          ),
        ),
      );
}

/// خانة صورة: فاضية (اضغط للتصوير) أو معاينة بالصورة وزرار تغيير
class ImageSlot extends StatelessWidget {
  const ImageSlot({super.key, required this.label, required this.hint, required this.image, required this.onPick, this.onClear, this.error = false, this.icon = Icons.badge_outlined});
  final String label;
  final String hint;
  final PickedImage? image;
  final VoidCallback? onPick;
  final VoidCallback? onClear;
  final bool error;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final img = image;
    final borderColor = error ? badColor : (img != null ? goodColor : AppColors.border);
    return Semantics(
      button: true,
      label: img == null ? '$label، اضغط للتصوير' : '$label، اتصورت، اضغط للتغيير',
      excludeSemantics: true,
      child: Material(
        color: img == null ? AppColors.surface2 : AppColors.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: BorderSide(color: borderColor, width: img != null || error ? 1.5 : 1)),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onPick,
          child: AspectRatio(
            aspectRatio: 1.45,
            child: img == null
                ? Padding(
                    padding: const EdgeInsets.all(10),
                    child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                      Container(
                        width: 46,
                        height: 46,
                        decoration: BoxDecoration(color: brand.withValues(alpha: .1), borderRadius: BorderRadius.circular(14)),
                        child: Icon(icon, color: brand, size: 24),
                      ),
                      const SizedBox(height: 8),
                      Text(label, textAlign: TextAlign.center, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5)),
                      Text(hint, textAlign: TextAlign.center, maxLines: 2, style: TextStyle(fontSize: 11.5, color: error ? badColor : AppColors.text2, height: 1.3)),
                    ]),
                  )
                : Stack(fit: StackFit.expand, children: [
                    Image.memory(img.bytes, fit: BoxFit.cover, gaplessPlayback: true),
                    Positioned(
                      left: 0,
                      right: 0,
                      bottom: 0,
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                        color: Colors.black.withValues(alpha: .58),
                        child: Row(children: [
                          const Icon(Icons.check_circle_rounded, color: Colors.white, size: 16),
                          const SizedBox(width: 6),
                          Expanded(child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white, fontSize: 12.5, fontWeight: FontWeight.w700))),
                          const Text('تغيير', style: TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w600)),
                        ]),
                      ),
                    ),
                    if (onClear != null)
                      Positioned(
                        top: 6,
                        left: 6,
                        child: Material(
                          color: Colors.black.withValues(alpha: .55),
                          shape: const CircleBorder(),
                          child: InkWell(
                            customBorder: const CircleBorder(),
                            onTap: onClear,
                            child: const Padding(padding: EdgeInsets.all(5), child: Icon(Icons.close_rounded, color: Colors.white, size: 16)),
                          ),
                        ),
                      ),
                  ]),
          ),
        ),
      ),
    );
  }
}
