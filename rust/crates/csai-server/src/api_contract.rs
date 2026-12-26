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
//!    Cursor offsets are capped at `MAX_CURSOR_OFFSET` (`i64::MAX`):
//!    `PageCursor::decode` rejects anything above it, so a decoded offset
//!    can never overflow a signed SQL `OFFSET`. Callers must still clamp
//!    `limit` and enforce an endpoint-specific maximum page depth before
//!    pushing an offset to SQL or memory slicing, and must convert via
//!    `PageCursor::checked_sql_offset`, never a bare `as i64`/`as usize`.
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
/// returned in the JSON envelope and the `x-request-id` response header and
/// written to the server log by `ApiError`'s `IntoResponse` (see
/// [`error_log_line`]), so a user report can be matched to that log line.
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

/// One structured (single-line JSON) server log line for an API error,
/// carrying the same `request_id` the client received so a user report can
/// be matched to this line by searching the log for that id.
///
/// The human-readable message is deliberately not a parameter: messages can
/// embed sensitive detail, and `error_code` + `status` are enough to
/// classify the failure. JSON encoding also escapes any control characters
/// in the values, so the result is always exactly one physical log line
/// (no log-line forging through a crafted id).
pub fn error_log_line(error_code: &str, status: u16, request_id: &str) -> String {
    json!({
        "level": if status >= 500 { "error" } else { "warn" },
        "event": "api_error",
        "request_id": request_id,
        "error_code": error_code,
        "status": status,
    })
    .to_string()
}

// ---------------------------------------------------------------------------
// Cursor pagination
// ---------------------------------------------------------------------------

const CURSOR_PREFIX: &str = "pg1.";
/// Encoded length of an 8-byte offset as unpadded base64url: exactly 11
/// characters. Checked before decoding so an oversized cursor from a
/// caller is rejected without allocating in proportion to its length.
const CURSOR_ENCODED_LEN: usize = 11;

/// Hard ceiling for a cursor offset: `i64::MAX`.
///
/// `PageCursor::decode` rejects any offset above this bound (fail closed,
/// HTTP 400) and `next_cursor` never issues one, so every decoded cursor
/// converts losslessly to the signed 64-bit integer SQL `OFFSET` expects —
/// no wrap to a negative value, no truncation on narrower `usize`.
///
/// This ceiling is an overflow guard, not a performance budget: an offset
/// near it would still force a huge scan/skip. Callers (M5 wiring) must
/// therefore clamp `limit`, enforce an endpoint-specific maximum page
/// depth well below this ceiling before pushing `OFFSET` to SQL or
/// slicing in memory, and obtain the SQL value via
/// `PageCursor::checked_sql_offset` — never `offset as i64`/`as usize`.
pub const MAX_CURSOR_OFFSET: u64 = i64::MAX as u64;

/// Opaque pagination cursor. Clients must treat it as an uninterpreted
/// string and only pass back values the server issued.
///
/// This batch encodes a row offset, capped at `MAX_CURSOR_OFFSET`. That is
/// stable enough for append-mostly, deterministically ordered lists, but
/// inserts/deletes before the cursor can shift later pages; endpoints
/// where that matters must move to keyset cursors in M5 instead of reusing
/// this type blindly. The cursor is not signed and carries no
/// authorization: it only selects a page offset, and every request is
/// still authenticated and authorized.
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
        // Bound the input before decoding: the cursor is caller-supplied,
        // and decoding first would allocate in proportion to its length.
        if encoded.len() != CURSOR_ENCODED_LEN {
            return Err(CursorError::Invalid);
        }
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

/// A whole-segment placeholder: `{id}` or `:id` (both spellings are used by
/// route tables in this codebase). Mixed segments such as `thing-{id}` are
/// not templates this registry accepts.
fn is_placeholder_segment(segment: &str) -> bool {
    let name = segment
        .strip_prefix('{')
        .and_then(|rest| rest.strip_suffix('}'))
        .or_else(|| segment.strip_prefix(':'));
    match name {
        Some(name) => {
            !name.is_empty()
                && name
                    .bytes()
                    .next()
                    .is_some_and(|byte| byte.is_ascii_alphabetic() || byte == b'_')
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        }
        None => false,
    }
}

