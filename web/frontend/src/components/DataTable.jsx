import {
  useCallback, useEffect, useMemo, useRef, useState
} from 'react';
import { Icon } from './icons.jsx';

/**
 * DataTable v2（自写，借鉴 ProTable / Carbon / Primer 表格规范的交互模式）。
 *
 * 向后兼容 v1 Table props：columns / rows / rowKey / loading / emptyTitle /
 * emptyDescription / emptyAction / actions / actionsLabel / actionsWidth /
 * fixedLayout / pagination / selection / onRowClick。
 *
 * 新增可选 props：
 * - id：列显隐持久化键（缺省按 当前页 + 列 key 派生）；密度为全局偏好。
 * - tableTools：显示「列设置 / 密度」工具行（默认关，避免小表视觉回归；
 *   ResourcePage 默认开）。toolbarExtra 节点渲染在工具行左侧。
 * - sortable（默认开——全仓调用方均未显式传 sortable，改 opt-in 会大面积
 *   关掉现有排序，故保持默认；列级 col.sortable=false 关、=true 显式开）：
 *   表头点击 asc→desc→无。
 *   sort={key,dir} + onSortChange 为受控模式，此时不本地重排（服务端排序）；
 *   不传 sort 则内部排序当前 rows。col.sortValue(row) 自定义排序值。
 * - stickyFirstColumn：首个数据列粘性（有选择列时选择列一并粘性）。
 * - maxHeight：表体滚动区高度，粘性表头据此生效；虚拟滚动默认 560。
 * - bulkActions=[{label,icon,danger,disabled,onClick(selectedIds,selectedRows)}]：
 *   有选中行时表格上方出现批量条（已选数 / 动作 / 清除）。selection.onClear
 *   或 selection.bulkBar=true 也可单独开启批量条。
 * - virtual='auto'|true|false（默认 auto）：rows>virtualThreshold(200) 且
 *   超出当前分页页大小（或无分页）时内部窗口化渲染（见下方性能说明）。
 *   正常分页（rows<=pageSize<=200）不受影响。density='comfortable'|'compact'
 *   受控密度 + onDensityChange；不传则读全局偏好。
 * - ariaLabel：表格无障碍名。emptyIcon：空态图标。
 *
 * 列定义扩展：col.numeric / col.type='number'|'bytes' → 右对齐 tabular-nums；
 * col.hideable=false 不可隐藏；col.hidden 默认隐藏（无本地偏好时）；
 * col.title(row) 截断时的悬停全文；col.ellipsis 长文本截断 + title。
 *
 * 1000 行性能：正常分页只渲染一页；实际行数 >200 且超出页大小时自动
 * 窗口化（接口一次回大批行 / 页大小调大都不全渲染）——滚动容器
 * 定高，依据 scrollTop + 实测行高只渲染可视区 ±8 行，上下用 spacer 行撑高，
 * DOM 行数恒定 ~30，滚动不卡；虚拟模式下单元格单行截断保证行高均匀，
 * 粘性首列/操作列与横滚照常工作。
 */

const DENSITY_KEY = 'panghusec-table-density';
const COLS_PREFIX = 'panghusec-table-cols:';

function readStore(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch { return fallback; }
}
function writeStore(key, value) {
  try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* 隐私模式忽略 */ }
}

/* 内嵌样式（PanghuSec v4）：只用令牌变量，深色随令牌切换自动适配。
   类名全部 dt- 前缀，与 base.css 现有 .table 等并存。 */
