// اختيار طبقة الاتصال حسب المنصة: موبايل (مع Certificate Pinning) أو متصفح
export 'http_adapter_web.dart' if (dart.library.io) 'http_adapter_io.dart';
