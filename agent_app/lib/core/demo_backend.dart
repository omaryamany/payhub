import 'dart:math';

import 'api_client.dart';

/// سيرفر وهمي جوه التطبيق — لعرض التصميم بس (flutter run --dart-define=DEMO=true).
/// مفيش أي اتصال بالسيرفر الحقيقي ولا فلوس حقيقية. كل البيانات بتتمسح لما التطبيق يتقفل.
class DemoBackend {
  DemoBackend._() {
    _seedHistory();
  }
  static final instance = DemoBackend._();

  final _rnd = Random(7);
  int _balance = 4198000; // 41,980 ج
  final _txs = <Map<String, dynamic>>[];
  final _fullAccount = <String, String>{}; // ref → الرقم كامل (لآخر الأرقام)
  final _favs = <Map<String, dynamic>>[];
  var _favSeq = 0;
  final _lines = <Map<String, dynamic>>[];
  final _topups = <Map<String, dynamic>>[
    {'amount': 1000000, 'method': 'INSTAPAY', 'externalRef': 'IP-88213', 'status': 'APPROVED', 'note': null, 'hasReceipt': true, 'createdAt': _ago(const Duration(days: 3))},
    {'amount': 500000, 'method': 'CASH_DEPOSIT', 'externalRef': 'CD-1092', 'status': 'APPROVED', 'note': null, 'hasReceipt': true, 'createdAt': _ago(const Duration(days: 9))},
  ];

  final _news = <Map<String, dynamic>>[
    {'id': 2, 'title': 'عمولة أعلى على كروت WE', 'body': 'لحد آخر الشهر: عمولة كروت WE بقت 2.5% بدل 2.3%. بيع أكتر واكسب أكتر.', 'level': 'PROMO', 'at': _ago(const Duration(hours: 5)), 'read': false},
    {'id': 1, 'title': 'صيانة مجدولة', 'body': 'خدمات فواتير الكهرباء هتقف من 2 لـ 4 الفجر يوم الجمعة للصيانة. باقي الخدمات شغالة عادي.', 'level': 'WARNING', 'at': _ago(const Duration(days: 1)), 'read': true},
  ];

  static String _ago(Duration d) => DateTime.now().subtract(d).toUtc().toIso8601String();