const DT_CSS = `
/* v2 指挥台：工具条成带、批量条内嵌（不浮盖分页/末行）、行选中橙指示、分页成簇 */
.dt-shell{position:relative}
.dt-tools{display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap;
  padding:10px var(--sp-5);border-bottom:1px solid var(--hairline-2)}
.dt-tools .spacer{flex:1}
.dt-tools-cluster{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;
  padding:3px;border:1px solid var(--hairline-2);border-radius:var(--radius-pill);
  background:var(--filter-band-bg)}
.dt-tool-btn{display:inline-flex;align-items:center;gap:5px;min-height:var(--control-h-sm);padding:0 13px;
  border:1px solid transparent;border-radius:var(--radius-pill);background:transparent;
  color:var(--text-2);font-size:var(--fs-sm);font-weight:550}
.dt-tool-btn{transition:background var(--dur-fast),color var(--dur-fast)}
.dt-tool-btn:hover{background:var(--brand-soft);color:var(--brand);border-color:var(--brand)}
.dt-tool-btn:active{background:var(--surface-active)}
.dt-tool-btn:focus-visible,.dt-sort-btn:focus-visible,.dt-page-btn:focus-visible,
.dt-bulk button:focus-visible,.dt-menu-item:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.dt-menu-wrap{position:relative}
.dt-menu{position:fixed;z-index:60;min-width:208px;max-width:min(300px,calc(100vw - 24px));
  max-height:min(320px,calc(100dvh - 24px));overflow:auto;overscroll-behavior:contain;
  background:var(--surface);border:1px solid var(--deck-line);border-radius:var(--radius-xl);
  box-shadow:var(--shadow);padding:6px 6px 14px;animation:pop-in .15s ease;
  -webkit-mask-image:linear-gradient(180deg,#000 calc(100% - 18px),transparent);
  mask-image:linear-gradient(180deg,#000 calc(100% - 18px),transparent)}
.dt-menu[data-pos=false]{opacity:0;pointer-events:none}
.dt-menu-title{font-size:var(--fs-xs);font-weight:650;color:var(--text-3);padding:6px 8px 4px}
.dt-menu-item{display:flex;align-items:center;gap:9px;width:100%;min-height:36px;padding:7px 10px;border:0;border-radius:var(--radius-sm);
  background:none;color:var(--text);font-size:var(--fs-sm);line-height:1.35;text-align:left;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
  transition:background var(--dur-fast),color var(--dur-fast)}
.dt-menu-item:hover:not(:disabled){background:var(--brand-soft)}
.dt-menu-item:active:not(:disabled){background:var(--surface-active)}
.dt-menu-item:disabled{opacity:.45;cursor:not-allowed}
.dt-menu-item input[type=checkbox]{width:15px;height:15px;accent-color:var(--orange);margin:0;flex:none}
.dt-menu-foot{display:flex;gap:6px;border-top:1px solid var(--hairline-2);margin-top:6px;padding:8px 8px 2px}
.dt-bulk{position:static;display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap;margin:10px var(--sp-5);
  padding:8px 8px 8px 16px;border:1px solid var(--deck-line);
  border-radius:var(--radius-pill);box-shadow:var(--shadow-sm);
  background:var(--row-selected-bg);color:var(--text);font-size:var(--fs-sm)}
.dt-bulk .dt-tool-btn{background:var(--surface);border-color:var(--hairline)}
.dt-bulk-count{font-weight:700;display:inline-flex;align-items:center;gap:7px}
.dt-bulk-count::before{content:'';width:7px;height:7px;border-radius:50%;
  background:var(--accent-grad);box-shadow:0 0 0 3px var(--accent-soft)}
.dt-bulk .spacer{flex:1}
.dt-wrap{overflow:auto;--dt-sticky-bg:var(--surface);scrollbar-gutter:stable;overscroll-behavior:contain}
.dt-wrap .table thead th{position:sticky;top:0;z-index:3;background:var(--dt-sticky-bg)}
.dt-wrap .table th.col-actions{z-index:4;background:var(--dt-sticky-bg)}
.dt-sticky-first{position:sticky;z-index:2;background:var(--dt-sticky-bg);
  box-shadow:8px 0 12px -10px rgba(10,31,68,.22)}
thead .dt-sticky-first{background:var(--dt-sticky-bg);z-index:5}
tbody tr:hover td.dt-sticky-first{background:var(--row-hover)}
tbody tr.dt-row td:first-child{box-shadow:inset 3px 0 0 transparent;transition:box-shadow var(--dur-fast)}
tbody tr.dt-row:hover td:first-child{box-shadow:inset 3px 0 0 var(--deck-line)}
tbody tr.dt-selected td{background:var(--row-selected-bg)}
.table tbody tr.dt-selected:hover td{background:var(--row-selected-bg)}
tbody tr.dt-selected td:first-child{box-shadow:inset 3px 0 0 var(--row-accent)}
tbody tr.dt-selected td.dt-sticky-first,tbody tr.dt-selected td.col-actions{background:var(--row-selected-bg)}
.dt-cell-primary{font-weight:600;color:var(--text)}
.dt-compact .table td{padding:6px 12px}
.dt-compact .table th{padding:7px 12px}
thead th.dt-sorted{color:var(--text);box-shadow:inset 0 -2px 0 var(--orange)}
.dt-num{text-align:right !important;font-variant-numeric:tabular-nums}
.dt-sort-btn{display:inline-flex;align-items:center;gap:4px;border:0;background:none;padding:3px 6px;margin:-3px -6px;
  font:inherit;color:inherit;cursor:pointer;border-radius:var(--radius-sm);
  transition:background var(--dur-fast),color var(--dur-fast)}
.dt-sort-btn:hover{color:var(--text);background:var(--surface-hover)}
.dt-sort-btn:active{background:var(--surface-active)}
.dt-sort-arrow{display:inline-grid;place-items:center;color:var(--orange);width:13px}
.dt-sort-arrow.dt-sort-idle{color:var(--text-3);opacity:0;transition:opacity var(--dur-fast)}
.dt-sort-btn:hover .dt-sort-arrow.dt-sort-idle,.dt-sort-btn:focus-visible .dt-sort-arrow.dt-sort-idle{opacity:.55}
.dt-sort-arrow svg{transition:transform .12s}
.dt-sort-arrow.desc svg{transform:rotate(180deg)}
.dt-check{width:17px;height:17px;accent-color:var(--orange);margin:0;vertical-align:middle;cursor:pointer}
.dt-check:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.dt-virtual .table td{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:360px}
.dt-virtual .table td.col-actions{overflow:visible;max-width:none}
.dt-spacer td{padding:0 !important;border-bottom:0 !important}
.dt-loading-dim{opacity:.55;pointer-events:none}
.dt-skel-bar{height:16px;border-radius:var(--radius-sm);
  background:linear-gradient(90deg,var(--surface-2) 25%,var(--surface-hover) 50%,var(--surface-2) 75%);
  background-size:200% 100%;animation:dt-shimmer 1.3s infinite}
@keyframes dt-shimmer{to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){.dt-skel-bar{animation:none}}
.dt-empty{padding:44px var(--sp-5) 48px;text-align:center;color:var(--text-2);
  display:flex;flex-direction:column;align-items:center;gap:var(--sp-2)}
.dt-empty h3{font-size:var(--fs-body);color:var(--text);margin:0}
.dt-empty p{font-size:var(--fs-sm);max-width:440px;margin:0;line-height:1.65}
.dt-empty .dt-empty-orbit{position:relative;width:76px;height:76px;margin-bottom:var(--sp-2);
  border:1px dashed var(--state-orbit);border-radius:50%;display:grid;place-items:center}
.dt-empty .dt-empty-orbit::after{content:'';position:absolute;inset:9px;border-radius:50%;
  border:1px solid var(--state-ring)}
.dt-empty .dt-empty-icon{color:var(--accent);width:46px;height:46px;
  border-radius:50%;background:var(--accent-soft);display:grid;place-items:center;position:relative;z-index:1}
.dt-pagination{display:flex;align-items:center;gap:var(--sp-3);flex-wrap:wrap;
  padding:12px var(--sp-5);border-top:1px solid var(--hairline-2);
  font-size:var(--fs-sm);color:var(--text-2);font-variant-numeric:tabular-nums}
.dt-pagination .spacer{flex:1}
.dt-page-total{display:inline-flex;align-items:center;gap:7px;padding:5px 12px;
  border:1px solid var(--hairline-2);border-radius:var(--radius-pill);background:var(--filter-band-bg)}
.dt-page-total::before{content:'';width:6px;height:6px;border-radius:50%;background:var(--orange)}
.dt-page-cluster{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;
  padding:3px;border:1px solid var(--hairline-2);border-radius:var(--radius-pill);
  background:var(--filter-band-bg)}
.dt-page-btn{min-width:var(--control-h-sm);min-height:var(--control-h-sm);padding:0 9px;
  display:inline-grid;place-items:center;border:1px solid transparent;border-radius:var(--radius-pill);
  background:transparent;color:var(--text-2);font-size:var(--fs-sm)}
.dt-page-btn{transition:background var(--dur-fast),color var(--dur-fast)}
.dt-page-btn:hover:not(:disabled){background:var(--brand-soft);color:var(--brand)}
.dt-page-btn:active:not(:disabled){background:var(--surface-active)}
.dt-page-btn:disabled{opacity:.45;cursor:not-allowed}
.dt-page-btn[aria-current=page]{background:var(--accent-grad);color:var(--accent-ink);font-weight:650;box-shadow:var(--shadow-accent)}
.dt-page-ellipsis{padding:0 2px;color:var(--text-3)}
.dt-page-size{display:inline-flex;align-items:center;gap:4px}
.dt-page-size select{min-height:var(--control-h-sm);padding:2px 26px 2px 10px;width:auto;
  appearance:none;-webkit-appearance:none;
  background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%235d6e8f' stroke-width='2.2' stroke-linecap='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
  background-repeat:no-repeat;background-position:right 8px center;
  border:1px solid var(--hairline);border-radius:var(--radius-sm);
  background:var(--surface);color:var(--text);font:inherit;font-size:var(--fs-sm)}
.dt-jump{display:inline-flex;align-items:center;gap:4px}
.dt-jump input{width:52px;min-height:var(--control-h-sm);padding:2px 6px;text-align:center;
  border:1px solid var(--hairline);border-radius:var(--radius-sm);
  background:var(--surface);color:var(--text);font:inherit;font-size:var(--fs-sm)}
.dt-jump input:focus,.dt-page-size select:focus{outline:none;border-color:var(--focus);box-shadow:var(--focus-ring)}
@media (max-width:900px){.dt-tools{padding-inline:var(--sp-4)}
.dt-bulk{margin-inline:var(--sp-4);border-radius:var(--radius-xl)}
.dt-pagination{padding-inline:var(--sp-4)}
.dt-page-cluster{border-radius:var(--radius-xl)}}
`;
let dtStyleInjected = false;
function ensureDtStyle() {
  if (dtStyleInjected || typeof document === 'undefined') return;
  dtStyleInjected = true;
  if (document.getElementById('panghusec-datatable')) return;
  const el = document.createElement('style');
  el.id = 'panghusec-datatable';
  el.textContent = DT_CSS;
  document.head.appendChild(el);
}

