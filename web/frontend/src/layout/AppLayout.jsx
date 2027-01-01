import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../lib/auth.jsx';
import { api, errorMessage } from '../lib/http.js';
import { formatRelative } from '../lib/format.js';
import { findPage, navigate } from '../lib/router.js';
import { THEME_OPTIONS, useTheme } from '../lib/theme.js';
import { Icon } from '../components/icons.jsx';
import { Button, Field, IconBtn, Input, Modal, useToast } from '../components/ui.jsx';
import { BrandMark } from './LoginPage.jsx';
import CommandPalette, { recordRecentPage } from './CommandPalette.jsx';
import ShortcutsHelp from './ShortcutsHelp.jsx';
import './layout.css';

const IS_MAC = typeof navigator !== 'undefined'
  && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
const PALETTE_KEY_LABEL = IS_MAC ? '⌘K' : 'Ctrl K';

/**
 * 导航信息架构（v24 小样）：左侧轨只有 9 项主导航
 * （总览/对话/测评/资产/漏洞/任务/工作流 + 分隔线 + 能力/设置），
 * 其后 spacer 撑满；其余 16 页收纳进测评/任务/能力/设置二级栏，
 * 21 页入口一个不丢。NAV_IA 仍是全集单一数据源（命令面板与移动
 * 抽屉列全部 21 页全名）；路径与权限守卫以 router 注册表为准。
 */
const NAV_IA = [
  { id: 'watch', label: '态势', pages: [
    { id: 'dashboard', icon: 'grid', short: '总览' },
    { id: 'security', icon: 'shield', short: '安全' } ] },
  { id: 'work', label: '作业', pages: [
    { id: 'chat', icon: 'chat', short: '对话' },
    { id: 'deep-assessments', icon: 'target', short: '测评' },
    { id: 'projects', icon: 'briefcase', short: '项目' },
    { id: 'tasks', icon: 'list', short: '任务' },
    { id: 'workflows', icon: 'flow', short: '工作流' } ] },
  { id: 'risk', label: '风险', pages: [
    { id: 'vulnerabilities', icon: 'alert', short: '漏洞' },
    { id: 'assets', icon: 'box', short: '资产' },
    { id: 'webshell', icon: 'terminal', short: 'WebShell' },
    { id: 'c2', icon: 'network', short: 'C2' },
    { id: 'chat-files', icon: 'folder', short: '文件' } ] },
  { id: 'capability', label: '能力', pages: [
    { id: 'plugin-hub', icon: 'grid', short: '能力' },
    { id: 'mcp', icon: 'server', short: 'MCP' },
    { id: 'knowledge', icon: 'book', short: '知识' },
    { id: 'skills', icon: 'puzzle', short: '技能' },
    { id: 'agents', icon: 'bot', short: '智能体' },
    { id: 'roles-management', icon: 'users', short: '角色' } ] },
  { id: 'platform', label: '平台', pages: [
    { id: 'platform-rbac', icon: 'lock', short: '权限' },
    { id: 'settings', icon: 'gear', short: '设置' },
    { id: 'api-docs', icon: 'doc', short: 'API' } ] }
];

const IA_PAGE_MAP = new Map(NAV_IA.flatMap(g => g.pages.map(pg => [pg.id, { ...pg, groupId: g.id }])));

/**
 * v24 左侧轨 9 项（顺序/标签/图标逐项对小样）+ 导航乙版拆筐：
 * 总览/对话/资产/漏洞/工作流直达；测评/任务/能力/设置为二级入口，
 * 展开在流二级栏收纳其余页面（sections 内为 page id，图标/全名取
 * NAV_IA + router）。能力只保留 6 核心（能力平台/MCP/知识/技能/
 * 智能体/角色）；原「更多作业」4 页按同类归位：项目/文件归任务，
 * WebShell/C2 归测评。5 直达 + 3 + 3 + 6 + 4 = 21 页全覆盖。
 * 当前页在二级里时父项高亮。
 */
