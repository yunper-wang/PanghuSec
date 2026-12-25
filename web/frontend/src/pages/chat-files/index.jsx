import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Button, Card, Confirm, Drawer, ErrorState, Field, IconBtn, Input, MarkdownView,
  Menu, PageHeader, Pagination, SearchInput, Select, SkeletonRows, Table, Tabs, Tag,
  Textarea, Toolbar, useToast
} from '../../components/ui.jsx';
import { useAuth } from '../../lib/auth.jsx';
import { errorMessage } from '../../lib/http.js';
import { navigate, useQuery } from '../../lib/router.js';
import { formatBytes, formatTime } from '../../lib/format.js';
import {
  SOURCE_OPTIONS, deleteFile, downloadFileByPath, exportFiles, fetchBlobUrl,
  getContent, listFiles, makeDirectory, renameFile, resolvePath, saveContent,
  sourceLabel, uploadFile
} from './api.js';
import { ListFilterBar, ListViewTabs, useListState } from '../../components/ListPattern.jsx';
import '../pages-b.css';

/**
 * 文件管理（对话附件）：列表模式（服务端分页）/ 文件夹浏览模式（pageSize=all 前端分层）。
 * 深链接：?mode=list|browse&dir=<目录>&q=<文件名>&page=<页码>。
 * 权限：files:write 管上传/建目录/编辑/重命名；删除按旧行为 files:delete 或 files:write。
 * 仅 source=upload（或无 source）的文件可编辑/重命名，其余来源只读。
 */

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i;
const TEXT_EXT = /\.(txt|md|markdown|json|ya?ml|toml|ini|cfg|conf|log|csv|tsv|xml|html?|css|js|jsx|ts|tsx|py|go|rs|java|c|h|cpp|sh|sql|env)$/i;

/* L24 文件管理：mode/dir 为导航键不入 fields；q/page 复用既有键，
   conversation/project/source/page_size 新增进 URL */
const FILES_SPEC = {
  id: 'L24',
  fields: [
    { key: 'q', label: '搜索', type: 'search', zone: 'primary', placeholder: '筛选文件名…' },
    { key: 'source', label: '来源', type: 'select', zone: 'primary', defaultValue: 'all',
      width: 150, options: SOURCE_OPTIONS,
      formatChip: v => `来源：${sourceLabel(v)}` },
    { key: 'conversation', label: '会话 ID', type: 'text', zone: 'more',
      placeholder: '会话 ID', width: 170 },
    { key: 'project', label: '项目 ID', type: 'text', zone: 'more',
      placeholder: '项目 ID', width: 170 }
  ],
  views: [
    { id: 'all', label: '全部', patch: { source: 'all' }, activeWhen: s => s.source === 'all' },
    { id: 'upload', label: '手动上传', patch: { source: 'upload' },
      activeWhen: s => s.source === 'upload' },
    { id: 'workspace', label: '工作区', patch: { source: 'workspace' },
      activeWhen: s => s.source === 'workspace' },
    { id: 'conversation_artifact', label: '对话产物',
      patch: { source: 'conversation_artifact' },
      activeWhen: s => s.source === 'conversation_artifact' }
  ],
  page: { urlKey: 'page', sizeUrlKey: 'page_size', sizes: [10, 20, 50, 100], defaultSize: 20 }
};

function dirOf(relativePath) {
  const parts = String(relativePath || '').split('/');
  parts.pop();
  return parts.join('/');
}
function baseName(relativePath) {
  const parts = String(relativePath || '').split('/');
  return parts[parts.length - 1] || relativePath;
}
function kindOf(item) {
  const name = item.name || item.relativePath || '';
  if (IMAGE_EXT.test(name)) return 'image';
  if (TEXT_EXT.test(name)) return 'text';
  return 'binary';
}

