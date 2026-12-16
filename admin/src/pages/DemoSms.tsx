import { Card, Empty, ErrorBox, PageHeader, date, useLoad } from '../components/ui';
import { get } from '../api/client';
import { useEffect } from 'react';

type Res = { enabled: boolean; items: { to: string; text: string; at: string }[] };

/** النسخة التجريبية فقط: الرسائل اللي كانت هتتبعت SMS (أكواد الدخول وكلمات السر المؤقتة) */
export function DemoSmsPage() {
  const { data, error, reload } = useLoad(() => get<Res>('/admin/demo/sms'), []);
  useEffect(() => {
    const t = setInterval(reload, 5000);
    return () => clearInterval(t);
  }, [reload]);
  return (
    <>
      <PageHeader title="رسائل SMS (نسخة تجريبية)" />
      <ErrorBox error={error} />
      <Card>
        {data && !data.enabled && <Empty>الخاصية دي شغالة في النسخة التجريبية بس.</Empty>}
        {data?.enabled && data.items.length === 0 && <Empty>مفيش رسائل في آخر 15 دقيقة.</Empty>}
        {data?.enabled && data.items.length > 0 && (
          <table className="table">
            <thead><tr><th>الوقت</th><th>إلى</th><th>الرسالة</th></tr></thead>
            <tbody>
              {data.items.map((m, i) => (
                <tr key={i}><td>{date(m.at)}</td><td dir="ltr">{m.to}</td><td>{m.text}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