/// Shapes that mark a segment as a concrete identifier rather than a static
/// route word: a pure number (`123`), a UUID, a long hex string (object ids,
/// hashes), or a long opaque alphanumeric token (ULID/KSUID/nanoid style).
/// Static words such as `v2`, `2fa`, or `one-too-many` do not match.
fn is_concrete_id_segment(segment: &str) -> bool {
    if segment.bytes().all(|byte| byte.is_ascii_digit()) {
        return true;
    }
    // UUID: 8-4-4-4-12 hex digits separated by hyphens.
    let groups: Vec<&str> = segment.split('-').collect();
    if groups.len() == 5
        && [8, 4, 4, 4, 12].iter().zip(&groups).all(|(len, group)| {
            group.len() == *len && group.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
    {
        return true;
    }
    // Long hex (e.g. a 24-char ObjectId) is an id, not a route word.
    if segment.len() >= 16 && segment.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return true;
    }
    // Long separator-free alphanumeric token mixing letters and digits is an
    // opaque id; real static segments that long contain `-`/`_` separators.
    segment.len() >= 20
        && segment.bytes().all(|byte| byte.is_ascii_alphanumeric())
        && segment.bytes().any(|byte| byte.is_ascii_digit())
        && segment.bytes().any(|byte| byte.is_ascii_alphabetic())
}

fn valid_route_template(value: &str) -> bool {
    if value.len() > 128 || !value.starts_with("/api/") {
        return false;
    }
    // Segment-wise validation: a charset check alone would accept concrete
    // paths such as `/api/legacy/things/123`, letting user ids become metric
    // labels and permanently occupy registry slots (there is no eviction),
    // which would pollute the M6 zero-call evidence. Every segment must be
    // a static word or a placeholder; concrete-id segments fail closed
    // into overflow. This is defense in depth behind the `&'static str`
    // entry points, which already keep request-derived strings out.
    let mut segments = value.split('/').peekable();
    // Leading empty segment before the first `/`, then the `api` prefix.
    if segments.next() != Some("") || segments.next() != Some("api") {
        return false;
    }
    let mut saw_segment = false;
    while let Some(segment) = segments.next() {
        if segment.is_empty() {
            // Only a single trailing slash may produce an empty segment.
            return saw_segment && segments.peek().is_none();
        }
        saw_segment = true;
        if is_placeholder_segment(segment) {
            continue;
        }
        let static_word = segment
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
            && segment.bytes().any(|byte| byte.is_ascii_alphabetic());
        if !static_word || is_concrete_id_segment(segment) {
            return false;
        }
    }
    saw_segment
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
    ///
    /// `route_template` is `&'static str` on purpose: callers must pass a
    /// route-template literal from the route table (e.g.
    /// `"/api/legacy/things/{id}"`), never a request path or any other
    /// runtime/user-derived string, so concrete ids cannot become metric
    /// labels by construction. A literal that still looks like a concrete
    /// path is rejected into overflow by `valid_route_template`.
    pub fn record(&self, route_template: &'static str) -> bool {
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
///
/// `route_template` must be a `&'static str` route-template literal (see
/// `DeprecatedCallRegistry::record`); passing a concrete request path is a
/// compile error, not a runtime label-cardinality incident.
pub fn record_deprecated_call(route_template: &'static str) -> bool {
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
    fn error_log_line_correlates_by_request_id_without_message() {
        let line = error_log_line("not_found", 404, "req-1");
        // Searchable by the exact id the client received, one physical line.
        assert!(line.contains("\"request_id\":\"req-1\""), "{line}");
        assert!(!line.contains('\n'), "{line}");
        let parsed: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(parsed["level"], "warn");
        assert_eq!(parsed["event"], "api_error");
        assert_eq!(parsed["request_id"], "req-1");
        assert_eq!(parsed["error_code"], "not_found");
        assert_eq!(parsed["status"], 404);
        // No message field at all: nothing sensitive can leak into the log.
        assert!(parsed.get("error").is_none(), "{line}");
        assert!(parsed.get("message").is_none(), "{line}");
        assert_eq!(parsed.as_object().unwrap().len(), 5, "{line}");

        // Server errors log at error level.
        let line = error_log_line("internal_error", 500, "req-2");
        let parsed: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(parsed["level"], "error");

        // A crafted id cannot forge extra log lines: control characters are
        // JSON-escaped and round-trip back to the original value.
        let line = error_log_line("bad_request", 400, "req\n{\"level\":\"error\"}");
        assert!(!line.contains('\n'), "{line}");
        let parsed: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(parsed["request_id"], "req\n{\"level\":\"error\"}");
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
    fn cursor_decode_rejects_oversized_input() {
        // 1 MiB of otherwise-valid base64url after the prefix: must fail
        // closed on the pre-decode length check, not allocate to decode it.
        let oversized = format!("pg1.{}", "A".repeat(1024 * 1024));
        assert_eq!(PageCursor::decode(&oversized), Err(CursorError::Invalid));
        // One character over the canonical 11 is already too long.
        assert_eq!(
            PageCursor::decode("pg1.AAAAAAAAAAAA"),
            Err(CursorError::Invalid)
        );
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
        // Concrete ids (plain, not only with a query string), query strings
        // and non-API paths are rejected into overflow so labels can never
        // explode with user input.
        assert!(!registry.record("/api/legacy/things/123"));
        assert!(!registry.record("/api/legacy/things/123?x=1"));
        assert!(!registry.record("/etc/passwd"));
        for index in 0..MAX_DEPRECATED_ROUTE_TEMPLATES {
            // Test-only leak to obtain the `&'static str` the production
            // entry point requires from literals; never do this in
            // production code, where templates are route-table literals.
            let template: &'static str =
                Box::leak(format!("/api/legacy/r{index}").into_boxed_str());
            registry.record(template);
        }
        assert!(!registry.record("/api/legacy/one-too-many"));
        let rendered = registry.render_prometheus("csai");
        assert!(
            rendered
                .contains("csai_deprecated_api_calls_total{route=\"/api/legacy/things/{id}\"} 2")
        );
        assert!(!rendered.contains("/api/legacy/things/123"));
        assert!(rendered.contains("csai_deprecated_api_calls_total{route=\"__overflow__\"} 5"));
        // 64 templates max + overflow line + HELP/TYPE.
        assert_eq!(rendered.lines().count(), MAX_DEPRECATED_ROUTE_TEMPLATES + 3);
    }

    #[test]
    fn deprecated_registry_rejects_concrete_ids_into_overflow() {
        let registry = DeprecatedCallRegistry::new();
        // Legitimate templates, both placeholder spellings, still pass.
        assert!(registry.record("/api/legacy/things/{id}"));
        assert!(registry.record("/api/legacy/things/:id"));
        assert!(registry.record("/api/v2/legacy/things/{id}"));
        // Concrete id segments fail closed into overflow: pure numeric,
        // UUID-shaped, long hex, and long opaque tokens.
        for concrete in [
            "/api/legacy/things/123",
            "/api/legacy/things/550e8400-e29b-41d4-a716-446655440000",
            "/api/legacy/things/0123456789abcdef01234567",
            "/api/legacy/things/01ARZ3NDEKTSV4RRFFQ69G5FAV",
        ] {
            assert!(!registry.record(concrete), "{concrete}");
        }
        let rendered = registry.render_prometheus("csai");
        assert!(
            rendered
                .contains("csai_deprecated_api_calls_total{route=\"/api/legacy/things/{id}\"} 1")
        );
        assert!(rendered.contains("csai_deprecated_api_calls_total{route=\"__overflow__\"} 4"));
        // No concrete id may appear as a metric label.
        for leaked in ["123", "550e8400", "0123456789abcdef", "01ARZ3NDEK"] {
            assert!(!rendered.contains(leaked), "{leaked} in {rendered}");
        }
    }

    #[test]
    fn deprecated_registry_concrete_ids_cannot_fill_capacity() {
        let registry = DeprecatedCallRegistry::new();
        // Far more distinct concrete ids than the 64-template cap: none may
        // occupy a registry slot (there is no eviction, so a slot taken by
        // an id would fold legitimate templates into overflow forever and
        // pollute the M6 zero-call evidence).
        for index in 0..(MAX_DEPRECATED_ROUTE_TEMPLATES * 2) {
            // Test-only leak, as above; production templates are literals.
            let concrete: &'static str =
                Box::leak(format!("/api/legacy/things/{index}").into_boxed_str());
            assert!(!registry.record(concrete), "{concrete}");
        }
        // The legitimate template is still admitted after the flood.
        assert!(registry.record("/api/legacy/things/{id}"));
        let rendered = registry.render_prometheus("csai");
        assert!(
            rendered
                .contains("csai_deprecated_api_calls_total{route=\"/api/legacy/things/{id}\"} 1")
        );
        assert!(rendered.contains(&format!(
            "csai_deprecated_api_calls_total{{route=\"__overflow__\"}} {}",
            MAX_DEPRECATED_ROUTE_TEMPLATES * 2
        )));
        // HELP/TYPE + the one legitimate template + overflow.
        assert_eq!(rendered.lines().count(), 4);
    }
}
