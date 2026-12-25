import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button, Card, Confirm, Drawer, ErrorState, Input, JsonView, Pagination,
  Select, Stat, Switch, Table, Tag, Toolbar, useToast
} from '../../components/ui.jsx';
import { errorMessage } from '../../lib/http.js';
import { ListFilterBar, ListViewTabs, useListState } from '../../components/ListPattern.jsx';
import { formatTime } from '../../lib/format.js';
import {
  EVENT_CATEGORIES, EVENT_LEVELS, TIME_PRESETS, deleteEvents,
  eventCategoryLabel, eventLevelMeta, listEvents, presetToSince, streamEvents
} from './api.js';

/**
 * C2 事件：分页列表（级别/类别/会话/时间窗筛选）+ SSE 实时流。
 * SSE 收到事件后防抖刷新列表并在顶部提示新事件数；断线退避重连见 api.streamEvents。
 */

const STREAM_META = {
  connecting: { label: '实时流连接中', tone: 'info' },
  live: { label: '实时流已连接', tone: 'success' },
  reconnecting: { label: '实时流重连中', tone: 'warning' },
  stopped: { label: '实时流已停止', tone: 'danger' },
  off: { label: '实时流已关闭', tone: 'neutral' }
};

/* L22 C2 事件：evt_ 前缀键；preset 默认近 24h（不进 URL、不生成 chip，
   控件可见；清除全部回默认 24h）。since 为相对时间，分享链接还原预设。 */
const EVENTS_SPEC = {
  id: 'L22',
  fields: [
    { key: 'level', urlKey: 'evt_level', label: '级别', type: 'select', zone: 'primary',
      width: 130,
      options: [
        { value: '', label: '全部级别' },
        ...EVENT_LEVELS.map(o => ({ value: o.value, label: o.label }))
      ],
      formatChip: v => `级别：${eventLevelMeta(v).label}` },
    { key: 'category', urlKey: 'evt_category', label: '类别', type: 'select', zone: 'primary',
      width: 130,
      options: [{ value: '', label: '全部类别' }, ...EVENT_CATEGORIES],
      formatChip: v => `类别：${eventCategoryLabel(v)}` },
    { key: 'preset', urlKey: 'evt_preset', label: '时间范围', type: 'select', zone: 'more',
      width: 140, defaultValue: '24h',
      options: TIME_PRESETS.map(p => ({ value: p.value, label: p.label })) },
    { key: 'session', urlKey: 'evt_session', label: '会话 ID', type: 'search', zone: 'more',
      placeholder: '会话 ID', width: 180 }
  ],
  views: [
    { id: 'all', label: '全部', patch: { level: '' }, activeWhen: s => !s.level },
    ...EVENT_LEVELS.map(o => ({
      id: o.value, label: o.label, patch: { level: o.value },
      activeWhen: s => s.level === o.value
    }))
  ],
  page: { urlKey: 'evt_page', sizeUrlKey: 'evt_size', sizes: [10, 20, 50, 100], defaultSize: 20 }
};

