import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/session.dart';
import '../theme.dart';
import 'auth_screens.dart';
import 'image_pick.dart';
import 'widgets.dart';

/// محافظات مصر — لازم تطابق EGYPT_GOVERNORATES في السيرفر
const egyptGovernorates = [
  'القاهرة', 'الجيزة', 'الإسكندرية', 'القليوبية', 'الشرقية', 'الدقهلية', 'الغربية', 'المنوفية', 'البحيرة',
  'كفر الشيخ', 'دمياط', 'بورسعيد', 'الإسماعيلية', 'السويس', 'الفيوم', 'بني سويف', 'المنيا', 'أسيوط',
  'سوهاج', 'قنا', 'الأقصر', 'أسوان', 'البحر الأحمر', 'الوادي الجديد', 'مطروح', 'شمال سيناء', 'جنوب سيناء',
];

enum _Step { phone, code, details, done }

/// تسجيل محل جديد: الرقم ← كود التأكيد ← بيانات المحل ← الطلب يروح للمراجعة
class SignupScreen extends StatefulWidget {
  const SignupScreen({super.key});
  @override
  State<SignupScreen> createState() => _SignupScreenState();
}

class _SignupScreenState extends State<SignupScreen> {
  _Step _step = _Step.phone;
  bool _busy = false;

  // الخطوة 1
  final _phoneForm = GlobalKey<FormState>();
  final _phone = TextEditingController();
  int? _challengeId;

  // الخطوة 2
  final _code = TextEditingController();
  Timer? _timer;
  int _resendIn = 0;
  String? _token;

  // الخطوة 3
  final _form = GlobalKey<FormState>();
  final _shop = TextEditingController();
  final _owner = TextEditingController();
  final _nid = TextEditingController();
  final _city = TextEditingController();
  final _address = TextEditingController();
  String? _gov;
  bool _agree = false;
  bool _tried = false;
  PickedImage? _idFront;
  PickedImage? _idBack;

  String? _agentCode;

