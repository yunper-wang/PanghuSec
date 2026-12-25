import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage } from '../../lib/http.js';
import { useAuth } from '../../lib/auth.jsx';
import { useQuery } from '../../lib/router.js';
import { formatBytes, formatNumber, formatPercent, formatTime } from '../../lib/format.js';
import {
  Alert, Button, Card, Confirm, Drawer, ErrorState, Field, Input, MarkdownView,
  PageHeader, SearchInput, SkeletonRows, Stat, Table, Tabs, Tag, Textarea,
  Toolbar, useToast
} from '../../components/ui.jsx';
import { ListFilterBar, ListViewTabs, useListState } from '../../components/ListPattern.jsx';
import '../pages-b.css';

/**
 * 技能合并页：技能状态（调用统计）+ 技能管理（目录 CRUD / 文件编辑）。
 * 深链接 ?tab=monitor|management，默认 monitor（旧契约）。
 * 注：契约无技能启停端点，列表仅展示后端返回的 enabled 状态（若有），不做假开关。
 */

const TABS = [
  { key: 'monitor', label: '技能状态' },
  { key: 'management', label: '技能管理' }
];

/* L33/L34 v3 列表模式规格：同路由两面 urlKey 带前缀 */
const MONITOR_SPEC = {
  id: 'L33',
  fields: [
    { key: 'q', urlKey: 'stat_q', label: '搜索', type: 'search', zone: 'primary',
      placeholder: '搜索技能…' },
    { key: 'filter', urlKey: 'stat_filter', label: '调用情况', type: 'select', zone: 'primary',
      defaultValue: 'all',
      options: [
        { value: 'all', label: '全部' },
        { value: 'failed', label: '有失败记录' },
        { value: 'unused', label: '未调用' }
      ] }
  ],
  views: [
    { id: 'all', label: '全部', patch: { filter: 'all' }, activeWhen: s => s.filter === 'all' },
    { id: 'failed', label: '有失败记录', patch: { filter: 'failed' },
      activeWhen: s => s.filter === 'failed' },
    { id: 'unused', label: '未调用', patch: { filter: 'unused' },
      activeWhen: s => s.filter === 'unused' }
  ]
};
const MANAGEMENT_SPEC = {
  id: 'L34',
  fields: [
    { key: 'q', urlKey: 'skill_q', label: '搜索', type: 'search', zone: 'primary',
      placeholder: '搜索技能…' }
  ],
  views: [],
  page: { urlKey: 'skill_page', sizeUrlKey: 'skill_page_size', sizes: [10, 20, 50, 100], defaultSize: 20 }
};

