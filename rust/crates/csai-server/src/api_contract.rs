//! M1 API contract foundation (deep-decoupling plan #540, milestone M1).
//!
//! Scope of this first batch — additive only, no existing route changes its
//! path, method, status code, or success payload:
//!
//! 1. Structured error envelope: the legacy `{"error": "<message>"}` field is
//!    kept byte-for-byte so existing clients keep working; `error_code`
//!    (stable machine-readable code), `status`, and `request_id` are added.
//! 2. Opaque, versioned cursor pagination primitives for list endpoints
//!    (offset-backed in this batch; keyset cursors are an M5 follow-up).
//! 3. One shared `Idempotency-Key` validation rule for new endpoints.
//!    Existing endpoints keep their current local rules in this batch.
//! 4. `Deprecation` / `Sunset` / successor `Link` headers (RFC 9745 /
//!    RFC 8594) plus a cardinality-bounded deprecated-call counter, so a
//!    semantic alias can only be retired in M6 with real zero-call evidence.
//!
//! Non-goals: renaming routes, migrating existing endpoints to cursors,
//! retiring any alias, or changing authentication/authorization.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};

// ---------------------------------------------------------------------------
// Structured errors
// ---------------------------------------------------------------------------

/// Generate a fresh request id for one error response. The same value is
/// returned in the JSON envelope and the `x-request-id` response header so a
/// user report can be matched to server logs.
pub fn new_request_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// Build the structured error envelope. `error` stays a plain message string
/// for backward compatibility; new clients should branch on `error_code`,
/// never on the human-readable message.
pub fn error_envelope(error_code: &str, status: u16, message: &str, request_id: &str) -> Value {
    json!({
        "error": message,
        "error_code": error_code,
        "status": status,
        "request_id": request_id,
    })
}

// ---------------------------------------------------------------------------
// Cursor pagination
// ---------------------------------------------------------------------------

const CURSOR_PREFIX: &str = "pg1.";

/// Opaque pagination cursor. Clients must treat it as an uninterpreted
/// string and only pass back values the server issued.
///
/// This batch encodes a row offset. That is stable enough for
/// append-mostly, deterministically ordered lists, but inserts/deletes
/// before the cursor can shift later pages; endpoints where that matters
/// must move to keyset cursors in M5 instead of reusing this type blindly.
/// The cursor is not signed and carries no authorization: it only selects a
/// page offset, and every request is still authenticated and authorized.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageCursor {
    pub offset: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CursorError {
    /// Not a cursor this server issued (bad prefix, bad encoding, or a
    /// non-canonical spelling). Callers must fail closed with HTTP 400
    /// instead of silently restarting from the first page.
    Invalid,
}

impl std::fmt::Display for CursorError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("invalid pagination cursor")
    }
}

impl std::error::Error for CursorError {}

impl PageCursor {
    pub fn encode(self) -> String {
        format!(
            "{CURSOR_PREFIX}{}",
            URL_SAFE_NO_PAD.encode(self.offset.to_be_bytes())
        )
    }

    pub fn decode(value: &str) -> Result<Self, CursorError> {
        let encoded = value
            .strip_prefix(CURSOR_PREFIX)
            .ok_or(CursorError::Invalid)?;
        let bytes = URL_SAFE_NO_PAD
            .decode(encoded)
            .map_err(|_| CursorError::Invalid)?;
        let offset_bytes: [u8; 8] = bytes.try_into().map_err(|_| CursorError::Invalid)?;
        let cursor = Self {
            offset: u64::from_be_bytes(offset_bytes),
        };
        // Canonical-form check: reject padded or otherwise re-spelled
        // encodings of the same offset so one page has exactly one cursor.
        if cursor.encode() != value {
            return Err(CursorError::Invalid);
        }
        Ok(cursor)
    }
}

/// Cursor for the next page, or `None` when this page was short (the list is
/// exhausted). A full page always yields a cursor; the following request may
/// legitimately return an empty page with `next_cursor: null`.
pub fn next_cursor(offset: u64, returned: usize, limit: usize) -> Option<PageCursor> {
    if limit == 0 || returned < limit {
        return None;
    }
    offset
        .checked_add(returned as u64)
        .map(|next| PageCursor { offset: next })
}

// ---------------------------------------------------------------------------
// Idempotency-Key validation
// ---------------------------------------------------------------------------

pub const IDEMPOTENCY_KEY_MAX_BYTES: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IdempotencyKeyError {
    Missing,
    Invalid,
}

