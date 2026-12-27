use std::sync::Arc;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::time::Instant;

use axum::extract::{Request, State};
use axum::http::header::AUTHORIZATION;
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::AppState;
use subtle::ConstantTimeEq;

#[derive(Clone)]
pub struct RuntimeMetrics {
    started_at: Instant,
    requests_total: Arc<AtomicU64>,
    client_errors_total: Arc<AtomicU64>,
    server_errors_total: Arc<AtomicU64>,
    in_flight: Arc<AtomicI64>,
    request_duration_micros_total: Arc<AtomicU64>,
}

impl Default for RuntimeMetrics {
    fn default() -> Self {
        Self {
            started_at: Instant::now(),
            requests_total: Arc::new(AtomicU64::new(0)),
            client_errors_total: Arc::new(AtomicU64::new(0)),
            server_errors_total: Arc::new(AtomicU64::new(0)),
            in_flight: Arc::new(AtomicI64::new(0)),
            request_duration_micros_total: Arc::new(AtomicU64::new(0)),
        }
    }
}

impl RuntimeMetrics {
    pub fn new() -> Self {
        Self::default()
    }
}

struct InFlightGuard(Arc<AtomicI64>);

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

pub async fn record_request(
    State(metrics): State<RuntimeMetrics>,
    request: Request,
    next: Next,
) -> Response {
    metrics.in_flight.fetch_add(1, Ordering::Relaxed);
    let _guard = InFlightGuard(metrics.in_flight.clone());
    let started = Instant::now();
    let response = next.run(request).await;
    let status = response.status();
    metrics.requests_total.fetch_add(1, Ordering::Relaxed);
    if status.is_client_error() {
        metrics.client_errors_total.fetch_add(1, Ordering::Relaxed);
    } else if status.is_server_error() {
        metrics.server_errors_total.fetch_add(1, Ordering::Relaxed);
    }
    let micros = started.elapsed().as_micros().min(u128::from(u64::MAX)) as u64;
    metrics
        .request_duration_micros_total
        .fetch_add(micros, Ordering::Relaxed);
    response
}

