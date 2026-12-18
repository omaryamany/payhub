import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import { Modal } from './ui';

/**
 * تثبيت اللوحة كتطبيق على الموبايل/الكمبيوتر (PWA).
 *  - أندرويد/كروم/إيدج: المتصفح بيبعت beforeinstallprompt → زرار "تثبيت التطبيق" بيفتح نافذة التثبيت بتاعته.
 *  - آيفون/آيباد (سفاري): مفيش نافذة تثبيت → بنعرض خطوات "مشاركة ← إضافة إلى الشاشة الرئيسية".
 *  - لو اللوحة مفتوحة كتطبيق متثبت أصلًا: الزرار ما بيظهرش.
 */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

/** بيتنادى مرة واحدة أول ما الصفحة تفتح (الحدث ممكن ييجي قبل ما الواجهة تترسم) */
export function setupInstall() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    notify();
  });
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    window.addEventListener('load', () => { void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined); });
  }
}

const standalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function InstallApp({ className = 'btn ghost sm' }: { className?: string }) {
  const [, force] = useState(0);
  const [iosHelp, setIosHelp] = useState(false);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);

  if (standalone()) return null;
  const ios = isIos();
  if (!deferred && !ios) return null;

  return (
    <>
      <button type="button" className={className} onClick={async () => {
        if (deferred) {
          const e = deferred;
          await e.prompt();
          const choice = await e.userChoice.catch(() => null);
          if (choice?.outcome === 'accepted') { deferred = null; notify(); }
        } else {
          setIosHelp(true);
        }
      }}>
        <Icon name="download" size={16} />تثبيت التطبيق
      </button>
      {iosHelp && (
        <Modal title="تثبيت PayHub على الآيفون" onClose={() => setIosHelp(false)}>
          <ol className="steps install-steps">
            <li>افتح اللوحة من <strong>Safari</strong> (مش من متصفح تاني).</li>
            <li>اضغط زرار <strong>المشاركة</strong> (المربع اللي طالع منه سهم) تحت الشاشة.</li>
            <li>اختار <strong>«إضافة إلى الشاشة الرئيسية»</strong> وبعدين <strong>إضافة</strong>.</li>
          </ol>
          <p className="muted small">هتلاقي أيقونة PayHub على الشاشة الرئيسية، وبتفتح كتطبيق من غير شريط المتصفح. تسجيل الدخول والأمان زي ما هما.</p>
          <button className="btn primary" onClick={() => setIosHelp(false)}>تمام</button>
        </Modal>
      )}
    </>
  );
}