impl std::fmt::Display for IdempotencyKeyError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Missing => formatter.write_str("Idempotency-Key header is required"),
            Self::Invalid => {
                formatter.write_str("Idempotency-Key must contain 1-200 visible ASCII characters")
            }
        }
    }
}

impl std::error::Error for IdempotencyKeyError {}

/// Shared validation rule for new idempotent endpoints: 1-200 bytes of
/// visible ASCII (no spaces or control characters, so the value is safe in
/// headers, logs, and database keys). Uniqueness scope, request fingerprint,
/// and replay semantics stay with each endpoint's storage layer; a reused
/// key with a different request fingerprint must be HTTP 409, never a
/// silent replay.
pub fn validate_idempotency_key(
    value: Option<&str>,
    required: bool,
) -> Result<Option<&str>, IdempotencyKeyError> {
    let Some(value) = value else {
        return if required {
            Err(IdempotencyKeyError::Missing)
        } else {
            Ok(None)
        };
    };
    if value.is_empty()
        || value.len() > IDEMPOTENCY_KEY_MAX_BYTES
        || !value.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
    {
        return Err(IdempotencyKeyError::Invalid);
    }
    Ok(Some(value))
}

// ---------------------------------------------------------------------------
// Deprecation headers + deprecated-call counting
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Deprecation {
    /// Unix seconds when the alias/endpoint was deprecated (RFC 9745).
    pub deprecated_at_unix: i64,
    /// Unix seconds after which it may be removed (RFC 8594). Removal still
    /// requires the M6 zero-call evidence gate; this date alone never
    /// authorizes deletion.
    pub sunset_unix: Option<i64>,
    /// Successor path (`/api/...`) or absolute `https://` URL, emitted as
    /// `Link: <...>; rel="successor-version"`.
    pub successor: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeprecationError {
    InvalidDeprecatedAt,
    SunsetNotAfterDeprecation,
    InvalidSuccessor,
}

impl std::fmt::Display for DeprecationError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidDeprecatedAt => {
                formatter.write_str("deprecation timestamp must be a valid unix time")
            }
            Self::SunsetNotAfterDeprecation => {
                formatter.write_str("sunset must be after the deprecation time")
            }
            Self::InvalidSuccessor => {
                formatter.write_str("successor must be an /api path or https URL")
            }
        }
    }
}

impl std::error::Error for DeprecationError {}

impl Deprecation {
    pub fn validate(&self) -> Result<(), DeprecationError> {
        if chrono::DateTime::from_timestamp(self.deprecated_at_unix, 0).is_none() {
            return Err(DeprecationError::InvalidDeprecatedAt);
        }
        if let Some(sunset) = self.sunset_unix {
            if sunset <= self.deprecated_at_unix
                || chrono::DateTime::from_timestamp(sunset, 0).is_none()
            {
                return Err(DeprecationError::SunsetNotAfterDeprecation);
            }
        }
        if let Some(successor) = &self.successor {
            // Fail closed on anything that could break out of the Link
            // header value (whitespace, controls, quotes, angle brackets).
            let shape_ok = successor.starts_with("/api/") || successor.starts_with("https://");
            let chars_ok = successor.len() <= 512
                && successor.bytes().all(|byte| {
                    (0x21..=0x7e).contains(&byte) && !matches!(byte, b'"' | b'<' | b'>')
                });
            if !shape_ok || !chars_ok {
                return Err(DeprecationError::InvalidSuccessor);
            }
        }
        Ok(())
    }

    /// Header name/value pairs to attach to every response of the deprecated
    /// alias. Callers must `validate()` first; invalid input yields no
    /// headers here rather than a malformed header on the wire.
    pub fn headers(&self) -> Vec<(&'static str, String)> {
        if self.validate().is_err() {
            return Vec::new();
        }
        let mut headers = vec![("deprecation", format!("@{}", self.deprecated_at_unix))];
        if let Some(sunset) = self.sunset_unix {
            if let Some(moment) = chrono::DateTime::from_timestamp(sunset, 0) {
                headers.push((
                    "sunset",
                    moment.format("%a, %d %b %Y %H:%M:%S GMT").to_string(),
                ));
            }
        }
        if let Some(successor) = &self.successor {
            headers.push(("link", format!("<{successor}>; rel=\"successor-version\"")));
        }
        headers
    }
}

