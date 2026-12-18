import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/session.dart';
import '../theme.dart';
import 'signup_screen.dart';
import 'widgets.dart';

class SplashScreen extends StatelessWidget {
  const SplashScreen({super.key});
  @override
  Widget build(BuildContext context) => const Scaffold(
        backgroundColor: AppColors.brandDark,
        body: Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            BrandMark(size: 72, light: true),
            SizedBox(height: 16),
            Text('PayHub', style: TextStyle(color: Colors.white, fontSize: 26, fontWeight: FontWeight.w700)),
            SizedBox(height: 24),
            SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white70)),
          ]),
        ),
      );
}

/// هيدر الشاشات قبل الدخول: خلفية داكنة + شعار + عنوان
class AuthScaffold extends StatelessWidget {
  const AuthScaffold({super.key, required this.title, required this.subtitle, required this.child, this.onBack, this.icon});
  final String title;
  final String subtitle;
  final Widget child;
  final VoidCallback? onBack;
  final IconData? icon;
  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.surface,
      body: SingleChildScrollView(
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Container(
            decoration: const BoxDecoration(
              gradient: LinearGradient(begin: Alignment.topRight, end: Alignment.bottomLeft, colors: [AppColors.brandDark, AppColors.brand]),
              borderRadius: BorderRadius.vertical(bottom: Radius.circular(28)),
            ),
            padding: EdgeInsets.fromLTRB(24, MediaQuery.paddingOf(context).top + 12, 24, 32),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              SizedBox(
                height: 40,
                child: onBack == null
                    ? null
                    : Align(
                        alignment: AlignmentDirectional.centerStart,
                        child: IconButton(onPressed: onBack, icon: const Icon(Icons.arrow_back_rounded, color: Colors.white)),
                      ),
              ),
              Row(children: [
                icon == null
                    ? const BrandMark(size: 52, light: true)
                    : Container(
                        width: 52,
                        height: 52,
                        decoration: BoxDecoration(color: Colors.white.withValues(alpha: .14), borderRadius: BorderRadius.circular(16)),
                        child: Icon(icon, color: Colors.white, size: 28),
                      ),
                const SizedBox(width: 12),
                const Text('PayHub', style: TextStyle(color: Colors.white, fontSize: 22, fontWeight: FontWeight.w700)),
              ]),
              const SizedBox(height: 24),
              Text(title, style: const TextStyle(color: Colors.white, fontSize: 24, fontWeight: FontWeight.w700)),
              const SizedBox(height: 4),
              Text(subtitle, style: TextStyle(color: Colors.white.withValues(alpha: .78), fontSize: 14)),
            ]),
          ),
          Padding(padding: const EdgeInsets.fromLTRB(24, 28, 24, 24), child: child),
        ]),
      ),
    );
  }
}

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});
  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _form = GlobalKey<FormState>();
  final _phone = TextEditingController();
  final _password = TextEditingController();
  bool _busy = false;
  bool _show = false;

  Future<void> _submit() async {
    if (!_form.currentState!.validate()) return;
    setState(() => _busy = true);
    try {
      await Session.instance.login(_phone.text.trim(), _password.text);
      _password.clear();
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AuthScaffold(
      title: 'أهلاً بيك',
      subtitle: 'سجّل دخولك عشان تبدأ تشحن وتدفع فواتير عملائك',
      child: Form(
        key: _form,
        child: AutofillGroup(
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            TextFormField(
              controller: _phone,
              keyboardType: TextInputType.phone,
              textDirection: TextDirection.ltr,
              maxLength: 11,
              autofillHints: const [AutofillHints.telephoneNumber],
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              decoration: const InputDecoration(labelText: 'رقم الموبايل المسجل', prefixIcon: Icon(Icons.phone_android_rounded), counterText: ''),
              validator: (v) => RegExp(r'^01[0125][0-9]{8}$').hasMatch(v ?? '') ? null : 'رقم موبايل غير صحيح',
            ),
            const SizedBox(height: 14),
            TextFormField(
              controller: _password,
              obscureText: !_show,
              enableSuggestions: false,
              autocorrect: false,
              textDirection: TextDirection.ltr,
              autofillHints: const [AutofillHints.password],
              decoration: InputDecoration(
                labelText: 'كلمة السر',
                prefixIcon: const Icon(Icons.lock_outline_rounded),
                suffixIcon: IconButton(
                  tooltip: _show ? 'إخفاء' : 'إظهار',
                  icon: Icon(_show ? Icons.visibility_off_outlined : Icons.visibility_outlined),
                  onPressed: () => setState(() => _show = !_show),
                ),
              ),
              validator: (v) => (v ?? '').isEmpty ? 'اكتب كلمة السر' : null,
              onFieldSubmitted: (_) => _submit(),
            ),
            const SizedBox(height: 24),
            LoadingButton(label: 'دخول', busy: _busy, onPressed: _submit, icon: Icons.login_rounded),
            const SizedBox(height: 14),
            Row(children: [
              const Expanded(child: Divider()),
              Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: Text('محلك مش متسجل؟', style: TextStyle(color: AppColors.text2, fontSize: 13))),
              const Expanded(child: Divider()),
            ]),
            const SizedBox(height: 14),
            OutlinedButton.icon(
              onPressed: _busy ? null : () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const SignupScreen())),
              icon: const Icon(Icons.storefront_outlined),
              label: const Text('سجّل محل جديد'),
            ),
            const SizedBox(height: 24),
            const AuthTip(icon: Icons.verified_user_outlined, text: 'أول دخول من موبايل جديد هيوصلك كود تفعيل واتساب على رقمك.'),
            const SizedBox(height: 8),
            const AuthTip(icon: Icons.support_agent_outlined, text: 'نسيت كلمة السر؟ كلم المندوب بتاعك أو خدمة العملاء عشان يعيدوا تعيينها.'),
          ]),
        ),
      ),
    );
  }
}

