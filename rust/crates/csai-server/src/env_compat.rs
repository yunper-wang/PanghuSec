//! PanghuSec 环境变量兼容层（v1.0.0 改名）。
//!
//! 新名 `PANGHU_*` 优先；未设置时回退旧名 `CSAI_*` / `CYBERSTRIKE_*`，
//! 使既有部署升级后无需立刻改环境。旧名兼容至少保留一个大版本。

/// 读取环境变量：先新名，后旧名。语义与 `std::env::var` 一致
/// （新名存在但非 UTF-8 时直接报错，不回退，避免掩盖配置错误）。
pub fn var(new_name: &str, legacy_name: &str) -> Result<String, std::env::VarError> {
    var_with(new_name, legacy_name, |name| std::env::var(name))
}

fn var_with(
    new_name: &str,
    legacy_name: &str,
    get: impl Fn(&str) -> Result<String, std::env::VarError>,
) -> Result<String, std::env::VarError> {
    match get(new_name) {
        Err(std::env::VarError::NotPresent) => get(legacy_name),
        other => other,
    }
}

/// `var` 的 Option 形式。
pub fn var_opt(new_name: &str, legacy_name: &str) -> Option<String> {
    var(new_name, legacy_name).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_name_wins_and_legacy_is_fallback() {
        let both = |name: &str| match name {
            "PANGHU_X" => Ok("new".to_owned()),
            "CSAI_X" => Ok("legacy".to_owned()),
            _ => Err(std::env::VarError::NotPresent),
        };
        assert_eq!(var_with("PANGHU_X", "CSAI_X", both).unwrap(), "new");
        let legacy_only = |name: &str| match name {
            "CSAI_X" => Ok("legacy".to_owned()),
            _ => Err(std::env::VarError::NotPresent),
        };
        assert_eq!(
            var_with("PANGHU_X", "CSAI_X", legacy_only).unwrap(),
            "legacy"
        );
        let none = |_: &str| Err(std::env::VarError::NotPresent);
        assert!(matches!(
            var_with("PANGHU_X", "CSAI_X", none),
            Err(std::env::VarError::NotPresent)
        ));
    }
}