  Future<Map<String, dynamic>> handle(String method, String path, Map<String, dynamic>? body) async {
    await Future<void>.delayed(Duration(milliseconds: method == 'GET' ? 220 : 650));
    final uri = Uri.parse(path);
    final p = uri.path;
    switch ((method, p)) {
      case ('POST', '/agent/v1/auth/login' || '/agent/v1/auth/verify-otp' || '/agent/v1/auth/refresh' || '/agent/v1/auth/setup'):
        return {'next': 'HOME', 'accessToken': 'demo', 'refreshToken': 'demo'};
      case ('POST', '/agent/v1/signup/start'):
        return {'challengeId': 1, 'expiresInSec': 600, 'resendAfterSec': 60};
      case ('POST', '/agent/v1/signup/verify'):
        return {'signupToken': 'demo-signup-token-0000000000', 'expiresInSec': 1800};
      case ('POST', '/agent/v1/signup/complete'):
        return {'status': 'PENDING_KYC', 'code': '48213907'};
      case ('POST', '/agent/v1/auth/logout'):
        return {};
      case ('POST', _) when p.startsWith('/agent/v1/announcements/'):
        final id = int.parse(p.split('/')[4]);
        for (final n in _news) {
          if (n['id'] == id) n['read'] = true;
        }
        return {};
      case ('GET', '/agent/v1/announcements'):
        return {'items': _news, 'unread': _news.where((n) => n['read'] != true).length};
      case ('GET', '/agent/v1/me'):
        return {
          'code': 'A10042', 'shop_name': 'اليماني لخدمات المحمول', 'tier': 'ذهبي',
          'balance': _balance, 'daily_limit': 5000000, 'per_txn_limit': 1000000,
          'credit_limit': 0, 'available': _balance, 'phone_last4': '4821', 'governorate': 'القاهرة', 'city': 'مدينة نصر',
        };
      case ('GET', '/agent/v1/catalog'):
        // نفس شكل رد السيرفر: items = الأقسام اللي فيها خدمات (مسطحة) + tree = الشجرة
        final items = <Map<String, dynamic>>[];
        void flat(List<Map<String, dynamic>> nodes, String? parent) {
          for (final n in nodes) {
            if ((n['services'] as List).isNotEmpty) items.add({...n, 'parent': parent}..remove('children'));
            flat((n['children'] as List).cast<Map<String, dynamic>>(), n['code'] as String);
          }
        }
        flat(_tree, null);
        return {'items': items, 'tree': _tree};
      case ('GET', '/agent/v1/summary'):
        return _summary();
      case ('GET', '/agent/v1/payments'):
        final st = uri.queryParameters['status'];
        return {'items': _txs.where((t) => st == null || t['status'] == st).toList(), 'nextBefore': null};
      case ('GET', '/agent/v1/topup-requests'):
        return {'items': _topups};
      case ('POST', '/agent/v1/topup-requests'):
        final receipt = body!['receipt'] as Map<String, dynamic>?;
        if (receipt == null) throw ApiException(400, 'RECEIPT_REQUIRED', 'ارفق صورة إيصال الإيداع');
        _topups.insert(0, {...body..remove('receipt'), 'status': 'PENDING', 'note': null, 'hasReceipt': true, 'createdAt': _ago(Duration.zero)});
        return {'ok': true};
      case ('GET', '/agent/v1/wallet/statement'):
        return {'items': _lines, 'nextBefore': null};
      case ('POST', '/agent/v1/inquiry'):
        return {
          'customerName': 'محمد أحمد عبد الله',
          'amountDue': 18750 + _rnd.nextInt(40) * 1000,
          'dueDate': '2026-12-25',
          'inquiryToken': 'demo',
        };
      case ('POST', '/agent/v1/payments'):
        return _pay(body!);
      case ('GET', '/agent/v1/favorites'):
        return {'items': _favs};
      case ('POST', '/agent/v1/favorites'):
        return _addFav(body!);
      case ('GET', '/agent/v1/recent-accounts'):
        return _recent(uri.queryParameters['service'] ?? '');
    }
    final fav = RegExp(r'^/agent/v1/favorites/(\d+)/(rename|delete)$').firstMatch(p);
    if (method == 'POST' && fav != null) {
      final id = int.parse(fav.group(1)!);
      final i = _favs.indexWhere((f) => f['id'] == id);
      if (i < 0) throw ApiException(404, 'NOT_FOUND', 'مش موجود في المفضلة');
      if (fav.group(2) == 'delete') {
        _favs.removeAt(i);
      } else {
        _favs[i] = {..._favs[i], 'label': body?['label']};
      }
      return {};
    }
    if (method == 'GET' && p.startsWith('/agent/v1/payments/')) {
      final ref = p.split('/').last;
      return _txs.firstWhere((t) => t['ref'] == ref, orElse: () => throw ApiException(404, 'NOT_FOUND', 'العملية مش موجودة'));
    }
    throw ApiException(404, 'NOT_FOUND', 'مش متاح في نسخة العرض');
  }

  // ------------------------------------------------------------------ المفضلة
  Map<String, dynamic> _addFav(Map<String, dynamic> body) {
    final s = _service(body['serviceCode'] as String);
    if (s == null) throw ApiException(404, 'NOT_FOUND', 'الخدمة مش موجودة');
    final account = (body['account'] as String).trim();
    if (!RegExp(s['inputRegex'] as String).hasMatch(account)) throw ApiException(400, 'INVALID_ACCOUNT', '${s['inputLabel']} غير صحيح');
    final i = _favs.indexWhere((f) => f['service']['code'] == s['code'] && f['account'] == account);
    if (i >= 0) {
      _favs[i] = {..._favs[i], 'label': body['label']};
      return {'id': _favs[i]['id']};
    }
    final fav = {
      'id': ++_favSeq,
      'service': {'code': s['code'], 'name': s['name'], 'kind': s['kind'], 'active': true},
      'account': account,
      'label': body['label'],
      'createdAt': _ago(Duration.zero),
    };
    _favs.insert(0, fav);
    return {'id': fav['id']};
  }