class AuthTip extends StatelessWidget {
  const AuthTip({super.key, required this.icon, required this.text});
  final IconData icon;
  final String text;
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: AppColors.bg, borderRadius: BorderRadius.circular(12)),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(icon, size: 20, color: AppColors.text2),
          const SizedBox(width: 10),
          Expanded(child: Text(text, style: const TextStyle(fontSize: 13, color: AppColors.text2, height: 1.5))),
        ]),
      );
}

class OtpScreen extends StatefulWidget {
  const OtpScreen({super.key});
  @override
  State<OtpScreen> createState() => _OtpScreenState();
}

class _OtpScreenState extends State<OtpScreen> {
  final _code = TextEditingController();
  final _focus = FocusNode();
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _code.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _code.dispose();
    _focus.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_code.text.length != 6 || _busy) return;
    setState(() => _busy = true);
    try {
      await Session.instance.verifyOtp(_code.text);
    } catch (e) {
      _code.clear();
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final hint = Session.instance.phoneHint ?? '';
    final text = _code.text;
    return AuthScaffold(
      title: 'تفعيل الجهاز',
      subtitle: 'بعتنالك كود من 6 أرقام واتساب على رقمك',
      icon: Icons.sms_outlined,
      onBack: Session.instance.backToLogin,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text.rich(
          TextSpan(children: [
            const TextSpan(text: 'اكتب الكود اللي وصلك على '),
            // عزل الرقم المخفي عشان يتعرض صح جوه جملة عربي
            TextSpan(text: '\u2066$hint\u2069', style: const TextStyle(fontWeight: FontWeight.w700)),
          ]),
          textAlign: TextAlign.center,
          textDirection: TextDirection.rtl,
        ),
        const SizedBox(height: 20),
        // مربعات الكود: حقل واحد مخفي فوقه شكل 6 خانات
        GestureDetector(
          onTap: () => _focus.requestFocus(),
          child: Stack(children: [
            Directionality(
              textDirection: TextDirection.ltr,
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: List.generate(6, (i) {
                  final active = i == text.length && _focus.hasFocus;
                  return Container(
                    width: 46,
                    height: 56,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: AppColors.bg,
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: active ? brand : (i < text.length ? AppColors.text2 : AppColors.border), width: active ? 1.8 : 1),
                    ),
                    child: Text(i < text.length ? text[i] : '', style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w700)),
                  );
                }),
              ),
            ),
            Positioned.fill(
              child: Opacity(
                opacity: 0,
                alwaysIncludeSemantics: true,
                child: TextField(
                  controller: _code,
                  focusNode: _focus,
                  autofocus: true,
                  showCursor: false,
                  keyboardType: TextInputType.number,
                  maxLength: 6,
                  autofillHints: const [AutofillHints.oneTimeCode],
                  inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                  decoration: const InputDecoration(counterText: '', filled: false, border: InputBorder.none, labelText: 'كود التفعيل'),
                  onChanged: (v) => v.length == 6 ? _submit() : null,
                ),
              ),
            ),
          ]),
        ),
        const SizedBox(height: 24),
        LoadingButton(label: 'تأكيد', busy: _busy, onPressed: text.length == 6 ? _submit : null),
        const SizedBox(height: 20),
        Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(color: badColor.withValues(alpha: .07), borderRadius: BorderRadius.circular(12)),
          child: const Row(children: [
            Icon(Icons.gpp_maybe_outlined, color: badColor, size: 20),
            SizedBox(width: 10),
            Expanded(child: Text('ما تقولش الكود ده لأي حد، حتى لو قال إنه من الشركة.', style: TextStyle(color: badColor, fontSize: 13))),
          ]),
        ),
      ]),
    );
  }
}

