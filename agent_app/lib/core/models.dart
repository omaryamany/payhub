import 'package:intl/intl.dart';

// الأرقام لاتيني (0-9) زي البنوك وتطبيقات الدفع: أوضح في القراية ومطابقة لإيصالات الشركات
final _egp = NumberFormat('#,##0.00', 'en_US');
final _dt = DateFormat('d MMM yyyy – h:mm a', 'ar');
final _time = DateFormat('h:mm a', 'ar');
final _day = DateFormat('EEEE d MMMM', 'ar');
final _short = DateFormat('E', 'ar');

/// أسماء الشهور والأيام بالعربي بس الأرقام لاتيني — زي المبالغ، عشان الشاشة كلها بنمط واحد
String _latin(String s) => s.replaceAllMapped(RegExp('[٠-٩]'), (m) => String.fromCharCode(m[0]!.codeUnitAt(0) - 0x0660 + 0x30));

/// المبالغ من السيرفر بالقرش
String money(num piasters) => '${_egp.format(piasters / 100)} ج.م';
String dateText(String? iso) => iso == null ? '—' : _latin(_dt.format(DateTime.parse(iso).toLocal()));
String timeText(String iso) => _latin(_time.format(DateTime.parse(iso).toLocal()));

/// مبلغ مختصر للعرض في المساحات الصغيرة (من غير قروش لو صحيح)
String moneyShort(num piasters) {
  final egp = piasters / 100;
  return '${NumberFormat(egp == egp.roundToDouble() ? '#,##0' : '#,##0.00', 'en_US').format(egp)} ج';
}

/// الرقم لوحده من غير عملة (للمساحات اللي فيها "ج" مكتوبة جنبه)
String amountText(num piasters) {
  final egp = piasters / 100;
  return NumberFormat(egp == egp.roundToDouble() ? '#,##0' : '#,##0.00', 'en_US').format(egp);
}

/// "النهارده" / "امبارح" / "الإثنين 14 ديسمبر"
String dayLabel(String iso) {
  final d = DateTime.parse(iso).toLocal();
  final now = DateTime.now();
  final a = DateTime(d.year, d.month, d.day);
  final b = DateTime(now.year, now.month, now.day);
  final diff = b.difference(a).inDays;
  if (diff == 0) return 'النهارده';
  if (diff == 1) return 'امبارح';
  return _latin(_day.format(d));
}

String weekdayShort(String ymd) => _short.format(DateTime.parse('${ymd}T12:00:00'));

/// تحويل نص جنيه لقرش بدون أخطاء الكسور العشرية
int? toPiasters(String text) {
  final m = RegExp(r'^(\d+)(?:[.,](\d{1,2}))?$').firstMatch(text.trim());
  if (m == null) return null;
  return int.parse(m.group(1)!) * 100 + int.parse((m.group(2) ?? '').padRight(2, '0'));
}

class Me {
  Me(this.json);
  final Map<String, dynamic> json;
  String get code => json['code'] as String;
  String get shopName => json['shop_name'] as String;
  String get tier => json['tier'] as String;
  int get balance => (json['balance'] as num).toInt();
  /// حد الآجل (الرصيد ممكن ينزل تحت الصفر لحده)
  int get creditLimit => (json['credit_limit'] as num?)?.toInt() ?? 0;
  /// المتاح للبيع = الرصيد + الآجل
  int get available => (json['available'] as num?)?.toInt() ?? balance;
  String? get governorate => json['governorate'] as String?;
  String? get city => json['city'] as String?;
  String? get phoneLast4 => json['phone_last4'] as String?;
  int get dailyLimit => (json['daily_limit'] as num).toInt();
  int get perTxnLimit => (json['per_txn_limit'] as num).toInt();
}

/// فئة جاهزة بسعر ثابت (كروت شحن، كروت ألعاب)
class ProductItem {
  ProductItem(this.json);
  final Map<String, dynamic> json;
  String get code => json['code'] as String;
  String get name => json['name'] as String;
  String? get description => json['description'] as String?;
  int get price => (json['price'] as num).toInt();
}

/// بند رسوم على العميل (ضريبة أو رسوم خدمة): نسبة و/أو مبلغ ثابت
class FeeLine {
  FeeLine(Map<String, dynamic> j)
      : name = j['name'] as String,
        kind = j['kind'] as String? ?? 'FEE',
        bp = (j['bp'] as num?)?.toInt() ?? 0,
        fixed = (j['fixed'] as num?)?.toInt() ?? 0;
  final String name;
  final String kind; // TAX | FEE
  final int bp;
  final int fixed;