/* ================= 分页器 ================= */
export function Pagination({
  page, pageSize, total, onPage, onPageSize,
  // totalKnown=false：接口未给总数，total 只是本页条数兜底，
  // 文案标「本页 N 条」禁止冒充「共 N 条」（计数口径 N2/C2）。
  totalKnown = true, pageCount,
  pageSizeOptions = [10, 20, 50, 100], showSizeChanger = true, showQuickJumper = false
}) {
  ensureDtStyle();
  const pages = Math.max(1, Math.ceil((total || 0) / pageSize));
  const current = Math.min(Math.max(1, page || 1), pages);
  const from = total ? (current - 1) * pageSize + 1 : 0;
  const to = Math.min(total || 0, current * pageSize);
  const [jump, setJump] = useState('');

  const windowPages = useMemo(() => {
    if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
    const set = new Set([1, 2, current - 1, current, current + 1, pages - 1, pages]);
    const list = [...set].filter(p => p >= 1 && p <= pages).sort((a, b) => a - b);
    const out = [];
    list.forEach((p, i) => {
      if (i > 0 && p - list[i - 1] > 1) out.push(`…${p}`);
      out.push(p);
    });
    return out;
  }, [pages, current]);

  const go = p => onPage?.(Math.min(pages, Math.max(1, p)));
  if (!total && !(pageCount > 0)) return null; // 空表不显示分页（报告 2.1）
  return (
    <nav className="dt-pagination" aria-label="分页">
      <span className="dt-page-total">{totalKnown
        ? `共 ${total ?? 0} 条${total ? `，显示 ${from}–${to}` : ''}`
        : `本页 ${pageCount ?? total ?? 0} 条（总数未知）`}</span>
      <span className="spacer" />
      <span className="dt-page-cluster">
      {showSizeChanger && onPageSize ? (
        <label className="dt-page-size">每页
          <select aria-label="每页条数" value={pageSize}
            onChange={e => onPageSize(Number(e.target.value))}>
            {[...new Set([...pageSizeOptions, pageSize])].sort((a, b) => a - b)
              .map(n => <option key={n} value={n}>{n}</option>)}
          </select>
          条
        </label>
      ) : null}
      <button type="button" className="dt-page-btn" aria-label="上一页"
        disabled={current <= 1} onClick={() => go(current - 1)}>
        <Icon name="chevronLeft" size={15} />
      </button>
      {windowPages.map(p => (typeof p === 'string'
        ? <span key={p} className="dt-page-ellipsis" aria-hidden="true">…</span>
        : (
          <button key={p} type="button" className="dt-page-btn"
            aria-label={`第 ${p} 页`} aria-current={p === current ? 'page' : undefined}
            onClick={() => go(p)}>{p}</button>
        )))}
      <button type="button" className="dt-page-btn" aria-label="下一页"
        disabled={current >= pages} onClick={() => go(current + 1)}>
        <Icon name="chevronRight" size={15} />
      </button>
      {showQuickJumper ? (
        <span className="dt-jump">跳至
          <input aria-label="跳转页码" inputMode="numeric" value={jump}
            onChange={e => setJump(e.target.value.replace(/[^\d]/g, ''))}
            onKeyDown={e => {
              if (e.key === 'Enter' && jump) { go(Number(jump)); setJump(''); }
            }} />
          页
        </span>
      ) : null}
      </span>
    </nav>
  );
}

