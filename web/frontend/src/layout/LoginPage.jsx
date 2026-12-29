import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../lib/auth.jsx';
import { errorMessage, readLastUsername } from '../lib/http.js';
import { Icon } from '../components/icons.jsx';
import { Alert, Button, Checkbox, Field, Input } from '../components/ui.jsx';
import './layout.css';

/** 品牌标记 DF-1「光圈守望」：外环 + 六叶片光圈 + 青绿核心，内联 SVG
 *  不加载 logo.png（清晰度与 LCP）；登录/盾轨/chat 共用同一组件，
 *  favicon 为 DF-5 粗线版（index.html 内联 data URI）。
 *  浅色：外环墨蓝 #0b2a4a、叶片品牌蓝 #175cd3、核心 #0e9384（presentation 属性兜底）；
 *  深色主题与盾轨（恒深蓝底）：外环白、叶片 #7db8f0、核心 #2dd4bf。
 *  主题切换靠内嵌 <style> 类选择器，不依赖 layout.css 的旧 bm-* 规则。 */
const BRAND_MARK_CSS = `
.brand-mark-svg .pl-ring { stroke: #0b2a4a; }
.brand-mark-svg .pl-blade { stroke: #175cd3; }
.brand-mark-svg .pl-core { fill: #0e9384; }
html[data-theme='dark'] .brand-mark-svg .pl-ring,
.domain-rail .brand-mark-svg .pl-ring { stroke: #fff; }
html[data-theme='dark'] .brand-mark-svg .pl-blade,
.domain-rail .brand-mark-svg .pl-blade { stroke: #7db8f0; }
html[data-theme='dark'] .brand-mark-svg .pl-core,
.domain-rail .brand-mark-svg .pl-core { fill: #2dd4bf; }
`;

const APERTURE_BLADES = [
  [32, 6, 42.5, 28.6],
  [54.5, 19, 40.2, 39.4],
  [54.5, 45, 29.7, 42.8],
  [32, 58, 21.5, 35.4],
  [9.5, 45, 23.8, 24.6],
  [9.5, 19, 34.3, 21.2],
];

export function BrandMark({ size = 20 }) {
  return (
    <svg className="brand-mark-svg" width={size} height={size} viewBox="0 0 64 64"
      aria-hidden="true" focusable="false">
      <style>{BRAND_MARK_CSS}</style>
      <circle className="pl-ring" cx="32" cy="32" r="26" fill="none"
        stroke="#0b2a4a" strokeWidth="4.2" />
      <g fill="none" stroke="#175cd3" strokeWidth="4.2" strokeLinecap="round">
        {APERTURE_BLADES.map(([x1, y1, x2, y2]) => (
          <line key={`${x1}-${y1}`} className="pl-blade" x1={x1} y1={y1} x2={x2} y2={y2} />
        ))}
      </g>
      <circle className="pl-core" cx="32" cy="32" r="5" fill="#0e9384" />
    </svg>
  );
}

/**
 * 登录页 v3：单列聚焦——居中品牌标记 + 表单卡，无水印、无卖点卡、
 * 未认证面不放主题切换器与默认账号提示（安全反模式，诊断 §2.5）。
 * 主题跟随系统/已存偏好，登录后在顶栏切换。
 *
 * 自动填充兼容（2026-12-23 登录被拒修复）：Chrome 自动填充可能只改 DOM value
 * 而不触发 React onChange，受控 state 仍为空/旧值——表现为按钮禁用、填不进、
 * 或提交旧密码被拒。故：输入带显式 id/name 供密码管理器识别；提交以
 * FormData/DOM 实际值为准兜底 state；按钮不因 state 为空禁用；挂载后短轮询
 * 把 DOM 自动填充值同步回 state，避免重渲染把填充值冲掉。
 */