  /// نفس معادلة السيرفر بالظبط (computeFees): النسبة بتتقرّب لأقرب قرش + الثابت
  int amountFor(int amount) => (amount * bp + 5000) ~/ 10000 + fixed;
}

/// بند رسوم محسوب على عملية (في الإيصال)
typedef FeeAmount = ({String name, String kind, int amount});

class ServiceItem {
  ServiceItem(this.json)
      : products = ((json['products'] as List?) ?? const []).map((e) => ProductItem(e as Map<String, dynamic>)).toList(),
        fees = ((json['fees'] as List?) ?? const []).map((e) => FeeLine(e as Map<String, dynamic>)).toList();
  final Map<String, dynamic> json;
  final List<ProductItem> products;
  /// بنود الرسوم على العميل (فاضية = من غير رسوم)
  final List<FeeLine> fees;
  String get code => json['code'] as String;
  String get name => json['name'] as String;
  String? get description => json['description'] as String?;
  /// بصمة اللوجو اللي اترفع من لوحة الإدارة (لو موجود)
  String? get logo => json['logo'] as String?;
  String get kind => json['kind'] as String;
  /// AMOUNT = مبلغ مفتوح، PRODUCTS = يختار فئة
  bool get hasProducts => json['pricing'] == 'PRODUCTS' && products.isNotEmpty;
  bool get requiresInquiry => json['requiresInquiry'] as bool;
  String get inputLabel => json['inputLabel'] as String;
  RegExp get inputRegex => RegExp(json['inputRegex'] as String);
  int get minAmount => (json['minAmount'] as num).toInt();
  int get maxAmount => (json['maxAmount'] as num).toInt();
  /// بنود الرسوم على مبلغ معين — الإصدارات القديمة من السيرفر بتبعت fee ثابت بس
  List<FeeAmount> feeLinesFor(int amount) {
    if (fees.isEmpty) {
      final f = (json['fee'] as num?)?.toInt() ?? 0;
      return f > 0 ? [(name: 'رسوم الخدمة', kind: 'FEE', amount: f)] : const [];
    }
    return [
      for (final l in fees)
        if (l.amountFor(amount) > 0) (name: l.name, kind: l.kind, amount: l.amountFor(amount)),
    ];
  }

  /// إجمالي الرسوم على العميل لمبلغ معين
  int feeFor(int amount) => feeLinesFor(amount).fold(0, (a, l) => a + l.amount);
  bool get hasFees => fees.isNotEmpty || ((json['fee'] as num?)?.toInt() ?? 0) > 0;
  int get commissionBp => (json['commission']['bp'] as num).toInt();
  int get commissionFixed => (json['commission']['fixed'] as num).toInt();
  int commissionFor(int amount) => (amount * commissionBp) ~/ 10000 + commissionFixed;
}

class Category {
  Category(this.json) : services = (json['services'] as List).map((e) => ServiceItem(e as Map<String, dynamic>)).toList();
  final Map<String, dynamic> json;
  final List<ServiceItem> services;
  String get name => json['name'] as String;
  String get code => json['code'] as String;
  String? get icon => json['icon'] as String?;
}

/// عقدة في شجرة الكتالوج: قسم رئيسي (شحن الموبايل) ← شركة (فودافون) ← خدمات
class CatalogNode {
  CatalogNode(this.json)
      : services = ((json['services'] as List?) ?? const []).map((e) => ServiceItem(e as Map<String, dynamic>)).toList(),
        children = ((json['children'] as List?) ?? const []).map((e) => CatalogNode(e as Map<String, dynamic>)).toList();
  final Map<String, dynamic> json;
  final List<ServiceItem> services;
  final List<CatalogNode> children;
  String get code => json['code'] as String;
  String get name => json['name'] as String;
  String? get icon => json['icon'] as String?;
  String? get logo => json['logo'] as String?;
  String? get description => json['description'] as String?;

  /// كل الخدمات جوه القسم ده وأقسامه الفرعية
  Iterable<ServiceItem> get allServices sync* {
    yield* services;
    for (final c in children) {
      yield* c.allServices;
    }
  }