  Map<String, dynamic> _recent(String code) {
    final seen = <String, Map<String, dynamic>>{};
    for (final t in _txs) {
      if (t['service']['code'] != code || t['status'] != 'SUCCESS') continue;
      final acc = _fullAccount[t['ref']];
      if (acc == null) continue;
      final cur = seen[acc];
      if (cur != null) {
        cur['count'] = (cur['count'] as int) + 1;
        continue;
      }
      if (seen.length >= 8) continue;
      final f = _favs.where((x) => x['service']['code'] == code && x['account'] == acc).firstOrNull;
      seen[acc] = {'account': acc, 'lastAmount': t['amount'], 'lastAt': t['createdAt'], 'count': 1, 'favoriteId': f?['id'], 'label': f?['label']};
    }
    return {'items': seen.values.toList()};
  }

  // ------------------------------------------------------------------ العمليات
  Map<String, dynamic>? _service(String code) {
    Map<String, dynamic>? walk(List<Map<String, dynamic>> nodes) {
      for (final n in nodes) {
        for (final s in (n['services'] as List).cast<Map<String, dynamic>>()) {
          if (s['code'] == code) return s;
        }
        final r = walk((n['children'] as List).cast<Map<String, dynamic>>());
        if (r != null) return r;
      }
      return null;
    }

    return walk(_tree);
  }

  Map<String, dynamic> _pay(Map<String, dynamic> body) {
    final s = _service(body['serviceCode'] as String)!;
    final amount = (body['amount'] as num).toInt();
    final fee = _feeLines(s, amount).fold<int>(0, (a, l) => a + (l['amount'] as int));
    final c = s['commission'] as Map<String, dynamic>;
    final commission = amount * (c['bp'] as int) ~/ 10000 + (c['fixed'] as int);
    if (amount + fee > _balance) throw ApiException(400, 'INSUFFICIENT_BALANCE', 'رصيد المحفظة مش كفاية');
    final product = body['productCode'] == null
        ? null
        : (s['products'] as List).cast<Map<String, dynamic>>().firstWhere((p) => p['code'] == body['productCode']);
    return _record(s, body['billingAccount'] as String, amount, product: product, at: DateTime.now(), commission: commission);
  }

  Map<String, dynamic> _record(Map<String, dynamic> s, String account, int amount,
      {Map<String, dynamic>? product, required DateTime at, int? commission, String status = 'SUCCESS'}) {
    final feeLines = _feeLines(s, amount);
    final fee = feeLines.fold<int>(0, (a, l) => a + (l['amount'] as int));
    final c = s['commission'] as Map<String, dynamic>;
    final comm = status == 'SUCCESS' ? (commission ?? amount * (c['bp'] as int) ~/ 10000 + (c['fixed'] as int)) : 0;
    final ref = 'TX${at.millisecondsSinceEpoch.toRadixString(36).toUpperCase()}${_rnd.nextInt(900) + 100}';
    final masked = account.length > 6 ? '${account.substring(0, 3)}****${account.substring(account.length - 3)}' : account;
    final tx = {
      'ref': ref,
      'status': status,
      'service': {'code': s['code'], 'name': s['name'], 'kind': s['kind']},
      'product': product == null ? null : {'code': product['code'], 'name': product['name']},
      'account': masked,
      'amount': amount,
      'fee': fee,
      'feeLines': feeLines,
      'total': amount + fee,
      'commission': comm,
      'providerRef': status == 'SUCCESS' ? 'P${_rnd.nextInt(90000000) + 10000000}' : null,
      'createdAt': at.toUtc().toIso8601String(),
    };
    _txs.insert(0, tx);
    _fullAccount[ref] = account;
    final iso = at.toUtc().toIso8601String();
    if (status == 'SUCCESS') {
      _balance -= amount + fee;
      _lines.insert(0, {'type': 'PAYMENT_HOLD', 'amount': -(amount + fee), 'balanceAfter': _balance, 'description': 'دفع $ref', 'at': iso});
      if (comm > 0) {
        _balance += comm;
        _lines.insert(0, {'type': 'AGENT_COMMISSION', 'amount': comm, 'balanceAfter': _balance, 'description': 'عمولة $ref', 'at': iso});
      }
    }
    return tx;
  }

