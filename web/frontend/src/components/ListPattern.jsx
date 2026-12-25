import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '../lib/router.js';
import {
  activeView, clearAllPatch, countLabel, deriveChips, fieldDefault,
  hiddenActiveCount, isFiltered, optionList, parseListState, serializePatch
} from '../lib/list-state.js';
import { Button, Input, SearchInput, Select, Switch, Toolbar } from './ui.jsx';

/**
 * v3 列表模式共享层（子任务 #19）：视图页签 + 结果计数 + 默认搜索/状态 +
 * 更多筛选折叠 + 已选 chips 可清除 + 筛选全量进 URL。
 * 数据获取/业务操作/权限留在各页；本层不发请求、不读权限。
 * API 冻结（设计 #18 §4）：useListState / ListViewTabs / ResultCount /
 * ListFilterBar / ActiveFilterChips；另导出 ListMoreFilters 供自定义控件面。
 */

export function useListState(spec) {
  const [query, patch] = useQuery();
  const specRef = useRef(spec);
  specRef.current = spec;
  const state = useMemo(() => parseListState(spec, query), [spec, query]);

  const searchField = (spec.fields || []).find(f => f.type === 'search');
  const appliedSearch = searchField ? state[searchField.key] : '';
  const [draftKeyword, setDraftKeyword] = useState(appliedSearch);
  const lastApplied = useRef(appliedSearch);
  useEffect(() => {
    // 外部 URL 变化（后退/分享链接/chip 清除）时草稿跟随已生效值
    if (lastApplied.current !== appliedSearch) {
      lastApplied.current = appliedSearch;
      setDraftKeyword(appliedSearch);
    }
  }, [appliedSearch]);

  const applyFields = useCallback(change => {
    const s = specRef.current;
    patch(serializePatch(s, parseListState(s, Object.fromEntries(
      new URLSearchParams(window.location.hash.split('?')[1] || ''))), change),
    { replace: true });
  }, [patch]);

  const applyField = useCallback((key, value) => applyFields({ [key]: value }), [applyFields]);
  const applyView = useCallback(view => applyFields(view.patch || {}), [applyFields]);
  const clearField = useCallback(key => {
    const field = (specRef.current.fields || []).find(f => f.key === key);
    if (field) applyFields({ [key]: fieldDefault(field) });
  }, [applyFields]);
  const clearAll = useCallback(() => {
    patch(clearAllPatch(specRef.current), { replace: true });
  }, [patch]);
  const setPage = useCallback(page => applyFields({ page }), [applyFields]);
  const setPageSize = useCallback(pageSize => applyFields({ pageSize }), [applyFields]);
  const submitSearch = useCallback(value => {
    const field = (specRef.current.fields || []).find(f => f.type === 'search');
    if (field) applyFields({ [field.key]: (value ?? draftKeyword).trim() });
  }, [applyFields, draftKeyword]);

  return {
    state,
    query,
    patch,
    draftKeyword,
    setDraftKeyword,
    submitSearch,
    applyField,
    applyFields,
    applyView,
    clearField,
    clearAll,
    chips: deriveChips(spec, state),
    hiddenActive: hiddenActiveCount(spec, state),
    isFiltered: isFiltered(spec, state),
    view: activeView(spec, state),
    page: state.page,
    pageSize: state.pageSize,
    setPage,
    setPageSize
  };
}

/** 结果计数：role=status，口径见 list-state.countLabel。 */
export function ResultCount({ loading, error, total, pageCount, kind }) {
  const text = countLabel({ loading, error, total, pageCount, kind });
  if (!text) return null;
  return (
    <span className="ph3-result-count" role="status" data-list-count>{text}</span>
  );
}

/**
 * 视图页签行 + 右侧结果计数。
 * views: [{id,label,patch,activeWhen,count}]；无 views 时只渲染计数行（适配面）。
 */
export function ListViewTabs({
  spec, list, views, state, onApplyView, ariaLabel = '列表视图',
  loading, error, total, pageCount, kind, children
}) {
  const viewList = views || spec?.views || [];
  const currentState = state || list?.state || {};
  const current = spec ? activeView(spec, currentState) : null;
  const apply = onApplyView || (view => list?.applyView(view));
  const refs = useRef([]);
  const onKeyDown = (e, index) => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    let next = index;
    if (e.key === 'ArrowRight') next = (index + 1) % viewList.length;
    if (e.key === 'ArrowLeft') next = (index - 1 + viewList.length) % viewList.length;
    if (e.key === 'Home') next = 0;
    if (e.key === 'End') next = viewList.length - 1;
    refs.current[next]?.focus();
    apply(viewList[next]);
  };
  return (
    <div className="ph3-view-tabs">
      {viewList.length ? (
        <div role="tablist" aria-label={ariaLabel} style={{ display: 'contents' }}>
          {viewList.map((view, i) => {
            const selected = current
              ? current.id === view.id
              : Boolean(view.activeWhen?.(currentState));
            return (
              <button key={`${view.id}-${i}`} type="button" role="tab"
                ref={node => { refs.current[i] = node; }}
                aria-selected={selected}
                tabIndex={selected || (!current && i === 0) ? 0 : -1}
                className={`ph3-view-tab${selected ? ' active' : ''}`}
                onKeyDown={e => onKeyDown(e, i)}
                onClick={() => apply(view)}>
                {view.label}
                {view.count !== undefined && view.count !== null
                  ? <span className="tab-count" aria-label={`${view.count} 项`}>{view.count}</span>
                  : null}
              </button>
            );
          })}
        </div>
      ) : null}
      {children}
      <ResultCount loading={loading} error={error} total={total}
        pageCount={pageCount} kind={kind} />
    </div>
  );
}

