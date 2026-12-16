import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:screen_protector/screen_protector.dart';

import 'core/session.dart';
import 'screens/auth_screens.dart';
import 'screens/home_screen.dart';
import 'screens/widgets.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await initializeDateFormatting('ar');
  await SystemChrome.setPreferredOrientations([DeviceOrientation.portraitUp]);
  // منع لقطات الشاشة وتسجيلها، وإخفاء المحتوى في قائمة التطبيقات الأخيرة
  try {
    await ScreenProtector.preventScreenshotOn();
    await ScreenProtector.protectDataLeakageOn();
  } catch (_) {}
  runApp(const PayHubAgentApp());
  Session.instance.bootstrap();
}

class PayHubAgentApp extends StatefulWidget {
  const PayHubAgentApp({super.key});
  @override
  State<PayHubAgentApp> createState() => _PayHubAgentAppState();
}

class _PayHubAgentAppState extends State<PayHubAgentApp> with WidgetsBindingObserver {
  final _nav = GlobalKey<NavigatorState>();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused) Session.instance.onPaused();
    if (state == AppLifecycleState.resumed) Session.instance.onResumed();
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      navigatorKey: _nav,
      title: 'PayHub',
      debugShowCheckedModeBanner: false,
      locale: const Locale('ar', 'EG'),
      supportedLocales: const [Locale('ar', 'EG')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(seedColor: brand, primary: brand),
        useMaterial3: true,
        inputDecorationTheme: const InputDecorationTheme(border: OutlineInputBorder()),
      ),
      home: ListenableBuilder(
        listenable: Session.instance,
        builder: (context, _) {
          final stage = Session.instance.stage;
          // أي تغيير في حالة الدخول يقفل كل الشاشات المفتوحة فوق الشاشة الرئيسية
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (stage != SessionStage.home) _nav.currentState?.popUntil((r) => r.isFirst);
          });
          return switch (stage) {
            SessionStage.loading => const Scaffold(body: Center(child: CircularProgressIndicator())),
            SessionStage.loggedOut => const LoginScreen(),
            SessionStage.otp => const OtpScreen(),
            SessionStage.setup => const SetupScreen(),
            SessionStage.home => const HomeShell(),
          };
        },
      ),
    );
  }
}
