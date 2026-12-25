/**
 * v3 列表模式纯函数层（子任务 #19，分区 A 实现、分区 B 只消费）。
 *
 * 契约（设计文档 #18 §4–§6）：
 * - URL 是已生效筛选的唯一事实源；搜索草稿是唯一本地态（hook 层处理）。
 * - 默认值不进 URL、不生成 chip，但必须在控件/页签上可见。
 * - 枚举白名单校验：非法值回落默认值，不发错误请求、不生成 chip、不改写 URL。
 * - 筛选变更重置页码；清除单 chip 只删该键；清除全部回默认视图（含 clearPatch）。
 * - 「更多筛选（n）」n 只数折叠区生效项；计数禁止拿本页条数冒充总数。
 *
 * spec 形状：
 * {
 *   id: 'L06',
 *   fields: [{ key, urlKey=key, label, type: search|select|text|toggle|date,
 *              options: [{value,label}]|string[], defaultValue='', zone: primary|more|source,
 *              chip=true, formatChip(value,state)->string, placeholder, width }],
 *   views: [{ id, label, patch: {key:value}, activeWhen(state)->bool, count? }],
 *   page: { urlKey='page', sizeUrlKey='page_size', sizes=[...], defaultSize, zeroBased=false },
 *   clearPatch: { urlKey: null, ... }  // 清除全部时额外清的联动键（URL 键）
 * }
 * 所有筛选值均为字符串；toggle 用 '1' / ''（默认 ''）。
 */

/** 页码上界：超界/非法一律回落首页，防分享链接把溢出型 offset 送达后端。 */
export const MAX_PAGE = 1_000_000;

/**
 * 归一页码：只接受十进制整数字符串/整数，范围 [min, MAX_PAGE]，
 * 其余（负数、科学计数、超大、非数字）回落 min（1 基为 1、零基为 0）。
 */
export function clampPage(raw, { zeroBased = false } = {}) {
  const min = zeroBased ? 0 : 1;
  const text = typeof raw === 'number' ? String(raw) : String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) return min;
  const page = Number(text);
  return Number.isSafeInteger(page) && page >= min && page <= MAX_PAGE ? page : min;
}

export function fieldDefault(field) {
  return field.defaultValue === undefined || field.defaultValue === null
    ? '' : String(field.defaultValue);
}

export function optionList(field) {
  return (field.options || []).map(o =>
    (typeof o === 'object' && o !== null)
      ? { value: String(o.value), label: o.label ?? String(o.value) }
      : { value: String(o), label: String(o) });
}

/** 校验单个原始值（URL 或控件），非法回落默认值。 */
export function validateValue(field, raw) {
  const fallback = fieldDefault(field);
  if (raw === undefined || raw === null) return fallback;
  const value = String(raw);
  if (field.type === 'toggle') return value === '1' || value === 'true' ? '1' : fallback;
  if (field.type === 'select' && field.options) {
    const allowed = optionList(field).map(o => o.value);
    // 空值代表「全部」类占位选项时合法（placeholder 语义），除非默认值非空且空不在白名单
    if (allowed.includes(value)) return value;
    if (value === '' && fallback === '') return '';
    return fallback;
  }
  return value;
}

function pageSpec(spec) {
  if (!spec.page) return null;
  return {
    urlKey: spec.page.urlKey || 'page',
    sizeUrlKey: spec.page.sizeUrlKey || 'page_size',
    sizes: spec.page.sizes || [10, 20, 50, 100],
    defaultSize: spec.page.defaultSize || 20,
    zeroBased: Boolean(spec.page.zeroBased)
  };
}

/** 从 query 对象（useQuery 的普通对象）解析已生效状态，含 page/pageSize。 */
export function parseListState(spec, queryObj = {}) {
  const state = {};
  for (const field of spec.fields || []) {
    state[field.key] = validateValue(field, queryObj[field.urlKey || field.key]);
  }
  const pg = pageSpec(spec);
  if (pg) {
    state.page = clampPage(queryObj[pg.urlKey], { zeroBased: pg.zeroBased });
    const rawSize = Number.parseInt(queryObj[pg.sizeUrlKey], 10);
    state.pageSize = pg.sizes.includes(rawSize) ? rawSize : pg.defaultSize;
  }
  return state;
}