/* ================= 排序比较 ================= */
const collator = typeof Intl !== 'undefined'
  ? new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' }) : null;

function compareValues(a, b) {
  const aEmpty = a === null || a === undefined || a === '';
  const bEmpty = b === null || b === undefined || b === '';
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1; // 空值恒排最后（与方向无关，调用方处理）
  if (bEmpty) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  const da = Date.parse(a); const db = Date.parse(b);
  const dateLike = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v);
  if (dateLike(a) && dateLike(b) && !Number.isNaN(da) && !Number.isNaN(db)) return da - db;
  const na = Number(a); const nb = Number(b);
  if (typeof a !== 'object' && typeof b !== 'object'
    && String(a).trim() !== '' && String(b).trim() !== ''
    && !Number.isNaN(na) && !Number.isNaN(nb)
    && /^[-+]?[\d.,]+%?$/.test(String(a).trim()) && /^[-+]?[\d.,]+%?$/.test(String(b).trim())) {
    return na - nb;
  }
  return collator ? collator.compare(String(a), String(b)) : String(a).localeCompare(String(b));
}

/** 按列定义稳定排序（空值恒末尾）；ResourcePage 客户端排序复用。 */
export function sortRows(rows, col, dir) {
  if (!col || !dir) return rows;
  const valueOf = row => (col.sortValue ? col.sortValue(row)
    : typeof col.value === 'function' ? col.value(row) : row?.[col.key]);
  const sign = dir === 'desc' ? -1 : 1;
  return rows
    .map((row, i) => [row, i])
    .sort(([ra, ia], [rb, ib]) => {
      const va = valueOf(ra); const vb = valueOf(rb);
      const aEmpty = va === null || va === undefined || va === '';
      const bEmpty = vb === null || vb === undefined || vb === '';
      if (aEmpty || bEmpty) return compareValues(va, vb) || ia - ib;
      return sign * compareValues(va, vb) || ia - ib;
    })
    .map(([row]) => row);
}

