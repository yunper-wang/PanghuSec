//! M6 退役观察埋点：旧守卫/别名被实际触发时输出一行结构化日志。
//!
//! 格式（v1，与 `scripts/deprecation_report.py` 及 `M6-OBSERVATION.md`
//! 三处保持一致）：
//! `PANGHU_DEPRECATION v=1 ts=<unix-seconds> item=<item-id> detail=<token>`
//!
//! `detail` 只允许名称类 token（如环境变量名），绝不记录变量值、令牌
//! 或文件路径。没有命中行不等于零调用——只有埋点版本已部署、且日志
//! 覆盖窗口被证明完整时，报表才允许判定连续 14 天零调用。

use std::time::{SystemTime, UNIX_EPOCH};

/// 构造一行埋点日志（纯函数，便于单测）；detail 中的非 token 字符
/// 一律替换为 `-`，防止把值/路径/换行带进日志。
pub fn format_hit(item: &str, detail: &str, ts: u64) -> String {
    let sanitize = |raw: &str| -> String {
        let cleaned: String = raw
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '/') {
                    c
                } else {
                    '-'
                }
            })
            .collect();
        if cleaned.is_empty() {
            "-".to_string()
        } else {
            cleaned
        }
    };
    format!(
        "PANGHU_DEPRECATION v=1 ts={ts} item={} detail={}",
        sanitize(item),
        sanitize(detail)
    )
}

/// 记录一次旧守卫/别名命中到 stderr（容器/服务日志即观察数据源）。
pub fn log_hit(item: &str, detail: &str) {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    eprintln!("{}", format_hit(item, detail, ts));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_hit_matches_report_contract() {
        assert_eq!(
            format_hit("legacy-env-guard", "CSAI_BIND_HOST", 1_767_225_600),
            "PANGHU_DEPRECATION v=1 ts=1767225600 \
             item=legacy-env-guard detail=CSAI_BIND_HOST"
        );
    }

    #[test]
    fn format_hit_sanitizes_values_and_newlines() {
        let line = format_hit("legacy-env-guard", "a b=c\nsecret", 1);
        assert_eq!(line.split(' ').count(), 5);
        assert!(!line.contains('\n'));
        assert_eq!(line.matches("PANGHU_DEPRECATION").count(), 1);
        assert!(format_hit("x", "", 1).ends_with("detail=-"));
    }
}
