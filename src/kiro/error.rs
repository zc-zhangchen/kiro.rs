//! Shared typed errors for Kiro upstream calls.

/// The credential pool has no available credentials (or all disabled/suspended/quota) for this request.
#[derive(Debug, Clone, thiserror::Error)]
#[error("No available credentials: {0}")]
pub struct NoAvailableCredentialsError(pub String);

impl NoAvailableCredentialsError {
    pub fn new(msg: impl Into<String>) -> Self {
        Self(msg.into())
    }
}

/// HTTP 429 for the client, with an optional Retry-After.
///
/// Usually the upstream still returned 429 after any applicable failover/retry. The same type also
/// carries the gateway's own per-account RPM / concurrency rejection (no request reached Kiro), so
/// every caller keeps mapping it to 429; `is_local` only changes how it is labelled in traces and logs.
#[derive(Debug, Clone)]
pub struct UpstreamRateLimitError {
    retry_after: Option<String>,
    local: Option<LocalRateLimit>,
}

/// Which gateway-side per-account limit rejected the request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LocalRateLimit {
    /// Requests started within the last 60 seconds reached the RPM limit.
    Rpm,
    /// Requests currently in progress reached the concurrency limit.
    Concurrency,
}

impl std::fmt::Display for UpstreamRateLimitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self.local {
            Some(LocalRateLimit::Rpm) => "local per-account RPM limit reached",
            Some(LocalRateLimit::Concurrency) => "local per-account concurrency limit reached",
            None => "upstream rate limited",
        })
    }
}

impl std::error::Error for UpstreamRateLimitError {}

/// Kiro rejected the serialized conversation because it exceeded the model's
/// context limit. Keeping this typed at the provider boundary lets compact
/// retry once without reverse-engineering an HTTP error response.
#[derive(Debug, Clone, thiserror::Error)]
#[error("upstream context window exceeded")]
pub struct UpstreamContextOverflowError;

/// Model capacity is temporarily unavailable, independently of account health.
#[derive(Debug, Clone, thiserror::Error)]
#[error("upstream model temporarily unavailable")]
pub struct UpstreamModelUnavailableError {
    pub retry_after: String,
}

#[derive(Debug, thiserror::Error)]
#[error("upstream response deadline exceeded")]
pub struct UpstreamTimeoutError {
    #[source]
    pub source: reqwest::Error,
}

impl UpstreamRateLimitError {
    pub(crate) fn new(retry_after: Option<String>) -> Self {
        Self {
            retry_after: retry_after.and_then(normalize_retry_after),
            local: None,
        }
    }

    /// The gateway's own per-account RPM limit is full: rejected before any upstream call.
    pub(crate) fn local_rpm_limit(retry_after_secs: u64) -> Self {
        Self::local(LocalRateLimit::Rpm, retry_after_secs)
    }

    /// The gateway's own per-account concurrency limit is full: rejected before any upstream call.
    pub(crate) fn local_concurrency_limit(retry_after_secs: u64) -> Self {
        Self::local(LocalRateLimit::Concurrency, retry_after_secs)
    }

    fn local(kind: LocalRateLimit, retry_after_secs: u64) -> Self {
        Self {
            retry_after: Some(retry_after_secs.to_string()),
            local: Some(kind),
        }
    }

    /// True when the gateway rejected the request itself instead of Kiro returning 429.
    pub fn is_local(&self) -> bool {
        self.local.is_some()
    }

    /// Which gateway-side limit rejected the request; `None` for an upstream 429.
    pub fn local_kind(&self) -> Option<LocalRateLimit> {
        self.local
    }

    pub(crate) fn from_headers(headers: &http::HeaderMap) -> Self {
        let retry_after = headers
            .get(http::header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        Self::new(retry_after)
    }

    pub fn retry_after(&self) -> Option<&str> {
        self.retry_after.as_deref()
    }

    /// Without an explicit upstream delay, a short local retry is still useful.
    pub(crate) fn should_retry_locally(&self) -> bool {
        self.retry_after.is_none()
    }
}

fn normalize_retry_after(value: String) -> Option<String> {
    let value = value.trim();
    if value.is_empty() {
        return None;
    }

    if value.parse::<u64>().is_ok() || httpdate::parse_http_date(value).is_ok() {
        Some(value.to_string())
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_delta_seconds_and_http_date() {
        let seconds = UpstreamRateLimitError::new(Some(" 1800 ".to_string()));
        assert_eq!(seconds.retry_after(), Some("1800"));
        assert!(!seconds.should_retry_locally());

        let date = "Sun, 12 Jul 2026 02:30:00 GMT";
        let http_date = UpstreamRateLimitError::new(Some(date.to_string()));
        assert_eq!(http_date.retry_after(), Some(date));
        assert!(!http_date.should_retry_locally());
    }

    #[test]
    fn rejects_invalid_retry_after() {
        let error = UpstreamRateLimitError::new(Some("not-a-retry-delay".to_string()));
        assert_eq!(error.retry_after(), None);
        assert!(error.should_retry_locally());
    }

    #[test]
    fn local_rpm_limit_is_labelled_apart_from_upstream_429() {
        let local = UpstreamRateLimitError::local_rpm_limit(42);
        assert!(local.is_local());
        assert_eq!(local.retry_after(), Some("42"));
        assert!(!local.should_retry_locally());
        assert_eq!(local.to_string(), "local per-account RPM limit reached");
        assert_eq!(local.local_kind(), Some(LocalRateLimit::Rpm));

        let concurrency = UpstreamRateLimitError::local_concurrency_limit(1);
        assert!(concurrency.is_local());
        assert_eq!(concurrency.retry_after(), Some("1"));
        assert_eq!(concurrency.local_kind(), Some(LocalRateLimit::Concurrency));
        assert_eq!(
            concurrency.to_string(),
            "local per-account concurrency limit reached"
        );

        let upstream = UpstreamRateLimitError::new(Some("42".to_string()));
        assert!(!upstream.is_local());
        assert_eq!(upstream.local_kind(), None);
        assert_eq!(upstream.to_string(), "upstream rate limited");
    }
}
