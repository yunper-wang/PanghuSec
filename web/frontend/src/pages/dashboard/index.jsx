import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import {
  GaugeChart, HeatmapChart, PieChart, SankeyChart, ScatterChart
} from 'echarts/charts';
import {
  GridComponent, TooltipComponent, VisualMapComponent
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { api, errorMessage, isKnowledgeDisabledError } from '../../lib/http.js';
import { navigate } from '../../lib/router.js';
import { useAuth } from '../../lib/auth.jsx';
import { useTheme } from '../../lib/theme.js';
import {
  formatNumber, formatPercent, formatRelative, formatShare, formatTime,
  severityMeta, statusMeta
} from '../../lib/format.js';
import {
  Alert, Button, Empty, SeverityTag, SkeletonRows, StatusTag, Switch
} from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import MethodologyCoverage from '../../components/MethodologyCoverage.jsx';
import './dashboard.css';

/**
 * 仪表盘：只读聚合（契约盘点 §5 dashboard，17 个端点 / 18 个分区请求，
 * 漏洞统计按全部与待处理各请求一次）。
 * 图表版式对齐小样 dashboard-design-v26：严重度环形、任务点阵、进度环、
 * Token 热力矩阵、工具气泡、漏洞处置桑基、严重度待处理率环排行。
 * 只用折线/柱状/条形之外的图型；全部数值来自现有接口真实字段，
 * 派生值（非待处理 = 总数 − 待处理、占比、成功率）在文案中标明口径，
 * 无数据一律空状态，不造假数据。每分区独立请求、独立错误态；
 * 60 秒自动刷新可关。
 */
echarts.use([
  PieChart, SankeyChart, HeatmapChart, ScatterChart, GaugeChart,
  TooltipComponent, GridComponent, VisualMapComponent, CanvasRenderer
]);

const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];
const SECTIONS = [
  ['agentTasks', () => api.get('/agent-loop/tasks')],
  ['vulnStats', () => api.get('/vulnerabilities/stats')],
  ['openVulnStats', () => api.get('/vulnerabilities/stats', { status: 'open' })],
  ['vulnList', () => api.get('/vulnerabilities', { limit: 8, page: 1 })],
  ['batchQueues', () => api.get('/batch-tasks', { status: 'running', limit: 1 })],
  ['monitorStats', () => api.get('/monitor/stats', { top: 8 })],
  ['tokenUsage', () => api.get('/usage/tokens', { days: 7, limit: 20 })],
  ['hitlPending', () => api.get('/hitl/pending', { pageSize: 1 })],
  ['projectSummary', () => api.get('/projects/dashboard-summary', { fact_limit: 8 })],
  ['knowledgeStats', () => api.get('/knowledge/stats')],
  ['skillsStats', () => api.get('/skills/stats')],
  ['roles', () => api.get('/roles')],
  ['agents', () => api.get('/multi-agent/markdown-agents')],
  ['externalMcp', () => api.get('/external-mcp/stats')],
  ['webshell', () => api.get('/webshell/connections')],
  ['c2Listeners', () => api.get('/c2/listeners')],
  ['c2Sessions', () => api.get('/c2/sessions', { limit: 200 })],
  ['toolsConfig', () => api.get('/config/tools', { page: 1, page_size: 1, include_external: false })]
];

function asCount(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function showCount(value) {
  const n = asCount(value);
  return n === null ? '—' : formatNumber(n);
}
/** KPI 大数字：过长时紧凑显示，精确值放 title 与副文案，不丢数。 */
function compactCount(value) {
  const n = asCount(value);
  if (n === null) return '—';
  if (Math.abs(n) < 100000) return formatNumber(n);
  return new Intl.NumberFormat('zh-CN', {
    notation: 'compact', maximumFractionDigits: 1
  }).format(n);
}
function listOf(payload, ...keys) {
  if (Array.isArray(payload)) return payload;
  for (const key of keys) if (Array.isArray(payload?.[key])) return payload[key];
  return null;
}
function countOf(payload, ...keys) {
  const list = listOf(payload, ...keys);
  return list ? list.length : null;
}
function severityCount(stats, key) {
  if (!stats) return null;
  const counts = stats.by_severity || stats.bySeverity || {};
  return asCount(counts[key] ?? 0);
}
function ratioOf(numerator, denominator) {
  const n = asCount(numerator);
  const d = asCount(denominator);
  return n === null || d === null || d <= 0 ? null : n / d;
}
function truncate(text, max) {
  const s = String(text || '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/* ---------------- ECharts 基础：resize / dispose / 深色主题 ---------------- */

const PALETTES = {
  light: {
    blue: '#175cd3', blue2: '#2e90fa', teal: '#0e9384', teal2: '#12b76a',
    ink: '#101828', mut: '#667085', faint: '#98a2b3',
    line: '#eaecf0', track: '#eaecf0', surface: '#ffffff',
    sev: {
      critical: '#d92d20', high: '#dc6803', medium: '#eaaa08',
      low: '#2e90fa', info: '#98a2b3'
    },
    heat: ['#eef4ff', '#c7ddfd', '#84b8f9', '#2e6fd8', '#123a7a'],
    bubble: ['#175cd3', '#0e9384', '#2e90fa', '#12b76a', '#dc6803', '#6941c6']
  },
  dark: {
    blue: '#84b8f9', blue2: '#53b1fd', teal: '#2dd4bf', teal2: '#32d583',
    ink: '#f2f4f7', mut: '#b9c6dc', faint: '#8fa3c0',
    line: '#1e3a66', track: '#1d2939', surface: '#0c2148',
    sev: {
      critical: '#f97066', high: '#f79009', medium: '#fac515',
      low: '#53b1fd', info: '#98a2b3'
    },
    heat: ['#122c57', '#1849a9', '#2e6fd8', '#53b1fd', '#b2ddff'],
    bubble: ['#84b8f9', '#2dd4bf', '#53b1fd', '#32d583', '#f79009', '#bdb4fe']
  }
};

function chartBase(palette) {
  const reduced = typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  return {
    animation: !reduced,
    animationDuration: 900,
    animationEasing: 'cubicOut',
    textStyle: { color: palette.mut, fontFamily: 'inherit' },
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: 'rgba(16,24,40,.94)',
      borderWidth: 0,
      padding: [9, 13],
      textStyle: { color: '#fff', fontSize: 12 },
      extraCssText: 'border-radius:10px;box-shadow:0 12px 32px -12px rgba(16,24,40,.45);max-width:82vw;white-space:normal'
    }
  };
}

/** 进度环（GaugeChart）：value 为 0–100 百分比，null 时显示灰环 +「—」。 */
function ringOption(palette, { percent, color, centerText, width = 9, fontSize = 15 }) {
  const base = chartBase(palette);
  return {
    ...base,
    tooltip: { show: false },
    series: [{
      type: 'gauge',
      startAngle: 90,
      endAngle: -270,
      min: 0,
      max: 100,
      radius: '88%',
      center: ['50%', '50%'],
      progress: {
        show: true, overlap: false, roundCap: true, clip: false,
        itemStyle: { color: percent === null ? palette.faint : color }
      },
      axisLine: {
        roundCap: true,
        lineStyle: { width, color: [[1, palette.track]] }
      },
      pointer: { show: false },
      anchor: { show: false },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: { show: false },
      detail: {
        valueAnimation: true,
        formatter: () => centerText,
        color: palette.ink,
        fontSize,
        fontWeight: 700,
        offsetCenter: [0, 0]
      },
      data: [{ value: percent === null ? 0 : Math.max(0, Math.min(100, percent)) }]
    }]
  };
}

/** 环形图（PieChart）+ 中心总数字。 */
function donutOption(palette, { slices, centerText, centerSub }) {
  const base = chartBase(palette);
  const hasData = slices.some(s => (s.value || 0) > 0);
  return {
    ...base,
    tooltip: {
      ...base.tooltip,
      formatter: p => (p.data?.tooltipText || `${p.name} ${showCount(p.value)}（${p.percent}%）`)
    },
    series: [
      {
        type: 'pie',
        radius: ['62%', '86%'],
        center: ['50%', '50%'],
        label: { show: false },
        labelLine: { show: false },
        itemStyle: {
          borderColor: palette.surface, borderWidth: 2, borderRadius: 4
        },
        emphasis: { scaleSize: 3 },
        data: hasData ? slices : [{
          value: 1, name: '暂无数据',
          itemStyle: { color: palette.track },
          tooltipText: '暂无数据'
        }]
      },
      {
        type: 'pie',
        radius: [0, 0],
        center: ['50%', '50%'],
        silent: true,
        tooltip: { show: false },
        label: {
          show: true,
          position: 'center',
          formatter: centerSub ? `{v|${centerText}}\n{s|${centerSub}}` : `{v|${centerText}}`,
          rich: {
            v: { color: palette.ink, fontSize: 15, fontWeight: 700, lineHeight: 18 },
            s: { color: palette.faint, fontSize: 10, lineHeight: 13 }
          }
        },
        data: [{ value: 1 }]
      }
    ]
  };
}

/** 气泡打包布局槽位（位置仅排版，大小/颜色/标签承载数据，文案中标明）。 */
const BUBBLE_SLOTS = [
  [20, 66], [46, 74], [72, 64], [90, 78],
  [30, 30], [56, 36], [80, 28], [12, 34]
];
function bubbleOption(palette, items, { maxSize = 52, minSize = 18, insideMinSize = 44, labelFontSize = 10.5 } = {}) {
  const base = chartBase(palette);
  const max = Math.max(...items.map(i => i.value || 0), 1);
  return {
    ...base,
    tooltip: {
      ...base.tooltip,
      formatter: p => p.data?.tooltipText || p.name
    },
    grid: { left: 2, right: 2, top: 2, bottom: 2 },
    xAxis: { type: 'value', min: 0, max: 100, show: false },
    yAxis: { type: 'value', min: 0, max: 100, show: false },
    series: [{
      type: 'scatter',
      data: items.map((item, index) => {
        const [x, y] = BUBBLE_SLOTS[index % BUBBLE_SLOTS.length];
        const size = Math.max(minSize,
          Math.min(maxSize, Math.sqrt((item.value || 0) / max) * maxSize));
        const inside = size >= insideMinSize;
        return {
          label: {
            position: inside ? 'inside' : (x > 72 ? 'left' : 'right'),
            color: inside ? '#fff' : palette.mut,
            distance: inside ? 0 : 4
          },
          name: item.name,
          value: [x, y, item.value || 0],
          tooltipText: item.tooltipText,
          labelText: item.labelText,
          itemStyle: {
            color: item.color,
            opacity: 0.92,
            borderColor: palette.surface,
            borderWidth: 2,
            shadowBlur: 10,
            shadowColor: 'rgba(16,24,40,.16)'
          }
        };
      }),
      symbolSize: value => Math.max(
        minSize, Math.min(maxSize, Math.sqrt((value[2] || 0) / max) * maxSize)),
      label: {
        show: true,
        position: 'inside',
        color: '#fff',
        fontSize: labelFontSize,
        fontWeight: 650,
        lineHeight: 13,
        formatter: p => p.data.labelText || ''
      },
      emphasis: { scale: 1.08 }
    }]
  };
}

/**
 * ECharts 容器：初始化一次，option 变化（含深色主题切换）时 notMerge 更新；
 * ResizeObserver + window resize 双通道 resize，卸载时 dispose。
 */
function EChart({ option, onClick, className = '', ariaLabel }) {
  const hostRef = useRef(null);
  const chartRef = useRef(null);
  const clickRef = useRef(onClick);
  clickRef.current = onClick;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const chart = echarts.init(host, null, { renderer: 'canvas' });
    chartRef.current = chart;
    chart.on('click', params => clickRef.current?.(params));
    const resize = () => {
      if (!chart.isDisposed()) chart.resize();
    };
    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(resize) : null;
    observer?.observe(host);
    window.addEventListener('resize', resize);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', resize);
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (chart && !chart.isDisposed() && option) {
      chart.setOption(option, { notMerge: true });
      chart.resize();
    }
  }, [option]);

  return (
    <div ref={hostRef} className={`ph-chart ${className}`}
      role="img" aria-label={ariaLabel} />
  );
}

