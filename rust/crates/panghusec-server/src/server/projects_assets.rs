use super::*;

pub(super) async fn project_dashboard_summary(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Query(query): Query<ProjectDashboardQuery>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:read")?;
    let fact_limit = normalize_limit(query.fact_limit, 5, 50);
    let summary = state
        .db
        .project_dashboard_summary(&authenticated.0.user.id, &authenticated.0.scope, fact_limit)
        .await?;
    let mut value = json!(summary);
    let summaries = state
        .db
        .list_project_summaries(&authenticated.0.user.id, &authenticated.0.scope, 50)
        .await?;
    value["projects"] = json!(summaries);
    Ok(Json(value))
}

pub(super) async fn list_projects(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Query(query): Query<ListProjectsQuery>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:read")?;
    let limit = normalize_limit(query.limit, 50, 500);
    let offset = normalize_offset(query.offset);
    let status = query.status.unwrap_or_default();
    let search = query.search.unwrap_or_default();
    let (projects, total) = state
        .db
        .list_projects_for_access(
            &authenticated.0.user.id,
            &authenticated.0.scope,
            status.trim(),
            search.trim(),
            limit,
            offset,
        )
        .await?;
    Ok(Json(json!({
        "projects": projects,
        "total": total,
        "limit": limit,
        "offset": offset,
    })))
}

pub(super) async fn create_project(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Json(payload): Json<CreateProjectRequest>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:write")?;
    let project = state
        .db
        .create_project(
            &authenticated.0.user.id,
            &payload.name,
            &payload.description,
            &payload.scope_json,
            &payload.lessons_mode,
            &payload.status,
            payload.pinned,
        )
        .await?;
    Ok(Json(json!(project)))
}

pub(super) async fn get_project(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:read")?;
    ensure_project_access(&state, &authenticated.0, &id).await?;
    let project = state
        .db
        .get_project(&id)
        .await?
        .ok_or_else(|| ApiError::NotFound("项目不存在".into()))?;
    Ok(Json(json!(project)))
}

pub(super) async fn update_project(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Path(id): Path<String>,
    Json(payload): Json<UpdateProjectRequest>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:write")?;
    ensure_project_access(&state, &authenticated.0, &id).await?;
    if payload
        .name
        .as_deref()
        .is_some_and(|value| value.trim().is_empty())
    {
        return Err(ApiError::BadRequest("项目名称不能为空".into()));
    }
    let project = state
        .db
        .update_project(
            &id,
            ProjectUpdate {
                name: payload.name,
                description: payload.description,
                scope_json: payload.scope_json,
                lessons_mode: payload.lessons_mode,
                status: payload.status,
                pinned: payload.pinned,
            },
        )
        .await?
        .ok_or_else(|| ApiError::NotFound("项目不存在".into()))?;
    Ok(Json(json!(project)))
}

pub(super) async fn delete_project(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:delete")?;
    ensure_project_access(&state, &authenticated.0, &id).await?;
    let Some(deleted_counts) = state.db.delete_project_records(&id).await? else {
        return Err(ApiError::NotFound("项目不存在".into()));
    };
    let deleted_total: u64 = deleted_counts.values().sum();
    Ok(Json(json!({
        "success": true,
        "deleted_counts": deleted_counts,
        "deleted_total": deleted_total,
    })))
}

pub(super) async fn project_stats(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:read")?;
    ensure_project_access(&state, &authenticated.0, &id).await?;
    if state.db.get_project(&id).await?.is_none() {
        return Err(ApiError::NotFound("项目不存在".into()));
    }
    Ok(Json(json!(state.db.project_stats(&id).await?)))
}

pub(super) async fn project_conversations(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Path(id): Path<String>,
    Query(query): Query<ProjectConversationsQuery>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:read")?;
    ensure_project_access(&state, &authenticated.0, &id).await?;
    if state.db.get_project(&id).await?.is_none() {
        return Err(ApiError::NotFound("项目不存在".into()));
    }
    let limit = normalize_limit(query.limit, 100, 500);
    let offset = normalize_offset(query.offset);
    let (conversations, total) = state.db.project_conversations(&id, limit, offset).await?;
    Ok(Json(json!({
        "conversations": conversations,
        "total": total,
        "limit": limit,
        "offset": offset,
    })))
}

