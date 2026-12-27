//! 改名前旧环境变量的 fail-closed 启动护栏（#659 安全返工）。
//!
//! 旧兼容层已按 A3 全部删除：旧名变量不再被读取。但若部署环境中仍残留
//! 非空的旧名前缀变量（如旧绑定地址/数据目录/HTTPS 开关），静默忽略会让
//! 服务按更宽松的默认值运行（端口发布到 0.0.0.0、数据目录切换、明文 HTTP），
//! 因此启动时直接拒绝并提示改用 `PANGHU_*` 对应名。
//!
//! 本模块只检查变量名与值是否非空，错误信息只包含变量名与建议的新名，
//! 绝不包含变量值。旧前缀以明文字面量登记（台账 disposition:
//! exempt-guard，#672 §7），不靠拼接藏匿躲扫描；这不是兼容读取，
//! 旧值永不被采用。复审条件：下一大版本评估移除本护栏。

/// 改名前旧环境变量前缀（exempt-guard 明文登记，只拒绝、不读取）。
const LEGACY_ENV_PREFIXES: [&str; 2] = ["CSAI_", "CYBERSTRIKE_"];

/// 检查进程环境：存在非空旧名变量时返回错误（只含变量名）。
pub fn reject_legacy_env() -> Result<(), String> {
    let vars: Vec<(String, bool)> = std::env::vars_os()
        .filter_map(|(name, value)| {
            let name = name.into_string().ok()?;
            let non_empty = !value.to_string_lossy().trim().is_empty();
            Some((name, non_empty))
        })
        .collect();
    // M6 observation: one hit per offending name (never the value).
    for (old, _) in legacy_env_offenders(vars.iter().cloned()) {
        crate::legacy_contract::record_hit_detail("env_guard", Some(&old));
    }
    reject_legacy_env_from(vars)
}

/// 非空旧名变量清单 (旧名, 建议新名)，已排序去重。
fn legacy_env_offenders<I>(vars: I) -> Vec<(String, String)>
where
    I: IntoIterator<Item = (String, bool)>,
{
    let mut offenders: Vec<(String, String)> = vars
        .into_iter()
        .filter(|(_, non_empty)| *non_empty)
        .filter_map(|(name, _)| {
            LEGACY_ENV_PREFIXES.iter().find_map(|prefix| {
                name.strip_prefix(prefix)
                    .filter(|rest| !rest.is_empty())
                    .map(|rest| (name.clone(), format!("PANGHU_{rest}")))
            })
        })
        .collect();
    offenders.sort();
    offenders.dedup();
    offenders
}

/// 纯函数版本，便于单测：入参为 (变量名, 值是否非空)，不接触变量值本身，
/// 因此错误信息在构造上不可能泄露值。
pub fn reject_legacy_env_from<I>(vars: I) -> Result<(), String>
where
    I: IntoIterator<Item = (String, bool)>,
{
    let offenders = legacy_env_offenders(vars);
    if offenders.is_empty() {
        return Ok(());
    }
    let listing = offenders
        .iter()
        .map(|(old, new)| format!("{old} -> {new}"))
        .collect::<Vec<_>>()
        .join(", ");
    Err(format!(
        "legacy environment variable(s) present and no longer honored: {listing}. \
         Rename them to the PANGHU_* names shown (values are not read) and restart; \
         refusing to start with silently ignored bind/TLS/data-dir settings"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vars(pairs: &[(&str, bool)]) -> Vec<(String, bool)> {
        pairs.iter().map(|(n, v)| (n.to_string(), *v)).collect()
    }

    #[test]
    fn legacy_bind_host_is_rejected_with_new_name_hint() {
        let err = reject_legacy_env_from(vars(&[("CSAI_BIND_HOST", true), ("PANGHU_PORT", true)]))
            .unwrap_err();
        assert!(err.contains("CSAI_BIND_HOST"));
        assert!(err.contains("PANGHU_BIND_HOST"));
    }

    #[test]
    fn legacy_https_and_data_dir_are_rejected() {
        let err = reject_legacy_env_from(vars(&[
            ("CYBERSTRIKE_HTTPS", true),
            ("CSAI_DATA_DIR", true),
        ]))
        .unwrap_err();
        assert!(err.contains("PANGHU_HTTPS"));
        assert!(err.contains("PANGHU_DATA_DIR"));
    }

    #[test]
    fn new_names_only_start_normally() {
        assert!(
            reject_legacy_env_from(vars(&[
                ("PANGHU_BIND_HOST", true),
                ("PANGHU_HTTPS", true),
                ("PATH", true),
            ]))
            .is_ok()
        );
    }

    #[test]
    fn empty_legacy_values_are_ignored() {
        // compose 透传护栏变量时未设置项为空串，不应误拒启动。
        assert!(
            reject_legacy_env_from(vars(&[
                ("CSAI_BIND_HOST", false),
                ("CYBERSTRIKE_HTTPS", false),
            ]))
            .is_ok()
        );
    }

    #[test]
    fn unrelated_similar_names_are_ignored() {
        assert!(
            reject_legacy_env_from(vars(&[("CSAIX_FOO", true), ("PANGHU_CONTAINER", true),]))
                .is_ok()
        );
    }
}
