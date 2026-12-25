import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage, isKnowledgeDisabledError } from '../../lib/http.js';
import { useAuth } from '../../lib/auth.jsx';
import { navigate, useQuery } from '../../lib/router.js';
import { formatNumber, formatTime } from '../../lib/format.js';
import {
  Alert, Button, Card, Confirm, Drawer, ErrorState, Field, Input, JsonView, Menu,
  MarkdownView, PageHeader, SearchInput, Select, SkeletonRows, Stat, Table,
  Tabs, Tag, Textarea, Toolbar, useToast
} from '../../components/ui.jsx';
import { ListFilterBar, ListViewTabs, useListState } from '../../components/ListPattern.jsx';
import '../pages-b.css';

/**
 * 知识合并页：知识管理（条目 CRUD / 文档导入 / 扫描 / 索引 / 检索测试）
 * + 检索历史。深链接 ?tab=management|retrieval-logs（旧契约）。
 * 文档上传无独立 multipart 端点：浏览器读取文本文件后走 POST /knowledge/items。
 */

const TABS = [
  { key: 'management', label: '知识管理' },
  { key: 'retrieval-logs', label: '检索历史' }
];

/* L32 检索历史规格（L31 管理面分类为动态选项，规格在组件内构建） */
const LOGS_SPEC = {
  id: 'L32',
  fields: [
    { key: 'conversation', urlKey: 'log_conversation', label: '会话 ID', type: 'search',
      zone: 'primary', placeholder: '按会话 ID 筛选…' },
    { key: 'limit', urlKey: 'log_limit', label: '显示条数', type: 'select', zone: 'primary',
      defaultValue: '50', chip: false,
      options: [20, 50, 100, 200].map(n => ({ value: String(n), label: `最近 ${n} 条` })) }
  ],
  views: []
};