pub(super) async fn list_project_facts(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Path(id): Path<String>,
    Query(query): Query<ListProjectFactsQuery>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:read")?;
    ensure_project_access(&state, &authenticated.0, &id).await?;
    if state.db.get_project(&id).await?.is_none() {
        return Err(ApiError::NotFound("项目不存在".into()));
    }
    let include_links = query_flag(query.include_links.as_deref());
    let include_link_counts = query_flag(query.include_link_counts.as_deref());
    if let Some(key) = query.fact_key.filter(|value| !value.trim().is_empty()) {
        let fact = state
            .db
            .get_project_fact_by_key(&id, key.trim())
            .await?
            .ok_or_else(|| ApiError::NotFound("事实不存在".into()))?;
        let mut value = serde_json::to_value(fact)
            .map_err(|error| ApiError::Internal(error.to_string()))?;
        if include_links {
            attach_fact_links(&state, &id, &mut value).await?;
        }
        return Ok(Json(value));
    }
    let limit = normalize_limit(query.limit, 100, 1000);
    let offset = normalize_offset(query.offset);
    let facts = state
        .db
        .list_project_facts_filtered(
            &id,
            &crate::projects::ProjectFactListFilter {
                category: query.category.clone().unwrap_or_default(),
                confidence: query.confidence.clone().unwrap_or_default(),
                search: query.search.clone().unwrap_or_default(),
                related_vulnerability_id: query
                    .related_vulnerability_id
                    .clone()
                    .unwrap_or_default()
                    .trim()
                    .to_owned(),
                exclude_deprecated: query.exclude_deprecated,
                sparse_only: query_flag(query.sparse_only.as_deref()),
                limit,
                offset,
            },
        )
        .await?;
    let mut values = facts
        .iter()
        .map(serde_json::to_value)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| ApiError::Internal(error.to_string()))?;
    if include_links || include_link_counts {
        let edges = state.db.list_project_fact_edges(&id).await?;
        for value in &mut values {
            let key = value["fact_key"].as_str().unwrap_or_default().to_owned();
            let outgoing = edges
                .iter()
                .filter(|edge| edge.source_fact_key == key)
                .collect::<Vec<_>>();
            let incoming = edges
                .iter()
                .filter(|edge| edge.target_fact_key == key)
                .collect::<Vec<_>>();
            if include_links {
                value["outgoing_links"] = json!(outgoing);
                value["incoming_links"] = json!(incoming);
            }
            if include_link_counts {
                value["link_counts"] = json!({
                    "outgoing": outgoing.len(),
                    "incoming": incoming.len(),
                });
            }
        }
    }
    Ok(Json(json!(values)))
}

fn query_flag(value: Option<&str>) -> bool {
    matches!(
        value.map(|value| value.trim().to_ascii_lowercase()).as_deref(),
        Some("1" | "true" | "yes" | "on")
    )
}

async fn attach_fact_links(
    state: &AppState,
    project_id: &str,
    value: &mut Value,
) -> Result<(), ApiError> {
    let key = value["fact_key"].as_str().unwrap_or_default().to_owned();
    let edges = state.db.list_project_fact_edges(project_id).await?;
    value["outgoing_links"] = json!(
        edges
            .iter()
            .filter(|edge| edge.source_fact_key == key)
            .collect::<Vec<_>>()
    );
    value["incoming_links"] = json!(
        edges
            .iter()
            .filter(|edge| edge.target_fact_key == key)
            .collect::<Vec<_>>()
    );
    Ok(())
}

pub(super) async fn create_project_fact(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Path(id): Path<String>,
    Json(payload): Json<UpsertProjectFactRequest>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:write")?;
    ensure_project_access(&state, &authenticated.0, &id).await?;
    if state.db.get_project(&id).await?.is_none() {
        return Err(ApiError::NotFound("项目不存在".into()));
    }
    if payload.fact_key.starts_with("note/context-") {
        return Err(ApiError::BadRequest(
            "note/context-* 为系统续接记录，不能通过项目事实接口写入".into(),
        ));
    }
    let category = if payload.category.trim().is_empty() {
        "note"
    } else {
        payload.category.trim()
    };
    let confidence = if payload.confidence.trim().is_empty() {
        "tentative"
    } else {
        payload.confidence.trim()
    };
    let fact = state
        .db
        .save_project_fact(
            &id,
            &payload.fact_key,
            category,
            &payload.summary,
            &payload.body,
            confidence,
            payload.pinned,
            payload.related_vulnerability_id.as_deref().unwrap_or(""),
            payload.confirmation_note.as_deref().unwrap_or(""),
            payload.asset_ids.as_deref(),
            payload.execution_ids.as_deref(),
            None,
        )
        .await?;
    let links = resolve_project_fact_links(
        payload.links.as_deref(),
        payload.links_text.as_deref(),
        &fact.body,
    )?;
    if let Some(links) = links {
        state
            .db
            .replace_incoming_project_fact_edges(&id, &fact.fact_key, &links)
            .await?;
    }
    let fact = state
        .db
        .get_project_fact_by_key(&id, &fact.fact_key)
        .await?
        .ok_or_else(|| ApiError::Internal("failed to reload project fact".into()))?;
    let mut value = serde_json::to_value(fact)
        .map_err(|error| ApiError::Internal(error.to_string()))?;
    attach_fact_links(&state, &id, &mut value).await?;
    Ok(Json(value))
}