class SetupScreen extends StatefulWidget {
  const SetupScreen({super.key});
  @override
  State<SetupScreen> createState() => _SetupScreenState();
}

class _SetupScreenState extends State<SetupScreen> {
  final _form = GlobalKey<FormState>();
  final _pw = TextEditingController();
  final _pw2 = TextEditingController();
  String? _pin;
  bool _busy = false;

  Future<void> _choosePin() async {
    final a = await askPin(context, title: 'اختار رقم سري للعمليات', subtitle: '6 أرقام — هتأكد بيه كل عملية');
    if (a == null || !mounted) return;
    final b = await askPin(context, title: 'اكتبه تاني للتأكيد');
    if (b == null || !mounted) return;
    if (a != b) return showErrorText(context, 'الرقمين مش زي بعض، جرّب تاني');
    setState(() => _pin = a);
  }

  Future<void> _submit() async {
    if (!_form.currentState!.validate()) return;
    if (_pin == null) return _choosePin();
    setState(() => _busy = true);
    try {
      await Session.instance.completeSetup(_pw.text, _pin!);
    } catch (e) {
      _pin = null;
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AuthScaffold(
      title: 'خطوة أخيرة',
      subtitle: 'اختار كلمة سر جديدة ورقم سري للعمليات',
      icon: Icons.shield_outlined,
      child: Form(
        key: _form,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          TextFormField(
            controller: _pw,
            obscureText: true,
            textDirection: TextDirection.ltr,
            decoration: const InputDecoration(labelText: 'كلمة السر الجديدة', prefixIcon: Icon(Icons.lock_outline_rounded)),
            validator: (v) => (v ?? '').length < 8 || !RegExp(r'[A-Za-z]').hasMatch(v!) || !RegExp(r'[0-9]').hasMatch(v) ? '8 حروف على الأقل، فيها حروف وأرقام' : null,
          ),
          const SizedBox(height: 14),
          TextFormField(
            controller: _pw2,
            obscureText: true,
            textDirection: TextDirection.ltr,
            decoration: const InputDecoration(labelText: 'أكد كلمة السر', prefixIcon: Icon(Icons.lock_outline_rounded)),
            validator: (v) => v != _pw.text ? 'كلمتين السر مش زي بعض' : null,
          ),
          const SizedBox(height: 14),
          Panel(
            margin: EdgeInsets.zero,
            onTap: _choosePin,
            child: Row(children: [
              Icon(_pin == null ? Icons.pin_outlined : Icons.check_circle_rounded, color: _pin == null ? AppColors.text2 : goodColor),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  const Text('الرقم السري للعمليات (PIN)', style: TextStyle(fontWeight: FontWeight.w700)),
                  Text(_pin == null ? 'اضغط هنا واختار 6 أرقام' : 'تم الاختيار ✓', style: const TextStyle(fontSize: 12.5, color: AppColors.text2)),
                ]),
              ),
              const Icon(Icons.chevron_left_rounded, color: AppColors.text2),
            ]),
          ),
          const SizedBox(height: 8),
          const Text('ممنوع أرقام سهلة زي 123456 أو 111111 أو تاريخ ميلادك.', style: TextStyle(fontSize: 12.5, color: AppColors.text2)),
          const SizedBox(height: 24),
          LoadingButton(label: 'حفظ والدخول', busy: _busy, onPressed: _submit),
        ]),
      ),
    );
  }
}
