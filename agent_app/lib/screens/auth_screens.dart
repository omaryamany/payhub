import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/session.dart';
import 'widgets.dart';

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
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: Form(
              key: _form,
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                const Icon(Icons.storefront_rounded, size: 64, color: brand),
                const SizedBox(height: 8),
                Text('PayHub', textAlign: TextAlign.center, style: Theme.of(context).textTheme.headlineMedium?.copyWith(color: brand, fontWeight: FontWeight.bold)),
                const Text('تطبيق الوكلاء — شحن ودفع فواتير', textAlign: TextAlign.center),
                const SizedBox(height: 32),
                TextFormField(
                  controller: _phone,
                  keyboardType: TextInputType.phone,
                  textDirection: TextDirection.ltr,
                  maxLength: 11,
                  inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                  decoration: const InputDecoration(labelText: 'رقم الموبايل المسجل', prefixIcon: Icon(Icons.phone_android), counterText: ''),
                  validator: (v) => RegExp(r'^01[0125][0-9]{8}$').hasMatch(v ?? '') ? null : 'رقم موبايل غير صحيح',
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _password,
                  obscureText: !_show,
                  enableSuggestions: false,
                  autocorrect: false,
                  textDirection: TextDirection.ltr,
                  decoration: InputDecoration(
                    labelText: 'كلمة السر',
                    prefixIcon: const Icon(Icons.lock_outline),
                    suffixIcon: IconButton(icon: Icon(_show ? Icons.visibility_off : Icons.visibility), onPressed: () => setState(() => _show = !_show)),
                  ),
                  validator: (v) => (v ?? '').isEmpty ? 'مطلوب' : null,
                  onFieldSubmitted: (_) => _submit(),
                ),
                const SizedBox(height: 24),
                LoadingButton(label: 'دخول', busy: _busy, onPressed: _submit),
                const SizedBox(height: 16),
                const Text('🔒 أول دخول من جهاز جديد هيوصلك كود تفعيل SMS', textAlign: TextAlign.center, style: TextStyle(fontSize: 12, color: Colors.black54)),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}

class OtpScreen extends StatefulWidget {
  const OtpScreen({super.key});
  @override
  State<OtpScreen> createState() => _OtpScreenState();
}

class _OtpScreenState extends State<OtpScreen> {
  final _code = TextEditingController();
  bool _busy = false;

  Future<void> _submit() async {
    if (_code.text.length != 6) return;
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
    return Scaffold(
      appBar: AppBar(title: const Text('تفعيل الجهاز'), leading: BackButton(onPressed: Session.instance.backToLogin)),
      body: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Icon(Icons.sms_outlined, size: 56, color: brand),
          const SizedBox(height: 12),
          Text('بعتنا كود من 6 أرقام على الرقم $hint', textAlign: TextAlign.center, textDirection: TextDirection.rtl),
          const SizedBox(height: 4),
          const Text('ما تشاركش الكود ده مع أي حد — حتى لو قال إنه من الشركة', textAlign: TextAlign.center, style: TextStyle(color: badColor, fontSize: 12)),
          const SizedBox(height: 24),
          TextField(
            controller: _code,
            autofocus: true,
            keyboardType: TextInputType.number,
            textAlign: TextAlign.center,
            maxLength: 6,
            autofillHints: const [AutofillHints.oneTimeCode],
            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
            style: const TextStyle(fontSize: 28, letterSpacing: 12),
            decoration: const InputDecoration(counterText: ''),
            onChanged: (v) => v.length == 6 ? _submit() : null,
          ),
          const SizedBox(height: 16),
          LoadingButton(label: 'تأكيد', busy: _busy, onPressed: _submit),
        ]),
      ),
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
  final _pin = TextEditingController();
  final _pin2 = TextEditingController();
  bool _busy = false;

  Future<void> _submit() async {
    if (!_form.currentState!.validate()) return;
    setState(() => _busy = true);
    try {
      await Session.instance.completeSetup(_pw.text, _pin.text);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    InputDecoration d(String l) => InputDecoration(labelText: l);
    return Scaffold(
      appBar: AppBar(title: const Text('إعداد الحساب')),
      body: Form(
        key: _form,
        child: ListView(padding: const EdgeInsets.all(24), children: [
          const Text('خطوة أخيرة: اختار كلمة سر جديدة ورقم سري (PIN) هتستخدمه لتأكيد كل عملية.'),
          const SizedBox(height: 20),
          TextFormField(controller: _pw, obscureText: true, textDirection: TextDirection.ltr, decoration: d('كلمة السر الجديدة'),
              validator: (v) => (v ?? '').length < 8 || !RegExp(r'[A-Za-z]').hasMatch(v!) || !RegExp(r'[0-9]').hasMatch(v) ? '8 حروف على الأقل، فيها حروف وأرقام' : null),
          const SizedBox(height: 12),
          TextFormField(controller: _pw2, obscureText: true, textDirection: TextDirection.ltr, decoration: d('تأكيد كلمة السر'),
              validator: (v) => v != _pw.text ? 'مش متطابقة' : null),
          const SizedBox(height: 24),
          TextFormField(controller: _pin, obscureText: true, keyboardType: TextInputType.number, maxLength: 6, textDirection: TextDirection.ltr,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly], decoration: d('الرقم السري للعمليات (6 أرقام)'),
              validator: (v) => (v ?? '').length != 6 ? '6 أرقام' : null),
          TextFormField(controller: _pin2, obscureText: true, keyboardType: TextInputType.number, maxLength: 6, textDirection: TextDirection.ltr,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly], decoration: d('تأكيد الرقم السري'),
              validator: (v) => v != _pin.text ? 'مش متطابق' : null),
          const Text('ممنوع أرقام سهلة زي 123456 أو 111111', style: TextStyle(fontSize: 12, color: Colors.black54)),
          const SizedBox(height: 24),
          LoadingButton(label: 'حفظ', busy: _busy, onPressed: _submit),
        ]),
      ),
    );
  }
}