function useLoader(loader, deps, { skip = false } = {}) {
  const [state, setState] = useState({ data: null, loading: !skip, error: null });
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (skip) { setState({ data: null, loading: false, error: null }); return; }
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

export default function KnowledgePage() {
  const [query, patch] = useQuery();
  const tab = TABS.some(t => t.key === query.tab) ? query.tab : 'management';
  return (
    <div className="pgb pgb-knowledge">
      <PageHeader title="知识" description="维护知识条目与向量索引，查看历史检索记录。" />
      <Tabs tabs={TABS} value={tab} onChange={key => patch({ tab: key })} />
      {tab === 'management' ? <Management /> : <RetrievalLogs />}
    </div>
  );
}

function Management() {
  const toast = useToast();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('knowledge:write');
  const canDelete = hasPermission('knowledge:delete');
  const [query] = useQuery();
  const categoriesForSpec = useLoader(() => api.get('/knowledge/categories'), []);
  const specCategoryOptions = useMemo(() => {
    const opts = (Array.isArray(categoriesForSpec.data?.categories)
      ? categoriesForSpec.data.categories : [])
      .map(item => {
        const value = typeof item === 'string' ? item : (item.name || item.category);
        return value ? { value, label: value } : null;
      }).filter(Boolean);
    // 分类可由用户新建（自由值）：URL 中的未知分类保留为合法筛选，不被白名单清掉
    const current = query.kb_category || '';
    if (current && !opts.some(o => o.value === current)) {
      opts.push({ value: current, label: current });
    }
    return opts;
  }, [categoriesForSpec.data, query.kb_category]);
  const mgmtSpec = useMemo(() => ({
    id: 'L31',
    fields: [
      { key: 'q', urlKey: 'kb_q', label: '搜索', type: 'search', zone: 'primary',
        placeholder: '搜索标题或内容…' },
      { key: 'category', urlKey: 'kb_category', label: '分类', type: 'select', zone: 'primary',
        options: [{ value: '', label: '全部分类' }, ...specCategoryOptions] }
    ],
    views: [],
    page: { urlKey: 'kb_page', sizeUrlKey: 'kb_page_size', sizes: [10, 20, 50, 100], defaultSize: 20 }
  }), [specCategoryOptions]);
  const listState = useListState(mgmtSpec);
  const applied = listState.state.q;
  const category = listState.state.category;
  const { page, pageSize } = listState;
  const [editor, setEditor] = useState(null);
  const [detail, setDetail] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [busy, setBusy] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [confirmIndex, setConfirmIndex] = useState(null); // {key,label,fn,okText,danger}
  const [editorTouched, setEditorTouched] = useState(false);
  const fileRef = useRef(null);

  const list = useLoader(
    () => api.get('/knowledge/items', {
      category: category || undefined, search: applied || undefined,
      limit: pageSize, offset: (page - 1) * pageSize
    }),
    [category, applied, page, pageSize]
  );
  const stats = useLoader(() => api.get('/knowledge/stats'), []);
  const categories = categoriesForSpec;
  const indexStatus = useLoader(() => api.get('/knowledge/index-status'), []);

  const reloadAll = useCallback(() => {
    list.reload(); stats.reload(); categories.reload(); indexStatus.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.reload, stats.reload, categories.reload, indexStatus.reload]);

  const rows = Array.isArray(list.data?.items) ? list.data.items : [];
  const totalRaw = list.data?.total === undefined || list.data?.total === null
    ? null : Number(list.data.total);
  const total = totalRaw ?? rows.length;
  // 未启用信号：成功响应 enabled:false，或后端 disabled 错误（真实后端
  // /knowledge/stats 等直接抛「knowledge is disabled…」）。属配置状态，
  // 展示未启用空状态，不报加载失败；其余错误仍按失败处理。
  const disabled = list.data?.enabled === false || indexStatus.data?.enabled === false
    || stats.data?.enabled === false
    || [list.error, stats.error, categories.error, indexStatus.error]
      .some(err => isKnowledgeDisabledError(err));
  const partialStatsError = [stats.error, categories.error, indexStatus.error]
    .some(err => err && !isKnowledgeDisabledError(err));
  const listError = list.error && !isKnowledgeDisabledError(list.error) ? list.error : null;
  const categoryOptions = (Array.isArray(categories.data?.categories) ? categories.data.categories : [])
    .map(item => {
      const value = typeof item === 'string' ? item : (item.name || item.category);
      return value ? { value, label: value } : null;
    }).filter(Boolean);

  const openEditor = item => { setEditorTouched(false); setEditor({
    item: item || null,
    form: { category: item?.category || '', title: item?.title || '', content: item?.content || '' },
    error: ''
  }); };

  const save = async () => {
    const form = editor.form;
    setEditorTouched(true);
    if (!form.category.trim() || !form.title.trim() || !form.content.trim()) {
      requestAnimationFrame(() =>
        document.querySelector('[aria-invalid="true"]')?.focus?.());
      return;
    }
    setBusy('save');
    try {
      const payload = { category: form.category.trim(), title: form.title.trim(), content: form.content };
      if (editor.item?.id) await api.put(`/knowledge/items/${encodeURIComponent(editor.item.id)}`, payload);
      else await api.post('/knowledge/items', payload);
      toast.success(editor.item ? '知识条目已更新' : '知识条目已创建');
      setEditor(null);
      reloadAll();
    } catch (err) {
      setEditor(e => ({ ...e, error: errorMessage(err, '保存失败') }));
    } finally { setBusy(''); }
  };

  // 无 multipart 上传端点（契约盘点 /knowledge 12 端点）：浏览器本地读取
  // 文本文件预填编辑器，确认后走 POST /knowledge/items 保存，不直传文件。
  const importFiles = async files => {
    const list = [...(files || [])];
    if (!list.length) return;
    const totalSize = list.reduce((sum, f) => sum + f.size, 0);
    if (totalSize > 2 * 1024 * 1024) {
      toast.error('所选文件合计超过 2 MB，请拆分后再导入。');
      return;
    }
    try {
      const parts = [];
      for (const file of list) {
        const text = await file.text();
        if (text.includes('\u0000')) {
          toast.error(`「${file.name}」不是文本文件，仅支持 Markdown / TXT / JSON / CSV 等文本类文档。`);
          return;
        }
        parts.push(list.length > 1
          ? `# ${file.name.replace(/\.[^.]+$/, '')}\n\n${text}` : text);
      }
      setEditor({
        item: null,
        form: {
          category: category || '导入文档',
          title: list.length > 1
            ? `${list[0].name.replace(/\.[^.]+$/, '')} 等 ${list.length} 个文档`
            : list[0].name.replace(/\.[^.]+$/, ''),
          content: parts.join('\n\n---\n\n')
        },
        error: ''
      });
      toast.info(list.length > 1
        ? `已在本地读取 ${list.length} 个文本文件并合并预填，确认分类与标题后保存（文件本身不会上传）。`
        : `已在本地读取「${list[0].name}」并预填，确认分类与标题后保存（文件本身不会上传）。`);
    } catch (err) {
      toast.error(errorMessage(err, '读取文件失败'));
    }
  };

  const runAction = async (key, fn, okText) => {
    setBusy(key);
    try {
      const result = await fn();
      if (result?.error) throw new Error(result.error);
      toast.success(result?.message || okText);
      reloadAll();
    } catch (err) {
      toast.error(errorMessage(err, '操作失败'));
    } finally { setBusy(''); }
  };

  return (
    <div>
      {disabled ? (
        <div style={{ marginBottom: 16 }}>
          <Alert tone="info"
            action={(
              <Button size="sm" onClick={() => navigate('settings', { section: 'knowledge' })}>
                前往启用知识库
              </Button>
            )}>
            {list.data?.message || indexStatus.data?.message
              || '知识库未启用：开启并配置嵌入模型后，这里会显示知识条目与索引状态。'}
          </Alert>
        </div>
      ) : null}
      <div className="grid grid-stats">
        <Stat label="知识条目" icon="book"
          value={disabled ? '—' : stats.loading && !stats.data ? '…' : formatNumber(stats.data?.total_items ?? total)} />
        <Stat label="分类" icon="folder"
          value={disabled ? '—' : stats.loading && !stats.data ? '…' : formatNumber(stats.data?.total_categories ?? categoryOptions.length)} />
        <Stat label="已索引" icon="check"
          value={disabled ? '—' : indexStatus.loading && !indexStatus.data ? '…'
            : formatNumber(indexStatus.data?.indexed_items ?? indexStatus.data?.indexed ?? indexStatus.data?.total_indexed ?? 0)}
          sub={indexStatus.data?.running ? '索引构建中…' : ''} />
        <Stat label="待索引" icon="clock"
          value={disabled ? '—' : indexStatus.loading && !indexStatus.data ? '…' : formatNumber(indexStatus.data?.pending_items ?? 0)} />
      </div>

      <Card title={`知识条目${totalRaw === null ? '' : `（${totalRaw}）`}`} extra={(
        <Toolbar>
          <Button icon="refresh" loading={list.loading} onClick={reloadAll}>刷新</Button>
          <Button icon="search" onClick={() => setSearchOpen(true)}>检索测试</Button>
          {canWrite ? (
            <>
              <Menu label="索引维护" align="right"
                trigger={(
                  <Button icon="settings" disabled={disabled || Boolean(busy)}
                    aria-haspopup="menu">索引维护</Button>
                )}
                items={[
                  {
                    key: 'scan', label: '扫描目录', disabled: disabled || Boolean(busy),
                    onClick: () => setConfirmIndex({
                      key: 'scan', label: '扫描目录',
                      message: '将扫描知识库目录并登记新文件，确定继续吗？',
                      fn: () => api.post('/knowledge/scan'), okText: '扫描完成'
                    })
                  },
                  {
                    key: 'index', label: '补建索引', disabled: disabled || Boolean(busy),
                    onClick: () => setConfirmIndex({
                      key: 'index', label: '补建索引',
                      message: '将为尚未索引的条目构建向量索引，期间检索结果可能不完整。确定继续吗？',
                      fn: () => api.post('/knowledge/index', undefined, { query: { mode: 'missing' } }),
                      okText: '索引构建已启动'
                    })
                  },
                  {
                    key: 'index-full', label: '全量重建', danger: true,
                    disabled: disabled || Boolean(busy),
                    onClick: () => setConfirmIndex({
                      key: 'index-full', label: '全量重建索引', danger: true,
                      message: '将删除现有向量索引并全量重建，重建期间检索不可用或结果不完整，且会消耗嵌入模型额度。确定继续吗？',
                      fn: () => api.post('/knowledge/index', undefined, { query: { mode: 'full' } }),
                      okText: '全量重建索引已启动'
                    })
                  }
                ]} />
              <Button icon="upload" disabled={disabled} onClick={() => fileRef.current?.click()}>导入文档</Button>
              <input ref={fileRef} type="file" hidden multiple
                accept=".md,.markdown,.txt,.json,.csv,.log,.yaml,.yml,.xml,.html"
                onChange={e => { importFiles(e.target.files); e.target.value = ''; }} />
              <Button variant="primary" icon="plus" disabled={disabled} onClick={() => openEditor(null)}>新建条目</Button>
            </>
          ) : null}
        </Toolbar>
      )}>
        <ListViewTabs spec={mgmtSpec} list={listState} ariaLabel="知识管理"
          loading={list.loading}
          error={listError && !list.data ? listError : null}
          total={disabled ? undefined : totalRaw}
          pageCount={disabled ? undefined : rows.length} />
        <ListFilterBar spec={mgmtSpec} list={listState} label="知识条目筛选"
          actions={(
            <>
              <Button icon="search" onClick={() => listState.submitSearch()}>搜索</Button>
              {partialStatsError ? (
                <span className="muted small">部分统计加载失败，条目列表不受影响。</span>
              ) : null}
            </>
          )} />
        {listError && !list.loading ? (
          <ErrorState error={listError} onRetry={list.reload} />
        ) : (
          <Table
            columns={[
              { key: 'title', label: '标题', ellipsis: true,
                render: row => <strong>{row.title || row.filePath || '未命名条目'}</strong> },
              { key: 'category', label: '分类', width: 160,
                render: row => (row.category ? <Tag tone="brand">{row.category}</Tag> : '—') },
              { key: 'updatedAt', label: '更新时间', width: 170,
                render: row => formatTime(row.updatedAt || row.updated_at) }
            ]}
            rows={rows} rowKey={row => row.id || row.filePath || row.title}
            loading={list.loading}
            emptyTitle={disabled ? '知识库未启用'
              : listState.isFiltered ? '没有符合条件的结果' : '暂无知识条目'}
            emptyDescription={disabled
              ? '在系统设置的知识库分区开启并配置嵌入模型后，即可新建或导入知识条目。'
              : listState.isFiltered ? '调整或清除筛选条件后再试。'
                : canWrite ? '新建条目或导入文档后，这里会显示知识内容。' : '当前账号只能查看，暂无可显示的条目。'}
            emptyAction={!disabled && listState.isFiltered ? (
              <Button size="sm" onClick={listState.clearAll}>清除筛选</Button>
            ) : undefined}
            actions={row => (
              <>
                <Button variant="text" size="sm" onClick={() => setDetail(row)}>详情</Button>
                {canWrite ? <Button variant="text" size="sm" disabled={disabled} onClick={() => openEditor(row)}>编辑</Button> : null}
                {canDelete ? <Button variant="text" size="sm" className="danger" onClick={() => setConfirmDelete(row)}>删除</Button> : null}
              </>
            )}
            pagination={{ page, pageSize, total, totalKnown: totalRaw !== null,
              pageCount: rows.length, onPage: listState.setPage,
              onPageSize: listState.setPageSize }}
          />
        )}
      </Card>

      <Drawer open={Boolean(editor)} wide title={editor?.item ? '编辑知识条目' : '新建知识条目'}
        onClose={() => setEditor(null)}
        footer={(
          <>
            <Button onClick={() => setEditor(null)} disabled={busy === 'save'}>取消</Button>
            <Button variant="primary" loading={busy === 'save'} onClick={save}>保存</Button>
          </>
        )}>
        {editor ? (
          <>
            {editor.error ? <Alert tone="error">{editor.error}</Alert> : null}
            <Field label="分类" required hint="可填写新分类，保存后即成为可选分类。"
              error={editorTouched && !editor.form.category.trim() ? '分类为必填项。' : undefined}>
              <Input value={editor.form.category} placeholder="例如：漏洞知识"
                invalid={Boolean(editorTouched && !editor.form.category.trim())}
                onBlur={() => setEditorTouched(true)}
                onChange={e => setEditor(s => ({ ...s, form: { ...s.form, category: e.target.value } }))} />
            </Field>
            <Field label="标题" required
              error={editorTouched && !editor.form.title.trim() ? '标题为必填项。' : undefined}>
              <Input value={editor.form.title}
                invalid={Boolean(editorTouched && !editor.form.title.trim())}
                onBlur={() => setEditorTouched(true)}
                onChange={e => setEditor(s => ({ ...s, form: { ...s.form, title: e.target.value } }))} />
            </Field>
            <Field label="内容" required
              error={editorTouched && !editor.form.content.trim() ? '内容为必填项。' : undefined}
              hint="支持 Markdown。导入文档为本地读取文本后预填（无文件上传端点），保存时只提交文本内容。">
              <Textarea rows={16} value={editor.form.content}
                invalid={Boolean(editorTouched && !editor.form.content.trim())}
                onBlur={() => setEditorTouched(true)}
                onChange={e => setEditor(s => ({ ...s, form: { ...s.form, content: e.target.value } }))} />
            </Field>
          </>
        ) : null}
      </Drawer>

      <Drawer open={Boolean(detail)} wide title={detail?.title || '知识条目详情'} onClose={() => setDetail(null)}>
        {detail ? (
          <>
            <dl className="kv">
              <dt>分类</dt><dd>{detail.category || '—'}</dd>
              <dt>文件路径</dt><dd className="mono">{detail.filePath || '—'}</dd>
              <dt>创建时间</dt><dd>{formatTime(detail.createdAt || detail.created_at)}</dd>
              <dt>更新时间</dt><dd>{formatTime(detail.updatedAt || detail.updated_at)}</dd>
            </dl>
            <div style={{ marginTop: 18 }}>
              <MarkdownView source={detail.content || ''} />
              {!detail.content ? <p className="muted">该条目未返回正文，请查看源文件。</p> : null}
            </div>
          </>
        ) : null}
      </Drawer>

      <SearchTest open={searchOpen} onClose={() => setSearchOpen(false)} />

      <Confirm open={Boolean(confirmIndex)} danger={Boolean(confirmIndex?.danger)}
        title={confirmIndex?.label || '索引维护'}
        message={confirmIndex?.message || ''}
        confirmLabel={confirmIndex?.label || '确认'}
        loading={Boolean(confirmIndex && busy === confirmIndex.key)}
        onCancel={() => setConfirmIndex(null)}
        onConfirm={async () => {
          const target = confirmIndex;
          await runAction(target.key, target.fn, target.okText);
          setConfirmIndex(null);
        }} />

      <Confirm open={Boolean(confirmDelete)} danger title="删除知识条目"
        message={`确定删除「${confirmDelete?.title || confirmDelete?.filePath || ''}」吗？此操作不可恢复。`}
        confirmLabel="删除" loading={busy === 'delete'}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={async () => {
          setBusy('delete');
          try {
            await api.del(`/knowledge/items/${encodeURIComponent(confirmDelete.id)}`);
            toast.success('已删除');
            setConfirmDelete(null);
            reloadAll();
          } catch (err) { toast.error(errorMessage(err, '删除失败')); }
          finally { setBusy(''); }
        }} />
    </div>
  );
}

function SearchTest({ open, onClose }) {
  const [queryText, setQueryText] = useState('');
  const [topK, setTopK] = useState(5);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!queryText.trim()) return;
    setBusy(true); setError(null);
    try {
      setResult(await api.post('/knowledge/search', { query: queryText.trim(), topK: Number(topK) || 5 }));
    } catch (err) { setError(err); setResult(null); }
    finally { setBusy(false); }
  };
  const hits = Array.isArray(result?.results) ? result.results : [];
  return (
    <Drawer open={open} wide title="知识检索测试" onClose={onClose}>
      <Toolbar>
        <SearchInput value={queryText} placeholder="输入检索问题…" ariaLabel="检索问题"
          onChange={v => { setQueryText(v); setResult(null); setError(null); }}
          onSubmit={run} />
        <Select value={topK} aria-label="返回条数"
          onChange={e => { setTopK(Number(e.target.value)); setResult(null); setError(null); }}
          options={[3, 5, 10, 20].map(n => ({ value: n, label: `Top ${n}` }))} />
        <Button variant="primary" icon="search" loading={busy} disabled={!queryText.trim()} onClick={run}>检索</Button>
      </Toolbar>
      {error ? <ErrorState error={error} onRetry={run} /> : null}
      {busy ? <SkeletonRows rows={4} /> : null}
      {result && !busy ? (
        hits.length ? hits.map((hit, i) => (
          <Card key={hit.id || i} pad className="pgb-result">
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <strong>{hit.item?.title || hit.title || hit.id || `结果 ${i + 1}`}</strong>
              {hit.score !== undefined ? <Tag tone="info">相似度 {Number(hit.score).toFixed(3)}</Tag> : null}
              {hit.item?.category || hit.category ? <Tag>{hit.item?.category || hit.category}</Tag> : null}
            </div>
            <MarkdownView source={String(hit.content || hit.item?.content || '').slice(0, 1200)} />
          </Card>
        )) : <p className="muted">没有命中结果，可先确认索引已构建完成。</p>
      ) : null}
    </Drawer>
  );
}