pub(super) async fn update_project_fact(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Path((project_id, fact_id)): Path<(String, String)>,
    Json(payload): Json<UpdateProjectFactRequest>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:write")?;
    ensure_project_access(&state, &authenticated.0, &project_id).await?;
    let existing = state
        .db
        .get_project_fact_by_id(&fact_id)
        .await?
        .filter(|fact| fact.project_id == project_id)
        .ok_or_else(|| ApiError::NotFound("事实不存在".into()))?;
    if existing.fact_key.starts_with("note/context-")
        || payload
            .fact_key
            .as_deref()
            .is_some_and(|key| key.starts_with("note/context-"))
    {
        return Err(ApiError::BadRequest(
            "note/context-* 为系统续接记录，不能通过项目事实接口改写".into(),
        ));
    }
    let fact = state
        .db
        .update_project_fact(
            &fact_id,
            ProjectFactUpdate {
                fact_key: payload.fact_key,
                category: payload.category,
                summary: payload.summary,
                body: payload.body,
                clear_body: payload.clear_body,
                confidence: payload.confidence,
                pinned: payload.pinned,
                related_vulnerability_id: payload.related_vulnerability_id,
                confirmation_note: payload.confirmation_note,
                asset_ids: payload.asset_ids,
                execution_ids: payload.execution_ids,
            },
        )
        .await?
        .ok_or_else(|| ApiError::NotFound("事实不存在".into()))?;
    let links = resolve_project_fact_links(
        payload.links.as_deref(),
        payload.links_text.as_deref(),
        &fact.body,
    )?;
    if let Some(links) = links {
        state
            .db
            .replace_incoming_project_fact_edges(&project_id, &fact.fact_key, &links)
            .await?;
    }
    let fact = state
        .db
        .get_project_fact_by_key(&project_id, &fact.fact_key)
        .await?
        .ok_or_else(|| ApiError::Internal("failed to reload project fact".into()))?;
    let mut value = serde_json::to_value(fact)
        .map_err(|error| ApiError::Internal(error.to_string()))?;
    attach_fact_links(&state, &project_id, &mut value).await?;
    Ok(Json(value))
}

type ResolvedFactLinks = Vec<(String, String, String)>;

fn resolve_project_fact_links(
    links: Option<&[FactLinkRequest]>,
    links_text: Option<&str>,
    body: &str,
) -> Result<Option<ResolvedFactLinks>, ApiError> {
    if links.is_some() || links_text.is_some() {
        let mut resolved = Vec::new();
        if let Some(items) = links.filter(|items| !items.is_empty()) {
            for (index, item) in items.iter().enumerate() {
                let source = item.from.trim();
                let edge_type = item.edge_type.trim();
                if source.is_empty() || edge_type.is_empty() {
                    return Err(ApiError::BadRequest(format!(
                        "links[{index}] requires from and type"
                    )));
                }
                resolved.push((
                    source.to_owned(),
                    crate::projects::normalize_fact_edge_type(edge_type)?,
                    crate::projects::normalize_fact_edge_confidence(&item.confidence),
                ));
            }
        } else if let Some(text) = links_text {
            for (index, line) in text.lines().enumerate() {
                let line = line.trim();
                if line.is_empty() || line.starts_with('#') {
                    continue;
                }
                let Some((edge_type, source)) = line.split_once(':') else {
                    return Err(ApiError::BadRequest(format!(
                        "line {} must use 'type: fact_key'",
                        index + 1
                    )));
                };
                let edge_type = edge_type.trim();
                let source = source.trim();
                if edge_type.is_empty() || source.is_empty() {
                    return Err(ApiError::BadRequest(format!(
                        "line {} requires type and fact_key",
                        index + 1
                    )));
                }
                resolved.push((
                    source.to_owned(),
                    crate::projects::normalize_fact_edge_type(edge_type)?,
                    "tentative".into(),
                ));
            }
        }
        return Ok(Some(resolved));
    }
    let body_links = crate::business_tools::parse_project_fact_links_from_body(body)?;
    Ok((!body_links.is_empty()).then_some(body_links))
}

