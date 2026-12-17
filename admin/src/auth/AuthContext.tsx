import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { get, onUnauthorized, post, setAccessToken, tryRefresh } from '../api/client';

export interface Me {
  id: number;
  email: string;
  full_name: string;
  role: string;
  role_name: string;
  must_change_password: boolean;
  totp_enabled: boolean;
  two_factor_required: boolean;
  permissions: string[];
}

interface AuthState {
  me: Me | null;
  loading: boolean;
  can: (perm: string) => boolean;
  completeLogin: (accessToken: string) => Promise<void>;
  reload: () => Promise<void>;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);
const IDLE_LIMIT_MS = 15 * 60_000; // خروج تلقائي بعد 15 دقيقة من غير نشاط

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const lastActivity = useRef(Date.now());

  const reload = useCallback(async () => {
    setMe(await get<Me>('/admin/auth/me'));
  }, []);

  const clear = useCallback(() => {
    setAccessToken(null);
    setMe(null);
  }, []);

  const logout = useCallback(async () => {
    try { await post('/admin/auth/logout'); } catch { /* الجلسة ممكن تكون انتهت أصلًا */ }
    clear();
  }, [clear]);

  const completeLogin = useCallback(async (token: string) => {
    setAccessToken(token);
    lastActivity.current = Date.now();
    await reload();
  }, [reload]);

  // عند فتح الصفحة: نحاول نرجّع الجلسة من الكوكي
  useEffect(() => {
    onUnauthorized(clear);
    (async () => {
      try {
        if (await tryRefresh()) await reload();
      } catch {
        clear();
      } finally {
        setLoading(false);
      }
    })();
  }, [clear, reload]);

  // مراقبة عدم النشاط
  useEffect(() => {
    if (!me) return;
    const touch = () => { lastActivity.current = Date.now(); };
    const events = ['mousemove', 'keydown', 'click', 'scroll'];
    events.forEach((e) => window.addEventListener(e, touch, { passive: true }));
    const timer = setInterval(() => {
      if (Date.now() - lastActivity.current > IDLE_LIMIT_MS) void logout();
    }, 30_000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, touch));
      clearInterval(timer);
    };
  }, [me, logout]);

  const value = useMemo<AuthState>(() => ({
    me, loading, reload, logout, completeLogin,
    can: (perm: string) => !!me?.permissions.includes(perm),
  }), [me, loading, reload, logout, completeLogin]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth outside provider');
  return c;
}
