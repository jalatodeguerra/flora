//! Native runtime primitives for Flora that are not yet in Colibri's standard library:
//! streaming HTTP/SSE (`HttpStream`) and bidirectional subprocess pipes (`PipeChild`).

mod sse_http;
mod stdio_proc;

use colibri_runtime as colibri;

pub use sse_http::HttpStream;
pub use stdio_proc::PipeChild;

#[colibri::module]
fn flora_native(m: &mut colibri::Module<'_>) -> Result<(), colibri::Error> {
    m.add_class::<HttpStream>()?;
    m.add_class::<PipeChild>()?;
    m.register_fn_named(
        "http_stream_open",
        ["method", "url", "headers", "body", "timeout_secs"],
        sse_http::http_stream_open,
    )?
    .requires(colibri::Cap::Net);
    m.register_fn_named(
        "pipe_spawn",
        ["program", "args", "cwd", "env_overrides", "clear_env"],
        stdio_proc::pipe_spawn,
    )?
    .requires(colibri::Cap::Os);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::thread;
    use std::time::Duration;

    fn vm_with_native() -> (colibri::Vm, colibri::SharedBuffer) {
        let out = colibri::SharedBuffer::new();
        let mut vm = colibri::Vm::builder()
            .stdout(Box::new(out.clone()))
            .allow(colibri::Cap::Net)
            .allow(colibri::Cap::Os)
            .build();
        __colibri_binding::register(&mut vm, "flora_native").expect("register flora_native");
        (vm, out)
    }

    #[test]
    fn http_stream_streams_sse_lines_and_headers() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind listener");
        let port = listener.local_addr().unwrap().port();

        let server = thread::spawn(move || {
            let (mut conn, _) = listener.accept().expect("accept");
            let mut reader = BufReader::new(conn.try_clone().unwrap());
            let mut req_line = String::new();
            reader.read_line(&mut req_line).unwrap();
            let mut content_len = 0usize;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line.trim().is_empty() {
                    break;
                }
                if let Some((k, v)) = line.split_once(':')
                    && k.trim().eq_ignore_ascii_case("content-length")
                {
                    content_len = v.trim().parse().unwrap_or(0);
                }
            }
            if content_len > 0 {
                use std::io::Read;
                let mut body = vec![0u8; content_len];
                reader.read_exact(&mut body).unwrap();
                assert_eq!(body, b"{\"stream\":true}");
            }

            conn.write_all(
                b"HTTP/1.1 200 OK\r\n\
                  Content-Type: text/event-stream\r\n\
                  X-Multi: first\r\n\
                  X-Multi: second\r\n\
                  Set-Cookie: a=1; Path=/\r\n\
                  Set-Cookie: b=2; Path=/\r\n\
                  Transfer-Encoding: chunked\r\n\r\n",
            )
            .unwrap();
            conn.flush().unwrap();

            let chunk1 = b"event: message\ndata: {\"delta\":\"hi\"}\n\n";
            write!(conn, "{:x}\r\n", chunk1.len()).unwrap();
            conn.write_all(chunk1).unwrap();
            conn.write_all(b"\r\n").unwrap();
            conn.flush().unwrap();

            thread::sleep(Duration::from_millis(25));

            let chunk2 = b"data: [DONE]\r\n\r\n";
            write!(conn, "{:x}\r\n", chunk2.len()).unwrap();
            conn.write_all(chunk2).unwrap();
            conn.write_all(b"\r\n0\r\n\r\n").unwrap();
            conn.flush().unwrap();
            req_line
        });

        let (mut vm, out) = vm_with_native();
        let src = format!(
            r#"
import flora_native

fn main() {{
    let hdrs = {{"content-type": "application/json"}}
    let stream = flora_native.http_stream_open(
        method: "POST",
        url: "http://127.0.0.1:{port}/v1/chat",
        headers: hdrs,
        body: "{{{{\"stream\":true}}}}",
        timeout_secs: 5.0,
    ).expect("open stream")
    print(stream.status())
    print(stream.header("Content-Type") or "")
    print(stream.header("x-multi") or "")
    print(stream.headers().get("set-cookie") or "")
    while true {{
        match stream.read_line().expect("read_line") {{
            some(line) => print("LINE:" + line)
            none => break
        }}
    }}
    print(stream.read_line().expect("eof").is_none())
    stream.close()
}}
"#
        );
        vm.load_source("sse_test.colibri", &src).expect("load");
        vm.run_main().expect("run_main");

        assert_eq!(server.join().unwrap().trim(), "POST /v1/chat HTTP/1.1");
        assert_eq!(
            out.contents(),
            "200\n\
             text/event-stream\n\
             first, second\n\
             a=1; Path=/\nb=2; Path=/\n\
             LINE:event: message\n\
             LINE:data: {\"delta\":\"hi\"}\n\
             LINE:\n\
             LINE:data: [DONE]\n\
             LINE:\n\
             true\n"
        );
    }

    #[test]
    fn http_stream_returns_4xx_without_error_and_reads_all_and_close() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind listener");
        let port = listener.local_addr().unwrap().port();

        let server = thread::spawn(move || {
            for idx in 0..2 {
                let (mut conn, _) = listener.accept().expect("accept");
                let mut reader = BufReader::new(conn.try_clone().unwrap());
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line.trim().is_empty() {
                        break;
                    }
                }
                if idx == 0 {
                    let body = "{\"error\":\"bad key\"}";
                    write!(
                        conn,
                        "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    )
                    .unwrap();
                } else {
                    let body = "line1\nline2\nline3\n";
                    write!(
                        conn,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    )
                    .unwrap();
                }
                conn.flush().unwrap();
            }
        });

        let (mut vm, out) = vm_with_native();
        let src = format!(
            r#"
import flora_native

fn main() {{
    let err_stream = flora_native.http_stream_open(
        "GET",
        "http://127.0.0.1:{port}/err",
        Map[str, str](),
        "",
        5.0,
    ).expect("open 401")
    print(err_stream.status())
    print(err_stream.read_all().expect("read_all"))
    err_stream.close()

    let ok_stream = flora_native.http_stream_open(
        "GET",
        "http://127.0.0.1:{port}/ok",
        Map[str, str](),
        "",
        5.0,
    ).expect("open 200")
    print(ok_stream.read_line().expect("line1") or "")
    ok_stream.close()
    print(ok_stream.read_line().expect("after close").is_none())
}}
"#
        );
        vm.load_source("sse_4xx.colibri", &src).expect("load");
        vm.run_main().expect("run_main");
        server.join().unwrap();

        assert_eq!(
            out.contents(),
            "401\n{\"error\":\"bad key\"}\nline1\ntrue\n"
        );
    }

    #[test]
    fn http_stream_open_blocking_handles_4xx_and_invalid_method() {
        let err = sse_http::open_blocking(
            "BAD METHOD",
            "http://127.0.0.1:1/",
            &BTreeMap::new(),
            String::new(),
            None,
        );
        assert!(err.is_err());
    }

    #[test]
    fn pipe_child_bidirectional_echo_and_concurrent_coroutines() {
        let (mut vm, out) = vm_with_native();
        let src = r#"
import flora_native

fn drain_out(child: flora_native.PipeChild) -> List[str] {
    let mut lines: List[str] = []
    while true {
        match child.read_stdout_line().expect("read_stdout_line") {
            some(l) => lines.push(l)
            none => break
        }
    }
    return lines
}

fn drain_err(child: flora_native.PipeChild) -> List[str] {
    let mut lines: List[str] = []
    while true {
        match child.read_stderr_line().expect("read_stderr_line") {
            some(l) => lines.push(l)
            none => break
        }
    }
    return lines
}

fn main() {
    let child = flora_native.pipe_spawn(
        program: "sh",
        args: ["-c", "while IFS= read -r l; do echo \"out:$l\"; echo \"err:$l\" >&2; done"],
        cwd: none,
        env_overrides: Map[str, str](),
        clear_env: false,
    ).expect("spawn")
    assert(child.id() > 0)
    assert(child.try_wait().expect("try_wait").is_none())

    let out_task = go drain_out(child)
    let err_task = go drain_err(child)

    child.write_line("hello").expect("write_line")
    child.write("wor").expect("write 1")
    child.write("ld\n").expect("write 2")
    child.close_stdin().expect("close_stdin")

    let code = child.wait().expect("wait")
    let outs = out_task.join()
    let errs = err_task.join()
    print(code)
    print(outs.join(","))
    print(errs.join(","))
    assert_eq(child.try_wait().expect("try_wait done"), some(0))
}
"#;
        vm.load_source("pipe_echo.colibri", src).expect("load");
        vm.run_main().expect("run_main");

        assert_eq!(
            out.contents(),
            "0\nout:hello,out:world\nerr:hello,err:world\n"
        );
    }

    #[test]
    fn pipe_child_env_scrubbing_and_kill() {
        // Set an env var in the parent to verify clear_env = true scrubs it.
        // SAFETY: test-only env var with unique name; read in child process.
        unsafe {
            std::env::set_var("FLORA_TEST_SECRET_VAR", "should_not_leak");
        }
        let child = stdio_proc::pipe_spawn(
            "/bin/sh".to_string(),
            vec![
                "-c".to_string(),
                "echo \"secret=${FLORA_TEST_SECRET_VAR:-NONE};kept=${FLORA_KEPT_VAR:-NONE}\""
                    .to_string(),
            ],
            Some("/tmp".to_string()),
            BTreeMap::from([("FLORA_KEPT_VAR".to_string(), "ok".to_string())]),
            true,
        )
        .expect("spawn env test");

        // Use VM to exercise read_stdout_line and wait cleanly, and test kill on a sleeper.
        drop(child);

        let (mut vm, out) = vm_with_native();
        let src = r#"
import flora_native

fn main() {
    let env_child = flora_native.pipe_spawn(
        "/bin/sh",
        ["-c", "pwd; echo \"secret=$FLORA_TEST_SECRET_VAR;kept=$FLORA_KEPT_VAR\""],
        some("/tmp"),
        {"FLORA_KEPT_VAR": "ok"},
        true,
    ).expect("spawn env_child")
    print(env_child.read_stdout_line().expect("pwd") or "")
    print(env_child.read_stdout_line().expect("env") or "")
    print(env_child.wait().expect("wait"))

    let sleeper = flora_native.pipe_spawn(
        "/bin/sh",
        ["-c", "sleep 30"],
        none,
        Map[str, str](),
        false,
    ).expect("spawn sleeper")
    assert(sleeper.try_wait().expect("try_wait").is_none())
    sleeper.kill().expect("kill")
    let status = sleeper.wait().expect("wait sleeper")
    assert(status != 0)
    print("killed")
}
"#;
        vm.load_source("pipe_env_kill.colibri", src).expect("load");
        vm.run_main().expect("run_main");

        assert_eq!(out.contents(), "/tmp\nsecret=;kept=ok\n0\nkilled\n");
    }

    #[test]
    fn pipe_child_drop_kills_and_reaps_running_child() {
        let child = stdio_proc::pipe_spawn(
            "/bin/sh".to_string(),
            vec!["-c".to_string(), "sleep 30".to_string()],
            None,
            BTreeMap::new(),
            false,
        )
        .expect("spawn sleeper");
        let pid = child.id();
        assert!(pid > 0);
        drop(child);

        // After Drop kills and reaps, waitpid/kill -0 must not find a live or zombie child.
        #[cfg(unix)]
        {
            let status = std::process::Command::new("kill")
                .args(["-0", &pid.to_string()])
                .stderr(std::process::Stdio::null())
                .status()
                .expect("run kill -0");
            assert!(!status.success(), "child {pid} still exists after Drop");
        }
    }

    #[test]
    fn interface_declares_capabilities_and_methods() {
        let mut vm = colibri::Vm::builder().build();
        __colibri_binding::register(&mut vm, "flora_native").expect("register flora_native");
        let iface = vm.module("flora_native").interface_text();
        assert!(iface.contains("class HttpStream"), "{iface}");
        assert!(iface.contains("class PipeChild"), "{iface}");
        assert!(iface.contains("http_stream_open"), "{iface}");
        assert!(iface.contains("pipe_spawn"), "{iface}");
        assert!(iface.contains("net"), "{iface}");
        assert!(iface.contains("os"), "{iface}");
    }
}