pub(super) async fn delete_project_fact(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Path((project_id, fact_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:write")?;
    ensure_project_access(&state, &authenticated.0, &project_id).await?;
    let fact = state
        .db
        .get_project_fact_by_id(&fact_id)
        .await?
        .filter(|fact| fact.project_id == project_id)
        .ok_or_else(|| ApiError::NotFound("事实不存在".into()))?;
    if fact.fact_key.starts_with("note/context-") {
        return Err(ApiError::BadRequest(
            "note/context-* 不能通过项目事实接口删除".into(),
        ));
    }
    state.db.delete_project_fact(&fact_id).await?;
    Ok(Json(json!({ "success": true })))
}

pub(super) async fn deprecate_project_fact(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Path(id): Path<String>,
    Json(payload): Json<FactKeyRequest>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:write")?;
    ensure_project_access(&state, &authenticated.0, &id).await?;
    if !state
        .db
        .deprecate_project_fact(&id, payload.fact_key.trim())
        .await?
    {
        return Err(ApiError::NotFound("事实不存在".into()));
    }
    Ok(Json(json!({ "success": true })))
}

pub(super) async fn restore_project_fact(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Path(id): Path<String>,
    Json(payload): Json<RestoreFactRequest>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:write")?;
    ensure_project_access(&state, &authenticated.0, &id).await?;
    if !state
        .db
        .restore_project_fact(
            &id,
            payload.fact_key.trim(),
            payload.confidence.as_deref().unwrap_or("tentative"),
        )
        .await?
    {
        return Err(ApiError::NotFound("事实不存在".into()));
    }
    Ok(Json(json!({ "success": true })))
}

pub(super) async fn list_project_fact_edges(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:read")?;
    ensure_project_access(&state, &authenticated.0, &id).await?;
    Ok(Json(json!(state.db.list_project_fact_edges(&id).await?)))
}

pub(super) async fn create_project_fact_edge(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Path(id): Path<String>,
    Json(payload): Json<CreateFactEdgeRequest>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:write")?;
    ensure_project_access(&state, &authenticated.0, &id).await?;
    let edge = state
        .db
        .create_project_fact_edge(
            &id,
            &payload.source_fact_key,
            &payload.target_fact_key,
            &payload.edge_type,
            payload.confidence.as_deref().unwrap_or("tentative"),
        )
        .await?;
    Ok(Json(json!(edge)))
}

pub(super) async fn delete_project_fact_edge(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Path((project_id, edge_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "project:write")?;
    ensure_project_access(&state, &authenticated.0, &project_id).await?;
    let edges = state.db.list_project_fact_edges(&project_id).await?;
    if !edges.iter().any(|edge| edge.id == edge_id) {
        return Err(ApiError::NotFound("边不存在".into()));
    }
    state.db.delete_project_fact_edge(&edge_id).await?;
    Ok(Json(json!({ "success": true })))
}

pub(super) fn asset_filter_from_query(query: &AssetQuery) -> AssetFilter {
    AssetFilter {
        id: query.id.clone().unwrap_or_default().trim().to_owned(),
        q: query.q.clone().unwrap_or_default().trim().to_owned(),
        status: query
            .status
            .clone()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase(),
        protocol: query
            .protocol
            .clone()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase(),
        project_id: query
            .project_id
            .clone()
            .unwrap_or_default()
            .trim()
            .to_owned(),
        project_unassigned: query.project_unassigned.unwrap_or(false),
        source: query.source.clone().unwrap_or_default().trim().to_owned(),
        tag: query.tag.clone().unwrap_or_default().trim().to_owned(),
        risk_level: query
            .risk_level
            .clone()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase(),
        host: query.host.clone().unwrap_or_default().trim().to_owned(),
        ip: query.ip.clone().unwrap_or_default().trim().to_owned(),
        domain: query.domain.clone().unwrap_or_default().trim().to_owned(),
        port: query.port,
        scan_state: query
            .scan_state
            .clone()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase(),
        scan_overdue_days: query.scan_overdue_days,
        country: query.country.clone().unwrap_or_default().trim().to_owned(),
        province: query.province.clone().unwrap_or_default().trim().to_owned(),
        city: query.city.clone().unwrap_or_default().trim().to_owned(),
        responsible_person: query
            .responsible_person
            .clone()
            .unwrap_or_default()
            .trim()
            .to_owned(),
        department: query
            .department
            .clone()
            .unwrap_or_default()
            .trim()
            .to_owned(),
        business_system: query
            .business_system
            .clone()
            .unwrap_or_default()
            .trim()
            .to_owned(),
        environment: query
            .environment
            .clone()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase(),
        criticality: query
            .criticality
            .clone()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase(),
        min_vulnerabilities: query.min_vulnerabilities,
        max_vulnerabilities: query.max_vulnerabilities,
        first_seen_after: query
            .first_seen_after
            .clone()
            .unwrap_or_default()
            .trim()
            .to_owned(),
        first_seen_before: query
            .first_seen_before
            .clone()
            .unwrap_or_default()
            .trim()
            .to_owned(),
        last_seen_after: query
            .last_seen_after
            .clone()
            .unwrap_or_default()
            .trim()
            .to_owned(),
        last_seen_before: query
            .last_seen_before
            .clone()
            .unwrap_or_default()
            .trim()
            .to_owned(),
        sort_by: query
            .sort_by
            .clone()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase(),
        sort_order: query
            .sort_order
            .clone()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase(),
    }
}

pub(super) async fn list_assets(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Query(query): Query<AssetQuery>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "asset:read")?;
    let page = normalize_page(query.page);
    let page_size = normalize_limit(query.page_size, 20, 100);
    let filter = asset_filter_from_query(&query);
    if !filter.project_id.is_empty() {
        ensure_project_access(&state, &authenticated.0, &filter.project_id).await?;
    }
    let sync_requested = query
        .sync_project_scope
        .as_deref()
        .map(str::trim)
        == Some("1")
        && !filter.project_id.is_empty();
    let mut synced_assets = 0i64;
    let mut project_fact_count = 0i64;
    if sync_requested {
        if authenticated.0.has_permission("asset:write") {
            let asset_write_scope = authenticated
                .0
                .permission_scopes
                .get("asset:write")
                .map(String::as_str)
                .unwrap_or(&authenticated.0.scope);
            synced_assets = state
                .db
                .sync_project_precipitated_assets(
                    &filter.project_id,
                    &authenticated.0.user.id,
                    asset_write_scope == "all",
                )
                .await
                .unwrap_or(0);
        }
        project_fact_count = state
            .db
            .count_shared_project_facts(&filter.project_id)
            .await
            .unwrap_or(0);
    }
    let (assets, total) = state
        .db
        .list_assets(
            &authenticated.0.user.id,
            &authenticated.0.scope,
            page_size,
            page_offset(page, page_size),
            &filter,
        )
        .await?;
    let total_pages = ((total + page_size - 1) / page_size).max(1);
    let mut response = json!({
        "assets": assets,
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": total_pages,
    });
    if sync_requested {
        response["synced_assets"] = json!(synced_assets);
        response["project_fact_count"] = json!(project_fact_count);
    }
    Ok(Json(response))
}

pub(super) async fn asset_selection(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Query(query): Query<AssetQuery>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "asset:read")?;
    let filter = asset_filter_from_query(&query);
    let (assets, total) = state
        .db
        .list_assets(
            &authenticated.0.user.id,
            &authenticated.0.scope,
            10_000,
            0,
            &filter,
        )
        .await?;
    Ok(Json(json!({ "assets": assets, "total": total })))
}

pub(super) async fn import_assets(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Json(payload): Json<ImportAssetsRequest>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "asset:write")?;
    for asset in &payload.assets {
        if !asset.project_id.trim().is_empty() {
            ensure_project_access(&state, &authenticated.0, asset.project_id.trim()).await?;
        }
    }
    let result = state
        .db
        .upsert_assets(
            &authenticated.0.user.id,
            payload.assets,
            payload.source.as_deref().unwrap_or(""),
            payload.source_query.as_deref().unwrap_or(""),
        )
        .await?;
    Ok(Json(json!(result)))
}

