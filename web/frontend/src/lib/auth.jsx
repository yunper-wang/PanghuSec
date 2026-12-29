import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  api, isValidExpiry, readStoredAuth, setAuthToken, UNAUTHORIZED_EVENT,
  writeLastUsername, writeStoredAuth
} from './http.js';

const SESSION_SYNC_KEY = 'panghusec-auth-sync';

/**
 * 会话结构（本地存储键 panghusec-auth）：
 * { token, expiresAt(ISO), appVersion, user, roles[], permissions[], scope,
 *   mustChangePassword }
 * 后端字段 expires_at / app_version / must_change_password 在此归一，
 * 页面只见驼峰。
 */
function normalizeSession(payload, fallbackToken) {
  if (!payload || typeof payload !== 'object') return null;
  const token = payload.token || fallbackToken;
  if (!token) return null;
  const expiresAt = payload.expiresAt || payload.expires_at || null;
  // BUG-03: 过期时间缺失/非法/已过期一律视为无效会话，不写入口径矛盾状态。
  if (!isValidExpiry(expiresAt)) return null;
  return {
    token,
    expiresAt,
    appVersion: payload.appVersion || payload.app_version || null,
    user: payload.user || null,
    roles: Array.isArray(payload.roles) ? payload.roles : [],
    permissions: Array.isArray(payload.permissions) ? payload.permissions : [],
    scope: payload.scope ?? null,
    mustChangePassword: Boolean(
      payload.mustChangePassword ?? payload.must_change_password ?? false),
    remember: Boolean(payload.remember)
  };
}

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(() => readStoredAuth());
  const [checking, setChecking] = useState(() => Boolean(readStoredAuth()));
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const validatingRef = useRef(false);

  // 跨标签页同步信号（不含令牌）。只有显式登录/登出才广播；本地清会话
  // （401、校验失败、收到同步信号）绝不回播——旧实现任何 clearSession
  // 都广播 userId=null，未登录的旧标签页收到登录信号后清会话并回播
  // null，把刚登录成功的标签页踢回登录页（登录闪退，2026-12-29 复现）。
  const broadcast = useCallback((action, userId) => {
    try {
      localStorage.setItem(SESSION_SYNC_KEY,
        JSON.stringify({ at: Date.now(), action, userId: userId || null }));
    } catch { /* ignore */ }
  }, []);

  const applySession = useCallback(next => {
    setSession(next);
    setAuthToken(next?.token || null);
    writeStoredAuth(next);
  }, []);

  const clearSession = useCallback(() => applySession(null), [applySession]);

  // 会话过期被踢回登录页时说人话，别让用户以为「闪一下就没了」。
  const expireSession = useCallback(() => {
    try {
      sessionStorage.setItem('panghusec-login-notice',
        '登录已过期，请重新登录（刚才的操作未保存的请重新确认）');
    } catch { /* ignore */ }
    clearSession();
  }, [clearSession]);

  // 启动时若有本地会话，立即校验并刷新 roles/permissions；失败清会话。
  useEffect(() => {
    const stored = readStoredAuth();
    if (!stored) { setChecking(false); return; }
    setAuthToken(stored.token);
    let cancelled = false;
    api.get('/auth/validate')
      .then(payload => {
        if (cancelled) return;
        const next = normalizeSession({ ...payload, remember: stored.remember }, stored.token);
        if (next) applySession(next); else expireSession();
      })
      .catch(() => { if (!cancelled) expireSession(); })
      .finally(() => { if (!cancelled) setChecking(false); });
    return () => { cancelled = true; };
  }, [applySession, expireSession]);

  // 请求 401 不立即清会话：先向 /auth/validate 复核当前令牌。单个端点
  // 401（插件/外部令牌、登录前在途请求迟到等）不应把已登录会话踢回
  // 登录页；只有复核也失败才清会话回登录页。
  useEffect(() => {
    const onUnauthorized = () => {
      const current = sessionRef.current;
      if (!current?.token || validatingRef.current) return;
      validatingRef.current = true;
      setAuthToken(current.token);
      api.get('/auth/validate')
        .then(payload => {
          const next = normalizeSession({ ...payload, remember: current.remember }, current.token);
          if (next) applySession(next); else expireSession();
        })
        .catch(() => expireSession())
        .finally(() => { validatingRef.current = false; });
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [applySession, expireSession]);

  // BUG-05 修订：其他标签页显式登出（同账号）或换号登录时，本页清会话；
  // 本页未登录时收到登录信号只忽略，绝不回播清会话信号。
  useEffect(() => {
    const onStorage = event => {
      if (event.key !== SESSION_SYNC_KEY || !event.newValue) return;
      let signal;
      try { signal = JSON.parse(event.newValue); } catch { return; }
      const mine = sessionRef.current?.user?.id || null;
      if (!mine) return;
      if (signal.action === 'logout' && signal.userId === mine) clearSession();
      else if (signal.action === 'login' && signal.userId && signal.userId !== mine) {
        clearSession();
      }
      // 旧版信号（无 action）一律忽略，避免旧标签页踢掉新会话。
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [clearSession]);

  const login = useCallback(async (username, password, remember = true) => {
    const name = String(username || '').trim();
    const payload = await api.post('/auth/login', { username: name, password });
    const next = normalizeSession({ ...payload, remember: Boolean(remember) });
    if (next) writeLastUsername(name);
    if (!next) throw new Error('登录响应缺少令牌，请联系管理员');
    applySession(next);
    broadcast('login', next.user?.id || null);
    return next;
  }, [applySession, broadcast]);

  const logout = useCallback(async () => {
    // BUG-04: 先清本地会话再通知后端（短超时），界面立即回到未登录态。
    const token = sessionRef.current?.token;
    const userId = sessionRef.current?.user?.id || null;
    clearSession();
    broadcast('logout', userId);
    if (token) {
      setAuthToken(token);
      try { await api.post('/auth/logout', {}, { timeout: 5000 }); } catch { /* 后端撤销失败不阻塞本地登出 */ }
      setAuthToken(null);
    }
  }, [broadcast, clearSession]);

  const refresh = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return null;
    const payload = await api.get('/auth/validate');
    const next = normalizeSession({ ...payload, remember: current.remember }, current.token);
    // BUG-06: 校验无有效会话时清除旧权限，与启动路径一致。
    if (next) applySession(next); else clearSession();
    return next;
  }, [applySession, clearSession]);

  /** 改密：字段为驼峰 oldPassword/newPassword（契约特例），前端校验 ≥8 位。
   *  成功后后端撤销全部会话，本地会话一并清除并广播登出，需重新登录。 */
  const changePassword = useCallback(async (oldPassword, newPassword) => {
    await api.post('/auth/change-password', { oldPassword, newPassword });
    try {
      sessionStorage.setItem('panghusec-login-notice', '密码已修改，请使用新密码重新登录');
    } catch { /* ignore */ }
    const userId = sessionRef.current?.user?.id || null;
    clearSession();
    broadcast('logout', userId);
  }, [broadcast, clearSession]);

  const value = useMemo(() => {
    const permissions = new Set(session?.permissions || []);
    // hasPermission('a b')：空格分隔、任一命中即真；空参为真（与旧契约一致）。
    const hasPermission = (...keys) => {
      const list = keys.flatMap(k => String(k || '').split(/\s+/)).filter(Boolean);
      if (!list.length) return true;
      return list.some(k => permissions.has(k));
    };
    const hasAnyPermission = list => hasPermission(...(Array.isArray(list) ? list : [list]));
    return {
      session,
      user: session?.user || null,
      roles: session?.roles || [],
      permissions,
      scope: session?.scope ?? null,
      appVersion: session?.appVersion || null,
      mustChangePassword: Boolean(session?.mustChangePassword),
      checking,
      authenticated: Boolean(session?.token),
      hasPermission,
      hasAnyPermission,
      login,
      logout,
      refresh,
      changePassword
    };
  }, [session, checking, login, logout, refresh, changePassword]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth 必须在 AuthProvider 内使用');
  return ctx;
}