/* ---------------- 分区状态 / 面板 / KPI ---------------- */

function SectionState({ section, emptyTitle, emptyDescription, onRetry, children }) {
  if (!section || section.status === 'loading') return <SkeletonRows rows={4} />;
  if (section.status === 'error') {
    return <Empty icon="alert" title="该分区暂不可用"
      description={`数据加载失败：${section.error}。其余分区不受影响。`}
      action={onRetry ? (
        <Button size="sm" icon="refresh" onClick={onRetry}>重试该分区</Button>
      ) : null} />;
  }
  if (children === null) return <Empty title={emptyTitle || '暂无数据'} description={emptyDescription} />;
  return children;
}

/** 多分区图表（桑基 / 环排行需全部 + 待处理两份统计）：任一失败整图报错可重试。 */
function MultiSectionState({ sections, emptyTitle, emptyDescription, onRetry, children }) {
  const list = sections.filter(Boolean);
  if (!list.length || list.some(s => s.status === 'loading')) {
    return <SkeletonRows rows={4} />;
  }
  const failed = list.find(s => s.status === 'error');
  if (failed) {
    return <Empty icon="alert" title="该分区暂不可用"
      description={`数据加载失败：${failed.error}。其余分区不受影响。`}
      action={onRetry ? (
        <Button size="sm" icon="refresh" onClick={onRetry}>重试相关分区</Button>
      ) : null} />;
  }
  if (children === null) return <Empty title={emptyTitle || '暂无数据'} description={emptyDescription} />;
  return children;
}

function Panel({ icon, title, sub, extra, children, className = '' }) {
  return (
    <section className={`ph-panel ${className}`} aria-label={title}>
      <header className="ph-panel-head">
        <span className="ph-panel-icon" aria-hidden="true"><Icon name={icon} size={17} /></span>
        <span className="ph-panel-titles">
          <h2>{title}</h2>
          {sub ? <span className="ph-panel-sub">{sub}</span> : null}
        </span>
        {extra ? <span className="ph-panel-extra">{extra}</span> : null}
      </header>
      <div className="ph-panel-body">{children}</div>
    </section>
  );
}

/** KPI 卡：大数字 + 微图；整卡可点，右上角箭头按钮保键盘可达。 */
function KpiCard({ label, icon, value, valueTitle, sub, tone, onClick, loading, error, children }) {
  return (
    <article className="ph-kpi" onClick={onClick}>
      <div className="ph-kpi-lab">
        <span>{label}</span>
        <button type="button" className="ph-kpi-go" onClick={e => {
          e.stopPropagation();
          onClick?.();
        }} aria-label={`${label}，点击查看`}>
          <Icon name={icon} size={15} />
          <Icon name="arrowRight" size={13} />
        </button>
      </div>
      <div className="ph-kpi-row">
        <div className="ph-kpi-main">
          <div className={`ph-kpi-num${tone ? ` tone-${tone}` : ''}${error ? ' is-error' : ''}`}
            title={valueTitle || undefined}>
            {loading ? '…' : error ? '暂不可用' : value}
          </div>
          {sub ? <div className="ph-kpi-sub">{sub}</div> : null}
        </div>
        <div className="ph-kpi-micro">{children}</div>
      </div>
    </article>
  );
}

function MicroPlaceholder({ loading, error, text }) {
  return (
    <div className="ph-micro-empty" role="status">
      {loading ? '加载中…' : error ? '暂不可用' : text}
    </div>
  );
}

function RowLine({ title, meta, extra, onClick }) {
  const body = (
    <>
      <span className="row-line-body">
        <span className="row-line-title" title={title} style={{ display: 'block' }}>{title}</span>
        {meta ? <span className="row-line-meta" title={meta} style={{ display: 'block' }}>{meta}</span> : null}
      </span>
      {extra}
    </>
  );
  return onClick ? (
    <button type="button" className="row-line" onClick={onClick}>{body}</button>
  ) : <div className="row-line">{body}</div>;
}

