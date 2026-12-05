//! Streaming HTTP/SSE client (`HttpStream`) backed by `ureq` 3 + `rustls`.

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::Duration;

use colibri_runtime as colibri;

struct Agents {
    proxied: ureq::Agent,
    direct: ureq::Agent,
}

impl Agents {
    fn new(proxy: Option<ureq::Proxy>) -> Self {
        let build_agent = |p| {
            ureq::Agent::config_builder()
                .timeout_global(None)
                .http_status_as_error(false)
                .proxy(p)
                .build()
        };
        Agents {
            proxied: build_agent(proxy).into(),
            direct: ureq::Agent::with_parts(
                build_agent(None),
                ureq::unversioned::transport::DefaultConnector::default(),
                LoopbackOnly,
            ),
        }
    }

    fn for_uri(&self, uri: &ureq::http::Uri) -> &ureq::Agent {
        if uri.host().is_some_and(is_loopback) {
            &self.direct
        } else {
            &self.proxied
        }
    }
}

fn is_loopback(host: &str) -> bool {
    let host = host.trim_end_matches('.');
    let bare = host
        .strip_prefix('[')
        .and_then(|h| h.strip_suffix(']'))
        .unwrap_or(host);
    if let Ok(ip) = bare.parse::<std::net::IpAddr>() {
        return ip.is_loopback();
    }
    let host = host.to_ascii_lowercase();
    host == "localhost" || host.ends_with(".localhost")
}

#[derive(Debug)]
struct LoopbackOnly;

impl ureq::unversioned::resolver::Resolver for LoopbackOnly {
    fn resolve(
        &self,
        uri: &ureq::http::Uri,
        config: &ureq::config::Config,
        timeout: ureq::unversioned::transport::NextTimeout,
    ) -> Result<ureq::unversioned::resolver::ResolvedSocketAddrs, ureq::Error> {
        let host = uri.host().unwrap_or_default();
        let refuse = || {
            ureq::Error::Io(std::io::Error::other(format!(
                "a redirect from a loopback address to `{host}` is not followed without the proxy"
            )))
        };
        if !is_loopback(host) {
            return Err(refuse());
        }
        let found = ureq::unversioned::resolver::DefaultResolver::default()
            .resolve(uri, config, timeout)?;
        let mut only = self.empty();
        for addr in found.iter().filter(|a| a.ip().is_loopback()) {
            only.push(*addr);
        }
        if only.is_empty() {
            Err(refuse())
        } else {
            Ok(only)
        }
    }
}

fn agents() -> &'static Agents {
    static AGENTS: OnceLock<Agents> = OnceLock::new();
    AGENTS.get_or_init(|| Agents::new(ureq::Proxy::try_from_env()))
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn strip_eol(line: &mut Vec<u8>) {
    if line.last() == Some(&b'\n') {
        line.pop();
        if line.last() == Some(&b'\r') {
            line.pop();
        }
    }
}

type StreamReader = Arc<Mutex<Option<BufReader<Box<dyn Read + Send>>>>>;

/// An open streaming HTTP response whose status and headers have arrived and whose body can be
/// read incrementally line-by-line (e.g. for Server-Sent Events) or drained completely.
#[colibri::export]
pub struct HttpStream {
    status: i64,
    headers: BTreeMap<String, String>,
    reader: StreamReader,
    closed: Arc<AtomicBool>,
}

#[colibri::export]
impl HttpStream {
    pub fn status(&self) -> i64 {
        self.status
    }

    pub fn header(&self, name: &str) -> Option<String> {
        self.headers.get(&name.to_ascii_lowercase()).cloned()
    }

    pub fn headers(&self) -> BTreeMap<String, String> {
        self.headers.clone()
    }

    pub fn read_line(&self, cx: &mut colibri::Ctx) -> Result<Option<String>, String> {
        if self.closed.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let reader_arc = Arc::clone(&self.reader);
        let closed = Arc::clone(&self.closed);
        let res = cx.run_async(move || {
            let mut guard = lock(&reader_arc);
            if closed.load(Ordering::SeqCst) {
                *guard = None;
                return Ok(None);
            }
            let Some(reader) = guard.as_mut() else {
                return Ok(None);
            };
            let mut line = Vec::new();
            let n = reader
                .read_until(b'\n', &mut line)
                .map_err(|e| format!("http stream read error: {e}"))?;
            if n == 0 || closed.load(Ordering::SeqCst) {
                *guard = None;
                return Ok(None);
            }
            strip_eol(&mut line);
            let text = String::from_utf8_lossy(&line).into_owned();
            Ok(Some(text))
        });
        if let Ok(Some(ref s)) = res {
            cx.reserve_memory(s.len());
        }
        res
    }