/// 单资产创建的类型化入口：`POST /api/assets/asset|url|ip`。
///
/// 既有契约不变：Web 前端与批量调用方仍走 `POST /api/assets/import`；
/// 这三个端点此前没有路由，请求落到 `/api/assets/{id}`（仅 PUT/DELETE）
/// 上返回 405。现作为 import 的单条别名，复用同一套 `asset:write`
/// 权限、项目访问校验与 upsert 去重语义，响应形状与 import 一致
/// （`created/updated/skipped`），另附 `id` 与落库后的 `asset`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CreateAssetKind {
    Asset,
    Url,
    Ip,
}

pub(super) async fn create_asset(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    create_typed_asset(&state, &authenticated, &payload, CreateAssetKind::Asset).await
}

pub(super) async fn create_url_asset(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    create_typed_asset(&state, &authenticated, &payload, CreateAssetKind::Url).await
}

pub(super) async fn create_ip_asset(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    create_typed_asset(&state, &authenticated, &payload, CreateAssetKind::Ip).await
}

async fn create_typed_asset(
    state: &AppState,
    authenticated: &Authenticated,
    payload: &Value,
    kind: CreateAssetKind,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "asset:write")?;
    let asset = typed_asset_from_payload(kind, payload)?;
    if !asset.project_id.trim().is_empty() {
        ensure_project_access(state, &authenticated.0, asset.project_id.trim()).await?;
    }
    let result = state
        .db
        .upsert_assets(&authenticated.0.user.id, vec![asset], "manual", "")
        .await?;
    if result.created == 0 && result.updated == 0 {
        // 单条创建被跳过只剩归属冲突一种可能（空目标已在解析层拒绝）：
        // 与 import 的批量 skipped 计数不同，这里明确报冲突，避免假成功。
        return Err(ApiError::Conflict(
            "asset already exists under a different project or owner".into(),
        ));
    }
    let mut body = json!(result);
    if let Some(id) = result.applied_ids.first() {
        body["id"] = json!(id);
        if let Some(asset) = state
            .db
            .get_asset(id, &authenticated.0.user.id, &authenticated.0.scope)
            .await?
        {
            body["asset"] = json!(asset);
        }
    }
    Ok(Json(body))
}