function RetrievalLogs() {
  const toast = useToast();
  const { hasPermission } = useAuth();
  const canDelete = hasPermission('knowledge:delete');
  const listState = useListState(LOGS_SPEC);
  const applied = listState.state.conversation;
  const limit = Number(listState.state.limit);
  const [detail, setDetail] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const logs = useLoader(
    () => api.get('/knowledge/retrieval-logs', { conversationId: applied || undefined, limit }),
    [applied, limit]
  );
  const rows = Array.isArray(logs.data?.logs) ? logs.data.logs : [];
  const totalRaw = logs.data?.total === undefined || logs.data?.total === null
    ? null : Number(logs.data.total);

  return (
    <Card title={`检索历史${totalRaw === null ? '' : `（${totalRaw}）`}`} extra={(
      <Button icon="refresh" loading={logs.loading} onClick={logs.reload}>刷新</Button>
    )}>
      <ListViewTabs spec={LOGS_SPEC} list={listState} ariaLabel="检索历史"
        loading={logs.loading}
        error={logs.error && !logs.data && !isKnowledgeDisabledError(logs.error) ? logs.error : null}
        total={totalRaw} pageCount={rows.length} />
      <ListFilterBar spec={LOGS_SPEC} list={listState} label="检索历史筛选"
        actions={(
          <Button icon="search" onClick={() => listState.submitSearch()}>筛选</Button>
        )} />
      {logs.error && !logs.loading && isKnowledgeDisabledError(logs.error) ? (
        <div>
          <Alert tone="info"
            action={(
              <Button size="sm" onClick={() => navigate('settings', { section: 'knowledge' })}>
                前往启用知识库
              </Button>
            )}>
            知识库未启用，暂无检索历史。开启后对话中的知识检索记录会出现在这里。
          </Alert>
        </div>
      ) : logs.error && !logs.loading ? (
        <ErrorState error={logs.error} onRetry={logs.reload} />
      ) : (
        <Table
          columns={[
            { key: 'query', label: '检索问题', ellipsis: true, render: row => row.query || '（无查询文本）' },
            { key: 'riskType', label: '风险类型', width: 140,
              render: row => (row.riskType ? <Tag tone="warning">{row.riskType}</Tag> : '—') },
            { key: 'retrievedItems', label: '命中条目', width: 150,
              render: row => {
                const v = row.retrievedItems;
                if (Array.isArray(v)) return `${v.length} 条`;
                return v ?? row.retrievedCount ?? '—';
              } },
            { key: 'conversationId', label: '会话', width: 210,
              render: row => <span className="mono">{row.conversationId || '—'}</span> },
            { key: 'createdAt', label: '时间', width: 170,
              render: row => formatTime(row.createdAt || row.created_at) }
          ]}
          rows={rows} rowKey={row => row.id} loading={logs.loading}
          emptyTitle={listState.isFiltered ? '没有符合条件的结果' : '暂无检索历史'}
          emptyDescription={listState.isFiltered
            ? '调整或清除筛选条件后再试。'
            : '对话中触发知识检索后，记录会出现在这里。'}
          emptyAction={listState.isFiltered ? (
            <Button size="sm" onClick={listState.clearAll}>清除筛选</Button>
          ) : undefined}
          actions={row => (
            <>
              <Button variant="text" size="sm" onClick={() => setDetail(row)}>详情</Button>
              {canDelete ? (
                <Button variant="text" size="sm" className="danger" onClick={() => setConfirmDelete(row)}>删除</Button>
              ) : null}
            </>
          )}
        />
      )}

      <Drawer open={Boolean(detail)} wide title="检索记录详情" onClose={() => setDetail(null)}>
        {detail ? (
          <>
            <dl className="kv">
              <dt>记录 ID</dt><dd className="mono">{detail.id || '—'}</dd>
              <dt>检索问题</dt><dd>{detail.query || '（无查询文本）'}</dd>
              <dt>风险类型</dt><dd>{detail.riskType || '—'}</dd>
              <dt>会话 ID</dt><dd className="mono">{detail.conversationId || '—'}</dd>
              <dt>消息 ID</dt><dd className="mono">{detail.messageId || '—'}</dd>
              <dt>时间</dt><dd>{formatTime(detail.createdAt || detail.created_at)}</dd>
            </dl>
            <h4 style={{ margin: '18px 0 8px' }}>原始数据</h4>
            <JsonView value={detail} />
          </>
        ) : null}
      </Drawer>

      <Confirm open={Boolean(confirmDelete)} danger title="删除检索记录"
        message={`确定删除这条检索记录吗？${confirmDelete?.query ? `「${confirmDelete.query}」` : ''}`}
        confirmLabel="删除" loading={deleting}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={async () => {
          setDeleting(true);
          try {
            await api.del(`/knowledge/retrieval-logs/${encodeURIComponent(confirmDelete.id)}`);
            toast.success('已删除');
            setConfirmDelete(null);
            logs.reload();
          } catch (err) { toast.error(errorMessage(err, '删除失败')); }
          finally { setDeleting(false); }
        }} />
    </Card>
  );
}