function useLoader(loader, deps) {
  const [state, setState] = useState({ data: null, loading: true, error: null });
  const seq = useRef(0);
  const load = useCallback(async () => {
    const id = ++seq.current;
    setState(s => ({ ...s, loading: true }));
    try {
      const data = await loader();
      if (id === seq.current) setState({ data, loading: false, error: null });
    } catch (error) {
      if (id === seq.current) setState(s => ({ ...s, loading: false, error }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { load(); }, [load]);
  return { ...state, reload: load };
}

export default function SkillsPage() {
  const [query, patch] = useQuery();
  const tab = TABS.some(t => t.key === query.tab) ? query.tab : 'monitor';
  return (
    <div className="pgb pgb-skills">
      <PageHeader title="技能" description="查看技能调用情况，维护技能目录与文件。" />
      <Tabs tabs={TABS} value={tab} onChange={key => patch({ tab: key })} />
      {tab === 'monitor' ? <Monitor /> : <Management />}
    </div>
  );
}

function Monitor() {
  const toast = useToast();
  const { hasPermission } = useAuth();
  const canDelete = hasPermission('skills:delete');
  const [confirm, setConfirm] = useState(null); // {name|null}
  const [busy, setBusy] = useState(false);
  const listState = useListState(MONITOR_SPEC);
  const { state: filters, draftKeyword: keyword } = listState;
  useEffect(() => {
    if (keyword.trim() === filters.q) return undefined;
    const timer = setTimeout(() => listState.submitSearch(keyword), 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyword, filters.q]);
  const stats = useLoader(() => api.get('/skills/stats'), []);
  const allRows = Array.isArray(stats.data?.stats) ? stats.data.stats : [];
  const rows = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    return allRows.filter(row => {
      const failed = row.failed_calls ?? Math.max(0, (row.total_calls || 0) - (row.success_calls || 0));
      if (filters.filter === 'failed' && !(failed > 0)) return false;
      if (filters.filter === 'unused' && Number(row.total_calls || 0) !== 0) return false;
      if (!needle) return true;
      return String(row.skill_name || row.name || '').toLowerCase().includes(needle);
    });
  }, [allRows, keyword, filters.filter]);
  const totalCalls = Number(stats.data?.total_calls || 0);
  const totalSuccess = Number(stats.data?.total_success || 0);
  const rate = totalCalls > 0 ? totalSuccess / totalCalls : null;

  const clear = async () => {
    setBusy(true);
    try {
      if (confirm.name) await api.del(`/skills/${encodeURIComponent(confirm.name)}/stats`);
      else await api.del('/skills/stats');
      toast.success(confirm.name ? '该技能统计已清除' : '全部技能统计已清除');
      setConfirm(null);
      stats.reload();
    } catch (err) { toast.error(errorMessage(err, '清除失败')); }
    finally { setBusy(false); }
  };

  return (
    <div>
      <div className="grid grid-stats">
        <Stat label="技能总数" icon="puzzle"
          value={stats.loading && !stats.data ? '…' : formatNumber(stats.data?.total_skills || 0)} />
        <Stat label="总调用" icon="bolt"
          value={stats.loading && !stats.data ? '…' : formatNumber(totalCalls)} />
        <Stat label="成功调用" icon="check"
          value={stats.loading && !stats.data ? '…' : formatNumber(totalSuccess)} />
        <Stat label="成功率" icon="target"
          value={rate === null ? '—' : formatPercent(rate, { ratio: true })}
          sub="成功调用 / 总调用" tone={rate !== null && rate < 0.8 ? 'warning' : undefined} />
      </div>
      <Card title="按技能统计"
        extra={(
          <Toolbar>
            <Button icon="refresh" loading={stats.loading} onClick={stats.reload}>刷新</Button>
            {canDelete ? (
              <Button variant="ghost" className="danger" disabled={!totalCalls} onClick={() => setConfirm({ name: null })}>
                清除全部统计
              </Button>
            ) : null}
          </Toolbar>
        )}>
        <ListViewTabs spec={MONITOR_SPEC} list={listState} ariaLabel="技能状态视图"
          loading={stats.loading} error={stats.error && !stats.data ? stats.error : null}
          total={rows.length} />
        <ListFilterBar spec={MONITOR_SPEC} list={listState} label="技能状态筛选" />
        {stats.data?.skills_dir ? (
          <p className="muted small" style={{ marginBottom: 10 }}>
            技能目录：<span className="mono">{stats.data.skills_dir}</span>
          </p>
        ) : null}
        {stats.error && !stats.loading ? (
          <ErrorState error={stats.error} onRetry={stats.reload} />
        ) : (
          <Table
            columns={[
              { key: 'skill_name', label: '技能', render: row => <strong>{row.skill_name || row.name || '—'}</strong> },
              { key: 'total_calls', label: '调用', width: 110, render: row => formatNumber(row.total_calls || 0) },
              { key: 'success_calls', label: '成功', width: 110, render: row => formatNumber(row.success_calls || 0) },
              { key: 'failed_calls', label: '失败', width: 110,
                render: row => formatNumber(row.failed_calls ?? Math.max(0, (row.total_calls || 0) - (row.success_calls || 0))) },
              { key: 'rate', label: '成功率', width: 110,
                render: row => (row.total_calls > 0
                  ? formatPercent((row.success_calls || 0) / row.total_calls, { ratio: true }) : '—') },
              { key: 'last_call_time', label: '最近调用', width: 180,
                render: row => formatTime(row.last_call_time) }
            ]}
            rows={rows} rowKey={row => row.skill_name || row.name}
            loading={stats.loading}
            emptyTitle={listState.isFiltered || keyword ? '没有符合条件的结果' : '暂无调用统计'}
            emptyDescription={listState.isFiltered || keyword
              ? '调整或清除筛选条件后再试。'
              : '技能被调用后，这里会按技能汇总成功与失败次数。'}
            emptyAction={listState.isFiltered ? (
              <Button size="sm" onClick={listState.clearAll}>清除筛选</Button>
            ) : undefined}
            actions={canDelete ? row => (
              Number(row.total_calls) > 0 ? (
                <Button variant="text" size="sm" className="danger"
                  onClick={() => setConfirm({ name: row.skill_name || row.name })}>清除统计</Button>
              ) : <span className="faint">—</span>
            ) : undefined}
          />
        )}
      </Card>
      <Confirm open={Boolean(confirm)} danger
        title={confirm?.name ? '清除技能统计' : '清除全部统计'}
        message={confirm?.name
          ? `确定清除技能「${confirm.name}」的调用统计吗？`
          : '确定清除全部技能的调用统计吗？此操作不可恢复。'}
        confirmLabel="清除" loading={busy}
        onCancel={() => setConfirm(null)} onConfirm={clear} />
    </div>
  );
}

function Management() {
  const toast = useToast();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('skills:write');
  const canDelete = hasPermission('skills:delete');
  const listState = useListState(MANAGEMENT_SPEC);
  const applied = listState.state.q;
  const { page, pageSize } = listState;
  const [detail, setDetail] = useState(null);
  const [editor, setEditor] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [busy, setBusy] = useState('');

  const list = useLoader(
    () => api.get('/skills', { search: applied || undefined, limit: pageSize, offset: (page - 1) * pageSize }),
    [applied, page, pageSize]
  );
  const rows = Array.isArray(list.data?.skills) ? list.data.skills : [];
  // 计数口径：无 total 时只标「本页 N 条」，禁止拿本页条数冒充总数
  const totalRaw = list.data?.total === undefined || list.data?.total === null
    ? null : Number(list.data.total);
  const total = totalRaw ?? rows.length;

  const [editorTouched, setEditorTouched] = useState(false);
  const save = async () => {
    const form = editor.form;
    setEditorTouched(true);
    if (!/^[a-z0-9-]+$/.test(form.name.trim())
      || !form.description.trim() || !form.content.trim()) {
      requestAnimationFrame(() =>
        document.querySelector('[aria-invalid="true"]')?.focus?.());
      return;
    }
    setBusy('save');
    try {
      await api.post('/skills', {
        name: form.name.trim(), description: form.description.trim(), content: form.content
      });
      toast.success('技能已创建');
      setEditor(null);
      list.reload();
    } catch (err) {
      setEditor(e => ({ ...e, error: errorMessage(err, '创建失败') }));
    } finally { setBusy(''); }
  };

  return (
    <div>
      <Card title={`技能目录${totalRaw === null ? '' : `（${totalRaw}）`}`} extra={(
        <Toolbar>
          <Button icon="refresh" loading={list.loading} onClick={list.reload}>刷新</Button>
          {canWrite ? (
            <Button variant="primary" icon="plus"
              onClick={() => setEditor({ form: { name: '', description: '', content: '' }, error: '' })}>
              新建技能
            </Button>
          ) : null}
        </Toolbar>
      )}>
        <ListViewTabs spec={MANAGEMENT_SPEC} list={listState} ariaLabel="技能管理"
          loading={list.loading} error={list.error && !list.data ? list.error : null}
          total={totalRaw} pageCount={rows.length} />
        <ListFilterBar spec={MANAGEMENT_SPEC} list={listState} label="技能筛选"
          actions={(
            <Button icon="search" onClick={() => listState.submitSearch()}>搜索</Button>
          )} />
        {list.error && !list.loading ? (
          <ErrorState error={list.error} onRetry={list.reload} />
        ) : (
          <Table
            columns={[
              { key: 'name', label: '技能', ellipsis: true, render: row => (
                <span>
                  <strong>{row.name || row.id || '—'}</strong>
                  {row.enabled === false ? <> <Tag>已停用</Tag></> : row.enabled === true ? <> <Tag tone="success">已启用</Tag></> : null}
                  <span className="muted small ellipsis" title={row.description || undefined}
                    style={{ display: 'block', maxWidth: 520 }}>{row.description || ''}</span>
                </span>
              ) },
              { key: 'version', label: '版本', width: 100, render: row => row.version || '—' },
              { key: 'file_count', label: '文件数', width: 90, render: row => row.file_count ?? '—' },
              { key: 'file_size', label: '大小', width: 110, render: row => formatBytes(row.file_size) },
              { key: 'mod_time', label: '更新时间', width: 170, render: row => formatTime(row.mod_time) }
            ]}
            rows={rows} rowKey={row => row.id || row.name} loading={list.loading}
            emptyTitle={listState.isFiltered ? '没有符合条件的结果' : '暂无技能'}
            emptyDescription={listState.isFiltered
              ? '调整或清除筛选条件后再试。'
              : (canWrite ? '新建技能后，可在详情中编辑其文件。' : '当前账号只能查看，暂无可显示的技能。')}
            emptyAction={listState.isFiltered ? (
              <Button size="sm" onClick={listState.clearAll}>清除筛选</Button>
            ) : undefined}
            actions={row => (
              <>
                <Button variant="text" size="sm" onClick={() => setDetail(row)}>
                  {canWrite ? '详情 / 编辑' : '详情'}
                </Button>
                {canDelete ? (
                  <Button variant="text" size="sm" className="danger" onClick={() => setConfirmDelete(row)}>删除</Button>
                ) : null}
              </>
            )}
            pagination={{ page, pageSize, total, totalKnown: totalRaw !== null,
              pageCount: rows.length, onPage: listState.setPage,
              onPageSize: listState.setPageSize }}
          />
        )}
      </Card>

      <Drawer open={Boolean(editor)} wide title="新建技能" onClose={() => setEditor(null)}
        footer={(
          <>
            <Button onClick={() => setEditor(null)} disabled={busy === 'save'}>取消</Button>
            <Button variant="primary" loading={busy === 'save'} onClick={save}>创建</Button>
          </>
        )}>
        {editor ? (
          <>
            {editor.error ? <Alert tone="error">{editor.error}</Alert> : null}
            <Field label="技能目录名" required hint="小写字母、数字和连字符，例如 web-recon。"
              error={editorTouched && !/^[a-z0-9-]+$/.test(editor.form.name.trim())
                ? '技能目录名只能包含小写字母、数字和连字符。' : undefined}>
              <Input value={editor.form.name} placeholder="web-recon"
                invalid={Boolean(editorTouched && !/^[a-z0-9-]+$/.test(editor.form.name.trim()))}
                onBlur={() => setEditorTouched(true)}
                onChange={e => setEditor(s => ({ ...s, form: { ...s.form, name: e.target.value } }))} />
            </Field>
            <Field label="描述" required
              error={editorTouched && !editor.form.description.trim() ? '描述为必填项。' : undefined}>
              <Input value={editor.form.description}
                invalid={Boolean(editorTouched && !editor.form.description.trim())}
                onBlur={() => setEditorTouched(true)}
                onChange={e => setEditor(s => ({ ...s, form: { ...s.form, description: e.target.value } }))} />
            </Field>
            <Field label="技能正文" required hint="Markdown 格式，将作为技能说明文件保存。"
              error={editorTouched && !editor.form.content.trim() ? '技能正文为必填项。' : undefined}>
              <Textarea rows={16} value={editor.form.content}
                invalid={Boolean(editorTouched && !editor.form.content.trim())}
                onBlur={() => setEditorTouched(true)}
                onChange={e => setEditor(s => ({ ...s, form: { ...s.form, content: e.target.value } }))} />
            </Field>
          </>
        ) : null}
      </Drawer>

      <SkillDetail skill={detail} canWrite={canWrite} onClose={() => setDetail(null)} />

      <Confirm open={Boolean(confirmDelete)} danger title="删除技能"
        message={`确定删除技能「${confirmDelete?.name || confirmDelete?.id || ''}」吗？其目录文件将一并删除，此操作不可恢复。`}
        confirmLabel="删除" loading={busy === 'delete'}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={async () => {
          setBusy('delete');
          try {
            await api.del(`/skills/${encodeURIComponent(confirmDelete.id || confirmDelete.name)}`);
            toast.success('已删除');
            setConfirmDelete(null);
            list.reload();
          } catch (err) { toast.error(errorMessage(err, '删除失败')); }
          finally { setBusy(''); }
        }} />
    </div>
  );
}

function SkillDetail({ skill, canWrite, onClose }) {
  const toast = useToast();
  const [files, setFiles] = useState([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState(null);
  const [activeFile, setActiveFile] = useState('');
  const [content, setContent] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pendingAction, setPendingAction] = useState(null); // {type:'file'|'close', path?}
  const dirty = Boolean(activeFile) && content !== savedContent;
  const skillKey = skill ? (skill.id || skill.name) : null;

  useEffect(() => {
    if (!skillKey) return;
    setFiles([]); setActiveFile(''); setContent(''); setSavedContent('');
    setFilesError(null); setFilesLoading(true);
    let cancelled = false;
    api.get(`/skills/${encodeURIComponent(skillKey)}/files`)
      .then(payload => { if (!cancelled) setFiles(Array.isArray(payload?.files) ? payload.files : []); })
      .catch(err => { if (!cancelled) setFilesError(err); })
      .finally(() => { if (!cancelled) setFilesLoading(false); });
    return () => { cancelled = true; };
  }, [skillKey]);

  const requestOpenFile = path => {
    if (path === activeFile) return;
    if (dirty) { setPendingAction({ type: 'file', path }); return; }
    openFile(path);
  };
  const requestClose = () => {
    if (dirty) { setPendingAction({ type: 'close' }); return; }
    onClose();
  };

  const openFile = async path => {
    setLoading(true);
    try {
      const payload = await api.get(`/skills/${encodeURIComponent(skillKey)}/file`, { path });
      setActiveFile(path);
      setContent(payload?.content || '');
      setSavedContent(payload?.content || '');
    } catch (err) { toast.error(errorMessage(err, '读取文件失败')); }
    finally { setLoading(false); }
  };

  const saveFile = async () => {
    setSaving(true);
    try {
      await api.put(`/skills/${encodeURIComponent(skillKey)}/file`, { path: activeFile, content });
      setSavedContent(content);
      toast.success('文件已保存');
    } catch (err) { toast.error(errorMessage(err, '保存失败')); }
    finally { setSaving(false); }
  };

  const fileList = files.map(item => (typeof item === 'string' ? item : item.path || item.name)).filter(Boolean);

  return (
    <Drawer open={Boolean(skill)} wide title={skill?.name || skill?.id || '技能详情'}
      onClose={requestClose}>
      {skill ? (
        <div>
          <dl className="kv">
            <dt>目录</dt><dd className="mono">{skill.id || skill.dir_name || '—'}</dd>
            <dt>版本</dt><dd>{skill.version || '—'}</dd>
            <dt>路径</dt><dd className="mono">{skill.path || '—'}</dd>
            <dt>文件数</dt><dd>{skill.file_count ?? '—'}</dd>
            <dt>触发词</dt><dd>{Array.isArray(skill.triggers) && skill.triggers.length ? skill.triggers.join('、') : '—'}</dd>
            <dt>标签</dt><dd>{Array.isArray(skill.tags) && skill.tags.length ? skill.tags.join('、') : '—'}</dd>
          </dl>
          {skill.description ? <p className="muted" style={{ marginTop: 12 }}>{skill.description}</p> : null}

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(160px, 230px) minmax(0, 1fr)', gap: 24, marginTop: 22 }}>
            <div>
              <h4 style={{ marginBottom: 8 }}>文件</h4>
              {filesLoading ? <SkeletonRows rows={5} />
                : filesError ? <ErrorState error={filesError} /> : fileList.length ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {fileList.map(path => (
                    <Button key={path} size="sm" variant="ghost"
                      className={path === activeFile ? 'pgb-file-active' : ''}
                      aria-current={path === activeFile ? 'true' : undefined}
                      title={path}
                      style={{ justifyContent: 'flex-start' }} onClick={() => requestOpenFile(path)}>
                      <span className="mono ellipsis">{path}</span>
                    </Button>
                  ))}
                </div>
              ) : <p className="muted small">该技能目录下暂无文件。</p>}
            </div>
            <div>
              <Toolbar>
                <strong className="ellipsis" title={activeFile || undefined}>
                  {activeFile || '选择左侧文件查看 / 编辑'}
                </strong>
                {dirty ? <Tag tone="warning">未保存</Tag> : null}
                <Toolbar.Spacer />
                {activeFile ? (
                  <Button size="sm" icon="copy" onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(content);
                      toast.success('文件内容已复制');
                    } catch { toast.error('复制失败，请手动选择文本'); }
                  }}>复制</Button>
                ) : null}
                {canWrite && activeFile ? (
                  <Button size="sm" variant="primary" loading={saving}
                    disabled={!dirty} onClick={saveFile}>保存文件</Button>
                ) : null}
              </Toolbar>
              {loading ? <SkeletonRows rows={6} /> : activeFile ? (
                <Textarea code rows={22} value={content} readOnly={!canWrite}
                  aria-label={`${activeFile} 内容${canWrite ? '' : '（只读，可复制）'}`}
                  onChange={e => setContent(e.target.value)} />
              ) : (
                <MarkdownView source={skill.description || ''} />
              )}
              {!canWrite && activeFile ? (
                <p className="muted small">当前账号无技能写权限，文件为只读，可选择文本或点「复制」。</p>
              ) : null}
            </div>
          </div>
          <Confirm open={Boolean(pendingAction)} danger title="放弃未保存的修改？"
            message={`文件 ${activeFile} 有未保存的修改，${pendingAction?.type === 'close' ? '关闭抽屉' : '切换文件'}将丢失这些修改。确定继续吗？`}
            confirmLabel="放弃修改"
            onCancel={() => setPendingAction(null)}
            onConfirm={() => {
              const action = pendingAction;
              setPendingAction(null);
              if (action.type === 'close') onClose();
              else openFile(action.path);
            }} />
        </div>
      ) : null}
    </Drawer>
  );
}