export default function DashboardPage() {
  const { hasPermission } = useAuth();
  const { resolved } = useTheme();
  const palette = PALETTES[resolved === 'dark' ? 'dark' : 'light'];
  const [sections, setSections] = useState({});
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [, setNextRefreshAt] = useState(null);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    setRefreshing(true);
    setSections(prev => {
      const next = { ...prev };
      for (const [key] of SECTIONS) {
        if (!next[key] || next[key].status === 'error') next[key] = { status: 'loading' };
      }
      return next;
    });
    let anyOk = false; // BUG-18 全失败不更新「最近更新」
    await Promise.all(SECTIONS.map(async ([key, fetcher]) => {
      try {
        const data = await fetcher();
        anyOk = true;
        if (seq === seqRef.current) {
          // 知识库未启用是配置状态，不是加载失败：不计入失败分区
          const disabled = key === 'knowledgeStats' && data?.enabled === false;
          setSections(prev => ({ ...prev, [key]: disabled ? { status: 'disabled' } : { status: 'ok', data } }));
        }
      } catch (err) {
        if (seq === seqRef.current) {
          const disabled = key === 'knowledgeStats' && isKnowledgeDisabledError(err);
          setSections(prev => ({
            ...prev,
            [key]: disabled ? { status: 'disabled' } : { status: 'error', error: errorMessage(err, '请求失败') }
          }));
        }
      }
    }));
    if (seq === seqRef.current) {
      setRefreshing(false);
      if (anyOk) setUpdatedAt(new Date().toISOString());
    }
  }, []);

  const loadSection = useCallback(async key => {
    const entry = SECTIONS.find(([k]) => k === key);
    if (!entry) return;
    const seq = ++seqRef.current; // BUG-18 与全量刷新共享 seq，旧结果不覆盖重试
    setSections(prev => ({ ...prev, [key]: { status: 'loading' } }));
    try {
      const data = await entry[1]();
      if (seq !== seqRef.current) return;
      const disabled = key === 'knowledgeStats' && data?.enabled === false;
      setSections(prev => ({ ...prev, [key]: disabled ? { status: 'disabled' } : { status: 'ok', data } }));
      setUpdatedAt(new Date().toISOString());
    } catch (err) {
      if (seq !== seqRef.current) return;
      const disabled = key === 'knowledgeStats' && isKnowledgeDisabledError(err);
      setSections(prev => ({
        ...prev,
        [key]: disabled ? { status: 'disabled' } : { status: 'error', error: errorMessage(err, '请求失败') }
      }));
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!autoRefresh) { setNextRefreshAt(null); return undefined; }
    setNextRefreshAt(Date.now() + 60000);
    const timer = setInterval(() => {
      if (document.hidden) return; // BUG-24 后台不轮询
      setNextRefreshAt(Date.now() + 60000);
      load();
    }, 60000);
    // BUG-44: 回前台立即校准，不等下一个 60 秒周期。
    const onVisible = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [autoRefresh, load]);

  const data = useCallback(
    key => (sections[key]?.status === 'ok' ? sections[key].data : null), [sections]);
  const isLoading = key => !sections[key] || sections[key].status === 'loading';
  const isError = key => sections[key]?.status === 'error'; // BUG-43 错误态与真空值区分
  const failedCount = SECTIONS.filter(([key]) => sections[key]?.status === 'error').length;
  const allFailed = failedCount === SECTIONS.length;

  const monitorSummary = data('monitorStats')?.summary || {};
  const successCalls = asCount(monitorSummary.successCalls);
  const failedCalls = asCount(monitorSummary.failedCalls);
  const blockedCalls = asCount(monitorSummary.blockedCalls);
  const effectiveCalls = successCalls === null || failedCalls === null ? null : successCalls + failedCalls;
  const successRate = effectiveCalls > 0 ? successCalls / effectiveCalls : null;
  const critical = severityCount(data('vulnStats'), 'critical');
  const pendingHigh = severityCount(data('openVulnStats'), 'high');
  // 待验证计数（增强第一批）：stats.by_verification_status.pending，
  // 旧后端无此字段时为 null，不展示、不伪造。
  const pendingVerification = asCount(
    data('vulnStats')?.pending_verification
    ?? data('vulnStats')?.by_verification_status?.pending);

  const alerts = useMemo(() => {
    const list = [];
    if (critical > 0) list.push({ id: 'critical', tone: 'danger', count: critical, headline: '严重漏洞待处理', dot: 'var(--sev-critical)', text: `严重漏洞 ${showCount(critical)} 个`, detail: '点击查看待处理严重漏洞', go: () => navigate('vulnerabilities', { severity: 'critical', status: 'open' }) });
    if (pendingHigh > 0) list.push({ id: 'high', tone: 'warning', count: pendingHigh, headline: '待处理高危漏洞', dot: 'var(--sev-high)', text: `待处理高危漏洞 ${showCount(pendingHigh)} 个`, detail: '状态为待处理的高危漏洞', go: () => navigate('vulnerabilities', { severity: 'high', status: 'open' }) });
    if (pendingVerification > 0) list.push({ id: 'pending-verification', tone: 'warning', count: pendingVerification, headline: '待验证漏洞', dot: 'var(--warning)', text: `待验证漏洞 ${showCount(pendingVerification)} 个`, detail: '尚未复现确认，点击进入漏洞页按待验证筛选', go: () => navigate('vulnerabilities', { verification_status: 'pending' }) });
    const pending = asCount(data('hitlPending')?.total);
    if (pending > 0) list.push({ id: 'hitl', tone: 'warning', count: pending, headline: '人工审核待审批', dot: 'var(--warning)', text: `人工审核待审批 ${showCount(pending)} 条`, detail: '工具调用等待人工决定', go: () => navigate('security', { tab: 'hitl' }) });
    if (failedCalls > 0) list.push({ id: 'failed', tone: 'warning', count: failedCalls, headline: '工具调用失败', dot: 'var(--warning)', text: `工具调用失败 ${showCount(failedCalls)} 次`, detail: '点击查看工具调用监控', go: () => navigate('mcp', { tab: 'monitor' }) });
    const mcpTotal = asCount(data('externalMcp')?.total);
    const mcpConnected = asCount(data('externalMcp')?.connected);
    if (mcpTotal !== null && mcpConnected !== null && mcpTotal > mcpConnected) {
      list.push({ id: 'mcp', tone: 'info', count: mcpTotal - mcpConnected, headline: '外部 MCP 未连接', dot: 'var(--info)', text: `外部 MCP 有 ${showCount(mcpTotal - mcpConnected)} 个未连接`, detail: `已连接 ${showCount(mcpConnected)} / ${showCount(mcpTotal)}`, go: () => navigate('mcp', { tab: 'management' }) });
    }
    return list;
  }, [data, critical, pendingHigh, pendingVerification, failedCalls]);

  const capabilities = [
    { id: 'tools', icon: 'terminal', section: 'toolsConfig', label: '可用工具', value: data('toolsConfig')?.total, go: () => navigate('mcp', { tab: 'management' }) },
    sections.knowledgeStats?.status === 'disabled'
      ? { id: 'knowledge', icon: 'book', label: '知识条目', valueText: '未启用', go: () => navigate('settings', { section: 'knowledge' }) }
      : { id: 'knowledge', icon: 'book', section: 'knowledgeStats', label: '知识条目', value: data('knowledgeStats')?.total_items ?? data('knowledgeStats')?.total, go: () => navigate('knowledge', { tab: 'management' }) },
    { id: 'skills', icon: 'puzzle', section: 'skillsStats', label: '技能', value: data('skillsStats')?.total_skills, go: () => navigate('skills', { tab: 'management' }) },
    { id: 'roles', icon: 'users', section: 'roles', label: '角色', value: countOf(data('roles'), 'roles'), go: () => navigate('roles-management') },
    { id: 'agents', icon: 'grid', section: 'agents', label: '智能体', value: countOf(data('agents'), 'agents'), go: () => navigate('agents', { tab: 'catalog' }) },
    { id: 'webshell', icon: 'terminal', section: 'webshell', label: 'WebShell 连接', value: countOf(data('webshell'), 'connections'), go: () => navigate('webshell') },
    { id: 'listeners', icon: 'server', section: 'c2Listeners', label: 'C2 监听器', value: countOf(data('c2Listeners'), 'listeners'), go: () => navigate('c2', { tab: 'listeners' }) },
    { id: 'sessions', icon: 'branch', section: 'c2Sessions', label: 'C2 会话', value: countOf(data('c2Sessions'), 'sessions', 'items'), go: () => navigate('c2', { tab: 'sessions' }) }
  ];

  /* ---------- 漏洞：严重度 / 待处理 / 状态（环形、桑基、环排行共用） ---------- */
  const vulnStats = data('vulnStats');
  const openVulnStats = data('openVulnStats');
  const severityRows = SEVERITIES.map(key => ({
    key,
    label: severityMeta(key).label,
    count: severityCount(vulnStats, key),
    open: severityCount(openVulnStats, key)
  }));
  const severityTotal = Math.max(
    asCount(vulnStats?.total) ?? 0,
    severityRows.reduce((s, r) => s + (r.count || 0), 0));
  const openTotal = openVulnStats
    ? Math.max(asCount(openVulnStats.total) ?? 0,
      severityRows.reduce((s, r) => s + (r.open || 0), 0))
    : null;
  const byStatus = vulnStats?.by_status || {};
  const statusRows = [['open', '待处理'], ['confirmed', '已确认'], ['fixed', '已修复'], ['ignored', '已忽略'], ['closed', '已关闭']]
    .filter(([key]) => byStatus[key] !== undefined);
  const recentVulns = listOf(data('vulnList'), 'vulnerabilities', 'items');

  /* ---------- 项目 / 事实 ---------- */
  const projectSummary = data('projectSummary');
  const projects = listOf(projectSummary, 'projects');
  const facts = listOf(projectSummary, 'recent_facts', 'facts');
  const totalsSource = projectSummary?.totals || projectSummary || {};

  /* ---------- 工具调用：气泡 + 排行 ---------- */
  const toolRows = (listOf(data('monitorStats'), 'topTools', 'top_tools') || [])
    .slice(0, 8)
    .map(tool => {
      const success = asCount(tool.successCalls);
      const failed = asCount(tool.failedCalls);
      const blocked = asCount(tool.blockedCalls);
      const count = asCount(tool.count ?? tool.calls ?? tool.totalCalls)
        ?? (success === null && failed === null ? null
          : (success || 0) + (failed || 0) + (blocked || 0));
      return {
        name: tool.name || tool.toolName || '未命名工具',
        count, success, failed, blocked,
        rate: ratioOf(success, (success || 0) + (failed || 0))
      };
    })
    .filter(tool => tool.count !== null);

  /* ---------- Token：按日热力 / 按模型气泡 ---------- */
  const tokenData = data('tokenUsage');
  const tokenSummary = tokenData?.summary || {};
  const tokenByDay = (Array.isArray(tokenData?.byDay) ? tokenData.byDay : [])
    .slice()
    .sort((a, b) => String(a.date || a.day || '').localeCompare(String(b.date || b.day || '')))
    .slice(-7);
  const tokenByModel = (Array.isArray(tokenData?.byModel) ? tokenData.byModel : [])
    .map(row => ({
      name: row.model || '未命名模型',
      total: asCount(row.totalTokens),
      calls: asCount(row.modelCalls)
    }))
    .filter(row => row.total !== null && row.total > 0)
    .sort((a, b) => b.total - a.total)
    .slice(0, 6);
  const tokenDayTotal = tokenByDay.reduce(
    (sum, row) => sum + (asCount(row.totalTokens) || 0), 0);

  /* ---------- 任务点阵 / 能力健康 ---------- */
  const agentTaskRows = listOf(data('agentTasks'), 'tasks') || [];
  const mcpRatio = ratioOf(data('externalMcp')?.connected, data('externalMcp')?.total);
  const skillsRatio = ratioOf(data('skillsStats')?.total_success, data('skillsStats')?.total_calls);

  const attnLoading = alerts.length === 0
    && ['vulnStats', 'openVulnStats', 'hitlPending', 'monitorStats', 'externalMcp']
      .some(key => isLoading(key));

  /* ---------------- 图表 options（主题切换时整体重建） ---------------- */

  const severityDonutOption = useMemo(() => donutOption(palette, {
    slices: severityRows.filter(r => (r.count || 0) > 0).map(row => ({
      name: row.label,
      value: row.count,
      severityKey: row.key,
      itemStyle: { color: palette.sev[row.key] },
      tooltipText: `${row.label} ${showCount(row.count)} 个`
        + `（占 ${formatShare(row.count, severityTotal)}）· 点击查看待处理`
    })),
    centerText: compactCount(severityTotal),
    centerSub: '漏洞总数'
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [palette, JSON.stringify(severityRows), severityTotal]);

  const toolDonutOption = useMemo(() => donutOption(palette, {
    slices: [
      { name: '成功', value: successCalls || 0, itemStyle: { color: palette.teal } },
      { name: '失败', value: failedCalls || 0, itemStyle: { color: palette.sev.critical } },
      ...(blockedCalls ? [{
        name: '安全拦截', value: blockedCalls,
        itemStyle: { color: palette.sev.medium }
      }] : [])
    ].filter(s => s.value > 0).map(s => ({
      ...s, tooltipText: `${s.name} ${showCount(s.value)} 次`
    })),
    centerText: compactCount(monitorSummary.totalCalls),
    centerSub: '总调用'
  }), [palette, successCalls, failedCalls, blockedCalls, monitorSummary.totalCalls]);

  const successRingOption = useMemo(() => ringOption(palette, {
    percent: successRate === null ? null : successRate * 100,
    color: successRate !== null && successRate < 0.8 ? palette.sev.high : palette.teal,
    centerText: successRate === null ? '—' : formatPercent(successRate, { ratio: true }),
    width: 8, fontSize: 14
  }), [palette, successRate]);

  const tokenBubbleOption = useMemo(() => bubbleOption(palette,
    tokenByModel.map((row, index) => ({
      name: row.name,
      value: row.total,
      color: palette.bubble[index % palette.bubble.length],
      labelText: truncate(row.name, 5),
      tooltipText: `${row.name} · ${showCount(row.total)} Token`
        + (row.calls === null ? '' : ` · 调用 ${showCount(row.calls)} 次`)
    })), { maxSize: 42, minSize: 20, insideMinSize: 30, labelFontSize: 9 }),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [palette, JSON.stringify(tokenByModel)]);

  // 桑基：漏洞总数 → 严重度 → 待处理 / 非待处理（非待处理为派生：该严重度总数 − 待处理）
  const sankeyOption = useMemo(() => {
    const base = chartBase(palette);
    const nodes = [{
      name: '漏洞总数', kind: 'total', depth: 0, count: severityTotal,
      itemStyle: { color: palette.blue }
    }];
    const links = [];
    for (const row of severityRows) {
      if (!row.count) continue;
      const open = Math.min(row.open || 0, row.count);
      const rest = row.count - open;
      nodes.push({
        name: row.label, kind: 'severity', severityKey: row.key,
        depth: 1, count: row.count,
        itemStyle: { color: palette.sev[row.key] }
      });
      links.push({ source: '漏洞总数', target: row.label, value: row.count });
      if (open > 0) links.push({ source: row.label, target: '待处理', value: open });
      if (rest > 0) links.push({ source: row.label, target: '非待处理', value: rest });
    }
    if (links.some(l => l.target === '待处理')) {
      nodes.push({
        name: '待处理', kind: 'status', statusKey: 'open', depth: 2,
        count: openTotal, itemStyle: { color: palette.sev.high }
      });
    }
    if (links.some(l => l.target === '非待处理')) {
      nodes.push({
        name: '非待处理', kind: 'status', depth: 2,
        count: severityTotal - (openTotal || 0),
        itemStyle: { color: palette.teal }
      });
    }
    return {
      ...base,
      tooltip: {
        ...base.tooltip,
        formatter: p => (p.dataType === 'edge'
          ? `${p.data.source} → ${p.data.target}：${showCount(p.data.value)} 个`
          : `${p.name} ${showCount(p.data?.count)} 个`)
      },
      series: [{
        type: 'sankey',
        left: 6, right: 92, top: 12, bottom: 8,
        nodeWidth: 14, nodeGap: 14, draggable: false,
        nodeAlign: 'justify',
        label: {
          color: palette.mut, fontSize: 12, fontWeight: 600,
          formatter: p => `${p.name} ${showCount(p.data?.count)}`
        },
        itemStyle: { borderWidth: 0, borderRadius: 4 },
        lineStyle: { color: 'gradient', opacity: 0.32, curveness: 0.5 },
        emphasis: { focus: 'adjacency' },
        data: nodes,
        links
      }]
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [palette, JSON.stringify(severityRows), severityTotal, openTotal]);

  // 工具气泡：大小 = 调用次数，颜色 = 成功率（≥95% 青绿 / ≥80% 蓝 / 其余橙红）
  const toolBubbleOption = useMemo(() => bubbleOption(palette,
    toolRows.map(tool => ({
      name: tool.name,
      value: tool.count,
      color: tool.rate === null ? palette.faint
        : tool.rate >= 0.95 ? palette.teal
          : tool.rate >= 0.8 ? palette.blue : palette.sev.high,
      labelText: `${truncate(tool.name, 9)}\n${compactCount(tool.count)}`,
      tooltipText: `${tool.name} · 调用 ${showCount(tool.count)} 次`
        + (tool.rate === null ? ' · 成功率暂无数据'
          : ` · 成功率 ${formatPercent(tool.rate, { ratio: true })}`
            + `（成功 ${showCount(tool.success)} / 失败 ${showCount(tool.failed)}`
            + (tool.blocked ? ` / 拦截 ${showCount(tool.blocked)}` : '') + '）')
    })), { maxSize: 64, minSize: 26 }),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [palette, JSON.stringify(toolRows)]);

  // Token 热力矩阵：近 7 天 × 输入/输出/缓存/推理，色深 = 占当日总 Token 比例
  const heatmapOption = useMemo(() => {
    const base = chartBase(palette);
    const types = [
      ['promptTokens', '输入'], ['completionTokens', '输出'],
      ['cachedTokens', '缓存读取'], ['reasoningTokens', '推理']
    ];
    const cells = [];
    tokenByDay.forEach((row, x) => {
      const dayTotal = asCount(row.totalTokens)
        ?? ((asCount(row.promptTokens) || 0) + (asCount(row.completionTokens) || 0));
      types.forEach(([field, label], y) => {
        const raw = asCount(row[field]);
        const share = raw === null || !dayTotal ? null
          : Math.min(100, (raw / dayTotal) * 100);
        cells.push({
          value: [x, types.length - 1 - y, share === null ? '-' : Math.round(share)],
          raw, share,
          dateLabel: String(row.date || row.day || '—'),
          typeLabel: label
        });
      });
    });
    return {
      ...base,
      tooltip: {
        ...base.tooltip,
        formatter: p => (p.data.raw === null
          ? `${p.data.dateLabel} · ${p.data.typeLabel}：接口未返回`
          : `${p.data.dateLabel} · ${p.data.typeLabel} ${showCount(p.data.raw)} Token`
            + (p.data.share === null ? '' : `（占当日 ${p.data.share.toFixed(1)}%）`))
      },
      grid: { left: 4, right: 8, top: 8, bottom: 2, containLabel: true },
      xAxis: {
        type: 'category',
        data: tokenByDay.map(row => {
          const s = String(row.date || row.day || '—');
          return s.length >= 10 ? s.slice(5, 10) : s;
        }),
        axisLine: { show: false }, axisTick: { show: false },
        axisLabel: { color: palette.faint, fontSize: 10.5, margin: 8 },
        splitArea: { show: false }
      },
      yAxis: {
        type: 'category',
        data: types.map(([, label]) => label).reverse(),
        axisLine: { show: false }, axisTick: { show: false },
        axisLabel: { color: palette.mut, fontSize: 11, fontWeight: 550 },
        splitArea: { show: false }
      },
      visualMap: {
        show: false, min: 0, max: 100,
        inRange: { color: palette.heat },
        outOfRange: { color: palette.track }
      },
      series: [{
        type: 'heatmap',
        data: cells,
        label: {
          show: true, fontSize: 10, fontWeight: 600,
          color: '#fff',
          textShadowColor: 'rgba(16,24,40,.4)', textShadowBlur: 3,
          formatter: p => (p.data.share === null ? '—' : `${Math.round(p.data.share)}%`)
        },
        itemStyle: {
          borderColor: palette.surface, borderWidth: 3, borderRadius: 8
        },
        emphasis: {
          itemStyle: { shadowBlur: 10, shadowColor: 'rgba(23,92,211,.35)' }
        }
      }]
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [palette, JSON.stringify(tokenByDay)]);

  // 环排行：各严重度待处理率 = 待处理 / 该严重度总数，按待处理数降序
  const ringRankRows = useMemo(() => severityRows
    .map((row, index) => ({ ...row, index, rate: ratioOf(row.open, row.count) }))
    .sort((a, b) => (b.open || 0) - (a.open || 0) || a.index - b.index),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [JSON.stringify(severityRows)]);
  const ringRankOptions = useMemo(() => ringRankRows.map(row => ringOption(palette, {
    percent: row.rate === null ? null : row.rate * 100,
    color: palette.sev[row.key],
    centerText: row.rate === null ? '—' : `${Math.round(row.rate * 100)}%`,
    width: 7, fontSize: 14
  })), [palette, ringRankRows]);

  const mcpRingOption = useMemo(() => ringOption(palette, {
    percent: mcpRatio === null ? null : mcpRatio * 100,
    color: palette.blue,
    centerText: mcpRatio === null ? '—' : `${Math.round(mcpRatio * 100)}%`,
    width: 7, fontSize: 13
  }), [palette, mcpRatio]);
  const skillsRingOption = useMemo(() => ringOption(palette, {
    percent: skillsRatio === null ? null : skillsRatio * 100,
    color: palette.teal,
    centerText: skillsRatio === null ? '—' : `${Math.round(skillsRatio * 100)}%`,
    width: 7, fontSize: 13
  }), [palette, skillsRatio]);

  const stopDomEvent = params => {
    params?.event?.event?.stopPropagation?.();
  };

  return (
    <div className="dash ph-dash" aria-busy={refreshing}>
      <section className="ph-dash-head" aria-label="态势总览">
        <div className="ph-dash-title ph3-dash-title">
          <h1>今日值守</h1>
          <p className="ph-dash-sentence">
            {attnLoading
              ? '正在汇总待处置事项…'
              : alerts.length > 0
                ? <>当前有 <b>{alerts.length} 类事项</b>待你处置，下方队列可一键直达。</>
                : failedCount > 0
                  ? '暂未发现需要关注的事项，但有数据分区加载失败，结论可能不完整。'
                  : <>暂无待处置事项，可以开始新的安全作业。</>}
          </p>
          <p className="ph-dash-meta">
            <span className={`ph-live-dot${autoRefresh ? '' : ' paused'}`} aria-hidden="true" />
            {updatedAt
              ? `最近更新：${formatTime(updatedAt)} · ${refreshing ? '正在刷新…' : autoRefresh ? '自动刷新已开启（每 60 秒）' : '自动刷新已暂停'}`
              : '正在加载各分区数据…'}
          </p>
          <div className="ph-dash-actions">
            <Switch checked={autoRefresh} onChange={setAutoRefresh} label="60 秒自动刷新" />
            <Button icon="refresh" loading={refreshing} onClick={load}>刷新</Button>
          </div>
        </div>
      </section>

      {!hasPermission('dashboard:read') ? (
        <Alert tone="warning">当前账号未开通仪表盘读取权限（dashboard:read），以下分区可能为空或加载失败。</Alert>
      ) : null}
      {failedCount > 0 ? (
        <Alert tone={allFailed ? 'error' : 'warning'}
          action={<Button size="sm" icon="refresh" onClick={load}>重试</Button>}>
          {allFailed ? '全部数据分区加载失败，请检查网络或服务状态。'
            : `有 ${failedCount} 个数据分区加载失败，其余分区正常展示。`}
        </Alert>
      ) : null}

      {/* KPI 大数字 + 微图 */}
      <section className="ph-kpis" aria-label="关键态势数字">
        <KpiCard label="漏洞总数" icon="shield"
          loading={isLoading('vulnStats')} error={isError('vulnStats')}
          value={compactCount(vulnStats?.total)}
          valueTitle={vulnStats ? `漏洞总数 ${showCount(vulnStats.total)} 个` : undefined}
          tone={critical > 0 ? 'danger' : undefined}
          sub={pendingVerification === null
            ? `待处理高危 ${showCount(pendingHigh)} 个`
            : `待验证 ${showCount(pendingVerification)} 个 · 待处理高危 ${showCount(pendingHigh)} 个`}
          onClick={() => navigate('vulnerabilities',
            pendingVerification > 0 ? { verification_status: 'pending' } : undefined)}>
          {isLoading('vulnStats') || isError('vulnStats')
            ? <MicroPlaceholder loading={isLoading('vulnStats')} error={isError('vulnStats')} />
            : (
              <EChart option={severityDonutOption} className="ph-chart-micro"
                ariaLabel={`严重度环形分布：${severityRows.map(r => `${r.label} ${showCount(r.count)} 个`).join('，')}`}
                onClick={params => {
                  if (params.data?.severityKey) {
                    stopDomEvent(params);
                    navigate('vulnerabilities', { severity: params.data.severityKey, status: 'open' });
                  }
                }} />
            )}
        </KpiCard>

        <KpiCard label="运行中任务" icon="checklist"
          loading={isLoading('agentTasks')} error={isError('agentTasks')}
          value={showCount(countOf(data('agentTasks'), 'tasks'))}
          sub={`批量队列运行中 ${showCount(data('batchQueues')?.total)} 个`}
          onClick={() => navigate('tasks')}>
          {isLoading('agentTasks') || isError('agentTasks')
            ? <MicroPlaceholder loading={isLoading('agentTasks')} error={isError('agentTasks')} />
            : (
              <div className="ph-dots" role="img"
                aria-label={agentTaskRows.length
                  ? `任务点阵：共 ${agentTaskRows.length} 个实时任务，每点一个任务`
                  : '任务点阵：暂无实时任务'}>
                {Array.from({ length: 18 }, (_, i) => {
                  const task = agentTaskRows[i];
                  const status = String(task?.status || '').toLowerCase();
                  const cls = !task ? 'is-empty'
                    : status === 'cancelling' ? 'is-warn'
                      : status === 'cleaning' ? 'is-teal' : 'is-on';
                  return (
                    <i key={i} className={cls}
                      title={task ? `${task.title || task.message || '未命名任务'} · ${status || '运行中'}` : undefined} />
                  );
                })}
                {agentTaskRows.length > 18
                  ? <span className="ph-dots-more">+{agentTaskRows.length - 18}</span> : null}
              </div>
            )}
        </KpiCard>

        <KpiCard label="工具调用" icon="terminal"
          loading={isLoading('monitorStats')} error={isError('monitorStats')}
          value={compactCount(monitorSummary.totalCalls)}
          valueTitle={monitorSummary.totalCalls !== undefined
            ? `工具调用 ${showCount(monitorSummary.totalCalls)} 次` : undefined}
          sub={`涉及 ${showCount(monitorSummary.toolCount)} 个工具`}
          onClick={() => navigate('mcp', { tab: 'monitor' })}>
          {isLoading('monitorStats') || isError('monitorStats')
            ? <MicroPlaceholder loading={isLoading('monitorStats')} error={isError('monitorStats')} />
            : (
              <EChart option={toolDonutOption} className="ph-chart-micro"
                ariaLabel={`工具调用构成：成功 ${showCount(successCalls)} 次，失败 ${showCount(failedCalls)} 次${blockedCalls ? `，安全拦截 ${showCount(blockedCalls)} 次` : ''}`} />
            )}
        </KpiCard>

        <KpiCard label="执行成功率" icon="check"
          loading={isLoading('monitorStats')} error={isError('monitorStats')}
          value={successRate === null ? '—' : formatPercent(successRate, { ratio: true })}
          tone={successRate !== null && successRate < 0.8 ? 'warning' : undefined}
          sub={effectiveCalls === null ? '暂无调用结果数据'
            : effectiveCalls === 0 ? '暂无工具调用'
              : `成功 ${showCount(successCalls)} · 失败 ${showCount(failedCalls)} 次`}
          onClick={() => navigate('mcp', { tab: 'monitor' })}>
          {isLoading('monitorStats') || isError('monitorStats')
            ? <MicroPlaceholder loading={isLoading('monitorStats')} error={isError('monitorStats')} />
            : (
              <EChart option={successRingOption} className="ph-chart-micro"
                ariaLabel={successRate === null
                  ? '执行成功率进度环：暂无数据'
                  : `执行成功率进度环：${formatPercent(successRate, { ratio: true })}`} />
            )}
        </KpiCard>

        <KpiCard label="Token 用量（7 天）" icon="bolt"
          loading={isLoading('tokenUsage')} error={isError('tokenUsage')}
          value={compactCount(tokenSummary.totalTokens)}
          valueTitle={tokenSummary.totalTokens !== undefined
            ? `7 天 Token 用量 ${showCount(tokenSummary.totalTokens)}` : undefined}
          sub={`模型调用 ${showCount(tokenSummary.modelCalls ?? tokenSummary.calls)} 次`}
          onClick={() => navigate('settings', { section: 'token-usage' })}>
          {isLoading('tokenUsage') || isError('tokenUsage')
            ? <MicroPlaceholder loading={isLoading('tokenUsage')} error={isError('tokenUsage')} />
            : tokenByModel.length ? (
              <EChart option={tokenBubbleOption} className="ph-chart-micro ph-chart-micro-wide"
                ariaLabel={`按模型 Token 气泡：${tokenByModel.map(r => `${r.name} ${showCount(r.total)}`).join('，')}`} />
            ) : <MicroPlaceholder text="暂无按模型数据" />}
        </KpiCard>
      </section>

      {/* 需要关注：瓷砖带 */}
      <section aria-label="待你处置">
        <div className="ph-attn-head">
          <h2>待你处置</h2>
          <span className="hint">按风险排序 · 一键直达</span>
        </div>
        {attnLoading ? (
          <div className="ph-attn-loading" role="status" aria-busy="true">
            <SkeletonRows rows={2} />
            <span className="muted small">正在汇总需要关注的事项…</span>
          </div>
        ) : alerts.length > 0 ? (
          <div className="ph-attn-grid">
            {alerts.map(item => (
              <button key={item.id} type="button" className="ph-attn-tile" onClick={item.go}
                style={{ '--ph-tile-dot': item.dot }}
                aria-label={`${item.text}，去处理`}>
                <span className="ph-attn-num" style={{ color: item.dot }}>{showCount(item.count)}</span>
                <span className="ph-attn-body">
                  <b>{item.headline}</b>
                  {item.detail ? <span>{item.detail}</span> : null}
                </span>
                <span className="ph-attn-go" aria-hidden="true">去处理 <Icon name="arrowRight" size={14} /></span>
              </button>
            ))}
          </div>
        ) : (
          failedCount === 0 && asCount(vulnStats?.total) === 0 ? (
            <div className="ph-onboard" role="status">
              <p><b>还没有数据，从这里开始：</b></p>
              <ol>
                <li><button type="button" onClick={() => navigate('assets')}>接入资产</button><span>登记要守护的目标</span></li>
                <li><button type="button" onClick={() => navigate('chat', { new: String(Date.now()) })}>发起第一次作业</button><span>把目标交给胖虎</span></li>
                <li><button type="button" onClick={() => navigate('vulnerabilities')}>查看风险</button><span>发现的问题在这里处置</span></li>
              </ol>
            </div>
          ) : (
            <p className="ph-attn-calm" role="status">
              <span className="ph-calm-icon" aria-hidden="true"><Icon name="check" size={17} /></span>
              {failedCount > 0
                ? '暂未发现待处置事项；但有分区加载失败，结论可能不完整。'
                : '暂无待处置事项。'}
            </p>
          )
        )}
      </section>

      {/* 左 2/3 主区 + 右 1/3 */}
      <div className="ph-grid">
        <div className="ph-col">
          <Panel icon="branch" title="漏洞处置流向"
            sub="桑基流向 · 总数 → 严重度 → 待处理 / 非待处理（非待处理 = 总数 − 待处理）"
            extra={<Button variant="text" size="sm" onClick={() => navigate('vulnerabilities', { status: 'open' })}>查看待处理 <Icon name="arrowRight" size={13} /></Button>}>
            <MultiSectionState
              sections={[sections.vulnStats, sections.openVulnStats]}
              onRetry={() => { loadSection('vulnStats'); loadSection('openVulnStats'); }}
              emptyTitle="暂无漏洞" emptyDescription="当前没有漏洞记录，处置流向为空。">
              {vulnStats && openVulnStats && severityTotal > 0 ? (
                <div>
                  <EChart option={sankeyOption} className="ph-chart-sankey"
                    ariaLabel={`漏洞处置桑基：共 ${showCount(severityTotal)} 个，待处理 ${showCount(openTotal)} 个；${severityRows.map(r => `${r.label} ${showCount(r.count)} 个（待处理 ${showCount(r.open)}）`).join('，')}`}
                    onClick={params => {
                      const node = params.data || {};
                      if (node.kind === 'severity') {
                        navigate('vulnerabilities', { severity: node.severityKey, status: 'open' });
                      } else if (node.kind === 'status' && node.statusKey) {
                        navigate('vulnerabilities', { status: node.statusKey });
                      } else if (node.kind === 'total') {
                        navigate('vulnerabilities');
                      }
                    }} />
                  <div className="ph-sev-legend">
                    {severityRows.map(row => (
                      <button key={row.key} type="button" className="ph-sev-chip"
                        title={`查看${row.label}待处理漏洞`}
                        aria-label={`${row.label} ${showCount(row.count)} 个，占 ${formatShare(row.count, severityTotal)}，查看待处理`}
                        onClick={() => navigate('vulnerabilities', { severity: row.key, status: 'open' })}>
                        <i style={{ background: palette.sev[row.key] }} aria-hidden="true" />
                        {row.label} <b>{showCount(row.count)}</b>
                        <span>{formatShare(row.count, severityTotal)}</span>
                      </button>
                    ))}
                  </div>
                  {statusRows.length > 0 ? (
                    <div className="state-chips">
                      {statusRows.map(([key, label]) => (
                        <span key={key} className="state-chip">{label} <b>{showCount(byStatus[key])}</b></span>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </MultiSectionState>
          </Panel>

          <Panel icon="bug" title="最近漏洞"
            extra={<Button variant="text" size="sm" onClick={() => navigate('vulnerabilities')}>查看全部 <Icon name="arrowRight" size={13} /></Button>}>
            <SectionState section={sections.vulnList} onRetry={() => loadSection('vulnList')} emptyTitle="暂无漏洞记录"
              emptyDescription="新发现的漏洞会出现在这里。">
              {recentVulns?.length ? (
                <div className="ph-feed">
                  {recentVulns.map(item => (
                    <button key={item.id} type="button" className="row-line"
                      style={{ '--ph-feed-dot': `var(--sev-${severityMeta(item.severity).key})` }}
                      onClick={() => navigate('vulnerabilities', { id: item.id })}>
                      <SeverityTag severity={item.severity} />
                      <span className="row-line-body">
                        <span className="row-line-title" style={{ display: 'block' }}
                          title={item.title || item.name || '未命名漏洞'}>
                          {item.title || item.name || '未命名漏洞'}
                        </span>
                        <span className="row-line-meta mono" style={{ display: 'block' }}>
                          {item.host || item.target || '—'}
                        </span>
                      </span>
                      <span className="row-line-side">
                        {item.status ? (
                          <span className="row-line-state"
                            style={{ color: `var(--${statusMeta(item.status).tone})` }}>
                            {statusMeta(item.status).label}
                          </span>
                        ) : null}
                        <span className="row-line-time" style={{ display: 'block' }}>
                          {formatRelative(item.created_at)}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
            </SectionState>
          </Panel>

          <Panel icon="history" title="活动流 · 近期事实"
            extra={<span className="muted small">项目事实沉淀 · 非实时事件流</span>}>
            <SectionState section={sections.projectSummary} onRetry={() => loadSection('projectSummary')} emptyTitle="暂无近期事实"
              emptyDescription="项目中沉淀的事实会出现在这里。">
              {facts?.length ? (
                <div className="ph-feed">
                  {facts.map((fact, index) => (
                    <RowLine key={fact.id || fact.fact_key || fact.key || index}
                      title={fact.title || fact.summary || fact.fact_key || fact.key || fact.subject || '事实'}
                      meta={[fact.project_name || fact.projectName || fact.value || '—',
                        fact.created_at || fact.updated_at ? formatRelative(fact.created_at || fact.updated_at) : '']
                        .filter(Boolean).join(' · ')}
                      extra={(
                        <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                          {fact.status ? <StatusTag status={fact.status} /> : null}
                          {fact.project_id ? (
                            <Button variant="text" size="sm" onClick={() => navigate('projects', { id: fact.project_id })}>
                              查看项目 <Icon name="arrowRight" size={13} />
                            </Button>
                          ) : null}
                        </span>
                      )} />
                  ))}
                </div>
              ) : null}
            </SectionState>
          </Panel>
        </div>

        <div className="ph-col">
          <Panel icon="terminal" title="工具调用气泡"
            sub="气泡大小 = 调用次数 · 颜色 = 成功率"
            extra={<Button variant="text" size="sm" onClick={() => navigate('mcp', { tab: 'monitor' })}>调用监控 <Icon name="arrowRight" size={13} /></Button>}>
            <SectionState section={sections.monitorStats} onRetry={() => loadSection('monitorStats')} emptyTitle="暂无工具调用"
              emptyDescription="智能体调用工具后，这里会展示调用气泡与排行。">
              {toolRows.length ? (
                <div>
                  <EChart option={toolBubbleOption} className="ph-chart-bubble"
                    ariaLabel={`工具调用气泡：${toolRows.map(t => `${t.name} ${showCount(t.count)} 次`).join('，')}`}
                    onClick={() => navigate('mcp', { tab: 'monitor' })} />
                  <div className="ph-tool-list">
                    {toolRows.map((tool, index) => (
                      <div key={`${tool.name}-${index}`} className="tool-top-row">
                        <span className="tool-top-rank">{index + 1}</span>
                        <span className="tool-top-name" title={tool.name}>{tool.name}</span>
                        <span className="muted small">
                          {showCount(tool.count)} 次
                          {tool.rate === null ? '' : ` · ${formatPercent(tool.rate, { ratio: true })}`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </SectionState>
          </Panel>

          <Panel icon="grid" title="快捷作业入口">
            <div className="ph-cap-grid">
              {capabilities.map(item => (
                <button key={item.id} type="button" className="cap-row" onClick={item.go}
                  aria-label={`${item.label}，点击查看`}>
                  <span className="ph-cap-top">
                    <span className="cap-icon" aria-hidden="true"><Icon name={item.icon || 'grid'} size={15} /></span>
                    <span className="cap-label">{item.label}</span>
                    <span className="cap-arrow" aria-hidden="true"><Icon name="arrowRight" size={14} /></span>
                  </span>
                  <span className="cap-value">{item.valueText || (item.section && isError(item.section) ? '暂不可用' : refreshing && item.value === undefined ? '…' : showCount(item.value))}</span>
                </button>
              ))}
            </div>
            <p className="ph-cap-foot">
              外部 MCP 已连接 {showCount(data('externalMcp')?.connected)} / {showCount(data('externalMcp')?.total)}；
              技能调用成功 {showCount(data('skillsStats')?.total_success)} / {showCount(data('skillsStats')?.total_calls)} 次。
            </p>
          </Panel>

          <Panel icon="briefcase" title="项目概览"
            extra={<Button variant="text" size="sm" onClick={() => navigate('projects')}>全部项目 <Icon name="arrowRight" size={13} /></Button>}>
            <SectionState section={sections.projectSummary} onRetry={() => loadSection('projectSummary')} emptyTitle="暂无项目"
              emptyDescription="创建项目后，这里会展示项目与事实概览。">
              {projectSummary ? (
                <div>
                  <div className="proj-totals">
                    {[
                      ['进行中项目', totalsSource.active_projects ?? totalsSource.activeProjects],
                      ['事实总数', totalsSource.total_facts ?? totalsSource.totalFacts],
                      ['近期事实', facts?.length]
                    ].map(([label, value]) => (
                      <div key={label}>
                        <div className="pt-value">{showCount(value)}</div>
                        <div className="pt-label">{label}</div>
                      </div>
                    ))}
                  </div>
                  {projects?.length ? projects.slice(0, 6).map(project => (
                    <RowLine key={project.id} title={project.name || '未命名项目'}
                      meta={`${statusMeta(project.status).label} · 更新于 ${formatRelative(project.updated_at)}`}
                      extra={project.status ? <StatusTag status={project.status} /> : null}
                      onClick={() => navigate('projects', { id: project.id })} />
                  )) : <Empty title="暂无项目记录" description="项目摘要未返回项目列表。" />}
                </div>
              ) : null}
            </SectionState>
          </Panel>
        </div>
      </div>

      {/* 底行：环排行 / 热力矩阵 / 能力健康 */}
      <div className="ph-grid-bottom">
        <Panel icon="target" title="严重度待处理率排行"
          sub="评分环 = 待处理 / 该严重度总数 · 按待处理数排序"
          extra={<Button variant="text" size="sm" onClick={() => navigate('vulnerabilities', { status: 'open' })}>待处理 <Icon name="arrowRight" size={13} /></Button>}>
          <MultiSectionState
            sections={[sections.vulnStats, sections.openVulnStats]}
            onRetry={() => { loadSection('vulnStats'); loadSection('openVulnStats'); }}
            emptyTitle="暂无漏洞" emptyDescription="当前没有漏洞记录，待处理率为空。">
            {vulnStats && openVulnStats && severityTotal > 0 ? (
              <div className="ph-ring-rank">
                {ringRankRows.map((row, index) => (
                  <div key={row.key} className="ph-ring-item">
                    <span className="ph-ring-rk">{String(index + 1).padStart(2, '0')}</span>
                    <EChart option={ringRankOptions[index]} className="ph-chart-ring"
                      ariaLabel={`${row.label}待处理率 ${row.rate === null ? '暂无数据' : formatPercent(row.rate, { ratio: true })}，待处理 ${showCount(row.open)} / 共 ${showCount(row.count)}`}
                      onClick={() => navigate('vulnerabilities', { severity: row.key, status: 'open' })} />
                    <button type="button" className="ph-ring-name"
                      aria-label={`查看${row.label}待处理漏洞`}
                      onClick={() => navigate('vulnerabilities', { severity: row.key, status: 'open' })}>
                      {row.label}
                    </button>
                    <span className="ph-ring-meta">
                      待处理 <b style={{ color: palette.sev[row.key] }}>{showCount(row.open)}</b>
                      {' / '}{showCount(row.count)}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </MultiSectionState>
        </Panel>

        <Panel icon="bolt" title="Token 用量热力矩阵"
          sub="近 7 天 × 用量类型 · 色深 = 占当日总 Token 比例"
          extra={<Button variant="text" size="sm" onClick={() => navigate('settings', { section: 'token-usage' })}>用量详情 <Icon name="arrowRight" size={13} /></Button>}>
          <SectionState section={sections.tokenUsage} onRetry={() => loadSection('tokenUsage')} emptyTitle="暂无 Token 用量"
            emptyDescription="产生模型调用后，这里会展示按日用量热力。">
            {tokenByDay.length && tokenDayTotal > 0 ? (
              <EChart option={heatmapOption} className="ph-chart-heat"
                ariaLabel={`Token 热力矩阵：近 ${tokenByDay.length} 天合计 ${showCount(tokenDayTotal)} Token`}
                onClick={() => navigate('settings', { section: 'token-usage' })} />
            ) : null}
          </SectionState>
        </Panel>

        <Panel icon="check" title="能力健康"
          sub="连接率 / 成功率进度环 · 点击直达">
          <div className="ph-health-rings">
            <div className="ph-health-item">
              {isLoading('externalMcp') || isError('externalMcp')
                ? <MicroPlaceholder loading={isLoading('externalMcp')} error={isError('externalMcp')} />
                : (
                  <EChart option={mcpRingOption} className="ph-chart-ring"
                    ariaLabel={`外部 MCP 连接率 ${mcpRatio === null ? '暂无数据' : formatPercent(mcpRatio, { ratio: true })}`}
                    onClick={() => navigate('mcp', { tab: 'management' })} />
                )}
              <button type="button" className="ph-ring-name"
                onClick={() => navigate('mcp', { tab: 'management' })}>外部 MCP 连接率</button>
              <span className="ph-ring-meta">
                {showCount(data('externalMcp')?.connected)} / {showCount(data('externalMcp')?.total)} 已连接
              </span>
            </div>
            <div className="ph-health-item">
              {isLoading('skillsStats') || isError('skillsStats')
                ? <MicroPlaceholder loading={isLoading('skillsStats')} error={isError('skillsStats')} />
                : (
                  <EChart option={skillsRingOption} className="ph-chart-ring"
                    ariaLabel={`技能调用成功率 ${skillsRatio === null ? '暂无数据' : formatPercent(skillsRatio, { ratio: true })}`}
                    onClick={() => navigate('skills', { tab: 'management' })} />
                )}
              <button type="button" className="ph-ring-name"
                onClick={() => navigate('skills', { tab: 'management' })}>技能调用成功率</button>
              <span className="ph-ring-meta">
                成功 {showCount(data('skillsStats')?.total_success)} / {showCount(data('skillsStats')?.total_calls)} 次
              </span>
            </div>
          </div>
          <div className="ph-sys-rows">
            <button type="button" className="ph-sys-row"
              onClick={() => sections.knowledgeStats?.status === 'disabled'
                ? navigate('settings', { section: 'knowledge' })
                : navigate('knowledge', { tab: 'management' })}>
              <i className={sections.knowledgeStats?.status === 'disabled' ? 'is-warn' : 'is-ok'} aria-hidden="true" />
              知识库
              <span>{sections.knowledgeStats?.status === 'disabled'
                ? '未启用'
                : isError('knowledgeStats') ? '暂不可用'
                  : `${showCount(data('knowledgeStats')?.total_items ?? data('knowledgeStats')?.total)} 条`}</span>
            </button>
            <button type="button" className="ph-sys-row" onClick={() => navigate('webshell')}>
              <i className="is-ok" aria-hidden="true" />
              WebShell 连接
              <span>{isError('webshell') ? '暂不可用' : `${showCount(countOf(data('webshell'), 'connections'))} 个`}</span>
            </button>
            <button type="button" className="ph-sys-row" onClick={() => navigate('c2', { tab: 'listeners' })}>
              <i className="is-ok" aria-hidden="true" />
              C2 监听器 / 会话
              <span>{isError('c2Listeners') && isError('c2Sessions')
                ? '暂不可用'
                : `${showCount(countOf(data('c2Listeners'), 'listeners'))} / ${showCount(countOf(data('c2Sessions'), 'sessions', 'items'))}`}</span>
            </button>
            <button type="button" className="ph-sys-row" onClick={() => navigate('security', { tab: 'hitl' })}>
              <i className={asCount(data('hitlPending')?.total) > 0 ? 'is-warn' : 'is-ok'} aria-hidden="true" />
              人工审核待审批
              <span>{isError('hitlPending') ? '暂不可用' : `${showCount(data('hitlPending')?.total)} 条`}</span>
            </button>
          </div>
        </Panel>
      </div>

      {hasPermission('vulnerability:read') ? (
        <section className="ph-methodology" aria-label="方法论覆盖">
          <MethodologyCoverage canWrite={hasPermission('vulnerability:write')} />
        </section>
      ) : null}
    </div>
  );
}