/**
 * 把状态变更（{key:value}，含 page/pageSize 特殊键）序列化为 URL patch。
 * 值等于默认值 → null（删键）；筛选变更自动重置页码（除非变更本身含 page）。
 */
export function serializePatch(spec, state, change = {}) {
  const patch = {};
  const fieldsByKey = new Map((spec.fields || []).map(f => [f.key, f]));
  let filterChanged = false;
  for (const [key, raw] of Object.entries(change)) {
    if (key === 'page' || key === 'pageSize') continue;
    const field = fieldsByKey.get(key);
    if (!field) continue;
    const value = validateValue(field, raw);
    patch[field.urlKey || field.key] = value === fieldDefault(field) ? null : value;
    if (state[key] !== value) filterChanged = true;
  }
  const pg = pageSpec(spec);
  if (pg) {
    const min = pg.zeroBased ? 0 : 1;
    if (change.pageSize !== undefined) {
      const size = pg.sizes.includes(Number(change.pageSize))
        ? Number(change.pageSize) : pg.defaultSize;
      patch[pg.sizeUrlKey] = size === pg.defaultSize ? null : String(size);
      if (change.page === undefined) patch[pg.urlKey] = null;
    }
    if (change.page !== undefined) {
      const page = clampPage(change.page, { zeroBased: pg.zeroBased });
      patch[pg.urlKey] = page > min ? String(page) : null;
    } else if (filterChanged && change.pageSize === undefined) {
      patch[pg.urlKey] = null;
    }
  }
  return patch;
}

/** 清除全部：所有字段回默认 + clearPatch 联动键 + 页码重置。 */
export function clearAllPatch(spec) {
  const patch = {};
  for (const field of spec.fields || []) patch[field.urlKey || field.key] = null;
  const pg = pageSpec(spec);
  if (pg) { patch[pg.urlKey] = null; patch[pg.sizeUrlKey] = null; }
  return { ...patch, ...(spec.clearPatch || {}) };
}

function chipText(field, value, state) {
  if (field.formatChip) return field.formatChip(value, state);
  if (field.type === 'toggle') return field.label;
  if (field.type === 'select') {
    const opt = optionList(field).find(o => o.value === value);
    return `${field.label}：${opt ? opt.label : value}`;
  }
  return `${field.label}：${value}`;
}

/** 已生效筛选 chips：非默认值且 chip!==false 的字段，顺序同 spec.fields。 */
export function deriveChips(spec, state) {
  const chips = [];
  for (const field of spec.fields || []) {
    if (field.chip === false) continue;
    const value = state[field.key];
    if (value === undefined || value === fieldDefault(field)) continue;
    chips.push({ key: field.key, label: field.label, value, text: chipText(field, value, state) });
  }
  return chips;
}

/** 折叠区（zone=more）已生效项数 —— 「更多筛选（n）」角标口径。 */
export function hiddenActiveCount(spec, state) {
  return (spec.fields || []).filter(f =>
    f.zone === 'more' && state[f.key] !== undefined
    && state[f.key] !== fieldDefault(f)).length;
}

export function isFiltered(spec, state) {
  return deriveChips(spec, state).length > 0;
}

/** 当前激活视图：activeWhen 优先，否则 patch 全部匹配。 */
export function activeView(spec, state) {
  for (const view of spec.views || []) {
    if (view.activeWhen) { if (view.activeWhen(state)) return view; continue; }
    const entries = Object.entries(view.patch || {});
    if (entries.length && entries.every(([k, v]) => String(state[k] ?? '') === String(v ?? ''))) {
      return view;
    }
    if (!entries.length) return view;
  }
  return null;
}

/**
 * 结果计数文案。kind: 'total'（服务端 total / 全集过滤数）| 'page'（只有本页数据）。
 * 加载/错误不显假 0。
 */
export function countLabel({ loading, error, total, pageCount, kind = 'total' } = {}) {
  if (loading) return '加载中…';
  if (error) return '加载失败';
  if (kind === 'page') {
    const n = pageCount ?? total;
    return n === undefined || n === null ? '' : `本页 ${n} 条`;
  }
  if (total === undefined || total === null) {
    return pageCount === undefined || pageCount === null ? '' : `本页 ${pageCount} 条`;
  }
  return `共 ${total} 条`;
}