export default function EventsPanel({ canDelete }) {
  const toast = useToast();
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [totalRaw, setTotalRaw] = useState(null);
  const [counts, setCounts] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const listState = useListState(EVENTS_SPEC);
  const { page, pageSize } = listState;
  const level = listState.state.level;
  const category = listState.state.category;
  const preset = listState.state.preset;
  const sessionFilter = listState.state.session;
  const [selected, setSelected] = useState(() => new Set());
  const [detail, setDetail] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null); // ids[]
  const [deleting, setDeleting] = useState(false);
  const [streamOn, setStreamOn] = useState(true);
  const [streamState, setStreamState] = useState('connecting');
  const [liveCount, setLiveCount] = useState(0);
  const reloadTimerRef = useRef(null);

  const load = useCallback(async silent => {
    if (!silent) setLoading(true);
    try {
      const payload = await listEvents({
        page,
        page_size: pageSize,
        level: level || undefined,
        category: category || undefined,
        session_id: sessionFilter || undefined,
        since: presetToSince(preset)
      });
      const list = Array.isArray(payload?.events) ? payload.events : [];
      setRows(list);
      setTotalRaw(payload?.total === undefined || payload?.total === null
        ? null : Number(payload.total));
      setTotal(Number(payload?.total ?? list.length));
      setCounts(payload?.level_counts || {});
      setError(null);
    } catch (err) {
      if (!silent) setError(err);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [page, pageSize, level, category, sessionFilter, preset]);

  useEffect(() => { load(false); }, [load]);
  useEffect(() => { setSelected(new Set()); }, [page, level, category, sessionFilter, preset]);

  /* 5s 轮询兜底 + SSE 实时推送（收到事件 250ms 防抖刷新） */
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) load(true); }, 5000); // BUG-44
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!streamOn) { setStreamState('off'); return undefined; }
    const stop = streamEvents({
      onEvent: () => {
        setLiveCount(n => n + 1);
        if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
        reloadTimerRef.current = setTimeout(() => load(true), 250);
      },
      onState: setStreamState,
      onError: err => {
        if (err?.status >= 400 && err?.status < 500) {
          toast.error(`事件实时流不可用：${errorMessage(err)}（列表仍可手动刷新）`);
        }
      }
    });
    return () => {
      stop();
      if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamOn, load]);

  const remove = async () => {
    const ids = confirmDelete;
    setDeleting(true);
    try {
      const result = await deleteEvents(ids);
      toast.success(`已删除 ${result?.deleted ?? ids.length} 条事件`);
      setSelected(prev => new Set([...prev].filter(id => !ids.includes(id))));
      setConfirmDelete(null);
      load(false);
    } catch (err) {
      toast.error(errorMessage(err, '删除失败'));
    } finally { setDeleting(false); }
  };

  const streamMeta = STREAM_META[streamState] || STREAM_META.off;

  return (
    <div>
      <div className="grid grid-stats">
        <Stat label="当前筛选" value={total} icon="bolt" />
        <Stat label="信息" value={counts.info || 0} icon="info" />
        <Stat label="警告" value={counts.warn || 0} icon="alert"
          tone={counts.warn ? 'warning' : undefined} />
        <Stat label="严重" value={counts.critical || 0} icon="alert"
          tone={counts.critical ? 'danger' : undefined} />
      </div>

      <Card>
        <ListViewTabs spec={EVENTS_SPEC} list={listState} ariaLabel="事件级别视图"
          loading={loading} error={error && !rows.length ? error : null}
          total={totalRaw} pageCount={rows.length} />
        <ListFilterBar spec={EVENTS_SPEC} list={listState} label="事件筛选"
          actions={(
            <>
              <Button icon="search" onClick={() => listState.submitSearch()}>筛选</Button>
              <Tag tone={streamMeta.tone} dot>{streamMeta.label}</Tag>
              {liveCount > 0 ? <Tag tone="brand">实时收到 {liveCount} 条</Tag> : null}
              <Switch checked={streamOn} onChange={setStreamOn} label="实时流" />
              {canDelete && selected.size > 0 ? (
                <Button variant="danger" icon="trash"
                  onClick={() => setConfirmDelete([...selected])}>
                  批量删除（{selected.size}）
                </Button>
              ) : null}
              <Button icon="refresh" loading={loading} onClick={() => load(false)}>刷新</Button>
            </>
          )} />

        {error && !loading ? <ErrorState error={error} onRetry={() => load(false)} /> : (
          <>
            <Table loading={loading}
              columns={[
                {
                  key: 'level', label: '级别', width: 90,
                  render: row => {
                    const meta = eventLevelMeta(row.level);
                    return <Tag tone={meta.tone} dot>{meta.label}</Tag>;
                  }
                },
                {
                  key: 'category', label: '类别', width: 110,
                  render: row => eventCategoryLabel(row.category)
                },
                { key: 'message', label: '消息', ellipsis: true },
                {
                  key: 'sessionId', label: '会话', width: 150,
                  render: row => <span className="mono">{row.sessionId || '—'}</span>
                },
                {
                  key: 'taskId', label: '任务', width: 150,
                  render: row => <span className="mono">{row.taskId || '—'}</span>
                },
                {
                  key: 'createdAt', label: '时间', width: 170,
                  render: row => formatTime(row.createdAt, { seconds: true })
                }
              ]}
              rows={rows} rowKey={row => row.id}
              emptyTitle={listState.isFiltered || preset !== 'all'
                ? '没有符合条件的结果' : '暂无事件'}
              emptyDescription={listState.isFiltered || preset !== 'all'
                ? '当前筛选条件下没有事件记录，可清除筛选或放宽时间范围。'
                : '事件发生后，这里会显示记录。'}
              emptyAction={listState.isFiltered ? (
                <Button size="sm" onClick={listState.clearAll}>清除筛选</Button>
              ) : undefined}
              selection={canDelete ? {
                selected,
                onToggle: (row, checked) => setSelected(prev => {
                  const next = new Set(prev);
                  if (checked) next.add(row.id); else next.delete(row.id);
                  return next;
                }),
                onToggleAll: checked =>
                  setSelected(checked ? new Set(rows.map(r => r.id)) : new Set())
              } : undefined}
              actions={row => (
                <>
                  <Button variant="text" size="sm" onClick={() => setDetail(row)}>详情</Button>
                  {canDelete ? (
                    <Button variant="text" size="sm" className="danger"
                      onClick={() => setConfirmDelete([row.id])}>删除</Button>
                  ) : null}
                </>
              )} />
            <Pagination page={page} pageSize={pageSize} total={total}
              onPage={listState.setPage}
              onPageSize={listState.setPageSize} />
          </>
        )}
      </Card>

      <Drawer open={Boolean(detail)} title="事件详情" onClose={() => setDetail(null)}>
        {detail ? (
          <>
            <dl className="kv">
              <div style={{ display: 'contents' }}>
                <dt>级别</dt>
                <dd><Tag tone={eventLevelMeta(detail.level).tone} dot>
                  {eventLevelMeta(detail.level).label}</Tag></dd>
              </div>
              <div style={{ display: 'contents' }}>
                <dt>类别</dt><dd>{eventCategoryLabel(detail.category)}</dd>
              </div>
              <div style={{ display: 'contents' }}>
                <dt>消息</dt><dd>{detail.message || '—'}</dd>
              </div>
              <div style={{ display: 'contents' }}>
                <dt>时间</dt><dd>{formatTime(detail.createdAt, { seconds: true })}</dd>
              </div>
            </dl>
            <div style={{ marginTop: 20 }}>
              <h4 style={{ marginBottom: 8 }}>原始数据</h4>
              <JsonView value={detail} />
            </div>
          </>
        ) : null}
      </Drawer>

      <Confirm open={Boolean(confirmDelete)} title="删除事件" danger confirmLabel="删除"
        loading={deleting}
        message={`确定删除选中的 ${confirmDelete?.length || 0} 条事件吗？此操作不可恢复。`}
        onConfirm={remove} onCancel={() => setConfirmDelete(null)} />
    </div>
  );
}