/// Upper bound on distinct deprecated route templates kept as metric labels.
/// Beyond this, calls fold into `__overflow__` so label cardinality (and
/// memory) stays bounded no matter what a caller passes in.
pub const MAX_DEPRECATED_ROUTE_TEMPLATES: usize = 64;
pub const DEPRECATED_OVERFLOW_ROUTE: &str = "__overflow__";

fn valid_route_template(value: &str) -> bool {
    value.len() <= 128
        && value.starts_with("/api/")
        && value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(byte, b'/' | b'-' | b'_' | b'.' | b':' | b'{' | b'}')
        })
}

/// Cardinality-bounded counter of deprecated-alias calls, keyed by route
/// *template* (e.g. `/api/legacy/things/{id}`), never by concrete path or
/// user input. This is the evidence source for the M6 rule "delete an alias
/// only after 14 consecutive days of zero calls": the counter must be
/// observed through the metrics endpoint, and a missing series means "not
/// instrumented", not "zero calls".
#[derive(Debug, Default)]
pub struct DeprecatedCallRegistry {
    counts: Mutex<BTreeMap<String, u64>>,
    overflow: AtomicU64,
}

impl DeprecatedCallRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Record one call. Returns `false` when the template was rejected or
    /// folded into overflow; the call itself is still counted either way.
    pub fn record(&self, route_template: &str) -> bool {
        if !valid_route_template(route_template) {
            self.overflow.fetch_add(1, Ordering::Relaxed);
            return false;
        }
        let mut counts = self
            .counts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(count) = counts.get_mut(route_template) {
            *count = count.saturating_add(1);
            return true;
        }
        if counts.len() >= MAX_DEPRECATED_ROUTE_TEMPLATES {
            drop(counts);
            self.overflow.fetch_add(1, Ordering::Relaxed);
            return false;
        }
        counts.insert(route_template.to_owned(), 1);
        true
    }

    pub fn render_prometheus(&self, metric_prefix: &str) -> String {
        let counts = self
            .counts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut out = format!(
            "# HELP {metric_prefix}_deprecated_api_calls_total Calls to deprecated API aliases by route template.\n\
             # TYPE {metric_prefix}_deprecated_api_calls_total counter\n"
        );
        for (route, count) in counts.iter() {
            out.push_str(&format!(
                "{metric_prefix}_deprecated_api_calls_total{{route=\"{}\"}} {count}\n",
                escape_label_value(route)
            ));
        }
        out.push_str(&format!(
            "{metric_prefix}_deprecated_api_calls_total{{route=\"{DEPRECATED_OVERFLOW_ROUTE}\"}} {}\n",
            self.overflow.load(Ordering::Relaxed)
        ));
        out
    }
}

fn escape_label_value(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
}

fn global_registry() -> &'static DeprecatedCallRegistry {
    static REGISTRY: OnceLock<DeprecatedCallRegistry> = OnceLock::new();
    REGISTRY.get_or_init(DeprecatedCallRegistry::new)
}

/// Record a call to a deprecated alias on the process-wide registry.
pub fn record_deprecated_call(route_template: &str) -> bool {
    global_registry().record(route_template)
}