  @override
  void dispose() {
    _timer?.cancel();
    for (final c in [_phone, _code, _shop, _owner, _nid, _city, _address]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _run(Future<void> Function() fn) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await fn();
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _startTimer(int seconds) {
    _timer?.cancel();
    setState(() => _resendIn = seconds);
    _timer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) return t.cancel();
      setState(() => _resendIn = _resendIn > 0 ? _resendIn - 1 : 0);
      if (_resendIn == 0) t.cancel();
    });
  }

  Future<void> _sendCode() => _run(() async {
        final r = await Session.instance.api.postPublic('/agent/v1/signup/start', {'phone': _phone.text.trim()});
        _challengeId = (r['challengeId'] as num).toInt();
        _code.clear();
        _startTimer((r['resendAfterSec'] as num?)?.toInt() ?? 60);
        if (mounted) setState(() => _step = _Step.code);
      });

  Future<void> _verify() async {
    if (_code.text.length != 6) return;
    await _run(() async {
      try {
        final r = await Session.instance.api.postPublic('/agent/v1/signup/verify', {
          'challengeId': _challengeId,
          'phone': _phone.text.trim(),
          'code': _code.text,
        });
        _token = r['signupToken'] as String;
        if (mounted) setState(() => _step = _Step.details);
      } catch (_) {
        _code.clear();
        rethrow;
      }
    });
  }

  Future<void> _submit() async {
    if (!_tried) setState(() => _tried = true);
    if (!_form.currentState!.validate()) return;
    if (_idFront == null || _idBack == null) return showErrorText(context, 'صوّر البطاقة وش وضهر');
    if (!_agree) return showErrorText(context, 'لازم توافق على الإقرار الأول');
    await _run(() async {
      try {
        final r = await Session.instance.api.postPublic('/agent/v1/signup/complete', {
          'signupToken': _token,
          'phone': _phone.text.trim(),
          'shopName': _shop.text.trim(),
          'ownerName': _owner.text.trim().replaceAll(RegExp(r'\s+'), ' '),
          'nationalId': _nid.text.trim(),
          'governorate': _gov,
          'city': _city.text.trim(),
          if (_address.text.trim().isNotEmpty) 'address': _address.text.trim(),
          'idFront': _idFront!.base64,
          'idBack': _idBack!.base64,
        });
        _agentCode = r['code'] as String?;
        _token = null;
        if (mounted) setState(() => _step = _Step.done);
      } on Object catch (e) {
        // مهلة التأكيد خلصت: نرجّعه يأكد الرقم تاني من غير ما يضيع البيانات اللي كتبها
        if (e.toString().contains('SIGNUP_EXPIRED') && mounted) {
          setState(() => _step = _Step.phone);
        }
        rethrow;
      }
    });
  }

  void _back() {
    switch (_step) {
      case _Step.code:
        setState(() => _step = _Step.phone);
      case _Step.details:
        // الرقم اتأكد خلاص — الرجوع بيلغي التسجيل
        Navigator.pop(context);
      case _Step.phone:
      case _Step.done:
        Navigator.pop(context);
    }
  }

  @override
  Widget build(BuildContext context) {
    final (title, subtitle, icon) = switch (_step) {
      _Step.phone => ('محل جديد', 'سجّل محلك في دقيقتين وابدأ تشحن وتدفع فواتير', Icons.storefront_outlined),
      _Step.code => ('تأكيد الرقم', 'بعتنالك كود من 6 أرقام على واتساب', Icons.mark_chat_read_outlined),
      _Step.details => ('بيانات المحل', 'البيانات دي بتتراجع قبل تفعيل الحساب', Icons.badge_outlined),
      _Step.done => ('طلبك وصل', 'هنراجع البيانات ونفعّل حسابك', Icons.verified_outlined),
    };
    return PopScope(
      canPop: _step == _Step.phone || _step == _Step.done,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _back();
      },
      child: AuthScaffold(
        title: title,
        subtitle: subtitle,
        icon: icon,
        onBack: _back,
        child: AnimatedSwitcher(
          duration: const Duration(milliseconds: 220),
          child: KeyedSubtree(
            key: ValueKey(_step),
            child: switch (_step) {
              _Step.phone => _phoneStep(),
              _Step.code => _codeStep(),
              _Step.details => _detailsStep(),
              _Step.done => _doneStep(),
            },
          ),
        ),
      ),
    );
  }

  Widget _stepper() {
    const labels = ['الرقم', 'التأكيد', 'البيانات'];
    final current = _step.index;
    return Padding(
      padding: const EdgeInsets.only(bottom: 22),
      child: Row(children: [
        for (var i = 0; i < labels.length; i++) ...[
          if (i > 0) Expanded(child: Container(height: 2, color: i <= current ? brand : AppColors.border)),
          Column(mainAxisSize: MainAxisSize.min, children: [
            Container(
              width: 28,
              height: 28,
              alignment: Alignment.center,
              decoration: BoxDecoration(shape: BoxShape.circle, color: i <= current ? brand : AppColors.bg, border: Border.all(color: i <= current ? brand : AppColors.border)),
              child: i < current
                  ? const Icon(Icons.check_rounded, size: 16, color: Colors.white)
                  : Text('${i + 1}', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: i <= current ? Colors.white : AppColors.text2)),
            ),
            const SizedBox(height: 4),
            Text(labels[i], style: TextStyle(fontSize: 11.5, color: i <= current ? AppColors.text : AppColors.text2, fontWeight: FontWeight.w600)),
          ]),
        ],
      ]),
    );
  }

  Widget _phoneStep() => Form(
        key: _phoneForm,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          _stepper(),
          TextFormField(
            controller: _phone,
            keyboardType: TextInputType.phone,
            textDirection: TextDirection.ltr,
            maxLength: 11,
            autofillHints: const [AutofillHints.telephoneNumber],
            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
            decoration: const InputDecoration(labelText: 'رقم موبايل صاحب المحل', prefixIcon: Icon(Icons.phone_android_rounded), counterText: ''),
            validator: (v) => RegExp(r'^01[0125][0-9]{8}$').hasMatch(v ?? '') ? null : 'رقم موبايل غير صحيح',
            onFieldSubmitted: (_) => _phoneForm.currentState!.validate() ? _sendCode() : null,
          ),
          const SizedBox(height: 20),
          LoadingButton(
            label: 'ابعت كود التأكيد',
            icon: Icons.send_rounded,
            busy: _busy,
            onPressed: () => _phoneForm.currentState!.validate() ? _sendCode() : null,
          ),
          const SizedBox(height: 20),
          const AuthTip(icon: Icons.chat_outlined, text: 'الكود هيوصلك رسالة واتساب على الرقم ده. الرقم ده هو اللي هتدخل بيه بعد كده.'),
          const SizedBox(height: 8),
          const AuthTip(icon: Icons.badge_outlined, text: 'جهّز بطاقة صاحب المحل (هتصورها وش وضهر) وعنوان المحل.'),
        ]),
      );

  Widget _codeStep() => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        _stepper(),
        Text.rich(
          TextSpan(children: [
            const TextSpan(text: 'اكتب الكود اللي وصلك واتساب على '),
            TextSpan(text: '\u2066${_phone.text}\u2069', style: const TextStyle(fontWeight: FontWeight.w700)),
          ]),
          textAlign: TextAlign.center,
        ),
        const SizedBox(height: 16),
        Directionality(
          textDirection: TextDirection.ltr,
          child: TextField(
            controller: _code,
            autofocus: true,
            keyboardType: TextInputType.number,
            maxLength: 6,
            textAlign: TextAlign.center,
            autofillHints: const [AutofillHints.oneTimeCode],
            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
            style: const TextStyle(fontSize: 28, fontWeight: FontWeight.w700, letterSpacing: 12),
            decoration: const InputDecoration(counterText: '', hintText: '••••••'),
            onChanged: (v) => v.length == 6 ? _verify() : null,
          ),
        ),
        const SizedBox(height: 20),
        ListenableBuilder(
          listenable: _code,
          builder: (context, _) => LoadingButton(label: 'تأكيد', busy: _busy, onPressed: _code.text.length == 6 ? _verify : null),
        ),
        const SizedBox(height: 8),
        Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          TextButton(
            onPressed: _resendIn > 0 || _busy ? null : _sendCode,
            child: Text(_resendIn > 0 ? 'إعادة الإرسال بعد $_resendIn ث' : 'ابعت الكود تاني'),
          ),
          TextButton(onPressed: _busy ? null : () => setState(() => _step = _Step.phone), child: const Text('غيّر الرقم')),
        ]),
      ]);

  Widget _detailsStep() => Form(
        key: _form,
        autovalidateMode: _tried ? AutovalidateMode.onUserInteraction : AutovalidateMode.disabled,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          _stepper(),
          TextFormField(
            controller: _shop,
            textInputAction: TextInputAction.next,
            maxLength: 150,
            decoration: const InputDecoration(labelText: 'اسم المحل', prefixIcon: Icon(Icons.storefront_outlined), counterText: ''),
            validator: (v) => (v ?? '').trim().length < 2 ? 'اكتب اسم المحل' : null,
          ),
          const SizedBox(height: 14),
          TextFormField(
            controller: _owner,
            textInputAction: TextInputAction.next,
            maxLength: 150,
            decoration: const InputDecoration(labelText: 'اسم صاحب المحل (زي البطاقة)', prefixIcon: Icon(Icons.person_outline_rounded), counterText: ''),
            validator: (v) {
              final t = (v ?? '').trim();
              if (t.length < 5 || t.split(RegExp(r'\s+')).length < 2) return 'اكتب الاسم ثنائي على الأقل';
              return null;
            },
          ),
          const SizedBox(height: 14),
          TextFormField(
            controller: _nid,
            keyboardType: TextInputType.number,
            textDirection: TextDirection.ltr,
            maxLength: 14,
            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
            decoration: const InputDecoration(labelText: 'الرقم القومي (14 رقم)', prefixIcon: Icon(Icons.credit_card_outlined), counterText: ''),
            validator: (v) => RegExp(r'^[23][0-9]{13}$').hasMatch(v ?? '') ? null : 'الرقم القومي 14 رقم ويبدأ بـ 2 أو 3',
          ),
          const SizedBox(height: 14),
          DropdownButtonFormField<String>(
            initialValue: _gov,
            isExpanded: true,
            decoration: const InputDecoration(labelText: 'المحافظة', prefixIcon: Icon(Icons.map_outlined)),
            items: [for (final g in egyptGovernorates) DropdownMenuItem(value: g, child: Text(g))],
            onChanged: (v) => setState(() => _gov = v),
            validator: (v) => v == null ? 'اختار المحافظة' : null,
          ),
          const SizedBox(height: 14),
          TextFormField(
            controller: _city,
            textInputAction: TextInputAction.next,
            maxLength: 80,
            decoration: const InputDecoration(labelText: 'المدينة / الحي', prefixIcon: Icon(Icons.location_city_outlined), counterText: ''),
            validator: (v) => (v ?? '').trim().length < 2 ? 'اكتب المدينة أو الحي' : null,
          ),
          const SizedBox(height: 14),
          TextFormField(
            controller: _address,
            maxLength: 300,
            maxLines: 2,
            minLines: 1,
            decoration: const InputDecoration(labelText: 'عنوان المحل (اختياري)', prefixIcon: Icon(Icons.place_outlined), counterText: ''),
          ),
          const SizedBox(height: 16),
          const Text('صورة البطاقة', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
          const SizedBox(height: 2),
          const Text('صوّر بطاقة الرقم القومي لصاحب المحل — الوش والضهر، والبيانات كلها واضحة.', style: TextStyle(fontSize: 12.5, color: AppColors.text2, height: 1.5)),
          const SizedBox(height: 10),
          Row(children: [
            Expanded(
              child: ImageSlot(
                label: 'وش البطاقة',
                hint: 'الصورة والاسم',
                image: _idFront,
                error: _tried && _idFront == null,
                onPick: _busy ? null : () async {
                  final img = await pickImage(context, title: 'صورة وش البطاقة');
                  if (img != null && mounted) setState(() => _idFront = img);
                },
                onClear: _busy ? null : () => setState(() => _idFront = null),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: ImageSlot(
                label: 'ضهر البطاقة',
                hint: 'العنوان والمهنة',
                icon: Icons.flip_rounded,
                image: _idBack,
                error: _tried && _idBack == null,
                onPick: _busy ? null : () async {
                  final img = await pickImage(context, title: 'صورة ضهر البطاقة');
                  if (img != null && mounted) setState(() => _idBack = img);
                },
                onClear: _busy ? null : () => setState(() => _idBack = null),
              ),
            ),
          ]),
          const SizedBox(height: 6),
          const Row(children: [
            Icon(Icons.lock_outline_rounded, size: 14, color: AppColors.text2),
            SizedBox(width: 4),
            Expanded(child: Text('الصور بتتشفر ومحدش بيشوفها غير موظف المراجعة.', style: TextStyle(fontSize: 12, color: AppColors.text2))),
          ]),
          const SizedBox(height: 8),
          CheckboxListTile(
            value: _agree,
            onChanged: (v) => setState(() => _agree = v ?? false),
            contentPadding: EdgeInsets.zero,
            controlAffinity: ListTileControlAffinity.leading,
            title: const Text('أقر إن البيانات وصور البطاقة دي صحيحة وخاصة بيا، وموافق إن الشركة تراجعها قبل تفعيل الحساب.', style: TextStyle(fontSize: 13, height: 1.5)),
          ),
          const SizedBox(height: 12),
          LoadingButton(label: 'ابعت الطلب', icon: Icons.check_rounded, busy: _busy, onPressed: _submit),
        ]),
      );

  Widget _doneStep() => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Center(
          child: Container(
            width: 84,
            height: 84,
            decoration: BoxDecoration(color: goodColor.withValues(alpha: .12), shape: BoxShape.circle),
            child: const Icon(Icons.check_rounded, color: goodColor, size: 48),
          ),
        ),
        const SizedBox(height: 18),
        const Text('طلبك اتبعت بنجاح', textAlign: TextAlign.center, style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
        const SizedBox(height: 8),
        if (_agentCode != null)
          Text.rich(
            TextSpan(children: [
              const TextSpan(text: 'رقم محلك عندنا: '),
              TextSpan(text: '\u2066$_agentCode\u2069', style: const TextStyle(fontWeight: FontWeight.w700)),
            ]),
            textAlign: TextAlign.center,
            style: const TextStyle(color: AppColors.text2),
          ),
        const SizedBox(height: 20),
        const AuthTip(icon: Icons.fact_check_outlined, text: 'فريقنا هيراجع بياناتك وصور البطاقة، وممكن نكلمك لو محتاجين حاجة.'),
        const SizedBox(height: 8),
        const AuthTip(icon: Icons.chat_outlined, text: 'أول ما الحساب يتفعل هيوصلك واتساب بكلمة سر مؤقتة. ادخل بيها برقم موبايلك، وبعدها هتختار كلمة سر جديدة.'),
        const SizedBox(height: 24),
        FilledButton(onPressed: () => Navigator.pop(context), child: const Text('رجوع لتسجيل الدخول')),
      ]);
}