pub async fn prometheus(State(state): State<AppState>, headers: HeaderMap) -> Response {
    // BE-023: 默认鉴权——PANGHU_METRICS_TOKEN（恒定时间比较）或
    // 带 monitor:read 的登录会话二选一，未设 token 不再裸奔。
    let supplied = headers
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .unwrap_or_default()
        .to_owned();
    let expected = configured_metrics_token();
    let expected = expected.trim();
    let token_ok = !expected.is_empty()
        && supplied.len() == expected.len()
        && bool::from(supplied.as_bytes().ct_eq(expected.as_bytes()));
    if !token_ok {
        let session_ok = if supplied.is_empty() {
            false
        } else {
            state
                .auth
                .validate(&supplied)
                .await
                .is_some_and(|session| session.has_permission("monitor:read"))
        };
        if !session_ok {
            return (
                StatusCode::UNAUTHORIZED,
                "metrics requires PANGHU_METRICS_TOKEN or a monitor:read session\n",
            )
                .into_response();
        }
    }

    let db_up = sqlx::query_scalar::<_, i64>("SELECT 1")
        .fetch_one(state.db.pool())
        .await
        .is_ok();
    let (tool_total, tool_failed, tool_running) = if db_up {
        sqlx::query_as::<_, (i64, i64, i64)>(
            "SELECT COUNT(*), COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0), \
             COALESCE(SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END), 0) FROM tool_executions",
        )
        .fetch_one(state.db.pool())
        .await
        .unwrap_or((0, 0, 0))
    } else {
        (0, 0, 0)
    };
    let (run_total, run_failed, run_interrupted) = if db_up {
        sqlx::query_as::<_, (i64, i64, i64)>(
            "SELECT COUNT(*), COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0), \
             COALESCE(SUM(CASE WHEN status = 'interrupted' THEN 1 ELSE 0 END), 0) FROM agent_async_runs",
        )
        .fetch_one(state.db.pool())
        .await
        .unwrap_or((0, 0, 0))
    } else {
        (0, 0, 0)
    };

    let requests = state.metrics.requests_total.load(Ordering::Relaxed);
    let duration_seconds = state
        .metrics
        .request_duration_micros_total
        .load(Ordering::Relaxed) as f64
        / 1_000_000.0;
    let mut body = format!(
        concat!(
            "# HELP panghusec_up PanghuSec server is running.\n",
            "# TYPE panghusec_up gauge\n",
            "panghusec_up 1\n",
            "# HELP panghusec_process_uptime_seconds Process uptime in seconds.\n",
            "# TYPE panghusec_process_uptime_seconds gauge\n",
            "panghusec_process_uptime_seconds {uptime:.3}\n",
            "# HELP panghusec_db_up Whether the SQLite database is reachable.\n",
            "# TYPE panghusec_db_up gauge\n",
            "panghusec_db_up {db_up}\n",
            "# HELP panghusec_http_requests_total Total HTTP requests handled.\n",
            "# TYPE panghusec_http_requests_total counter\n",
            "panghusec_http_requests_total {requests}\n",
            "# HELP panghusec_http_client_errors_total Total 4xx HTTP responses.\n",
            "# TYPE panghusec_http_client_errors_total counter\n",
            "panghusec_http_client_errors_total {client_errors}\n",
            "# HELP panghusec_http_errors_total Total 5xx HTTP responses.\n",
            "# TYPE panghusec_http_errors_total counter\n",
            "panghusec_http_errors_total {server_errors}\n",
            "# HELP panghusec_http_in_flight_requests Current in-flight HTTP requests.\n",
            "# TYPE panghusec_http_in_flight_requests gauge\n",
            "panghusec_http_in_flight_requests {in_flight}\n",
            "# HELP panghusec_http_request_duration_seconds_sum Total HTTP request duration.\n",
            "# TYPE panghusec_http_request_duration_seconds_sum counter\n",
            "panghusec_http_request_duration_seconds_sum {duration_seconds:.6}\n",
            "# HELP panghusec_http_request_duration_seconds_count HTTP request duration observations.\n",
            "# TYPE panghusec_http_request_duration_seconds_count counter\n",
            "panghusec_http_request_duration_seconds_count {requests}\n",
            "# HELP panghusec_tool_executions_total Persisted tool executions.\n",
            "# TYPE panghusec_tool_executions_total gauge\n",
            "panghusec_tool_executions_total {tool_total}\n",
            "# HELP panghusec_tool_executions_failed_total Failed persisted tool executions.\n",
            "# TYPE panghusec_tool_executions_failed_total gauge\n",
            "panghusec_tool_executions_failed_total {tool_failed}\n",
            "# HELP panghusec_tool_executions_running Persisted running tool executions.\n",
            "# TYPE panghusec_tool_executions_running gauge\n",
            "panghusec_tool_executions_running {tool_running}\n",
            "# HELP panghusec_runtime_runs_total Persisted asynchronous runtime runs.\n",
            "# TYPE panghusec_runtime_runs_total gauge\n",
            "panghusec_runtime_runs_total {run_total}\n",
            "# HELP panghusec_runtime_runs_failed_total Failed persisted asynchronous runtime runs.\n",
            "# TYPE panghusec_runtime_runs_failed_total gauge\n",
            "panghusec_runtime_runs_failed_total {run_failed}\n",
            "# HELP panghusec_runtime_runs_interrupted_total Interrupted asynchronous runtime runs.\n",
            "# TYPE panghusec_runtime_runs_interrupted_total gauge\n",
            "panghusec_runtime_runs_interrupted_total {run_interrupted}\n"
        ),
        uptime = state.metrics.started_at.elapsed().as_secs_f64(),
        db_up = i64::from(db_up),
        requests = requests,
        client_errors = state.metrics.client_errors_total.load(Ordering::Relaxed),
        server_errors = state.metrics.server_errors_total.load(Ordering::Relaxed),
        in_flight = state.metrics.in_flight.load(Ordering::Relaxed),
        duration_seconds = duration_seconds,
        tool_total = tool_total,
        tool_failed = tool_failed,
        tool_running = tool_running,
        run_total = run_total,
        run_failed = run_failed,
        run_interrupted = run_interrupted,
    );
    // M5: 旧名过渡面零调用计数（恒定输出含 0，供 M6 报表读取）。
    body.push_str(&crate::legacy_contract::render_prometheus());
    (
        StatusCode::OK,
        [(
            axum::http::header::CONTENT_TYPE,
            "text/plain; version=0.0.4; charset=utf-8",
        )],
        body,
    )
        .into_response()
}

/// Metrics 鉴权 token 只认 `PANGHU_METRICS_TOKEN`。
/// 改名前旧前缀变量不识别、不回退（breaking change，见 CHANGELOG）；
/// 未设置或非 UTF-8 时与未配置一致返回空串，由调用方走会话鉴权分支。
fn configured_metrics_token() -> String {
    configured_metrics_token_with(|name| std::env::var(name))
}

fn configured_metrics_token_with(
    get: impl Fn(&str) -> Result<String, std::env::VarError>,
) -> String {
    get("PANGHU_METRICS_TOKEN").unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn metrics_token_new_name_effective_legacy_name_ignored() {
        // 新名生效，且只查询新名。
        let queried = RefCell::new(Vec::new());
        let token = configured_metrics_token_with(|name| {
            queried.borrow_mut().push(name.to_owned());
            match name {
                "PANGHU_METRICS_TOKEN" => Ok("new-token".to_owned()),
                // 负向夹具（台账登记 exempt-test-fixture，#659）：旧名明文保留
                // 以便扫描台账可见，不靠拼接藏匿；旧名即使有值也不得被查询或采用。
                "CSAI_METRICS_TOKEN" => Ok("legacy-token".to_owned()),
                _ => Err(std::env::VarError::NotPresent),
            }
        });
        assert_eq!(token, "new-token");
        assert_eq!(queried.borrow().as_slice(), ["PANGHU_METRICS_TOKEN"]);

        // 只设旧名等同未设置：返回空串，不回退。
        let queried = RefCell::new(Vec::new());
        let token = configured_metrics_token_with(|name| {
            queried.borrow_mut().push(name.to_owned());
            match name {
                "CSAI_METRICS_TOKEN" => Ok("legacy-token".to_owned()), // exempt-test-fixture，同上
                _ => Err(std::env::VarError::NotPresent),
            }
        });
        assert_eq!(token, "");
        assert_eq!(queried.borrow().as_slice(), ["PANGHU_METRICS_TOKEN"]);
    }
}