/// Render the process-wide deprecated-call counter for the metrics endpoint.
/// `metric_prefix` follows the existing metric naming of the branch so the
/// pending brand rename only has to change one call site.
pub fn render_deprecated_metrics(metric_prefix: &str) -> String {
    global_registry().render_prometheus(metric_prefix)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_envelope_keeps_legacy_error_field() {
        let body = error_envelope("not_found", 404, "role not found", "req-1");
        assert_eq!(body["error"], "role not found");
        assert_eq!(body["error_code"], "not_found");
        assert_eq!(body["status"], 404);
        assert_eq!(body["request_id"], "req-1");
    }

    #[test]
    fn cursor_round_trip_and_canonical_form() {
        for offset in [0_u64, 1, 50, 10_000, u64::MAX] {
            let encoded = PageCursor { offset }.encode();
            assert!(encoded.starts_with("pg1."));
            assert_eq!(PageCursor::decode(&encoded).unwrap().offset, offset);
        }
        // Wrong prefix, garbage, padded and truncated spellings all fail
        // closed instead of silently restarting pagination.
        for bad in [
            "",
            "50",
            "pg2.AAAAAAAAAA",
            "pg1.!!!",
            "pg1.AAAAAAAAAAA=",
            "pg1.AAA",
        ] {
            assert_eq!(PageCursor::decode(bad), Err(CursorError::Invalid), "{bad}");
        }
    }

    #[test]
    fn next_cursor_only_on_full_page() {
        assert_eq!(next_cursor(0, 50, 50).unwrap().offset, 50);
        assert_eq!(next_cursor(50, 49, 50), None);
        assert_eq!(next_cursor(0, 0, 50), None);
        assert_eq!(next_cursor(0, 50, 0), None);
        assert_eq!(next_cursor(u64::MAX, 1, 1), None);
    }

    #[test]
    fn idempotency_key_boundaries() {
        assert_eq!(validate_idempotency_key(None, false), Ok(None));
        assert_eq!(
            validate_idempotency_key(None, true),
            Err(IdempotencyKeyError::Missing)
        );
        assert_eq!(validate_idempotency_key(Some("k"), true), Ok(Some("k")));
        let max = "a".repeat(IDEMPOTENCY_KEY_MAX_BYTES);
        assert!(validate_idempotency_key(Some(&max), true).is_ok());
        let too_long = "a".repeat(IDEMPOTENCY_KEY_MAX_BYTES + 1);
        assert_eq!(
            validate_idempotency_key(Some(&too_long), true),
            Err(IdempotencyKeyError::Invalid)
        );
        for bad in ["", "has space", "tab\tkey", "line\nbreak", "café"] {
            assert_eq!(
                validate_idempotency_key(Some(bad), true),
                Err(IdempotencyKeyError::Invalid),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn deprecation_headers_follow_rfc_shapes() {
        let deprecation = Deprecation {
            deprecated_at_unix: 1_767_225_600, // 2026-01-01T00:00:00Z
            sunset_unix: Some(1_798_761_600),  // 2027-01-01T00:00:00Z
            successor: Some("/api/v2/things".into()),
        };
        let headers = deprecation.headers();
        assert_eq!(headers[0], ("deprecation", "@1767225600".to_string()));
        assert_eq!(
            headers[1],
            ("sunset", "Fri, 01 Jan 2027 00:00:00 GMT".to_string())
        );
        assert_eq!(
            headers[2],
            (
                "link",
                "</api/v2/things>; rel=\"successor-version\"".to_string()
            )
        );
    }

    #[test]
    fn deprecation_validation_fails_closed() {
        let base = Deprecation {
            deprecated_at_unix: 1_767_225_600,
            sunset_unix: None,
            successor: None,
        };
        assert!(base.validate().is_ok());
        assert_eq!(
            Deprecation {
                sunset_unix: Some(1_767_225_600),
                ..base.clone()
            }
            .validate(),
            Err(DeprecationError::SunsetNotAfterDeprecation)
        );
        for bad in [
            "javascript:alert(1)",
            "/api/x\r\nSet-Cookie: evil",
            "/api/<script>",
            "http://example.com/x",
            "/other/path",
        ] {
            assert_eq!(
                Deprecation {
                    successor: Some(bad.into()),
                    ..base.clone()
                }
                .validate(),
                Err(DeprecationError::InvalidSuccessor),
                "{bad}"
            );
            // Invalid input must not produce wire headers at all.
            assert!(
                Deprecation {
                    successor: Some(bad.into()),
                    ..base.clone()
                }
                .headers()
                .is_empty()
            );
        }
    }

    #[test]
    fn deprecated_registry_bounds_cardinality() {
        let registry = DeprecatedCallRegistry::new();
        assert!(registry.record("/api/legacy/things/{id}"));
        assert!(registry.record("/api/legacy/things/{id}"));
        // Concrete ids, query strings and non-API paths are rejected into
        // overflow so labels can never explode with user input.
        assert!(!registry.record("/api/legacy/things/123?x=1"));
        assert!(!registry.record("/etc/passwd"));
        for index in 0..MAX_DEPRECATED_ROUTE_TEMPLATES {
            registry.record(&format!("/api/legacy/r{index}"));
        }
        assert!(!registry.record("/api/legacy/one-too-many"));
        let rendered = registry.render_prometheus("csai");
        assert!(
            rendered
                .contains("csai_deprecated_api_calls_total{route=\"/api/legacy/things/{id}\"} 2")
        );
        assert!(rendered.contains("csai_deprecated_api_calls_total{route=\"__overflow__\"} 4"));
        // 64 templates max + overflow line + HELP/TYPE.
        assert_eq!(rendered.lines().count(), MAX_DEPRECATED_ROUTE_TEMPLATES + 3);
    }
}