const RAIL_ITEMS = [
  { id: 'dashboard', label: '总览', icon: 'grid', pageId: 'dashboard' },
  { id: 'chat', label: '对话', icon: 'chat', pageId: 'chat' },
  { id: 'assess-group', label: '测评', icon: 'target', sections: [
    { label: '测评与控制', pages: ['deep-assessments', 'webshell', 'c2'] } ] },
  { id: 'assets', label: '资产', icon: 'box', pageId: 'assets' },
  { id: 'vulnerabilities', label: '漏洞', icon: 'alert', pageId: 'vulnerabilities' },
  { id: 'tasks-group', label: '任务', icon: 'list', sections: [
    { label: '任务与文件', pages: ['tasks', 'projects', 'chat-files'] } ] },
  { id: 'workflows', label: '工作流', icon: 'flow', pageId: 'workflows' },
  { sep: true },
  { id: 'capability', label: '能力', icon: 'star', sections: [
    { label: '能力与工具', pages: ['plugin-hub', 'mcp', 'knowledge', 'skills', 'agents', 'roles-management'] } ] },
  { id: 'settings-group', label: '设置', icon: 'gear', sections: [
    { label: '系统', pages: ['settings', 'platform-rbac', 'api-docs'] },
    { label: '防护', pages: ['security'] } ] }
];
const RAIL_PARENT = new Map(RAIL_ITEMS.flatMap(item => (item.sections || [])
  .flatMap(sec => sec.pages.map(pid => [pid, item.id]))));

function ChangePasswordModal({ open, onClose }) {
  const { changePassword } = useAuth();
  const toast = useToast();
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [show, setShow] = useState({});

  useEffect(() => {
    if (open) {
      setOldPassword(''); setNewPassword(''); setConfirm(''); setError(''); setShow({});
    }
  }, [open ]);

  const submit = async () => {
    if (!oldPassword) { setError('请输入当前密码'); return; }
    if (newPassword.length < 8) { setError('新密码至少 8 位'); return; }
    if (newPassword !== confirm) { setError('两次输入的新密码不一致'); return; }
    setSaving(true);
    setError('');
    try {
      await changePassword(oldPassword, newPassword);
      toast.success('密码已修改');
      onClose();
    } catch (err) {
      setError(errorMessage(err, '修改密码失败'));
    } finally {
      setSaving(false);
    }
  };

  const passwordField = (key, label, value, setValue, autoComplete, hint) => (
    <Field label={label} required hint={hint} inputId={`change-pwd-${key}`}>
      <div className="login-password">
        <Input type={show[key] ? 'text' : 'password'} autoComplete={autoComplete} value={value}
          invalid={Boolean(error)}
          aria-describedby={error ? 'change-pwd-error' : undefined}
          onChange={e => setValue(e.target.value)} />
        <button type="button" className="login-password-toggle"
          aria-label={show[key] ? `隐藏${label}` : `显示${label}`}
          aria-pressed={Boolean(show[key])}
          onClick={() => setShow(prev => ({ ...prev, [key]: !prev[key] }))}>
          <Icon name={show[key] ? 'eyeOff' : 'eye'} size={17} />
        </button>
      </div>
    </Field>
  );

  return (
    <Modal open={open} title="修改密码" onClose={onClose}
      footer={(
        <>
          <Button onClick={onClose} disabled={saving}>取消</Button>
          <Button variant="primary" type="submit" form="change-password-form"
            loading={saving}>确认修改</Button>
        </>
      )}>
      <form id="change-password-form"
        onSubmit={e => { e.preventDefault(); if (!saving) submit(); }}>
        {error ? (
          <p className="field-error" id="change-pwd-error" role="alert"
            style={{ marginBottom: 12 }}>{error}</p>
        ) : null}
        {passwordField('old', '当前密码', oldPassword, setOldPassword, 'current-password')}
        {passwordField('new', '新密码', newPassword, setNewPassword, 'new-password', '至少 8 位')}
        {passwordField('confirm', '确认新密码', confirm, setConfirm, 'new-password')}
      </form>
    </Modal>
  );
}

/** 顶栏下拉菜单通用行为：点外关闭、Esc 关闭并把焦点还给触发按钮、↑↓ 在菜单项间移动。 */
function useMenuDismiss(open, setOpen, wrapRef, triggerRef) {
  // 单层原则：命令面板/快捷键打开前广播关菜单（见 openPalette）
  useEffect(() => {
    const onCloseAll = () => setOpen(false);
    window.addEventListener('panghu:close-menus', onCloseAll);
    return () => window.removeEventListener('panghu:close-menus', onCloseAll);
  }, [setOpen]);
  useEffect(() => {
    if (!open) return undefined;
    const onDoc = e => { if (!wrapRef.current?.contains(e.target)) setOpen(false); };
    const onKey = e => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, setOpen, wrapRef, triggerRef]);
}

