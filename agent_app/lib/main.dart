import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:screen_protector/screen_protector.dart';

import 'core/announcements_store.dart';
import 'core/catalog_store.dart';
import 'core/favorites_store.dart';
import 'core/session.dart';
import 'screens/auth_screens.dart';
import 'screens/home_screen.dart';
import 'theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await initializeDateFormatting('ar');
  await SystemChrome.setPreferredOrientations([DeviceOrientation.portraitUp]);
  SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(statusBarColor: Colors.transparent));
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
      theme: buildTheme(),
      // نسخة المتصفح (للتجربة): نعرض التطبيق بعرض موبايل في نص الشاشة
      builder: kIsWeb
          ? (context, child) => ColoredBox(
                color: const Color(0xFFDDE3EC),
                child: Center(child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 440), child: ClipRect(child: child))),
              )
          : null,
      home: ListenableBuilder(
        listenable: Session.instance,
        builder: (context, _) {
          final stage = Session.instance.stage;
          // أي تغيير في حالة الدخول يقفل كل الشاشات المفتوحة فوق الشاشة الرئيسية
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (stage != SessionStage.home) {
              _nav.currentState?.popUntil((r) => r.isFirst);
              CatalogStore.instance.clear();
              FavoritesStore.instance.clear();
              AnnouncementsStore.instance.clear();
            }
          });
          return switch (stage) {
            SessionStage.loading => const SplashScreen(),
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
