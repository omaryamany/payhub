import 'package:intl/intl.dart';

final _egp = NumberFormat('#,##0.00', 'ar_EG');
final _dt = DateFormat('d MMM yyyy – h:mm a', 'ar');

/// المبالغ من السيرفر بالقرش
String money(num piasters) => '${_egp.format(piasters / 100)} ج.م';
String dateText(String? iso) => iso == null ? '—' : _dt.format(DateTime.parse(iso).toLocal());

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
  int get dailyLimit => (json['daily_limit'] as num).toInt();
  int get perTxnLimit => (json['per_txn_limit'] as num).toInt();
}

class ServiceItem {
  ServiceItem(this.json);
  final Map<String, dynamic> json;
  String get code => json['code'] as String;
  String get name => json['name'] as String;
  String get kind => json['kind'] as String;
  bool get requiresInquiry => json['requiresInquiry'] as bool;
  String get inputLabel => json['inputLabel'] as String;
  RegExp get inputRegex => RegExp(json['inputRegex'] as String);
  int get minAmount => (json['minAmount'] as num).toInt();
  int get maxAmount => (json['maxAmount'] as num).toInt();
  int get fee => (json['fee'] as num).toInt();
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
}

class TxView {
  TxView(this.json);
  final Map<String, dynamic> json;
  String get ref => json['ref'] as String;
  String get status => json['status'] as String; // SUCCESS | FAILED | PENDING
  String get serviceName => json['service']['name'] as String;
  String get account => json['account'] as String;
  int get amount => (json['amount'] as num).toInt();
  int get fee => (json['fee'] as num).toInt();
  int get total => (json['total'] as num).toInt();
  int get commission => (json['commission'] as num).toInt();
  String? get providerRef => json['providerRef'] as String?;
  String get createdAt => json['createdAt'] as String;
  String? get shopName => json['shop']?['name'] as String?;
  String? get agentCode => json['shop']?['code'] as String?;
}