fn payload_text(payload: &Value, keys: &[&str]) -> String {
    keys.iter()
        .filter_map(|key| payload.get(*key).and_then(Value::as_str))
        .map(str::trim)
        .find(|value| !value.is_empty())
        .unwrap_or_default()
        .to_owned()
}

/// 把类型化创建的请求体归一成一条 `Asset`。
///
/// 接受形状：资产字段平铺（与 import 的单条元素相同）、`{"asset": {...}}`
/// 包裹、或单元素 `{"assets": [{...}]}`；目标可用 `url`/`target`/
/// `address`/`value` 别名给出。`port` 接受数字或数字字符串，
/// `tags` 接受数组或逗号分隔字符串。
fn typed_asset_from_payload(kind: CreateAssetKind, payload: &Value) -> Result<Asset, ApiError> {
    let Some(object) = payload.as_object() else {
        return Err(ApiError::BadRequest(
            "request body must be a JSON object".into(),
        ));
    };
    let inner: Value = if let Some(items) = object.get("assets").and_then(Value::as_array) {
        match items.len() {
            1 => items[0].clone(),
            0 => {
                return Err(ApiError::BadRequest(
                    "assets must contain exactly one asset".into(),
                ));
            }
            _ => {
                return Err(ApiError::BadRequest(
                    "typed asset creation accepts a single asset; use POST /api/assets/import for batches"
                        .into(),
                ));
            }
        }
    } else if let Some(asset) = object.get("asset").filter(|value| value.is_object()) {
        asset.clone()
    } else {
        payload.clone()
    };
    if !inner.is_object() {
        return Err(ApiError::BadRequest("asset must be a JSON object".into()));
    }
    let mut normalized = inner.clone();
    if let Some(map) = normalized.as_object_mut() {
        if let Some(port) = map.get("port").and_then(Value::as_str) {
            let parsed = port.trim().parse::<i64>().map_err(|_| {
                ApiError::BadRequest("port must be an integer between 0 and 65535".into())
            })?;
            map.insert("port".into(), json!(parsed));
        }
        if let Some(tags) = map.get("tags").and_then(Value::as_str) {
            let tags: Vec<String> = tags
                .split(',')
                .map(str::trim)
                .filter(|tag| !tag.is_empty())
                .map(str::to_owned)
                .collect();
            map.insert("tags".into(), json!(tags));
        }
    }
    let mut asset: Asset = serde_json::from_value(normalized)
        .map_err(|error| ApiError::BadRequest(format!("invalid asset payload: {error}")))?;
    // 包裹形状下顶层的归属/来源字段补到资产上（资产自身字段优先）。
    if asset.project_id.trim().is_empty() {
        asset.project_id = payload_text(payload, &["project_id"]);
    }
    if asset.source.trim().is_empty() {
        asset.source = payload_text(payload, &["source"]);
    }
    if asset.source_query.trim().is_empty() {
        asset.source_query = payload_text(payload, &["source_query"]);
    }
    // 创建不接受调用方指定 id/时间戳，落库时由服务端生成。
    asset.id.clear();
    asset.created_at.clear();
    asset.updated_at.clear();
    asset.host = asset.host.trim().to_owned();
    asset.ip = asset.ip.trim().to_owned();
    asset.domain = asset.domain.trim().to_owned();
    let target = {
        let from_inner = payload_text(&inner, &["url", "target", "address", "value"]);
        if from_inner.is_empty() {
            payload_text(payload, &["url", "target", "address", "value"])
        } else {
            from_inner
        }
    };
    if !(0..=65535).contains(&asset.port) {
        return Err(ApiError::BadRequest(
            "port must be between 0 and 65535".into(),
        ));
    }
    match kind {
        CreateAssetKind::Ip => {
            let candidate = if !asset.ip.is_empty() {
                asset.ip.clone()
            } else if !target.is_empty() {
                target.clone()
            } else {
                asset.host.clone()
            };
            if candidate.is_empty() {
                return Err(ApiError::BadRequest("ip is required".into()));
            }
            let (ip, port, protocol) = parse_ip_target(&candidate)?;
            asset.ip = ip;
            if asset.port == 0 {
                asset.port = port;
            }
            if asset.protocol.trim().is_empty() {
                asset.protocol = protocol;
            }
            if asset.host.is_empty() {
                asset.host = asset.ip.clone();
            }
        }
        CreateAssetKind::Asset | CreateAssetKind::Url => {
            if asset.host.is_empty() && !target.is_empty() {
                asset.host = target.clone();
            }
            if asset.host.is_empty() && !asset.domain.is_empty() {
                asset.host = asset.domain.clone();
            }
            if asset.host.is_empty() && !asset.ip.is_empty() {
                asset.host = asset.ip.clone();
            }
            if asset.host.is_empty() && asset.domain.is_empty() && asset.ip.is_empty() {
                return Err(ApiError::BadRequest(match kind {
                    CreateAssetKind::Url => "url is required".into(),
                    _ => "host, ip, domain or target is required".into(),
                }));
            }
            if asset.host.chars().any(char::is_whitespace) {
                return Err(ApiError::BadRequest("host/url is invalid".into()));
            }
            // 裸 host（无 scheme）补齐 domain/ip/port，与前端新建资产
            // 经 import 落库的形状一致，保证去重键命中同一条记录；
            // 带 scheme 的 host 由 normalize_asset 在 upsert 时解析。
            if !asset.host.contains("://") {
                let (name, port) = split_authority(&asset.host);
                if asset.port == 0 {
                    asset.port = port;
                }
                if name.parse::<std::net::IpAddr>().is_ok() {
                    if asset.ip.is_empty() {
                        asset.ip = name;
                    }
                } else if asset.domain.is_empty() && !name.is_empty() {
                    asset.domain = name.to_ascii_lowercase();
                }
            }
            if !asset.ip.is_empty() && asset.ip.parse::<std::net::IpAddr>().is_err() {
                return Err(ApiError::BadRequest("ip must be a valid IP address".into()));
            }
        }
    }
    if !(0..=65535).contains(&asset.port) {
        return Err(ApiError::BadRequest(
            "port must be between 0 and 65535".into(),
        ));
    }
    Ok(asset)
}

