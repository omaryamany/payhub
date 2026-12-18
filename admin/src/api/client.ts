/**
 * عميل الـ API:
 *  - الـ access token في الذاكرة بس (مش localStorage) → أي XSS ما يقدرش يسرقه بسهولة
 *  - الـ refresh token في كوكي httpOnly بيبعتها المتصفح لوحده على /api/admin/auth
 *  - لو الـ access انتهى (401) بنعمل refresh مرة واحدة ونعيد الطلب
 */
const BASE = import.meta.env.VITE_API_BASE ?? '/api';

/** رابط لوجو قسم/خدمة بالبصمة (عام ومن غير تسجيل دخول) */
export const logoUrl = (sha: string) => `${BASE}/catalog-logos/${sha}`;

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
let onSessionLost: (() => void) | null = null;

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
  }
}

export function setAccessToken(t: string | null) { accessToken = t; }
export function hasAccessToken() { return accessToken !== null; }
export function onUnauthorized(fn: () => void) { onSessionLost = fn; }

async function raw(method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${BASE}${path}`, {
    method,
    credentials: 'include',
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      'x-requested-with': 'payhub-admin', // حماية CSRF
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

export async function tryRefresh(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const r = await raw('POST', '/admin/auth/refresh');
      if (!r.ok) return false;
      const data = await r.json();
      accessToken = data.accessToken;
      return true;
    } catch {
      return false;
    } finally {
      setTimeout(() => { refreshing = null; }, 0);
    }
  })();
  return refreshing;
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  let res = await raw(method, path, body);
  if (res.status === 401 && accessToken && !path.startsWith('/admin/auth/')) {
    if (await tryRefresh()) res = await raw(method, path, body);
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data?.error ?? {};
    if (res.status === 401 && !path.startsWith('/admin/auth/login') && !path.startsWith('/admin/auth/totp')) {
      accessToken = null;
      onSessionLost?.();
    }
    const { code = 'ERROR', message = 'حصل خطأ', ...details } = e;
    throw new ApiError(res.status, code, message, details);
  }
  return data as T;
}

export const get = <T,>(p: string) => api<T>('GET', p);
export const post = <T,>(p: string, b?: unknown) => api<T>('POST', p, b ?? {});
export const patch = <T,>(p: string, b: unknown) => api<T>('PATCH', p, b);
export const put = <T,>(p: string, b: unknown) => api<T>('PUT', p, b);

export function qs(params: Record<string, string | number | undefined | null>) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : '';
}

async function authedGet(path: string): Promise<Response> {
  let res = await raw('GET', path);
  if (res.status === 401 && accessToken && (await tryRefresh())) res = await raw('GET', path);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const { code = 'ERROR', message = 'حصل خطأ', ...details } = data?.error ?? {};
    throw new ApiError(res.status, code, message, details);
  }
  return res;
}

/** ملف (صورة / PDF) كـ Blob بنفس التوثيق — للعرض جوه اللوحة */
export async function fetchBlob(path: string): Promise<Blob> {
  return (await authedGet(path)).blob();
}

/** تنزيل ملف (CSV) بنفس التوثيق — الرابط العادي ما ينفعش لأن التوكن في الذاكرة مش في كوكي */
export async function download(path: string, fallbackName = 'export.csv') {
  const res = await authedGet(path);
  const name = res.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