    pub fn read_all(&self, cx: &mut colibri::Ctx) -> Result<String, String> {
        if self.closed.load(Ordering::SeqCst) {
            return Ok(String::new());
        }
        let reader_arc = Arc::clone(&self.reader);
        let closed = Arc::clone(&self.closed);
        let res = cx.run_async(move || {
            let mut guard = lock(&reader_arc);
            if closed.load(Ordering::SeqCst) {
                *guard = None;
                return Ok(String::new());
            }
            let Some(mut reader) = guard.take() else {
                return Ok(String::new());
            };
            let mut buf = Vec::new();
            reader
                .read_to_end(&mut buf)
                .map_err(|e| format!("http stream read error: {e}"))?;
            if closed.load(Ordering::SeqCst) {
                return Ok(String::new());
            }
            Ok(String::from_utf8_lossy(&buf).into_owned())
        });
        if let Ok(ref s) = res {
            cx.reserve_memory(s.len());
        }
        res
    }

    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = self.reader.try_lock() {
            *guard = None;
        }
    }
}

pub(crate) fn open_blocking(
    method: &str,
    url: &str,
    headers: &BTreeMap<String, String>,
    body: String,
    timeout: Option<Duration>,
) -> Result<HttpStream, String> {
    if method.is_empty() || !method.bytes().all(|b| b.is_ascii_alphabetic()) {
        return Err(format!("http_stream_open: `{method}` is not an HTTP method"));
    }
    let method = method.to_ascii_uppercase();
    let mut builder = ureq::http::Request::builder()
        .method(method.as_str())
        .uri(url);
    for (name, value) in headers {
        builder = builder.header(name.as_str(), value.as_str());
    }
    let body_bytes = if body.is_empty() {
        Vec::new()
    } else {
        body.into_bytes()
    };
    let request = builder
        .body(body_bytes)
        .map_err(|e| format!("http_stream_open: invalid request for `{method} {url}`: {e}"))?;

    let agent = agents().for_uri(request.uri());
    let request = agent
        .configure_request(request)
        .timeout_global(None)
        .timeout_resolve(timeout)
        .timeout_connect(timeout)
        .timeout_send_request(timeout)
        .timeout_send_body(timeout)
        .timeout_recv_response(timeout)
        .timeout_per_read(timeout)
        .build();

    let response = agent
        .run(request)
        .map_err(|e| format!("http_stream_open: {method} {url} failed: {e}"))?;

    let status = i64::from(response.status().as_u16());
    let mut out_headers: BTreeMap<String, String> = BTreeMap::new();
    for (name, value) in response.headers() {
        let value = String::from_utf8_lossy(value.as_bytes()).into_owned();
        let name = name.as_str().to_ascii_lowercase();
        let separator = if name == "set-cookie" { "\n" } else { ", " };
        out_headers
            .entry(name)
            .and_modify(|old| {
                old.push_str(separator);
                old.push_str(&value);
            })
            .or_insert(value);
    }

    let reader: Box<dyn Read + Send> = Box::new(response.into_body().into_reader());
    Ok(HttpStream {
        status,
        headers: out_headers,
        reader: Arc::new(Mutex::new(Some(BufReader::new(reader)))),
        closed: Arc::new(AtomicBool::new(false)),
    })
}

pub fn http_stream_open(
    cx: &mut colibri::Ctx,
    method: String,
    url: String,
    headers: BTreeMap<String, String>,
    body: String,
    timeout_secs: f64,
) -> Result<HttpStream, String> {
    if !timeout_secs.is_finite() || timeout_secs < 0.0 {
        return Err(format!(
            "http_stream_open: invalid timeout_secs {timeout_secs} (must be finite and >= 0)"
        ));
    }
    let timeout = (timeout_secs > 0.0)
        .then(|| Duration::try_from_secs_f64(timeout_secs).unwrap_or(Duration::MAX));
    cx.run_async(move || open_blocking(&method, &url, &headers, body, timeout))
}