/// 从 `host[:port][/path]` 形式的 authority 中拆出主机名与端口
/// （支持 `[ipv6]:port` 与 `user@host`）。
fn split_authority(value: &str) -> (String, i64) {
    let authority = value.split('/').next().unwrap_or(value);
    let authority = authority
        .rsplit_once('@')
        .map(|(_, rest)| rest)
        .unwrap_or(authority);
    if let Some(rest) = authority.strip_prefix('[') {
        if let Some((name, tail)) = rest.split_once(']') {
            let port = tail
                .strip_prefix(':')
                .and_then(|raw| raw.parse::<i64>().ok())
                .unwrap_or(0);
            return (name.to_owned(), port);
        }
    }
    match authority.rsplit_once(':') {
        Some((name, raw))
            if !name.contains(':')
                && !raw.is_empty()
                && raw.chars().all(|ch| ch.is_ascii_digit()) =>
        {
            (name.to_owned(), raw.parse::<i64>().unwrap_or(0))
        }
        _ => (authority.to_owned(), 0),
    }
}

/// 解析 IP 目标：裸 IP、`ip:port`、`[ipv6]:port` 或带 scheme 的 URL。
/// 返回（规范化 IP, 端口, 协议），非法 IP 直接 400。
fn parse_ip_target(candidate: &str) -> Result<(String, i64, String), ApiError> {
    let invalid = || ApiError::BadRequest("ip must be a valid IP address".into());
    let (protocol, rest) = match candidate.split_once("://") {
        Some((scheme, rest)) => (scheme.trim().to_ascii_lowercase(), rest),
        None => (String::new(), candidate),
    };
    // 裸 IPv6（无括号、无端口）先整体尝试，避免被冒号拆坏。
    if protocol.is_empty() {
        if let Ok(ip) = rest.parse::<std::net::IpAddr>() {
            return Ok((ip.to_string(), 0, protocol));
        }
    }
    let (name, port) = split_authority(rest);
    let ip = name.parse::<std::net::IpAddr>().map_err(|_| invalid())?;
    Ok((ip.to_string(), port, protocol))
}