export default function ChatFilesPage() {
  const toast = useToast();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('files:write');
  const canDelete = hasPermission('files:delete');
  const [query, patchQuery] = useQuery();
  const mode = query.mode === 'browse' ? 'browse' : 'list';
  const currentDir = query.dir || '';

  const [files, setFiles] = useState([]);
  const [folders, setFolders] = useState([]);
  const [total, setTotal] = useState(0);
  const [totalRaw, setTotalRaw] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const listState = useListState(FILES_SPEC);
  const conversation = listState.state.conversation;
  const project = listState.state.project;
  const source = listState.state.source;
  const keyword = listState.draftKeyword;
  const appliedKeyword = listState.state.q;
  const { page, pageSize } = listState;
  const [preview, setPreview] = useState(null);
  const [editor, setEditor] = useState(null); // {item, rename}
  const [mkdir, setMkdir] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [mkdirError, setMkdirError] = useState('');
  const [mkdirBusy, setMkdirBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const fileInputRef = useRef(null);

  const filterQuery = useMemo(() => ({
    conversation: conversation.trim() || undefined,
    project: project.trim() || undefined,
    source: source === 'all' ? undefined : source,
    search: appliedKeyword.trim() || undefined
  }), [conversation, project, source, appliedKeyword]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const payload = await listFiles(mode === 'browse'
        ? { ...filterQuery, page: 1, pageSize: 'all' }
        : { ...filterQuery, page, pageSize });
      const list = Array.isArray(payload?.files) ? payload.files : [];
      setFiles(list);
      setFolders(Array.isArray(payload?.folders) ? payload.folders : []);
      setTotalRaw(payload?.total === undefined || payload?.total === null
        ? null : Number(payload.total));
      setTotal(Number(payload?.total ?? list.length));
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [mode, filterQuery, page, pageSize]);

  useEffect(() => { load(); }, [load]);

  /* 搜索防抖（既有语义）：输入停顿 350ms 后自动应用并回到第一页 */
  useEffect(() => {
    if (keyword.trim() === appliedKeyword) return undefined;
    const timer = setTimeout(() => listState.submitSearch(keyword), 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyword, appliedKeyword]);

  const browseRows = useMemo(() => {
    if (mode !== 'browse') return [];
    const dirRows = folders
      .filter(folder => dirOf(folder) === currentDir)
      .map(folder => ({
        rowKey: `dir:${folder}`, isDir: true, path: folder, name: baseName(folder)
      }));
    const fileRows = files
      .filter(file => dirOf(file.relativePath) === currentDir)
      .map(file => ({ ...file, rowKey: file.relativePath }));
    return [...dirRows, ...fileRows];
  }, [mode, folders, files, currentDir]);

  const breadcrumb = useMemo(() => {
    const parts = currentDir ? currentDir.split('/') : [];
    return [
      { label: '文件', path: '' },
      ...parts.map((part, i) => ({ label: part, path: parts.slice(0, i + 1).join('/') }))
    ];
  }, [currentDir]);

  const setMode = next => patchQuery(
    { mode: next === 'list' ? null : next, dir: null, page: null }, { replace: true });
  const setDir = dir => patchQuery({ dir: dir || null }, { replace: true });
  const changePage = next => listState.setPage(next);

  const copyPath = async item => {
    const path = item.relativePath || item.path;
    try {
      const payload = await resolvePath(path, item.isDir ? 'directory' : 'file');
      await navigator.clipboard.writeText(payload?.absolutePath || path);
      toast.success('路径已复制，可到对话中粘贴使用');
    } catch (err) {
      toast.error(errorMessage(err, '复制路径失败'));
    }
  };

  const download = async item => {
    try {
      await downloadFileByPath(item.relativePath, item.name || baseName(item.relativePath));
      toast.success('已开始下载');
    } catch (err) {
      toast.error(errorMessage(err, '下载失败'));
    }
  };

  /* 文件夹删除：已知非空时一次确认即带 recursive；列表筛选可能漏计，
     后端 409（非空明示项数）为最终口径，收到后留在弹窗二次确认。 */
  const askDeleteFolder = row => {
    const prefix = `${row.path}/`;
    const childCount = folders.filter(f => f.startsWith(prefix)).length
      + files.filter(f => String(f.relativePath || '').startsWith(prefix)).length;
    setConfirmDelete({
      relativePath: row.path, isDir: true, name: row.name,
      childCount, recursive: childCount > 0, serverMessage: ''
    });
  };

  const remove = async () => {
    setDeleting(true);
    try {
      await deleteFile(confirmDelete.relativePath, Boolean(confirmDelete.recursive));
      toast.success(confirmDelete.isDir ? '已删除文件夹' : '已删除');
      const deletedPath = confirmDelete.relativePath;
      setConfirmDelete(null);
      if (currentDir === deletedPath || currentDir.startsWith(`${deletedPath}/`)) {
        setDir(dirOf(deletedPath));
      }
      load();
    } catch (err) {
      if (confirmDelete.isDir && !confirmDelete.recursive && err?.status === 409) {
        setConfirmDelete(prev => (prev ? {
          ...prev, recursive: true,
          serverMessage: errorMessage(err, '文件夹非空，确认后将连同全部内容一起删除')
        } : prev));
      } else {
        toast.error(errorMessage(err, '删除失败'));
      }
    } finally { setDeleting(false); }
  };

  const onFilesPicked = async event => {
    const list = Array.from(event.target.files || []);
    event.target.value = '';
    if (!list.length) return;
    setUploading(true);
    let done = 0;
    try {
      for (const file of list) {
        // eslint-disable-next-line no-await-in-loop
        await uploadFile(file, mode === 'browse' ? currentDir : '');
        done += 1;
      }
      toast.success(`已上传 ${list.length} 个文件。点击「复制路径」可复制绝对路径到剪贴板。`);
    } catch (err) {
      if (done > 0) {
        toast.warning(`已上传 ${done}/${list.length} 个文件，其余失败：${errorMessage(err, '上传失败')}`);
      } else {
        toast.error(errorMessage(err, '上传失败'));
      }
    } finally {
      setUploading(false);
      if (done > 0) load();
    }
  };

  const submitMkdir = async () => {
    const name = String(mkdir?.name || '').trim();
    if (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
      setMkdirError('名称不能为空，且不能包含 /、\\，也不能是 . 或 ..。');
      requestAnimationFrame(() =>
        document.querySelector('[aria-invalid="true"]')?.focus?.());
      return;
    }
    setMkdirError('');
    setMkdirBusy(true);
    try {
      await makeDirectory(mode === 'browse' ? currentDir : '', name);
      toast.success('文件夹已创建');
      setMkdir(null);
      load();
    } catch (err) {
      toast.error(errorMessage(err, '创建文件夹失败'));
    } finally { setMkdirBusy(false); }
  };

  const exportCurrent = async () => {
    setExporting(true);
    try {
      await exportFiles(filterQuery);
      toast.success('已开始导出当前筛选文件（zip）');
    } catch (err) {
      toast.error(errorMessage(err, '没有可导出的文件'));
    } finally {
      setExporting(false);
    }
  };

  const fileActions = item => {
    const writable = canWrite && (!item.source || item.source === 'upload');
    const overflow = [
      { key: 'copy', label: '复制路径', onClick: () => copyPath(item) },
      ...(writable ? [
        { key: 'edit', label: '编辑', onClick: () => setEditor({ item, rename: false }) },
        { key: 'rename', label: '重命名', onClick: () => setEditor({ item, rename: true }) }
      ] : []),
      ...(item.conversationId && !['_manual', '_new'].includes(item.conversationId)
        && hasPermission('chat:read') ? [{
          key: 'open-chat', label: '打开对话',
          onClick: () => navigate('chat', { conversation: item.conversationId })
        }] : []),
      { separator: true },
      {
        key: 'delete', label: '删除', icon: 'trash', danger: true,
        disabled: !canDelete, onClick: () => setConfirmDelete(item)
      }
    ];
    return (
      <>
        <Button variant="text" size="sm" onClick={() => setPreview(item)}>预览</Button>
        <Button variant="text" size="sm" icon="download" onClick={() => download(item)}>下载</Button>
        <Menu label="更多操作" align="right" items={overflow}
          trigger={<IconBtn icon="dots" label="更多操作" plain size={16} />} />
      </>
    );
  };

  const folderActions = row => (
    <>
      <Button variant="text" size="sm" onClick={() => setDir(row.path)}>进入</Button>
      <Menu label="更多操作" align="right"
        items={[
          { key: 'copy', label: '复制路径', onClick: () => copyPath(row) },
          { separator: true },
          {
            key: 'delete', label: '删除文件夹', icon: 'trash', danger: true,
            disabled: !canDelete, onClick: () => askDeleteFolder(row)
          }
        ]}
        trigger={<IconBtn icon="dots" label="更多操作" plain size={16} />} />
    </>
  );

  /* 文件名列给足宽度并单行省略，避免长文件名竖排（旧缺陷） */
  const nameColumn = {
    key: 'name', label: '文件名', width: 210, ellipsis: true,
    render: row => (row.isDir ? (
      <Button variant="text" size="sm" onClick={() => setDir(row.path)}>
        <span className="mono" style={{ whiteSpace: 'nowrap' }}>{row.name}/</span>
      </Button>
    ) : (
      <Button variant="text" size="sm" onClick={() => setPreview(row)}
        style={{ maxWidth: '100%' }}>
        <span className="mono ellipsis" title={row.relativePath}
          style={{ display: 'block', maxWidth: '100%', minWidth: 0 }}>
          {row.name || baseName(row.relativePath)}
        </span>
      </Button>
    ))
  };

  const listColumns = [
    nameColumn,
    {
      key: 'source', label: '来源', width: 82,
      render: row => <Tag>{sourceLabel(row.source)}</Tag>
    },
    {
      key: 'conversationTitle', label: '会话', width: 105, ellipsis: true,
      title: row => row.conversationTitle || row.conversationId || '',
      render: row => row.conversationTitle || row.conversationId || '—'
    },
    {
      key: 'relativePath', label: '路径', width: 130, ellipsis: true,
      render: row => <span className="mono" title={row.relativePath}>{row.relativePath}</span>
    },
    { key: 'size', label: '大小', width: 74, render: row => formatBytes(row.size) },
    {
      key: 'modifiedUnix', label: '修改时间', width: 142,
      render: row => formatTime(row.modifiedUnix ? row.modifiedUnix * 1000 : null)
    }
  ];

  const browseColumns = [
    nameColumn,
    {
      key: 'type', label: '类型', width: 90,
      render: row => <Tag tone={row.isDir ? 'info' : 'neutral'}>{row.isDir ? '文件夹' : '文件'}</Tag>
    },
    {
      key: 'size', label: '大小', width: 110,
      render: row => (row.size === undefined ? '—' : formatBytes(row.size))
    },
    {
      key: 'modifiedUnix', label: '修改时间', width: 140,
      render: row => (row.modifiedUnix ? formatTime(row.modifiedUnix * 1000) : '—')
    }
  ];

  return (
    <div className="pgb pgb-chat-files">
      <PageHeader title="文件管理"
        description="对话附件与上传文件的列表、浏览、预览与导出"
        actions={(
          <>
            <Button icon="download" loading={exporting} onClick={exportCurrent}>导出 zip</Button>
            <Button icon="folder" disabled={!canWrite}
              onClick={() => setMkdir({ name: '' })}>新建文件夹</Button>
            <Button variant="primary" icon="upload" loading={uploading} disabled={!canWrite}
              onClick={() => fileInputRef.current?.click()}>上传文件</Button>
            <input ref={fileInputRef} type="file" multiple hidden onChange={onFilesPicked} />
          </>
        )} />

      {!canWrite ? (
        <Alert tone="warning">当前账号没有 files:write 权限：可浏览、预览与下载，上传与编辑已禁用。</Alert>
      ) : null}

      <Tabs tabs={[
        { key: 'list', label: '列表' },
        { key: 'browse', label: '文件夹浏览' }
      ]} value={mode} onChange={setMode} />

      <Card>
        <div>
          {mode === 'browse' ? (
            <ListViewTabs spec={FILES_SPEC} list={listState} ariaLabel="来源视图">
              <span className="ph3-result-count" role="status" data-list-count>
                {loading ? '加载中…' : `当前目录 ${browseRows.length} 项`}
              </span>
            </ListViewTabs>
          ) : (
            <ListViewTabs spec={FILES_SPEC} list={listState} ariaLabel="来源视图"
              loading={loading} error={error && !files.length ? error : null}
              total={totalRaw} pageCount={files.length} />
          )}
          <ListFilterBar spec={FILES_SPEC} list={listState} label="文件筛选"
            actions={(
              <>
                <Button icon="search" onClick={() => listState.submitSearch()}>搜索</Button>
                <Button icon="refresh" loading={loading} onClick={load}>刷新</Button>
              </>
            )} />

          {mode === 'browse' ? (
            <nav aria-label="当前目录路径" style={{
              display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap',
              marginBottom: 12, fontSize: 'var(--fs-md)'
            }}>
              {breadcrumb.map((segment, i) => (
                <span key={segment.path || 'root'} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  {i > 0 ? <span className="faint">/</span> : null}
                  <Button variant="text" size="sm" onClick={() => setDir(segment.path)}
                    aria-current={i === breadcrumb.length - 1 ? 'page' : undefined}>
                    {segment.label}
                  </Button>
                </span>
              ))}
            </nav>
          ) : null}
        </div>

        {error && !loading ? <ErrorState error={error} onRetry={load} /> : (
          <>
            <Table loading={loading} fixedLayout actionsWidth={196}
              columns={mode === 'browse' ? browseColumns : listColumns}
              rows={mode === 'browse' ? browseRows : files}
              rowKey={row => row.rowKey || row.relativePath}
              emptyTitle={listState.isFiltered ? '没有符合条件的结果'
                : mode === 'browse' ? '此文件夹为空' : '暂无文件'}
              emptyDescription={listState.isFiltered
                ? '调整或清除筛选条件后再试。' : '上传文件后，这里会显示文件。'}
              emptyAction={listState.isFiltered ? (
                <Button size="sm" onClick={listState.clearAll}>清除筛选</Button>
              ) : undefined}
              actions={row => (row.isDir ? folderActions(row) : fileActions(row))} />
            {mode === 'list' ? (
              <Pagination page={page} pageSize={pageSize} total={total}
                onPage={changePage}
                onPageSize={listState.setPageSize} />
            ) : null}
          </>
        )}
      </Card>

      <PreviewDrawer item={preview} onClose={() => setPreview(null)}
        onDownload={download} />
      <EditorDrawer editor={editor} onClose={() => setEditor(null)}
        onSaved={() => { setEditor(null); load(); }} />

      <Drawer open={Boolean(mkdir)} title="新建文件夹" onClose={() => setMkdir(null)}
        footer={(
          <>
            <Button onClick={() => setMkdir(null)} disabled={mkdirBusy}>取消</Button>
            <Button variant="primary" loading={mkdirBusy} onClick={submitMkdir}>创建</Button>
          </>
        )}>
        <Field label="文件夹名称" required error={mkdirError || undefined}
          hint={mode === 'browse' && currentDir ? `将创建在 ${currentDir}/ 下` : '将创建在根目录下'}>
          <Input value={mkdir?.name || ''} autoFocus invalid={Boolean(mkdirError)}
            onChange={e => { setMkdirError(''); setMkdir({ name: e.target.value }); }}
            onKeyDown={e => { if (e.key === 'Enter') submitMkdir(); }} />
        </Field>
      </Drawer>

      <Confirm open={Boolean(confirmDelete)}
        title={confirmDelete?.isDir ? '删除文件夹' : '删除文件'} danger
        confirmLabel={confirmDelete?.isDir && confirmDelete?.recursive ? '连同内容删除' : '删除'}
        loading={deleting}
        message={confirmDelete?.isDir
          ? (confirmDelete.serverMessage
            ? `${confirmDelete.serverMessage}。文件夹 ${confirmDelete.relativePath} 删除后不可恢复，确定继续吗？`
            : confirmDelete.childCount > 0
              ? `文件夹 ${confirmDelete.relativePath} 非空（当前列表可见 ${confirmDelete.childCount} 项），删除将连同全部内容一起删除，此操作不可恢复。确定继续吗？`
              : `确定删除空文件夹 ${confirmDelete.relativePath} 吗？此操作不可恢复。`)
          : `确定删除文件 ${confirmDelete?.relativePath || ''} 吗？此操作不可恢复。`}
        onConfirm={remove} onCancel={() => setConfirmDelete(null)} />
    </div>
  );
}

function PreviewDrawer({ item, onClose, onDownload }) {
  const [mode, setMode] = useState('binary');
  const [text, setText] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!item) return undefined;
    let cancelled = false;
    let objectUrl = '';
    const kind = kindOf(item);
    setMode(kind);
    setText('');
    setImageUrl('');
    setError(null);
    if (kind === 'binary') return undefined;
    setLoading(true);
    (async () => {
      try {
        if (kind === 'image') {
          const result = await fetchBlobUrl(item.relativePath);
          objectUrl = result.url;
          if (!cancelled) setImageUrl(result.url);
        } else {
          const payload = await getContent(item.relativePath);
          const content = payload?.content ?? '';
          if (!cancelled) {
            if (String(content).includes('\0')) setMode('binary');
            else setText(String(content));
          }
        }
      } catch (err) {
        if (!cancelled) setError(err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [item]);

  const isMarkdown = item && /\.(md|markdown)$/i.test(item.name || item.relativePath || '');

  return (
    <Drawer open={Boolean(item)} wide
      title={item ? (item.name || baseName(item.relativePath)) : ''}
      onClose={onClose}
      footer={item ? (
        <>
          <Button onClick={onClose}>关闭</Button>
          <Button variant="primary" icon="download" onClick={() => onDownload(item)}>下载</Button>
        </>
      ) : null}>
      {item ? (
        <div>
          <dl className="kv" style={{ marginBottom: 16 }}>
            <div style={{ display: 'contents' }}>
              <dt>路径</dt><dd className="mono">{item.relativePath}</dd>
            </div>
            <div style={{ display: 'contents' }}>
              <dt>大小</dt><dd>{formatBytes(item.size)}</dd>
            </div>
            <div style={{ display: 'contents' }}>
              <dt>来源</dt><dd>{sourceLabel(item.source)}</dd>
            </div>
            <div style={{ display: 'contents' }}>
              <dt>修改时间</dt>
              <dd>{formatTime(item.modifiedUnix ? item.modifiedUnix * 1000 : null, { seconds: true })}</dd>
            </div>
          </dl>
          {loading ? <SkeletonRows rows={8} />
            : error ? <ErrorState error={error} title="预览加载失败" />
              : mode === 'image' && imageUrl ? (
                <img src={imageUrl} alt={item.name || '图片预览'}
                  style={{ maxWidth: '100%', borderRadius: 'var(--radius)' }} />
              ) : mode === 'text' ? (
                isMarkdown
                  ? <MarkdownView source={text} />
                  : <pre className="code-block" style={{ maxHeight: '60vh' }}>{text}</pre>
              ) : (
                <Alert tone="info">该文件类型不支持在线预览，请下载后查看。</Alert>
              )}
        </div>
      ) : null}
    </Drawer>
  );
}

function EditorDrawer({ editor, onClose, onSaved }) {
  const toast = useToast();
  const item = editor?.item;
  const rename = Boolean(editor?.rename);
  const [value, setValue] = useState('');
  const [revision, setRevision] = useState(undefined);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!editor) return undefined;
    let cancelled = false;
    setError(null);
    setRevision(undefined);
    if (rename) {
      setValue(item.name || baseName(item.relativePath));
      setLoading(false);
      return undefined;
    }
    setLoading(true);
    setValue('');
    getContent(item.relativePath)
      .then(payload => {
        if (cancelled) return;
        const content = payload?.content;
        if (typeof content !== 'string') throw new Error('文件内容响应格式异常');
        if (content.includes('\0')) throw new Error('二进制文件不能在线编辑，请下载后处理');
        setRevision(payload.revision);
        setValue(content);
      })
      .catch(err => { if (!cancelled) setError(err); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [editor, item, rename]);

  const invalidRename = rename && (!value.trim()
    || value.trim() === (item?.name || baseName(item?.relativePath || ''))
    || ['.', '..'].includes(value.trim()) || /[\\/]/.test(value));

  const save = async () => {
    setSaving(true);
    try {
      if (rename) await renameFile(item.relativePath, value.trim());
      else await saveContent(item.relativePath, value, revision);
      toast.success(rename ? '已重命名' : '已保存');
      onSaved();
    } catch (err) {
      toast.error(errorMessage(err, rename ? '重命名失败' : '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer open={Boolean(editor)} wide={!rename}
      title={rename ? '重命名文件' : `编辑 ${item?.name || ''}`}
      onClose={onClose}
      footer={(
        <>
          <Button onClick={onClose} disabled={saving}>取消</Button>
          <Button variant="primary" loading={saving}
            disabled={loading || Boolean(error) || invalidRename}
            onClick={save}>{rename ? '重命名' : '保存'}</Button>
        </>
      )}>
      {loading ? <SkeletonRows rows={8} />
        : error ? <ErrorState error={error} title="加载失败" />
          : rename ? (
            <Field label="新文件名" required hint="不能包含 / 或 \\，且不覆盖已有文件"
              error={value && invalidRename
                ? '文件名无效：不能为空、不能与原名相同、不能包含 / 或 \\。' : undefined}>
              <Input value={value} autoFocus invalid={Boolean(value && invalidRename)}
                onChange={e => setValue(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !invalidRename) save(); }} />
            </Field>
          ) : (
            <Textarea code rows={24} value={value}
              onChange={e => setValue(e.target.value)} />
          )}
    </Drawer>
  );
}