  void _seedHistory() {
    const picks = [
      ('VODAFONE_TOPUP', '01012345678', 5000), ('ORANGE_TOPUP', '01234567890', 2000), ('VODAFONE_CARD', '01098765432', 0),
      ('WE_INTERNET_BILL', '0223456789', 0), ('NORTH_CAIRO_ELEC', '12345678901', 0), ('ETISALAT_TOPUP', '01111222333', 10000),
      ('PUBG_UC', '51234567', 0), ('VODAFONE_CASH_DEPOSIT', '01033344455', 50000), ('VODAFONE_TOPUP', '01055566677', 3000),
      ('WE_TOPUP', '01512345678', 2500), ('ORANGE_BILL', '01287654321', 0), ('VODAFONE_FLEX', '01011122233', 10000),
      ('VODAFONE_TOPUP', '01012345678', 2500), ('VODAFONE_TOPUP', '01099887766', 1500), ('VODAFONE_TOPUP', '01012345678', 5000),
    ];
    final now = DateTime.now();
    var i = 0;
    for (var d = 6; d >= 0; d--) {
      final n = d == 0 ? 5 : 2 + _rnd.nextInt(4);
      for (var k = 0; k < n; k++) {
        final (code, acc, amt) = picks[i++ % picks.length];
        final s = _service(code)!;
        final prods = (s['products'] as List?)?.cast<Map<String, dynamic>>();
        final product = prods == null ? null : prods[_rnd.nextInt(prods.length)];
        final amount = product != null ? product['price'] as int : (amt > 0 ? amt : 15000 + _rnd.nextInt(30) * 1000);
        final at = d == 0
            ? now.subtract(Duration(minutes: 12 + k * 37 + _rnd.nextInt(20)))
            : DateTime(now.year, now.month, now.day - d, 9 + k * 2, _rnd.nextInt(60));
        if (at.isAfter(now)) continue;
        _record(s, acc, amount, product: product, at: at, status: i % 11 == 0 ? 'FAILED' : 'SUCCESS');
      }
    }
    _balance = 4198000;
    _addFav({'serviceCode': 'VODAFONE_TOPUP', 'account': '01012345678', 'label': 'عم حسن البقال'});
    _addFav({'serviceCode': 'NORTH_CAIRO_ELEC', 'account': '12345678901', 'label': 'شقة الدور التالت'});
    _addFav({'serviceCode': 'WE_INTERNET_BILL', 'account': '0223456789', 'label': 'سنتر النور'});
  }

  Map<String, dynamic> _summary() {
    final now = DateTime.now();
    String ymd(DateTime d) => '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
    final week = <Map<String, dynamic>>[];
    for (var d = 6; d >= 0; d--) {
      final day = DateTime(now.year, now.month, now.day - d);
      final list = _txs.where((t) => t['status'] == 'SUCCESS' && ymd(DateTime.parse(t['createdAt'] as String).toLocal()) == ymd(day));
      week.add({
        'day': ymd(day),
        'amount': list.fold<int>(0, (a, t) => a + (t['amount'] as int)),
        'count': list.length,
        'commission': list.fold<int>(0, (a, t) => a + (t['commission'] as int)),
      });
    }
    final today = week.last;
    final monthComm = week.fold<int>(0, (a, w) => a + (w['commission'] as int)) + 48650;
    return {
      'today': {'amount': today['amount'], 'success': today['count'], 'commission': today['commission']},
      'month': {'commission': monthComm, 'count': _txs.length + 212},
      'limits': {'daily': 5000000, 'usedToday': today['amount'], 'remainingToday': 5000000 - (today['amount'] as int)},
      'topServices': const ['VODAFONE_TOPUP', 'VODAFONE_CARD', 'ORANGE_TOPUP', 'NORTH_CAIRO_ELEC'],
      'week': week,
    };
  }

  // ------------------------------------------------------------------ الكتالوج
  static const _mobile = r'^01[0125][0-9]{8}$';