pub(super) async fn update_asset(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Path(id): Path<String>,
    Json(payload): Json<Asset>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "asset:write")?;
    if !payload.project_id.trim().is_empty() {
        ensure_project_access(&state, &authenticated.0, payload.project_id.trim()).await?;
    }
    let asset = state
        .db
        .update_asset(
            &id,
            payload,
            &authenticated.0.user.id,
            &authenticated.0.scope,
        )
        .await?
        .ok_or_else(|| ApiError::NotFound("资产不存在或无权访问".into()))?;
    Ok(Json(json!(asset)))
}

pub(super) async fn delete_asset(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "asset:delete")?;
    if state
        .db
        .delete_assets(
            std::slice::from_ref(&id),
            &authenticated.0.user.id,
            &authenticated.0.scope,
        )
        .await?
        == 0
    {
        return Err(ApiError::NotFound("资产不存在或无权删除".into()));
    }
    Ok(Json(json!({ "success": true })))
}

pub(super) async fn batch_delete_assets(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Json(payload): Json<AssetIdsRequest>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "asset:delete")?;
    validate_bulk_ids(&payload.asset_ids)?;
    let deleted = state
        .db
        .delete_assets(
            &payload.asset_ids,
            &authenticated.0.user.id,
            &authenticated.0.scope,
        )
        .await?;
    Ok(Json(json!({ "deleted": deleted })))
}

pub(super) async fn bulk_update_assets(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Json(payload): Json<BulkUpdateAssetsRequest>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "asset:write")?;
    validate_bulk_ids(&payload.asset_ids)?;
    let updated = state
        .db
        .bulk_update_assets(
            &payload.asset_ids,
            &AssetBulkPatch {
                status: payload.status,
                responsible_person: payload.responsible_person,
                department: payload.department,
                business_system: payload.business_system,
                environment: payload.environment,
                criticality: payload.criticality,
                add_tags: payload.add_tags,
                remove_tags: payload.remove_tags,
            },
            &authenticated.0.user.id,
            &authenticated.0.scope,
        )
        .await?;
    Ok(Json(json!({ "updated": updated })))
}

pub(super) async fn update_assets_project_binding(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Json(payload): Json<UpdateAssetsProjectRequest>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "asset:write")?;
    validate_bulk_ids(&payload.asset_ids)?;
    let project_id = payload.project_id.trim();
    if !project_id.is_empty() {
        if state.db.get_project(project_id).await?.is_none() {
            return Err(ApiError::BadRequest("项目不存在".into()));
        }
        ensure_project_access(&state, &authenticated.0, project_id).await?;
    }
    let updated = state
        .db
        .set_assets_project(
            &payload.asset_ids,
            project_id,
            &authenticated.0.user.id,
            &authenticated.0.scope,
        )
        .await?;
    Ok(Json(
        json!({ "updated": updated, "project_id": project_id }),
    ))
}

pub(super) async fn asset_stats(
    State(state): State<AppState>,
    authenticated: Authenticated,
    Query(query): Query<AssetStatsQuery>,
) -> Result<Json<Value>, ApiError> {
    require(&authenticated.0, "asset:read")?;
    let days = query.days.unwrap_or(30);
    if !matches!(days, 7 | 30 | 90) {
        return Err(ApiError::BadRequest("days 仅支持 7、30 或 90".into()));
    }
    Ok(Json(
        state
            .db
            .asset_stats(&authenticated.0.user.id, &authenticated.0.scope, days)
            .await?,
    ))
}

pub(super) fn validate_bulk_ids(ids: &[String]) -> Result<(), ApiError> {
    if ids.is_empty() || ids.len() > 10_000 {
        return Err(ApiError::BadRequest(
            "asset_ids 数量必须在 1-10000 之间".into(),
        ));
    }
    Ok(())
}

