//! M5 语义契约过渡面埋点：旧名命中计数 + 弃用日志。
//!
//! 背景（见仓库根 `M5-CONTRACT-MAP.md`）：M0–M4 已完成品牌清零与
//! 破坏性改名，旧名一律不被接受为兼容别名（fail-closed 护栏 / 只删不读 /
//! 单向迁移 / 中和）。M5 不恢复任何旧名读取，只给这些过渡面加统一的
//! 零调用计数埋点，供 M6 报表读取后判定护栏可否移除：
//!
//! - 计数位置：进程内静态计数器，经 `/metrics` 以
//!   `panghusec_legacy_contract_hits_total{surface="<surface>",action="<action>"}`
//!   暴露；所有登记面恒定输出（含 0），M6 只需抓取该指标即可读到零调用证据。
//! - 日志格式（M5/M6 整合桥接）：统一 M6 报表格式
//!   `PANGHU_DEPRECATION v=1 ts=<unix-seconds> item=<item-id> detail=<token>`
//!   surface 经 `report_item` 映射到 M6 登记 item；metrics 计数作补充证据。
//!   只含面名与动作，绝不含旧名的值（令牌/路径/变量值均不入日志）。
//! - 唯一被接受的别名是 M5 新引入的 `plantask` 存储类别旧 id
//!   （action=`alias`），其余 action 均为拒绝/清除/迁移/中和。

use std::sync::atomic::{AtomicU64, Ordering};

/// 登记的过渡面：(surface, action)。顺序即 /metrics 输出顺序，勿随意改名，
/// M6 报表按此清单读取。
pub const SURFACES: &[(&str, &str)] = &[
    ("env_guard", "reject"),
    ("db_pi_migration", "migrate"),
    ("storage_path_pi", "migrate"),
    ("config_engine_pi", "migrate"),
    ("config_plantask_key", "alias"),
    ("storage_category_plantask", "alias"),
    ("backup_legacy_format", "reject"),
    ("data_envelope_marker", "neutralize"),
];

static COUNTERS: [AtomicU64; 8] = [
    AtomicU64::new(0),
    AtomicU64::new(0),
    AtomicU64::new(0),
    AtomicU64::new(0),
    AtomicU64::new(0),
    AtomicU64::new(0),
    AtomicU64::new(0),
    AtomicU64::new(0),
];

const _: () = assert!(COUNTERS.len() == SURFACES.len());

/// M5 surface → M6 报表 item id 映射（登记表见 M6-OBSERVATION.md 与
/// scripts/deprecation_report.py ITEMS，两处同步）。
fn report_item(surface: &str) -> &'static str {
    match surface {
        "env_guard" => "legacy-env-guard",
        "backup_legacy_format" => "legacy-backup-format-reject",
        "storage_path_pi" | "config_engine_pi" => "legacy-runtime-path-migration",
        "data_envelope_marker" => "legacy-envelope-marker-neutralize",
        "db_pi_migration" => "legacy-db-pi-migration",
        "config_plantask_key" | "storage_category_plantask" => "legacy-plantask-alias",
        _ => "legacy-contract-unknown",
    }
}

/// 记录一次旧名命中：计数 +1 并输出 M6 格式弃用日志行。未登记的
/// surface 忽略，避免拼写错误静默产生新指标序列（登记面以 SURFACES 为准）。
pub fn record_hit(surface: &str) {
    record_hit_detail(surface, None);
}

/// 同 record_hit，detail 覆盖默认 action token（如 env 变量名、inspect/restore）。
pub fn record_hit_detail(surface: &str, detail: Option<&str>) {
    let Some(index) = SURFACES.iter().position(|(name, _)| *name == surface) else {
        return;
    };
    COUNTERS[index].fetch_add(1, Ordering::Relaxed);
    crate::deprecation::log_hit(
        report_item(surface),
        detail.unwrap_or(SURFACES[index].1),
    );
}

/// 当前累计命中数（测试与报表用）。
pub fn hit_count(surface: &str) -> u64 {
    SURFACES
        .iter()
        .position(|(name, _)| *name == surface)
        .map(|index| COUNTERS[index].load(Ordering::Relaxed))
        .unwrap_or(0)
}

/// 渲染 Prometheus 文本：所有登记面恒定输出，零命中也输出 0，
/// 这是 M6「零调用」判定的读取格式。
pub fn render_prometheus() -> String {
    let mut out = String::from(
        "# HELP panghusec_legacy_contract_hits_total Legacy (pre-rename) contract surface hits by surface and action; zero means the guard/alias saw no legacy input since start.\n\
         # TYPE panghusec_legacy_contract_hits_total counter\n",
    );
    for (index, (surface, action)) in SURFACES.iter().enumerate() {
        out.push_str(&format!(
            "panghusec_legacy_contract_hits_total{{surface=\"{surface}\",action=\"{action}\"}} {}\n",
            COUNTERS[index].load(Ordering::Relaxed)
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn render_always_lists_every_surface_including_zero() {
        let text = render_prometheus();
        for (surface, action) in SURFACES {
            assert!(
                text.contains(&format!(
                    "panghusec_legacy_contract_hits_total{{surface=\"{surface}\",action=\"{action}\"}}"
                )),
                "missing surface {surface}"
            );
        }
    }

    #[test]
    fn record_hit_counts_and_unknown_surface_is_ignored() {
        let before = hit_count("backup_legacy_format");
        record_hit("backup_legacy_format");
        assert_eq!(hit_count("backup_legacy_format"), before + 1);
        record_hit("not_a_surface");
        assert_eq!(hit_count("not_a_surface"), 0);
    }
}