  bool get isEmpty => allServices.isEmpty;
}

class Favorite {
  Favorite(this.json);
  final Map<String, dynamic> json;
  int get id => (json['id'] as num).toInt();
  String get serviceCode => json['service']['code'] as String;
  String get serviceName => json['service']['name'] as String;
  String get kind => json['service']['kind'] as String;
  bool get active => json['service']['active'] as bool? ?? true;
  String get account => json['account'] as String;
  String? get label => json['label'] as String?;
}

class RecentAccount {
  RecentAccount(this.json);
  final Map<String, dynamic> json;
  String get account => json['account'] as String;
  int get lastAmount => (json['lastAmount'] as num).toInt();
  int get count => (json['count'] as num).toInt();
  int? get favoriteId => (json['favoriteId'] as num?)?.toInt();
  String? get label => json['label'] as String?;
}

class TxView {
  TxView(this.json);
  final Map<String, dynamic> json;
  String get ref => json['ref'] as String;
  String get status => json['status'] as String; // SUCCESS | FAILED | PENDING
  String get serviceName => json['service']['name'] as String;
  String get serviceCode => json['service']['code'] as String;
  String? get productName => json['product']?['name'] as String?;
  String get account => json['account'] as String;
  int get amount => (json['amount'] as num).toInt();
  int get fee => (json['fee'] as num).toInt();
  /// تفاصيل الرسوم (ضريبة/رسوم) — لو مش موجودة والرسوم أكبر من صفر بنعرضها سطر واحد
  List<FeeAmount> get feeLines {
    final raw = json['feeLines'] as List?;
    if (raw == null || raw.isEmpty) return fee > 0 ? [(name: 'الرسوم', kind: 'FEE', amount: fee)] : const [];
    return [
      for (final e in raw.cast<Map<String, dynamic>>())
        (name: e['name'] as String, kind: e['kind'] as String? ?? 'FEE', amount: (e['amount'] as num).toInt()),
    ];
  }
  int get total => (json['total'] as num).toInt();
  int get commission => (json['commission'] as num).toInt();
  String? get providerRef => json['providerRef'] as String?;
  String get createdAt => json['createdAt'] as String;
  String? get shopName => json['shop']?['name'] as String?;
  String? get agentCode => json['shop']?['code'] as String?;
}

class Summary {
  Summary(this.json);
  final Map<String, dynamic> json;
  int _i(String a, String b) => (json[a][b] as num).toInt();
  int get todayAmount => _i('today', 'amount');
  int get todayCount => _i('today', 'success');
  int get todayCommission => _i('today', 'commission');
  int get monthCommission => _i('month', 'commission');
  int get monthCount => _i('month', 'count');
  int get dailyLimit => _i('limits', 'daily');
  int get usedToday => _i('limits', 'usedToday');
  int get remainingToday => _i('limits', 'remainingToday');
  List<String> get topServices => (json['topServices'] as List).cast<String>();
  List<({String day, int amount, int count, int commission})> get week => (json['week'] as List)
      .map((e) => (
            day: e['day'] as String,
            amount: (e['amount'] as num).toInt(),
            count: (e['count'] as num).toInt(),
            commission: (e['commission'] as num).toInt(),
          ))
      .toList();
}

class TopupReq {
  TopupReq(this.json);
  final Map<String, dynamic> json;
  int get amount => (json['amount'] as num).toInt();
  String get method => json['method'] as String;
  String get ref => json['externalRef'] as String;
  String get status => json['status'] as String;
  String? get note => json['note'] as String?;
  String get createdAt => json['createdAt'] as String;
  bool get hasReceipt => json['hasReceipt'] as bool? ?? false;
  String get methodLabel => switch (method) { 'INSTAPAY' => 'InstaPay', 'BANK_TRANSFER' => 'تحويل بنكي', 'CASH_DEPOSIT' => 'إيداع نقدي', _ => method };
}

/// إشعار/إعلان من الإدارة
class Announcement {
  Announcement(this.json);
  final Map<String, dynamic> json;
  int get id => (json['id'] as num).toInt();
  String get title => json['title'] as String;
  String get body => json['body'] as String;
  String get level => json['level'] as String? ?? 'INFO'; // INFO | WARNING | PROMO
  String get at => json['at'] as String;
  bool get read => json['read'] as bool? ?? false;
}