/** 触发按钮方向键打开菜单后，下一帧聚焦首个菜单项。返回触发键处理函数。 */
function useMenuOpenFocus(open, wrapRef, setOpen) {
  const pending = useRef(false);
  useEffect(() => {
    if (!open || !pending.current) return undefined;
    pending.current = false;
    const raf = requestAnimationFrame(() => {
      wrapRef.current?.querySelector(
        '[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled)')?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open, wrapRef]);
  return e => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !open) {
      e.preventDefault();
      pending.current = true;
      setOpen(true);
    }
  };
}

function menuArrowKeys(e) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const items = [...e.currentTarget.querySelectorAll(
    '[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled)'
  )];
  if (!items.length) return;
  e.preventDefault();
  const current = items.indexOf(document.activeElement);
  const delta = e.key === 'ArrowDown' ? 1 : -1;
  const next = current < 0
    ? (delta > 0 ? 0 : items.length - 1)
    : (current + delta + items.length) % items.length;
  items[next].focus();
}

/** 主题切换菜单：浅色 / 深色 / 跟随系统，偏好存本地主题存储键。 */
function ThemeMenu() {
  const { preference, resolved, setPreference } = useTheme();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const triggerRef = useRef(null);
  useMenuDismiss(open, setOpen, ref, triggerRef);
  const onTriggerKey = useMenuOpenFocus(open, ref, setOpen);
  const current = THEME_OPTIONS.find(o => o.value === preference) || THEME_OPTIONS[0];

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button type="button" ref={triggerRef} className="bell-btn"
        aria-label={`主题：${current.label}，点击切换`}
        aria-haspopup="menu" aria-expanded={open}
        title={`主题：${current.label}${preference === 'system' ? `（当前${resolved === 'dark' ? '深色' : '浅色'}）` : ''}`}
        onKeyDown={onTriggerKey}
        onClick={() => setOpen(v => !v)}>
        <Icon name={current.icon} size={18} />
      </button>
      {open ? (
        <div className="user-menu" role="menu" aria-label="主题" onKeyDown={menuArrowKeys}>
          {THEME_OPTIONS.map(option => (
            <button key={option.value} type="button" role="menuitemradio"
              aria-checked={preference === option.value} className="menu-item"
              onClick={() => { setPreference(option.value); setOpen(false); triggerRef.current?.focus(); }}>
              <Icon name={option.icon} size={16} />{option.label}
              {preference === option.value ? (
                <span className="menu-item-check"><Icon name="check" size={15} /></span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function UserMenu({ onOpenPalette, onOpenShortcuts }) {
  const { user, roles, logout, appVersion } = useAuth();
  const [open, setOpen] = useState(false);
  const [pwdOpen, setPwdOpen] = useState(false);
  const ref = useRef(null);
  const triggerRef = useRef(null);
  const displayName = user?.display_name || user?.username || '用户';
  useMenuDismiss(open, setOpen, ref, triggerRef);
  const onTriggerKey = useMenuOpenFocus(open, ref, setOpen);

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button type="button" ref={triggerRef} className="user-chip" onClick={() => setOpen(v => !v)}
        onKeyDown={onTriggerKey}
        aria-haspopup="menu" aria-expanded={open} aria-label={`用户菜单：${displayName}`}>
        <span className="avatar" aria-hidden="true">{displayName.slice(0, 1).toUpperCase()}</span>
        <span className="ellipsis user-chip-name" style={{ maxWidth: 140 }}>{displayName}</span>
        <span className="user-chip-caret" aria-hidden="true"><Icon name="chevronDown" size={15} /></span>
      </button>
      {open ? (
        <div className="user-menu" role="menu" aria-label="用户菜单" onKeyDown={menuArrowKeys}>
          <div className="menu-head">
            <div style={{ fontWeight: 650 }}>{displayName}</div>
            <div className="small muted">
              {user?.username || ''}{roles.length ? ` · ${roles.join('、')}` : ''}
            </div>
            {appVersion ? <div className="small faint">版本 {appVersion}</div> : null}
          </div>
          <button type="button" role="menuitem" className="menu-item"
            onClick={() => { setOpen(false); setPwdOpen(true); }}>
            <Icon name="key" size={16} />修改密码
          </button>
          <button type="button" role="menuitem" className="menu-item"
            onClick={() => { setOpen(false); onOpenPalette(); }}>
            <Icon name="command" size={16} />命令面板
            <span className="menu-item-hint">{PALETTE_KEY_LABEL}</span>
          </button>
          <button type="button" role="menuitem" className="menu-item"
            onClick={() => { setOpen(false); onOpenShortcuts(); }}>
            <Icon name="keyboard" size={16} />键盘快捷键
            <span className="menu-item-hint">?</span>
          </button>
          <hr className="menu-sep" />
          <button type="button" role="menuitem" className="menu-item danger"
            onClick={() => { setOpen(false); logout(); }}>
            <Icon name="logout" size={16} />退出登录
          </button>
        </div>
      ) : null}
      <ChangePasswordModal open={pwdOpen} onClose={() => setPwdOpen(false)} />
    </div>
  );
}

const NOTIFICATION_LABELS = {
  vulnerability_created: '新漏洞',
  task_completed: '任务完成',
  task_failed: '任务失败',
  long_running_tasks: '长时任务',
  hitl_pending: '待审批',
  c2_session_online: 'C2 会话上线'
};

/** 通知点击跳转（契约盘点 §4.2 旧行为）：按 type 去对应页面，未知类型不跳。 */
function notificationTarget(item) {
  const type = item.type || item.eventType || '';
  const refId = item.refId || item.resourceId || item.targetId || '';
  switch (type) {
    case 'vulnerability_created':
      return ['vulnerabilities', refId ? { id: refId } : undefined];
    case 'task_completed':
    case 'long_running_tasks':
      return ['chat', item.conversationId ? { conversation: item.conversationId } : undefined];
    case 'task_failed':
      return ['mcp', { tab: 'monitor' }];
    case 'hitl_pending':
      return ['security', undefined];
    case 'c2_session_online':
      return ['c2', { tab: 'sessions' }];
    default:
      return null;
  }
}

/**
 * 通知铃：GET /notifications/summary 60 秒轮询 + 未读徽标，
 * 下拉列表点击跳转并标记已读，全部已读走 POST /notifications/read {eventIds}。
 * items 字段以后端为准做防御性兼容（id/eventId、title/message、read/unread）。
 * v2 只精修外壳呈现（未读底色/空态/Esc 返回焦点），接口调用语义不变。
 */
function NotificationBell() {
  const toast = useToast();
  const seqRef = useRef(0); // BUG-19 请求序号防旧响应覆盖
  const [items, setItems] = useState([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [marking, setMarking] = useState(false);
  const [loadState, setLoadState] = useState('loading'); // loading | ok | error
  const ref = useRef(null);
  const triggerRef = useRef(null);
  useMenuDismiss(open, setOpen, ref, triggerRef);
  const onTriggerKey = useMenuOpenFocus(open, ref, setOpen);

  const load = async () => {
    const seq = ++seqRef.current;
    setLoadState(prev => (prev === 'ok' ? 'ok' : 'loading'));
    try {
      const payload = await api.get('/notifications/summary', { limit: 80 });
      if (seq !== seqRef.current) return;
      const list = Array.isArray(payload?.items) ? payload.items : [];
      setItems(list);
      const count = payload?.unread ?? payload?.unreadCount
        ?? list.filter(item => item.read === false || item.unread).length;
      setUnread(Number(count) || 0);
      setLoadState('ok');
    } catch {
      if (seq === seqRef.current) setLoadState('error'); // 保留上次结果
    }
  };

  useEffect(() => {
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, 60000);
    return () => clearInterval(timer);
  }, []);

  const markRead = async ids => {
    if (!ids.length) return;
    setMarking(true);
    try {
      await api.post('/notifications/read', { eventIds: ids });
      setItems(list => list.map(item => (
        ids.includes(item.id ?? item.eventId) ? { ...item, read: true, unread: false } : item
      )));
      // BUG-19 不按 ids 本地扣减（列表可能只拉 80 条），以服务端为准回读
      await load();
    } catch (err) {
      toast.error(errorMessage(err, '标记已读失败，请重试'));
    } finally {
      setMarking(false);
    }
  };

  const onItemClick = item => {
    const id = item.id ?? item.eventId;
    if (id !== undefined && (item.read === false || item.unread)) markRead([id]);
    const target = notificationTarget(item);
    setOpen(false);
    if (target) navigate(target[0], target[1]);
  };

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button type="button" ref={triggerRef} className="bell-btn"
        aria-label={unread > 0 ? `通知，${unread} 条未读` : '通知，无未读'}
        aria-haspopup="menu" aria-expanded={open}
        onKeyDown={onTriggerKey}
        onClick={() => { setOpen(v => !v); if (!open) load(); }}>
        <Icon name="bell" size={18} />
        {unread > 0 ? (
          <span className="bell-badge" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>
        ) : null}
      </button>
      {open ? (
        <div className="user-menu notification-menu" role="menu" aria-label="通知列表"
          onKeyDown={menuArrowKeys}>
          <div className="menu-head notification-head">
            <span style={{ fontWeight: 650 }}>
              通知<span className="small muted"> · 共 {items.length} 条 · 未读 {unread} 条</span>
            </span>
            <button type="button" className="notification-mark-all" disabled={marking || !unread}
              onClick={() => markRead(items
                .filter(item => item.read === false || item.unread)
                .map(item => item.id ?? item.eventId)
                .filter(id => id !== undefined))}>
              全部标记已读
            </button>
          </div>
          {loadState === 'error' && items.length > 0 ? (
            <div className="notification-empty" role="alert" style={{ padding: '10px 16px' }}>
              <span>通知刷新失败，显示上次结果。</span>
              <button type="button" className="notification-mark-all" onClick={load}>重试</button>
            </div>
          ) : null}
          <div className="notification-list">
          {items.length === 0 ? (
            loadState === 'loading' ? (
              <div className="notification-empty" role="status">
                <Icon name="refresh" size={22} className="spin" />
                <span>正在加载通知…</span>
              </div>
            ) : loadState === 'error' ? (
              <div className="notification-empty" role="alert">
                <Icon name="alert" size={22} strokeWidth={1.6} />
                <span>通知加载失败</span>
                <button type="button" className="notification-mark-all" onClick={load}>重试</button>
              </div>
            ) : (
              <div className="notification-empty">
                <Icon name="inbox" size={22} strokeWidth={1.6} />
                <span>暂无新通知</span>
              </div>
            )
          ) : items.slice(0, 20).map((item, i) => {
            const isUnread = item.read === false || item.unread;
            const title = item.title || NOTIFICATION_LABELS[item.type || item.eventType]
              || '系统通知';
            const body = item.message || item.content || item.summary || '';
            const time = item.createdAt || item.created_at || item.time;
            return (
              <button key={item.id ?? item.eventId ?? i} type="button" role="menuitem"
                className={`menu-item notification-item${isUnread ? ' unread' : ''}`}
                onClick={() => onItemClick(item)}>
                <span className="notification-dot" aria-hidden="true" />
                <span style={{ minWidth: 0 }}>
                  <span className="notification-title" title={title}>
                    {title}
                    {isUnread ? <span className="visually-hidden">（未读）</span> : null}
                  </span>
                  {body ? <span className="notification-body" title={body}>{body}</span> : null}
                  {time ? <span className="notification-time">{formatRelative(time)}</span> : null}
                </span>
              </button>
            );
          })}
          </div>
          {items.length > 20 ? (
            <div className="notification-more small muted">
              仅显示最近 20 条，共 {items.length} 条
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function isTypingTarget(target) {
  return Boolean(target?.closest?.('input, textarea, select, [contenteditable="true"]'));
}

/**
 * 应用外壳（v24 小样）：全宽顶栏 60px（左 DF-1 Logo + PanghuSec 字标、
 * 搜索胶囊居左 480px、右新建作业黑按钮 + 主题/通知/头像）横贯全屏；
 * 其下 shell flex：80px 图标轨（v24 精确规格：9 项主导航 + 单条
 * 分隔线 + spacer，其余 16 页在测评/任务/能力/设置二级栏）+ 主内容
 * （padding 12px 32px、max-width 1560 居中）。
 * 移动端抽屉列全部 21 页全名。页面标题由各页 PageHeader 承担。
 */
export default function AppLayout({ pageId, children }) {
  const { hasAnyPermission } = useAuth();
  const { setPreference } = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [secondary, setSecondary] = useState(null); // 二级入口 id | null（在流二级栏，非浮层）
  const secondaryRef = useRef(null);
  const secondaryBtnRefs = useRef({});
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const navRef = useRef(null);
  const mainRef = useRef(null);
  const page = findPage(pageId);
  const pageLabel = entry => findPage(entry.id)?.label || entry.id;
  const currentLabel = page
    ? pageLabel(IA_PAGE_MAP.get(pageId) || { id: pageId, label: page.label })
    : 'PanghuSec';

  // 二级栏在流展开：切页不自动收起（当前页父+子双高亮），再点左轨/关闭钮收起
  useEffect(() => { setMobileOpen(false); }, [pageId]);

  // 二级栏：Esc 关闭并把焦点还给轨按钮（菜单/面板打开时 Esc 先关上层，不误关二级栏）
  useEffect(() => {
    if (!secondary) return undefined;
    const onKey = e => {
      if (e.key !== 'Escape') return;
      if (e.target?.closest?.('.user-menu, .palette-overlay, .overlay, .ui-menu, .dt-menu')) return;
      setSecondary(null);
      secondaryBtnRefs.current[secondary]?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [secondary]);

  // 单层原则：打开命令面板/快捷键前先关全部菜单、二级栏、移动抽屉
  const closeAllLayers = () => {
    window.dispatchEvent(new Event('panghu:close-menus'));
    setSecondary(null);
    setMobileOpen(false);
  };
  const openPalette = () => { closeAllLayers(); setShortcutsOpen(false); setPaletteOpen(true); };
  const openShortcuts = () => { closeAllLayers(); setPaletteOpen(false); setShortcutsOpen(true); };

  // 移动抽屉打开时当前项滚入视野（桌面轨 9 项恒可见，无需滚动）
  useEffect(() => {
    if (!mobileOpen) return undefined;
    const raf = requestAnimationFrame(() => {
      const item = navRef.current?.querySelector('.drawer-item.active');
      if (item && item.offsetParent !== null) item.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(raf);
  }, [mobileOpen, pageId]);

  // 最近访问（命令面板置顶）：只记合法页面
  useEffect(() => {
    if (page) recordRecentPage(pageId);
  }, [pageId, page]);

  // 全局快捷键：⌘K/Ctrl+K 命令面板；? 快捷键帮助（输入框内不触发）；Esc 关移动端导航
  useEffect(() => {
    const onKeyDown = e => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (!paletteOpen) {
          window.dispatchEvent(new Event('panghu:close-menus'));
          setSecondary(null); setMobileOpen(false);
        }
        setShortcutsOpen(false);
        setPaletteOpen(v => !v);
      } else if (e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey
        && !paletteOpen && !shortcutsOpen && !isTypingTarget(e.target)) {
        e.preventDefault();
        window.dispatchEvent(new Event('panghu:close-menus'));
        setSecondary(null); setMobileOpen(false);
        setShortcutsOpen(true);
      } else if (e.key === 'Escape' && mobileOpen) {
        setMobileOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [paletteOpen, shortcutsOpen, mobileOpen]);

  const visiblePages = useMemo(() => NAV_IA.flatMap(g => g.pages
    .map(entry => ({ entry, page: findPage(entry.id) }))
    .filter(({ page: p }) => p && (!p.anyPermission || hasAnyPermission(p.anyPermission)))
    .map(({ entry, page: p }) => ({
      ...p, label: p.label, icon: entry.icon, group: g.label
    }))), [hasAnyPermission]);

  const canSee = pg => Boolean(pg && (!pg.anyPermission || hasAnyPermission(pg.anyPermission)));

  // 移动抽屉分组：全部 21 页（权限过滤后为空的组整组不渲染）
  const visibleGroups = useMemo(() => NAV_IA
    .map(domain => ({
      domain,
      pages: domain.pages
        .map(entry => ({ entry, page: findPage(entry.id) }))
        .filter(({ page: pg }) => canSee(pg))
    }))
    .filter(({ pages }) => pages.length), [hasAnyPermission]); // eslint-disable-line react-hooks/exhaustive-deps

  // 桌面轨 9 项（权限过滤：直达项看页面权限，二级项看其收纳页有无可见）
  const railItems = useMemo(() => RAIL_ITEMS.map(item => {
    if (item.sep) return item;
    if (item.pageId) return canSee(findPage(item.pageId)) ? item : null;
    const sections = item.sections
      .map(sec => ({ ...sec, pages: sec.pages.filter(pid => canSee(findPage(pid))) }))
      .filter(sec => sec.pages.length);
    return sections.length ? { ...item, sections } : null;
  }).filter(Boolean), [hasAnyPermission]); // eslint-disable-line react-hooks/exhaustive-deps

  const paletteActions = useMemo(() => [
    {
      id: 'new-chat', label: '新建作业', icon: 'chat', hint: '作业',
      keywords: '新建 对话 chat new',
      run: () => navigate('chat', { new: String(Date.now()) }) // BUG-20 清会话+草稿
    },
    {
      id: 'refresh', label: '刷新页面', icon: 'refresh', hint: '动作',
      keywords: '刷新 reload refresh',
      run: () => window.location.reload()
    },
    ...THEME_OPTIONS.map(option => ({
      id: `theme-${option.value}`,
      label: `切换主题：${option.label}`,
      icon: option.icon,
      hint: '主题',
      keywords: `主题 ${option.label} theme ${option.value}`,
      run: () => setPreference(option.value)
    })),
    {
      id: 'settings', label: '打开系统设置', icon: 'sliders', hint: '系统',
      keywords: '设置 配置 settings',
      run: () => navigate('settings')
    },
    {
      id: 'shortcuts', label: '键盘快捷键', icon: 'keyboard', hint: '?',
      keywords: '快捷键 帮助 shortcut help',
      run: () => { window.dispatchEvent(new Event('panghu:close-menus')); setSecondary(null); setShortcutsOpen(true); }
    }
  ], [setPreference]);

  const secondaryItem = railItems.find(item => item.id === secondary && item.sections) || null;
  const secondaryTotal = secondaryItem
    ? secondaryItem.sections.reduce((n, sec) => n + sec.pages.length, 0) : 0;

  return (
    <div className="app-shell ph24-shell">
      {/* hash 路由下不能用 href="#main-content"（会被解析成页面），JS 落焦到 main */}
      <a className="skip-link" href="#main-content"
        onClick={e => {
          e.preventDefault();
          mainRef.current?.focus();
          mainRef.current?.scrollTo({ top: 0 });
        }}>
        跳到主内容
      </a>
      {mobileOpen ? (
        <button type="button" className="nav-scrim" aria-label="关闭导航"
          onClick={() => setMobileOpen(false)} />
      ) : null}

      {/* 全宽顶栏：左 Logo + 搜索胶囊居左，右新建作业 + 主题/通知/用户 */}
      <header className="topbar ph-topbar">
        <div className="topbar-brand-wrap">
          <IconBtn icon="menu" label="打开导航" className="menu-btn"
            aria-expanded={mobileOpen} aria-controls="app-sidebar"
            onClick={() => setMobileOpen(true)} />
          <button type="button" className="topbar-brand"
            aria-label="PanghuSec 胖虎安全，回到仪表盘" title="PanghuSec 胖虎安全"
            onClick={() => navigate('dashboard')}>
            <BrandMark size={32} />
            <span className="topbar-wordmark"><b>Panghu</b><span className="brand-sec">Sec</span></span>
          </button>
        </div>
        <button type="button" className="topbar-search"
          aria-label={`打开命令面板（快捷键 ${PALETTE_KEY_LABEL}）`}
          aria-keyshortcuts={IS_MAC ? 'Meta+K' : 'Control+K'}
          onClick={openPalette}>
          <Icon name="search" size={16} />
          <span className="topbar-search-label">搜索页面与动作</span>
          <span className="kbd" aria-hidden="true">{PALETTE_KEY_LABEL}</span>
        </button>
        <div className="topbar-status">
          <Button variant="primary" size="sm" icon="plus" className="topbar-new-job"
            onClick={() => navigate('chat', { new: String(Date.now()) })}>
            新建作业
          </Button>
          <ThemeMenu />
          <NotificationBell />
          <span className="topbar-divider" aria-hidden="true" />
          <UserMenu
            onOpenPalette={openPalette}
            onOpenShortcuts={openShortcuts}
          />
        </div>
      </header>

      <div className="shell-body">
        {/* 80px 图标轨（v24 小样）：9 项主导航 + 分隔线 + spacer；
            测评/任务/能力/设置展开二级栏收纳其余 16 页；移动端抽屉列全部 21 页 */}
        <aside id="app-sidebar" aria-label="主导航"
          className={`sidebar ph24-rail${mobileOpen ? ' open' : ''}`}>
          <div className="rail-head">
            <IconBtn icon="x" label="关闭导航" plain className="sidebar-close"
              onClick={() => setMobileOpen(false)} />
          </div>
          <nav className="rail-nav" aria-label="主导航">
            {railItems.map((item, idx) => {
              if (item.sep) {
                return idx > 0 && idx < railItems.length - 1
                  ? <div key="sep" className="rail-sep" aria-hidden="true" /> : null;
              }
              const active = item.pageId
                ? item.pageId === pageId
                : RAIL_PARENT.get(pageId) === item.id;
              const total = item.sections
                ? item.sections.reduce((n, sec) => n + sec.pages.length, 0) : 0;
              const expanded = item.sections ? secondary === item.id : undefined;
              return (
                <button key={item.id} type="button"
                  ref={item.sections ? el => { secondaryBtnRefs.current[item.id] = el; } : undefined}
                  title={item.pageId ? pageLabel({ id: item.pageId })
                    : `${item.label}（共 ${total} 页，${expanded ? '点击收起' : '点击展开'}）`}
                  aria-label={item.pageId ? pageLabel({ id: item.pageId })
                    : `${item.label}，共 ${total} 页，${expanded ? '收起' : '展开'}二级栏`}
                  aria-haspopup={item.sections ? 'true' : undefined}
                  aria-expanded={expanded}
                  aria-controls={item.sections ? 'rail-secondary' : undefined}
                  className={`rail-item nav-item${active ? ' active' : ''}${expanded ? ' expanded' : ''}`}
                  aria-current={item.pageId && active ? 'page' : undefined}
                  onClick={() => {
                    if (item.pageId) { setSecondary(null); navigate(item.pageId); }
                    else setSecondary(v => (v === item.id ? null : item.id));
                  }}>
                  <Icon name={item.icon} size={21} strokeWidth={1.7} />
                  <span className="rail-label" aria-hidden="true">{item.label}</span>
                  {item.sections ? (
                    <span className="rail-count" aria-hidden="true">{total}</span>
                  ) : null}
                </button>
              );
            })}
            <div className="rail-spacer" aria-hidden="true" />
          </nav>
          {/* 移动端抽屉：全部页面全名横排（桌面隐藏） */}
          <nav className="drawer-nav" ref={navRef} aria-label="全部页面">
            {visibleGroups.map(({ domain, pages }) => (
              <div key={domain.id} className="rail-group" role="group" aria-label={domain.label}>
                <div className="drawer-group-label" aria-hidden="true">
                  <span>{domain.label}</span>
                  <span className="drawer-group-count">{pages.length}</span>
                </div>
                {pages.map(({ entry }) => (
                  <button key={entry.id} type="button" title={pageLabel(entry)}
                    aria-label={pageLabel(entry)}
                    className={`drawer-item${entry.id === pageId ? ' active' : ''}`}
                    aria-current={entry.id === pageId ? 'page' : undefined}
                    onClick={() => { setMobileOpen(false); navigate(entry.id); }}>
                    <Icon name={entry.icon} size={19} strokeWidth={1.7} />
                    <span aria-hidden="true">{pageLabel(entry)}</span>
                  </button>
                ))}
              </div>
            ))}
          </nav>
        </aside>

        {secondaryItem ? (
          <>
            <button type="button" className="secondary-scrim" aria-label="关闭二级栏"
              onClick={() => setSecondary(null)} />
            <nav id="rail-secondary" ref={secondaryRef} className="rail-secondary"
              aria-label={`${secondaryItem.label}二级导航，共 ${secondaryTotal} 页`}>
              <div className="rail-secondary-head">
                <h2>{secondaryItem.label}<span className="rail-secondary-total">共 {secondaryTotal} 项</span></h2>
                <IconBtn icon="x" label={`关闭${secondaryItem.label}二级栏`} plain
                  className="rail-secondary-close"
                  onClick={() => {
                    setSecondary(null);
                    secondaryBtnRefs.current[secondaryItem.id]?.focus();
                  }} />
              </div>
              <p className="rail-secondary-hint">全部展开 · 再点左侧收起</p>
              <div className="rail-secondary-scroll">
                {secondaryItem.sections.map(sec => (
                  <div key={sec.label} className="rail-secondary-group" role="group"
                    aria-label={`${sec.label}，共 ${sec.pages.length} 页`}>
                    <div className="rail-secondary-label" aria-hidden="true">
                      <span>{sec.label}</span>
                      <span className="rail-secondary-count">{sec.pages.length}</span>
                    </div>
                    {sec.pages.map(pid => {
                      const entry = IA_PAGE_MAP.get(pid);
                      return (
                        <button key={pid} type="button"
                          className={`rail-secondary-item${pid === pageId ? ' active' : ''}`}
                          aria-current={pid === pageId ? 'page' : undefined}
                          onClick={() => navigate(pid)}>
                          <Icon name={entry?.icon || 'grid'} size={18} strokeWidth={1.7} />
                          <span>{pageLabel({ id: pid })}</span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </nav>
          </>
        ) : null}

        <main className="app-content" id="main-content" ref={mainRef} tabIndex={-1}
          aria-label={page ? `${currentLabel}页面内容` : '页面内容'}>
          <div className="app-content-inner">{children}</div>
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        pages={visiblePages}
        actions={paletteActions}
        currentPageId={pageId}
        onNavigate={id => navigate(id)}
      />
      <ShortcutsHelp open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}