  /// نفس معادلة السيرفر: لكل بند floor((amount*bp + 5000)/10000) + fixed
  static List<Map<String, dynamic>> _feeLines(Map<String, dynamic> s, int amount) => [
        for (final f in (s['fees'] as List).cast<Map<String, dynamic>>())
          if ((amount * (f['bp'] as int) + 5000) ~/ 10000 + (f['fixed'] as int) > 0)
            {'name': f['name'], 'kind': f['kind'], 'amount': (amount * (f['bp'] as int) + 5000) ~/ 10000 + (f['fixed'] as int)},
      ];

  static Map<String, dynamic> _svc(String code, String name,
      {String kind = 'TOPUP', int bp = 0, int fixed = 0, int min = 500, int max = 500000, int fee = 0,
      bool inquiry = false, String label = 'رقم الموبايل', String regex = _mobile, List<(String, int)>? products}) {
    return {
      'code': code, 'name': name, 'description': null, 'kind': kind,
      'pricing': products == null ? 'AMOUNT' : 'PRODUCTS',
      'requiresInquiry': inquiry, 'inputLabel': label, 'inputRegex': regex,
      'minAmount': min, 'maxAmount': max, 'fee': fee,
      'fees': [
        if (fee > 0) {'name': 'رسوم الخدمة', 'kind': 'FEE', 'bp': 0, 'fixed': fee},
        // مثال لضريبة بالنسبة على فواتير الكهرباء (عشان العرض يبين البنود)
        if (code.endsWith('_ELEC')) {'name': 'ضريبة القيمة المضافة', 'kind': 'TAX', 'bp': 50, 'fixed': 0},
      ],
      'commission': {'bp': bp, 'fixed': fixed},
      if (products != null)
        'products': [
          for (final (n, price) in products) {'code': '${code}_$price', 'name': n, 'description': null, 'price': price},
        ],
    };
  }

  static Map<String, dynamic> _node(String code, String name, {String? icon, String? desc, List<Map<String, dynamic>> services = const [], List<Map<String, dynamic>> children = const []}) =>
      {'code': code, 'name': name, 'icon': icon, 'description': desc, 'services': services, 'children': children};

  static List<(String, int)> _cards(List<int> egp) => [for (final v in egp) ('كارت $v جنيه', v * 100)];