/* ================= 小型下拉菜单（列设置/密度共用） ================= */
function ToolMenu({ label, icon, children, menuLabel }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const wrapRef = useRef(null);
  const btnRef = useRef(null);
  const menuRef = useRef(null);
  // 单层原则：命令面板打开前广播关菜单
  useEffect(() => {
    const onCloseAll = () => setOpen(false);
    window.addEventListener('panghu:close-menus', onCloseAll);
    return () => window.removeEventListener('panghu:close-menus', onCloseAll);
  }, []);
  // 固定定位 + 视口翻转/钳制：右缘左开、底缘上开，绝不出屏盖分页
  useEffect(() => {
    if (!open) { setPos(null); return undefined; }
    const place = () => {
      const btn = btnRef.current; const menu = menuRef.current;
      if (!btn || !menu) return;
      const rect = btn.getBoundingClientRect();
      const menuW = menu.offsetWidth;
      const menuH = Math.min(menu.scrollHeight, window.innerHeight - 24, 320);
      let left = rect.right - menuW;
      left = Math.max(12, Math.min(left, window.innerWidth - menuW - 12));
      const flipY = window.innerHeight - rect.bottom < menuH + 12 && rect.top > menuH + 12;
      const top = flipY ? rect.top - menuH - 6 : rect.bottom + 6;
      setPos({ left, top: Math.max(12, Math.min(top, window.innerHeight - menuH - 12)), flipY });
    };
    const raf = requestAnimationFrame(place);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);
  const pendingFocus = useRef(false);
  const focusables = () => [...(wrapRef.current?.querySelectorAll(
    '.dt-menu input:not(:disabled), .dt-menu button:not(:disabled)') || [])];
  useEffect(() => {
    if (!open || !pendingFocus.current) return undefined;
    pendingFocus.current = false;
    const raf = requestAnimationFrame(() => focusables()[0]?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open]);
  const onWrapKeyDown = e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { pendingFocus.current = true; setOpen(true); return; }
      const items = focusables();
      if (!items.length) return;
      const idx = items.indexOf(document.activeElement);
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      items[idx < 0 ? 0 : (idx + delta + items.length) % items.length].focus();
    } else if (e.key === 'Home' && open) {
      e.preventDefault(); focusables()[0]?.focus();
    } else if (e.key === 'End' && open) {
      e.preventDefault(); const items = focusables(); items[items.length - 1]?.focus();
    }
  };
  useEffect(() => {
    if (!open) return undefined;
    const onDoc = e => { if (!wrapRef.current?.contains(e.target)) setOpen(false); };
    const onKey = e => {
      if (e.key === 'Escape') { setOpen(false); btnRef.current?.focus(); }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open ]);
  return (
    <span className="dt-menu-wrap" ref={wrapRef} onKeyDown={onWrapKeyDown}>
      <button type="button" ref={btnRef} className="dt-tool-btn"
        aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen(v => !v)}>
        <Icon name={icon} size={15} />{label}
        <Icon name="chevronDown" size={13} />
      </button>
      {open ? (
        <div className="dt-menu" role="menu" ref={menuRef}
          data-pos={pos ? 'true' : 'false'} data-flip={pos?.flipY ? 'up' : 'down'}
          style={pos ? { left: pos.left, top: pos.top } : undefined}
          aria-label={menuLabel || label}>
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </span>
  );
}

/* ================= DataTable ================= */
export function DataTable({
  columns = [], rows = [], rowKey, loading,
  emptyTitle = '暂无数据', emptyDescription, emptyAction, emptyIcon = 'inbox',
  actions, actionsLabel = '操作', actionsWidth, fixedLayout = false,
  pagination, selection, onRowClick,
  id, tableTools = false, toolbarExtra,
  sortable = true, sort, onSortChange,
  stickyFirstColumn = false, maxHeight,
  bulkActions, virtual = 'auto', virtualThreshold = 200,
  density: densityProp, onDensityChange, ariaLabel
}) {
  ensureDtStyle();
  const keyOf = useCallback(
    row => (typeof rowKey === 'function' ? rowKey(row) : row?.[rowKey || 'id'] ?? row?.key),
    [rowKey]
  );
  const safeRows = rows || [];

  /* ---- 密度（全局偏好，可受控） ---- */
  const [densityInner, setDensityInner] = useState(
    () => (readStore(DENSITY_KEY, 'comfortable') === 'compact' ? 'compact' : 'comfortable')
  );
  const density = densityProp || densityInner;
  const setDensity = useCallback(next => {
    if (!densityProp) { setDensityInner(next); writeStore(DENSITY_KEY, next); }
    onDensityChange?.(next);
  }, [densityProp, onDensityChange]);

  /* ---- 列显隐（按表 id 持久化） ---- */
  const colKeysSig = columns.map(c => c.key).join(',');
  const tableId = id || `${typeof window !== 'undefined'
    ? window.location.hash.replace(/^#\//, '').split('?')[0] : 'table'}:${colKeysSig}`;
  const [hiddenKeys, setHiddenKeys] = useState(() => {
    const stored = readStore(COLS_PREFIX + tableId, null);
    if (Array.isArray(stored)) return new Set(stored);
    return new Set(columns.filter(c => c.hidden).map(c => c.key));
  });
  // id 变化（同组件切换资源）时重读该表偏好
  const lastTableId = useRef(tableId);
  useEffect(() => {
    if (lastTableId.current === tableId) return;
    lastTableId.current = tableId;
    const stored = readStore(COLS_PREFIX + tableId, null);
    setHiddenKeys(new Set(Array.isArray(stored)
      ? stored : columns.filter(c => c.hidden).map(c => c.key)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tableId]);

  const visibleColumns = useMemo(() => {
    const vis = columns.filter(c => c.hideable === false || !hiddenKeys.has(c.key));
    return vis.length ? vis : columns.slice(0, 1); // 存储损坏时至少留一列
  }, [columns, hiddenKeys]);

  const toggleColumn = useCallback((key, show) => {
    setHiddenKeys(prev => {
      const next = new Set(prev);
      if (show) next.delete(key); else next.add(key);
      writeStore(COLS_PREFIX + tableId, [...next]);
      return next;
    });
  }, [tableId]);
  const resetColumns = useCallback(() => {
    const next = new Set(columns.filter(c => c.hidden).map(c => c.key));
    setHiddenKeys(next);
    writeStore(COLS_PREFIX + tableId, [...next]);
  }, [columns, tableId]);

  /* ---- 排序（受控=服务端；非受控=本地当前 rows） ---- */
  const [sortInner, setSortInner] = useState(null);
  const activeSort = sort !== undefined ? sort : sortInner;
  const toggleSort = useCallback(col => {
    let next;
    if (!activeSort || activeSort.key !== col.key) next = { key: col.key, dir: 'asc' };
    else if (activeSort.dir === 'asc') next = { key: col.key, dir: 'desc' };
    else next = null;
    if (sort === undefined) setSortInner(next);
    onSortChange?.(next);
  }, [activeSort, sort, onSortChange]);

  const sortedRows = useMemo(() => {
    if (!activeSort || sort !== undefined) return safeRows; // 受控模式父级已排序
    const col = columns.find(c => c.key === activeSort.key);
    return col ? sortRows(safeRows, col, activeSort.dir) : safeRows;
  }, [safeRows, activeSort, sort, columns]);

  /* ---- 选择 ---- */
  const selected = selection?.selected;
  const selectedCount = selected ? selected.size : 0;
  const pageKeys = useMemo(() => sortedRows.map(keyOf), [sortedRows, keyOf]);
  const allChecked = Boolean(selection && sortedRows.length
    && pageKeys.every(k => selected.has(k)));
  const someChecked = Boolean(selection && !allChecked
    && pageKeys.some(k => selected.has(k)));
  const headCheckRef = useRef(null);
  useEffect(() => {
    if (headCheckRef.current) headCheckRef.current.indeterminate = someChecked;
  }, [someChecked]);
  const lastCheckIndex = useRef(null);
  const shiftRef = useRef(false);
  const handleToggle = useCallback((row, index, checked, shiftKey) => {
    if (shiftKey && lastCheckIndex.current !== null && selection) {
      const [a, b] = [Math.min(lastCheckIndex.current, index),
        Math.max(lastCheckIndex.current, index)];
      for (let i = a; i <= b; i += 1) selection.onToggle(sortedRows[i], checked);
    } else {
      selection?.onToggle(row, checked);
    }
    lastCheckIndex.current = index;
  }, [selection, sortedRows]);
  const clearSelection = useCallback(() => {
    if (selection?.onClear) selection.onClear();
    else selection?.onToggleAll(false);
  }, [selection]);
  const showBulkBar = Boolean(selection && selectedCount > 0
    && (bulkActions?.length || selection.onClear || selection.bulkBar));
  const selectedRows = useMemo(
    () => (selected ? sortedRows.filter(r => selected.has(keyOf(r))) : []),
    [sortedRows, selected, keyOf]
  );

  /* ---- 虚拟滚动（大表窗口化） ----
   * 此前有 pagination 就禁用：漏洞表接口一次回 1000 行时全渲染，
   * 首屏 ~5.2s。现按实际行数判定——超过阈值且超出页大小即窗口化；
   * 正常分页 rows<=pageSize（<=100）永不触发，行为不变。 */
  const pageSizeCap = pagination ? Number(pagination.pageSize) || 0 : 0;
  const virtualEnabled = virtual !== false
    && sortedRows.length > virtualThreshold
    && sortedRows.length > pageSizeCap;
  const wrapRef = useRef(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [rowHeight, setRowHeight] = useState(density === 'compact' ? 33 : 41);
  const scrollRaf = useRef(0);
  const onScroll = useCallback(() => {
    if (scrollRaf.current) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0;
      setScrollTop(wrapRef.current?.scrollTop || 0);
    });
  }, []);
  useEffect(() => () => cancelAnimationFrame(scrollRaf.current), []);
  const viewportH = typeof maxHeight === 'number' ? maxHeight : 560;
  // overscan 2：每帧只挂载可视区 ±2 行；8/4 时 1000 行滚动扫掠在
  // 并行负载下超阈值（12.6s/10.8s），2 仍留快速滚动缓冲。
  const overscan = 2;
  let rangeStart = 0; let rangeEnd = sortedRows.length;
  if (virtualEnabled) {
    const visibleCount = Math.ceil(viewportH / rowHeight) + overscan * 2;
    rangeStart = Math.max(0, Math.min(
      Math.floor(scrollTop / rowHeight) - overscan,
      Math.max(0, sortedRows.length - visibleCount)
    ));
    rangeEnd = Math.min(sortedRows.length, rangeStart + visibleCount);
  }
  const renderedRows = virtualEnabled ? sortedRows.slice(rangeStart, rangeEnd) : sortedRows;
  // 实测行高校准 spacer：每个（密度+可见列集）只校准一次，校准后行高
  // 锁定为实测值（见 tr style）。此前每次渲染都量窗口首行：行高随内容
  // 变化时 rowHeight→rangeStart→首行→rowHeight 振荡，触发 React
  // Maximum update depth 崩溃（漏洞表 1000 行滚动实测）。
  const measureKey = `${density}|${visibleColumns.map(c => c.key).join(',')}`;
  const measuredKeyRef = useRef(null);
  const rowHeightLocked = virtualEnabled && measuredKeyRef.current === measureKey;
  const firstRowRef = useCallback(node => {
    if (node && virtualEnabled && measuredKeyRef.current !== measureKey) {
      const h = node.getBoundingClientRect().height;
      if (h > 0) {
        measuredKeyRef.current = measureKey;
        if (Math.abs(h - rowHeight) > 1) setRowHeight(h);
      }
    }
  }, [virtualEnabled, measureKey, rowHeight]);

  const colSpan = visibleColumns.length + (selection ? 1 : 0) + (actions ? 1 : 0);
  const isNumeric = col => col.numeric || col.type === 'number' || col.type === 'bytes'
    || col.type === 'money' || col.type === 'percent';
  const firstColLeft = selection ? 36 : 0;

  const renderCell = (col, row, index) => {
    const content = col.render ? col.render(row, index) : row?.[col.key] ?? '—';
    if (!col.ellipsis) return content;
    const title = col.title ? col.title(row)
      : typeof content === 'string' ? content
        : typeof row?.[col.key] === 'string' ? row[col.key] : undefined;
    return (
      <span className="ellipsis" style={{ display: 'block' }} title={title}>{content}</span>
    );
  };

  return (
    <div className={`dt-shell${density === 'compact' ? ' dt-compact' : ''}`}>
      {tableTools ? (
        <div className="dt-tools">
          {toolbarExtra}
          <span className="spacer" />
          <span className="dt-tools-cluster">
          <ToolMenu label={`列设置 · ${visibleColumns.length}/${columns.length}`} icon="grid" menuLabel={`列显隐，已显示 ${visibleColumns.length} 列，共 ${columns.length} 列`}>
            {close => (
              <>
                <div className="dt-menu-title">显示列 · {visibleColumns.length}/{columns.length}</div>
                {columns.map(col => {
                  const shown = col.hideable === false || !hiddenKeys.has(col.key);
                  const isLast = shown && visibleColumns.length <= 1;
                  return (
                    <label key={col.key} className="dt-menu-item"
                      style={isLast || col.hideable === false ? { opacity: .55 } : undefined}>
                      <input type="checkbox" checked={shown}
                        disabled={isLast || col.hideable === false}
                        aria-label={`显示列 ${col.label}`}
                        onChange={e => toggleColumn(col.key, e.target.checked)} />
                      <span>{col.label}</span>
                    </label>
                  );
                })}
                <div className="dt-menu-foot">
                  <button type="button" className="dt-tool-btn"
                    onClick={() => { resetColumns(); close(); }}>恢复默认</button>
                </div>
              </>
            )}
          </ToolMenu>
          <ToolMenu label={`密度 · ${density === 'compact' ? '紧凑' : '舒适'}`} icon="menu" menuLabel="表格密度">
            {close => (
              <>
                <div className="dt-menu-title">行密度</div>
                {[['comfortable', '舒适'], ['compact', '紧凑']].map(([value, label]) => (
                  <button key={value} type="button" role="menuitemradio"
                    aria-checked={density === value} className="dt-menu-item"
                    onClick={() => { setDensity(value); close(); }}>
                    <span style={{ width: 16, display: 'inline-grid', placeItems: 'center' }}>
                      {density === value ? <Icon name="check" size={14} /> : null}
                    </span>
                    {label}
                  </button>
                ))}
              </>
            )}
          </ToolMenu>
          </span>
        </div>
      ) : null}

      {showBulkBar ? (
        <div className="dt-bulk dt-bulk-inline" role="region" aria-label="批量操作">
          <span className="dt-bulk-count">已选 {selectedCount} 项</span>
          {(bulkActions || []).map(action => (
            <button key={action.label} type="button" className="dt-tool-btn"
              disabled={action.disabled}
              style={action.danger ? { color: 'var(--danger)', borderColor: 'var(--danger)' } : undefined}
              onClick={() => action.onClick?.([...selected], selectedRows)}>
              {action.icon ? <Icon name={action.icon} size={14} /> : null}
              {action.label}
            </button>
          ))}
          <span className="spacer" />
          <button type="button" className="dt-tool-btn" onClick={clearSelection}>
            <Icon name="x" size={14} />清除选择
          </button>
        </div>
      ) : null}

      <div ref={wrapRef} onScroll={virtualEnabled ? onScroll : undefined}
        className={`table-wrap dt-wrap${virtualEnabled ? ' dt-virtual' : ''}`}
        style={maxHeight || virtualEnabled
          ? { maxHeight: maxHeight || viewportH } : undefined}
        aria-busy={loading || undefined}>
        <table className="table" aria-label={ariaLabel}
          aria-rowcount={pagination && pagination.totalKnown !== false
            ? pagination.total
            : (virtualEnabled ? sortedRows.length : undefined)}
          style={fixedLayout ? { tableLayout: 'fixed' } : undefined}>
          <thead>
            <tr>
              {selection ? (
                <th scope="col" className={`check-col${stickyFirstColumn ? ' dt-sticky-first' : ''}`}
                  style={stickyFirstColumn ? { left: 0 } : undefined}>
                  <input ref={headCheckRef} type="checkbox" className="dt-check"
                    aria-label="全选本页" checked={allChecked}
                    onChange={e => selection.onToggleAll(e.target.checked)} />
                </th>
              ) : null}
              {visibleColumns.map((col, colIndex) => {
                const canSort = sortable && col.sortable !== false;
                const isSorted = activeSort?.key === col.key;
                const sticky = stickyFirstColumn && colIndex === 0;
                return (
                  <th key={col.key} scope="col"
                    className={`${sticky ? 'dt-sticky-first ' : ''}${isSorted ? 'dt-sorted ' : ''}${isNumeric(col) ? 'dt-num' : ''}` || undefined}
                    aria-sort={canSort
                      ? (isSorted ? (activeSort.dir === 'asc' ? 'ascending' : 'descending') : 'none')
                      : undefined}
                    style={{
                      width: col.width,
                      textAlign: col.align || (isNumeric(col) ? 'right' : undefined),
                      left: sticky ? firstColLeft : undefined
                    }}>
                    {canSort ? (
                      <button type="button" className="dt-sort-btn"
                        aria-label={`按${col.label}排序${isSorted
                          ? (activeSort.dir === 'asc' ? '（当前升序）' : '（当前降序）') : ''}`}
                        onClick={() => toggleSort(col)}>
                        <span className="dt-sort-label">{col.label}</span>
                        <span className={`dt-sort-arrow${isSorted && activeSort.dir === 'desc' ? ' desc' : ''}${isSorted ? '' : ' dt-sort-idle'}`}
                          aria-hidden="true">
                          <Icon name="chevronDown" size={13} />
                        </span>
                      </button>
                    ) : col.label}
                  </th>
                );
              })}
              {actions ? (
                <th scope="col" className="col-actions" style={{ width: actionsWidth }}>
                  {actionsLabel}
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody className={loading && sortedRows.length ? 'dt-loading-dim' : undefined}>
            {virtualEnabled && rangeStart > 0 ? (
              <tr className="dt-spacer" aria-hidden="true">
                <td colSpan={colSpan} style={{ height: rangeStart * rowHeight }} />
              </tr>
            ) : null}
            {loading && !sortedRows.length
              ? Array.from({ length: 6 }, (_, i) => (
                <tr key={`skel-${i}`} aria-hidden="true">
                  {selection ? <td className="check-col"><div className="dt-skel-bar" style={{ width: 16 }} /></td> : null}
                  {visibleColumns.map((col, ci) => (
                    <td key={col.key}>
                      <div className="dt-skel-bar"
                        style={{ width: `${[72, 46, 58, 38, 64, 42][(i + ci) % 6]}%` }} />
                    </td>
                  ))}
                  {actions ? <td className="col-actions"><div className="dt-skel-bar" style={{ width: 52, marginLeft: 'auto' }} /></td> : null}
                </tr>
              ))
              : renderedRows.map((row, ri) => {
                const index = rangeStart + ri;
                const rowId = keyOf(row);
                const isSelected = Boolean(selected?.has(rowId));
                return (
                  <tr key={rowId ?? index} ref={ri === 0 ? firstRowRef : undefined}
                    aria-rowindex={virtualEnabled ? index + 1 : undefined}
                    className={`dt-row${isSelected ? ' dt-selected' : ''}`}
                    tabIndex={onRowClick ? 0 : undefined}
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                    onKeyDown={onRowClick ? e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        if (e.target === e.currentTarget) {
                          e.preventDefault(); onRowClick(row);
                        }
                      }
                    } : undefined}
                    style={{
                      ...(onRowClick ? { cursor: 'pointer' } : null),
                      // 校准后锁定行高，保证 spacer 与滚动窗口数学一致
                      ...(rowHeightLocked ? { height: rowHeight } : null)
                    }}>
                    {selection ? (
                      <td className={`check-col${stickyFirstColumn ? ' dt-sticky-first' : ''}`}
                        style={stickyFirstColumn ? { left: 0 } : undefined}
                        onClick={e => e.stopPropagation()}>
                        <input type="checkbox" className="dt-check"
                          aria-label={`选择该行（第 ${index + 1} 行）`}
                          checked={isSelected}
                          onClick={e => { shiftRef.current = e.shiftKey; }}
                          onChange={e => handleToggle(
                            row, index, e.target.checked, shiftRef.current
                          )} />
                      </td>
                    ) : null}
                    {visibleColumns.map((col, colIndex) => {
                      const sticky = stickyFirstColumn && colIndex === 0;
                      return (
                        <td key={col.key}
                          className={`${colIndex === 0 ? 'dt-cell-primary ' : ''}${col.ellipsis ? 'cell-ellipsis ' : ''}${sticky ? 'dt-sticky-first ' : ''}${isNumeric(col) ? 'dt-num' : ''}` || undefined}
                          style={{
                            textAlign: col.align || (isNumeric(col) ? 'right' : undefined),
                            left: sticky ? firstColLeft : undefined
                          }}>
                          {renderCell(col, row, index)}
                        </td>
                      );
                    })}
                    {actions ? (
                      <td className="col-actions" onClick={e => e.stopPropagation()}>
                        <span className="row-actions">{actions(row, index)}</span>
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            {virtualEnabled && rangeEnd < sortedRows.length ? (
              <tr className="dt-spacer" aria-hidden="true">
                <td colSpan={colSpan}
                  style={{ height: (sortedRows.length - rangeEnd) * rowHeight }} />
              </tr>
            ) : null}
          </tbody>
        </table>
        {!loading && !sortedRows.length ? (
          <div className="dt-empty">
            <span className="dt-empty-orbit" aria-hidden="true">
              <span className="dt-empty-icon"><Icon name={emptyIcon} size={22} strokeWidth={1.6} /></span>
            </span>
            <h3>{emptyTitle}</h3>
            {emptyDescription ? <p>{emptyDescription}</p> : null}
            {emptyAction}
          </div>
        ) : null}
      </div>
      {pagination ? <Pagination {...pagination} /> : null}
    </div>
  );
}

export default DataTable;