export default function LoginPage() {
  const { login } = useAuth();
  const [username, setUsername] = useState(() => readLastUsername());
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [capsLock, setCapsLock] = useState(false);
  const [error, setError] = useState('');
  const [notice] = useState(() => {
    try {
      const value = sessionStorage.getItem('panghusec-login-notice') || '';
      sessionStorage.removeItem('panghusec-login-notice');
      return value;
    } catch { return ''; }
  });
  const [errorField, setErrorField] = useState(null); // 'username' | 'password' | 'both'
  const [loading, setLoading] = useState(false);
  const submittingRef = useRef(false); // BUG-17 回车重复提交守卫
  const usernameRef = useRef(null);
  const passwordRef = useRef(null);
  const stateRef = useRef({ username: '', password: '' });
  stateRef.current = { username, password };

  // 自动填充同步：DOM 值与 state 不一致时以 DOM 为准（填充不触发 onChange）。
  const syncFromDom = () => {
    const domUsername = usernameRef.current?.value;
    const domPassword = passwordRef.current?.value;
    if (typeof domUsername === 'string' && domUsername !== stateRef.current.username) {
      setUsername(domUsername);
    }
    if (typeof domPassword === 'string' && domPassword !== stateRef.current.password) {
      setPassword(domPassword);
    }
  };

  useEffect(() => {
    // 填充常发生在挂载后数百毫秒内且无事件；短轮询 10 秒兜底，之后靠
    // focus/blur/animationstart 同步与提交时 FormData 兜底。
    syncFromDom();
    const timer = setInterval(syncFromDom, 400);
    const stop = setTimeout(() => clearInterval(timer), 10_000);
    return () => { clearInterval(timer); clearTimeout(stop); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async e => {
    e.preventDefault();
    if (submittingRef.current) return; // BUG-17 loading 中回车不重复登录
    // 以表单实际值为准：FormData 读 DOM，自动填充未进 state 也能提交正确值。
    const formData = new FormData(e.currentTarget);
    const formUsername = formData.get('username');
    const formPassword = formData.get('password');
    const effectiveUsername = typeof formUsername === 'string' && formUsername !== ''
      ? formUsername : (usernameRef.current?.value ?? username);
    const effectivePassword = typeof formPassword === 'string' && formPassword !== ''
      ? formPassword : (passwordRef.current?.value ?? password);
    if (effectiveUsername !== username) setUsername(effectiveUsername);
    if (effectivePassword !== password) setPassword(effectivePassword);
    if (!effectiveUsername.trim() || !effectivePassword) {
      setError(!effectiveUsername.trim() ? '请输入用户名' : '请输入密码');
      setErrorField(!effectiveUsername.trim() ? 'username' : 'password');
      return;
    }
    submittingRef.current = true;
    setLoading(true);
    setError('');
    setErrorField(null);
    try {
      await login(effectiveUsername.trim(), effectivePassword, remember);
    } catch (err) {
      setError(errorMessage(err, '登录失败，请检查用户名和密码'));
      setErrorField('both');
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  };

  return (
    <div className="login-page ph3-login">
      <main className="login-single">
        <form className="login-card" method="post" autoComplete="on"
          onSubmit={submit} aria-labelledby="login-title">
          <div className="login-card-brand" aria-hidden="true">
            <BrandMark size={56} />
            <span className="login-brand-name">PanghuSec <span>胖虎安全</span></span>
          </div>
          <h2 id="login-title">登录 PanghuSec</h2>
          <p className="login-sub">使用平台账号继续，作业全程留痕。</p>
          {notice && !error ? <Alert tone="success">{notice}</Alert> : null}
          {error ? (
            <div id="login-error"><Alert tone="error">{error}</Alert></div>
          ) : null}
          <Field label="用户名" required inputId="login-username">
            <Input ref={usernameRef} id="login-username" name="username"
              value={username} autoFocus autoComplete="username"
              placeholder="请输入用户名"
              invalid={errorField === 'username' || errorField === 'both'}
              aria-describedby={error ? 'login-error' : undefined}
              onChange={e => setUsername(e.target.value)}
              onInput={e => setUsername(e.target.value)}
              onFocus={syncFromDom} onBlur={syncFromDom}
              onAnimationStart={syncFromDom} />
          </Field>
          <Field label="密码" required inputId="login-password">
            <div className="login-password">
              <Input ref={passwordRef} id="login-password" name="password"
                type={showPassword ? 'text' : 'password'} value={password}
                autoComplete="current-password"
                placeholder="请输入密码"
                invalid={errorField === 'password' || errorField === 'both'}
                aria-describedby={error ? 'login-error' : undefined}
                onChange={e => setPassword(e.target.value)}
                onInput={e => setPassword(e.target.value)}
                onFocus={syncFromDom} onBlur={() => { syncFromDom(); setCapsLock(false); }}
                onKeyDown={e => setCapsLock(Boolean(e.getModifierState?.('CapsLock')))}
                onKeyUp={e => setCapsLock(Boolean(e.getModifierState?.('CapsLock')))}
                onAnimationStart={syncFromDom} />
              <button type="button" className="login-password-toggle"
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                aria-pressed={showPassword}
                onClick={() => setShowPassword(v => !v)}>
                <Icon name={showPassword ? 'eyeOff' : 'eye'} size={17} />
              </button>
            </div>
          </Field>
          {capsLock ? (
            <Alert tone="warning">大写锁定（Caps Lock）开着，密码可能输错</Alert>
          ) : null}
          <div className="login-remember">
            <Checkbox checked={remember} onChange={setRemember}
              label="记住登录状态（本机，下次不用重复登录）" />
          </div>
          {/* 不因 state 为空禁用：自动填充值可能只在 DOM 里，禁用会挡住提交；
              空值由 submit 校验并给出字段错误。 */}
          <Button variant="primary" type="submit" loading={loading}
            disabled={loading}>
            {loading ? '登录中…' : '登录'}
          </Button>
          <p className="login-footnote">
            忘记密码？在服务器执行重置命令后用初始密码登录，登录后会要求改密。
          </p>
          <p className="login-footnote">仅限授权安全作业 · 操作全程留痕</p>
        </form>
      </main>
    </div>
  );
}

/**
 * 首次登录强制改密：初始/重置密码（Admin@123）登录后必须改密，
 * 改密前后端拦截其余接口、前端不进主界面（无关闭/跳过入口）。
 * 改密成功后会话被撤销，回登录页用新密码重新登录。
 */
export function ForceChangePasswordPage() {
  const { changePassword, logout, user } = useAuth();
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [show, setShow] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const capsProps = {
    onKeyDown: e => setCapsLock(Boolean(e.getModifierState?.('CapsLock'))),
    onKeyUp: e => setCapsLock(Boolean(e.getModifierState?.('CapsLock'))),
    onBlur: () => setCapsLock(false)
  };

  const submit = async e => {
    e.preventDefault();
    if (saving) return;
    if (!oldPassword) { setError('请输入初始密码'); return; }
    if (newPassword.length < 8) { setError('新密码至少 8 位'); return; }
    if (newPassword === 'Admin@123') { setError('新密码不能与初始密码相同'); return; }
    if (newPassword !== confirm) { setError('两次输入的新密码不一致'); return; }
    setSaving(true);
    setError('');
    try {
      await changePassword(oldPassword, newPassword);
      // changePassword 成功后清会话，Shell 自动回登录页并显示提示。
    } catch (err) {
      setError(errorMessage(err, '修改密码失败，请重试'));
      setSaving(false);
    }
  };

  return (
    <div className="login-page ph3-login">
      <main className="login-single">
        <form className="login-card" autoComplete="off"
          onSubmit={submit} aria-labelledby="force-change-title">
          <div className="login-card-brand" aria-hidden="true">
            <BrandMark size={56} />
            <span className="login-brand-name">PanghuSec <span>胖虎安全</span></span>
          </div>
          <h2 id="force-change-title">首次登录请修改初始密码</h2>
          <p className="login-sub">
            账号 {user?.username || 'admin'} 正在使用初始密码，修改后才能进入平台。
          </p>
          {error ? (
            <div id="force-change-error"><Alert tone="error">{error}</Alert></div>
          ) : null}
          <Field label="初始密码" required inputId="force-old-password">
            <Input id="force-old-password" name="oldPassword" type={show ? 'text' : 'password'} {...capsProps}
              value={oldPassword} autoFocus autoComplete="current-password"
              placeholder="请输入初始密码"
              onChange={e => setOldPassword(e.target.value)} />
          </Field>
          <Field label="新密码" required inputId="force-new-password"
            hint={newPassword
              ? (newPassword.length < 8
                ? `还差 ${8 - newPassword.length} 位（至少 8 位）`
                : '长度够了，建议字母+数字+符号混搭')
              : '至少 8 位，不能与初始密码相同'}>
            <Input id="force-new-password" name="newPassword" type={show ? 'text' : 'password'} {...capsProps}
              value={newPassword} autoComplete="new-password"
              placeholder="至少 8 位，不能与初始密码相同"
              onChange={e => setNewPassword(e.target.value)} />
          </Field>
          <Field label="确认新密码" required inputId="force-confirm-password"
            error={confirm && confirm !== newPassword ? '两次输入不一致，请检查' : undefined}
            hint={confirm && confirm === newPassword ? '两次一致，可以提交了' : undefined}>
            <Input id="force-confirm-password" name="confirmPassword" type={show ? 'text' : 'password'} {...capsProps}
              value={confirm} autoComplete="new-password"
              placeholder="再次输入新密码"
              onChange={e => setConfirm(e.target.value)} />
          </Field>
          {capsLock ? (
            <Alert tone="warning">大写锁定（Caps Lock）开着，密码可能输错</Alert>
          ) : null}
          <div className="login-remember">
            <Checkbox checked={show} onChange={setShow} label="显示密码（核对输入）" />
          </div>
          <Button variant="primary" type="submit" loading={saving} disabled={saving}>
            {saving ? '修改中…' : '修改密码'}
          </Button>
          <Button variant="text" type="button" disabled={saving}
            onClick={() => logout()}>
            退出登录
          </Button>
        </form>
      </main>
    </div>
  );
}