/** 已选 chips：逐个可清除 + 清除全部。无 chips 时不渲染。 */
export function ActiveFilterChips({ chips, onClear, onClearAll }) {
  if (!chips?.length) return null;
  return (
    <div className="ph3-chips" aria-label="已选筛选">
      {chips.map(chip => (
        <span key={chip.key} className="ph3-chip" data-list-chip={chip.key}>
          {chip.text}
          <button type="button" aria-label={`清除筛选：${chip.text}`}
            onClick={() => onClear(chip.key)}>×</button>
        </span>
      ))}
      {onClearAll ? (
        <button type="button" className="ph3-chip-clear" onClick={onClearAll}>
          清除全部
        </button>
      ) : null}
    </div>
  );
}

/**
 * 更多筛选折叠区：折叠区有生效项时默认展开，用户可手动折叠
 * （展开态以用户显式操作优先，修样板缺口③）。
 */
export function ListMoreFilters({ hiddenActive = 0, children, label = '更多筛选' }) {
  const [open, setOpen] = useState(null); // null=未手动操作，跟随生效项
  const expanded = open === null ? hiddenActive > 0 : open;
  return (
    <>
      <Button aria-expanded={expanded} onClick={() => setOpen(!expanded)}>
        {label}{hiddenActive ? `（${hiddenActive}）` : ''}
      </Button>
      {expanded ? children : null}
    </>
  );
}

/** 单个筛选控件（自定义工具栏面用，如资产库范围选择+高级网格）。 */
export function ListFieldControl({ field, list }) {
  const { state, draftKeyword, setDraftKeyword, submitSearch, applyField } = list;
  if (field.type === 'search') {
    return (
      <SearchInput value={draftKeyword} placeholder={field.placeholder || '搜索…'}
        ariaLabel={field.label} width={field.width}
        onChange={setDraftKeyword}
        onSubmit={v => submitSearch(v)}
        onClear={() => { setDraftKeyword(''); submitSearch(''); }} />
    );
  }
  if (field.type === 'toggle') {
    return (
      <Switch checked={state[field.key] === '1'} label={field.label}
        onChange={checked => applyField(field.key, checked ? '1' : '')} />
    );
  }
  if (field.type === 'select') {
    return (
      <Select value={state[field.key]} aria-label={field.label}
        placeholder={field.placeholder}
        options={optionList(field)} style={field.width ? { width: field.width } : undefined}
        onChange={e => applyField(field.key, e.target.value)} />
    );
  }
  return (
    <Input value={state[field.key]} aria-label={field.label}
      placeholder={field.placeholder || field.label} type={field.type === 'date' ? 'date' : 'text'}
      style={field.width ? { width: field.width } : undefined}
      onChange={e => applyField(field.key, e.target.value)} />
  );
}

/**
 * 默认筛选行 + 更多筛选折叠 + chips，按 spec.fields 的 zone 自动渲染。
 * actions: 行尾操作区；extraPrimary/extraMore: 自定义控件逃生口。
 * 筛选字段总数 ≤2 时不渲染折叠按钮（全部默认可见）。
 */
export function ListFilterBar({ spec, list, actions, extraPrimary, extraMore, label }) {
  const fields = spec.fields || [];
  const primary = fields.filter(f => (f.zone || 'primary') === 'primary');
  const more = fields.filter(f => f.zone === 'more');
  const source = fields.filter(f => f.zone === 'source');
  const collapsible = fields.length > 2 && more.length > 0;
  return (
    <>
      <Toolbar label={label}>
        {source.map(f => <ListFieldControl key={f.key} field={f} list={list} />)}
        {primary.map(f => <ListFieldControl key={f.key} field={f} list={list} />)}
        {extraPrimary}
        {collapsible ? (
          <ListMoreFilters hiddenActive={list.hiddenActive}>
            {more.map(f => <ListFieldControl key={f.key} field={f} list={list} />)}
            {extraMore}
          </ListMoreFilters>
        ) : (
          <>
            {more.map(f => <ListFieldControl key={f.key} field={f} list={list} />)}
            {extraMore}
          </>
        )}
        {actions ? <><Toolbar.Spacer />{actions}</> : null}
      </Toolbar>
      <ActiveFilterChips chips={list.chips} onClear={list.clearField}
        onClearAll={list.clearAll} />
    </>
  );
}