  static final List<Map<String, dynamic>> _tree = [
    _node('MOBILE', 'شحن الموبايل', icon: 'phone', desc: 'شحن رصيد فوري لكل الشبكات', children: [
      _node('MOBILE_VODAFONE', 'فودافون', services: [
        _svc('VODAFONE_TOPUP', 'شحن رصيد فودافون', bp: 150, min: 500, max: 100000),
        _svc('VODAFONE_FLEX', 'شحن فليكس', bp: 120, min: 1000, max: 100000),
        _svc('VODAFONE_RED_TOPUP', 'شحن ريد', bp: 100, min: 5000, max: 200000),
      ]),
      _node('MOBILE_ORANGE', 'أورنج', services: [
        _svc('ORANGE_TOPUP', 'شحن رصيد أورنج', bp: 160, min: 500, max: 100000),
        _svc('ORANGE_GO_TOPUP', 'شحن أورنج جو', bp: 130, min: 1000, max: 100000),
      ]),
      _node('MOBILE_ETISALAT', 'اتصالات', services: [
        _svc('ETISALAT_TOPUP', 'شحن رصيد اتصالات', bp: 170, min: 500, max: 100000),
        _svc('ETISALAT_HAYA_TOPUP', 'شحن حياة', bp: 140, min: 1000, max: 100000),
      ]),
      _node('MOBILE_WE', 'WE', services: [
        _svc('WE_TOPUP', 'شحن رصيد WE', bp: 180, min: 500, max: 100000),
      ]),
    ]),
    _node('CARDS', 'كروت الشحن', icon: 'card', desc: 'كروت بأرقام سرية تتطبع للزبون', children: [
      _node('CARDS_VODAFONE', 'كروت فودافون', services: [_svc('VODAFONE_CARD', 'كروت شحن فودافون', kind: 'VOUCHER', bp: 200, products: _cards([5, 10, 15, 25, 50, 100]))]),
      _node('CARDS_ORANGE', 'كروت أورنج', services: [_svc('ORANGE_CARD', 'كروت شحن أورنج', kind: 'VOUCHER', bp: 200, products: _cards([5, 10, 15, 25, 50, 100]))]),
      _node('CARDS_ETISALAT', 'كروت اتصالات', services: [_svc('ETISALAT_CARD', 'كروت شحن اتصالات', kind: 'VOUCHER', bp: 220, products: _cards([5, 10, 15, 25, 50, 100]))]),
      _node('CARDS_WE', 'كروت WE', services: [_svc('WE_CARD', 'كروت شحن WE', kind: 'VOUCHER', bp: 230, products: _cards([5, 10, 25, 50, 100]))]),
    ]),
    _node('BUNDLES', 'باقات الموبايل', icon: 'signal', desc: 'باقات إنترنت ودقايق', children: [
      _node('BUNDLES_VODAFONE', 'فودافون', services: [
        _svc('VODAFONE_NET_BUNDLE', 'باقات إنترنت فودافون', kind: 'VOUCHER', bp: 150,
            products: [('1,500 ميجا', 5000), ('4,000 ميجا', 10000), ('9,000 ميجا', 20000), ('22,000 ميجا', 40000)]),
        _svc('VODAFONE_FLEX_BUNDLE', 'باقات فليكس', kind: 'VOUCHER', bp: 150,
            products: [('فليكس 45', 4500), ('فليكس 70', 7000), ('فليكس 100', 10000), ('فليكس 200', 20000)]),
      ]),
      _node('BUNDLES_ORANGE', 'أورنج', services: [
        _svc('ORANGE_NET_BUNDLE', 'باقات إنترنت أورنج', kind: 'VOUCHER', bp: 160,
            products: [('2,000 ميجا', 5500), ('5,000 ميجا', 11000), ('12,000 ميجا', 22000)]),
      ]),
      _node('BUNDLES_ETISALAT', 'اتصالات', services: [
        _svc('ETISALAT_NET_BUNDLE', 'باقات إنترنت اتصالات', kind: 'VOUCHER', bp: 170,
            products: [('1,800 ميجا', 5000), ('5,500 ميجا', 12000), ('14,000 ميجا', 25000)]),
      ]),
      _node('BUNDLES_WE', 'WE', services: [
        _svc('WE_NET_BUNDLE', 'باقات إنترنت WE', kind: 'VOUCHER', bp: 180, products: [('2 جيجا', 4500), ('6 جيجا', 10000), ('15 جيجا', 20000)]),
      ]),
    ]),
    _node('MOBILE_BILLS', 'فواتير الموبايل', icon: 'receipt', desc: 'استعلام ودفع فواتير الخطوط', services: [
      _svc('VODAFONE_BILL', 'فاتورة فودافون', kind: 'BILL', fixed: 150, fee: 300, inquiry: true, min: 100, max: 2000000),
      _svc('ORANGE_BILL', 'فاتورة أورنج', kind: 'BILL', fixed: 150, fee: 300, inquiry: true, min: 100, max: 2000000),
      _svc('ETISALAT_BILL', 'فاتورة اتصالات', kind: 'BILL', fixed: 150, fee: 300, inquiry: true, min: 100, max: 2000000),
      _svc('WE_MOBILE_BILL', 'فاتورة WE موبايل', kind: 'BILL', fixed: 150, fee: 300, inquiry: true, min: 100, max: 2000000),
    ]),
    _node('HOME_NET', 'الإنترنت والأرضي', icon: 'wifi', desc: 'إنترنت منزلي وتليفون أرضي', services: [
      _svc('WE_INTERNET_BILL', 'إنترنت منزلي WE', kind: 'BILL', fixed: 200, fee: 400, inquiry: true, label: 'رقم التليفون الأرضي', regex: r'^0[2-9][0-9]{7,8}$', min: 100, max: 2000000),
      _svc('WE_LANDLINE', 'التليفون الأرضي WE', kind: 'BILL', fixed: 150, fee: 300, inquiry: true, label: 'رقم التليفون الأرضي', regex: r'^0[2-9][0-9]{7,8}$', min: 100, max: 2000000),
      _svc('WE_INTERNET_EXTRA', 'إنترنت إضافي WE', kind: 'VOUCHER', bp: 150, label: 'رقم التليفون الأرضي', regex: r'^0[2-9][0-9]{7,8}$',
          products: [('10 جيجا', 3500), ('25 جيجا', 7500), ('50 جيجا', 13000)]),
      _svc('ORANGE_DSL', 'أورنج DSL', kind: 'BILL', fixed: 200, fee: 400, inquiry: true, label: 'رقم التليفون الأرضي', regex: r'^0[2-9][0-9]{7,8}$', min: 100, max: 2000000),
      _svc('VODAFONE_DSL', 'فودافون DSL', kind: 'BILL', fixed: 200, fee: 400, inquiry: true, label: 'رقم التليفون الأرضي', regex: r'^0[2-9][0-9]{7,8}$', min: 100, max: 2000000),
      _svc('ETISALAT_DSL', 'اتصالات DSL', kind: 'BILL', fixed: 200, fee: 400, inquiry: true, label: 'رقم التليفون الأرضي', regex: r'^0[2-9][0-9]{7,8}$', min: 100, max: 2000000),
    ]),
    _node('UTILITIES', 'الكهرباء والمرافق', icon: 'bolt', desc: 'كهرباء وغاز ومياه', children: [
      _node('ELECTRICITY', 'الكهرباء', icon: 'bolt', services: [
        _svc('NORTH_CAIRO_ELEC', 'كهرباء شمال القاهرة', kind: 'BILL', fixed: 200, fee: 350, inquiry: true, label: 'رقم العداد', regex: r'^[0-9]{8,14}$', min: 100, max: 5000000),
        _svc('SOUTH_CAIRO_ELEC', 'كهرباء جنوب القاهرة', kind: 'BILL', fixed: 200, fee: 350, inquiry: true, label: 'رقم العداد', regex: r'^[0-9]{8,14}$', min: 100, max: 5000000),
        _svc('ALEX_ELEC', 'كهرباء الإسكندرية', kind: 'BILL', fixed: 200, fee: 350, inquiry: true, label: 'رقم العداد', regex: r'^[0-9]{8,14}$', min: 100, max: 5000000),
      ]),
      _node('GAS', 'الغاز الطبيعي', icon: 'bolt', services: [
        _svc('TOWN_GAS', 'غاز طبيعي — تاون جاس', kind: 'BILL', fixed: 150, fee: 300, inquiry: true, label: 'رقم العميل', regex: r'^[0-9]{6,14}$', min: 100, max: 2000000),
        _svc('PETROTRADE_GAS', 'غاز طبيعي — بتروتريد', kind: 'BILL', fixed: 150, fee: 300, inquiry: true, label: 'رقم العميل', regex: r'^[0-9]{6,14}$', min: 100, max: 2000000),
      ]),
      _node('WATER', 'المياه', icon: 'bolt', services: [
        _svc('CAIRO_WATER', 'مياه القاهرة', kind: 'BILL', fixed: 150, fee: 300, inquiry: true, label: 'رقم الحساب', regex: r'^[0-9]{6,14}$', min: 100, max: 2000000),
        _svc('GIZA_WATER', 'مياه الجيزة', kind: 'BILL', fixed: 150, fee: 300, inquiry: true, label: 'رقم الحساب', regex: r'^[0-9]{6,14}$', min: 100, max: 2000000),
      ]),
    ]),
    _node('WALLETS', 'شحن المحافظ', icon: 'wallet', desc: 'إيداع في محافظ الموبايل', services: [
      _svc('VODAFONE_CASH_DEPOSIT', 'إيداع فودافون كاش', kind: 'TOPUP', bp: 50, fee: 500, min: 5000, max: 1000000, label: 'رقم المحفظة'),
      _svc('ORANGE_CASH_DEPOSIT', 'إيداع أورنج كاش', kind: 'TOPUP', bp: 50, fee: 500, min: 5000, max: 1000000, label: 'رقم المحفظة'),
      _svc('ETISALAT_CASH_DEPOSIT', 'إيداع اتصالات كاش', kind: 'TOPUP', bp: 50, fee: 500, min: 5000, max: 1000000, label: 'رقم المحفظة'),
      _svc('WE_PAY_DEPOSIT', 'إيداع WE Pay', kind: 'TOPUP', bp: 50, fee: 500, min: 5000, max: 1000000, label: 'رقم المحفظة'),
    ]),
    _node('GAMES', 'كروت الألعاب', icon: 'games', desc: 'ألعاب ومتاجر تطبيقات', services: [
      _svc('PUBG_UC', 'شدات ببجي UC', kind: 'VOUCHER', bp: 300, label: 'رقم اللاعب (ID)', regex: r'^[0-9]{5,12}$',
          products: [('60 شدة', 4500), ('325 شدة', 21500), ('660 شدة', 43000), ('1,800 شدة', 105000)]),
      _svc('FREEFIRE_DIAMONDS', 'جواهر فري فاير', kind: 'VOUCHER', bp: 300, label: 'رقم اللاعب (ID)', regex: r'^[0-9]{5,12}$',
          products: [('100 جوهرة', 5000), ('310 جوهرة', 15000), ('520 جوهرة', 25000)]),
      _svc('PLAYSTATION_CARD', 'بلايستيشن ستور', kind: 'VOUCHER', bp: 250, products: [('5 دولار', 27500), ('10 دولار', 55000), ('20 دولار', 110000)]),
      _svc('GOOGLE_PLAY_CARD', 'جوجل بلاي', kind: 'VOUCHER', bp: 250, products: [('100 جنيه', 10000), ('200 جنيه', 20000), ('500 جنيه', 50000)]),
      _svc('ITUNES_CARD', 'آي تيونز', kind: 'VOUCHER', bp: 250, products: [('10 دولار', 55000), ('25 دولار', 137500)]),
    ]),
    _node('ENTERTAINMENT', 'اشتراكات وترفيه', icon: 'tv', desc: 'منصات المشاهدة', services: [
      _svc('SHAHID_VIP', 'شاهد VIP', kind: 'VOUCHER', bp: 300, products: [('شهر', 12000), ('3 شهور', 33000), ('سنة', 110000)]),
      _svc('WATCHIT_SUB', 'WATCH IT', kind: 'VOUCHER', bp: 300, products: [('شهر', 9900), ('3 شهور', 27900), ('سنة', 99900)]),
    ]),
    _node('EDUCATION', 'التعليم', icon: 'school', desc: 'مصروفات الجامعات والمدارس', services: [
      _svc('UNIV_FEES', 'مصروفات الجامعات', kind: 'BILL', fixed: 500, fee: 1000, inquiry: true, label: 'الرقم القومي للطالب', regex: r'^[23][0-9]{13}$', min: 100, max: 10000000),
      _svc('SCHOOL_FEES', 'مصروفات المدارس', kind: 'BILL', fixed: 500, fee: 1000, inquiry: true, label: 'الرقم القومي للطالب', regex: r'^[23][0-9]{13}$', min: 100, max: 10000000),
    ]),
    _node('INSTALLMENTS', 'أقساط وتمويل', icon: 'bank', desc: 'سداد الأقساط الشهرية', services: [
      _svc('VALU_INSTALLMENT', 'أقساط valU', kind: 'BILL', fixed: 300, fee: 500, inquiry: true, min: 100, max: 5000000),
      _svc('CONTACT_INSTALLMENT', 'أقساط كونتكت', kind: 'BILL', fixed: 300, fee: 500, inquiry: true, min: 100, max: 5000000),
    ]),
    _node('DONATIONS', 'التبرعات', icon: 'heart', desc: 'تبرع لأي جهة خيرية', services: [
      _svc('MISR_KHEIR_DONATION', 'مؤسسة مصر الخير', kind: 'TOPUP', min: 500, max: 10000000, label: 'رقم موبايل المتبرع'),
      _svc('FOOD_BANK_DONATION', 'بنك الطعام المصري', kind: 'TOPUP', min: 500, max: 10000000, label: 'رقم موبايل المتبرع'),
    ]),
  ];
}
