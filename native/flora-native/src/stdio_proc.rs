//! Bidirectional line-oriented subprocess pipes (`PipeChild`) for MCP stdio and CLI agents.

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, ExitStatus, Stdio};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use colibri_runtime as colibri;

struct ChildState {
    child: Option<Child>,
    exit_code: Option<i64>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn exit_status_code(status: ExitStatus) -> i64 {
    if let Some(code) = status.code() {
        return i64::from(code);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(signal) = status.signal() {
            return -i64::from(signal);
        }
    }
    -1
}

fn strip_eol(line: &mut Vec<u8>) {
    if line.last() == Some(&b'\n') {
        line.pop();
        if line.last() == Some(&b'\r') {
            line.pop();
        }
    }
}

fn read_pipe_line<R: Read + Send + 'static>(
    cx: &mut colibri::Ctx,
    pipe: &Arc<Mutex<Option<BufReader<R>>>>,
    stream_name: &'static str,
) -> Result<Option<String>, String> {
    let pipe_arc = Arc::clone(pipe);
    let res = cx.run_async(move || {
        let mut guard = lock(&pipe_arc);
        let Some(reader) = guard.as_mut() else {
            return Ok(None);
        };
        let mut line = Vec::new();
        let n = reader
            .read_until(b'\n', &mut line)
            .map_err(|e| format!("pipe {stream_name} read error: {e}"))?;
        if n == 0 {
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

/// A spawned child process with independent, coroutine-safe `stdin`, `stdout`, `stderr`, and
/// process lifecycle handles.
#[colibri::export]
pub struct PipeChild {
    pid: i64,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    stdout: Arc<Mutex<Option<BufReader<ChildStdout>>>>,
    stderr: Arc<Mutex<Option<BufReader<ChildStderr>>>>,
    child: Arc<Mutex<ChildState>>,
}

impl Drop for PipeChild {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.stdin.try_lock() {
            *guard = None;
        }
        let mut state = lock(&self.child);
        if let Some(mut child) = state.child.take() {
            let _ = child.kill();
            if let Ok(status) = child.wait() {
                state.exit_code = Some(exit_status_code(status));
            }
        }
    }
}

#[colibri::export]
impl PipeChild {
    pub fn id(&self) -> i64 {
        self.pid
    }

    pub fn write(&self, cx: &mut colibri::Ctx, data: String) -> Result<(), String> {
        let stdin_arc = Arc::clone(&self.stdin);
        cx.run_async(move || {
            let mut guard = lock(&stdin_arc);
            let Some(stdin) = guard.as_mut() else {
                return Err("pipe stdin is closed".to_string());
            };
            stdin
                .write_all(data.as_bytes())
                .map_err(|e| format!("pipe write error: {e}"))?;
            stdin
                .flush()
                .map_err(|e| format!("pipe flush error: {e}"))?;
            Ok(())
        })
    }

    pub fn write_line(&self, cx: &mut colibri::Ctx, line: String) -> Result<(), String> {
        let stdin_arc = Arc::clone(&self.stdin);
        cx.run_async(move || {
            let mut guard = lock(&stdin_arc);
            let Some(stdin) = guard.as_mut() else {
                return Err("pipe stdin is closed".to_string());
            };
            stdin
                .write_all(line.as_bytes())
                .and_then(|()| stdin.write_all(b"\n"))
                .map_err(|e| format!("pipe write error: {e}"))?;
            stdin
                .flush()
                .map_err(|e| format!("pipe flush error: {e}"))?;
            Ok(())
        })
    }

    pub fn close_stdin(&self) -> Result<(), String> {
        *lock(&self.stdin) = None;
        Ok(())
    }

    pub fn read_stdout_line(&self, cx: &mut colibri::Ctx) -> Result<Option<String>, String> {
        read_pipe_line(cx, &self.stdout, "stdout")
    }

    pub fn read_stderr_line(&self, cx: &mut colibri::Ctx) -> Result<Option<String>, String> {
        read_pipe_line(cx, &self.stderr, "stderr")
    }

    pub fn try_wait(&self) -> Result<Option<i64>, String> {
        let mut state = lock(&self.child);
        if let Some(code) = state.exit_code {
            return Ok(Some(code));
        }
        let Some(child) = state.child.as_mut() else {
            return Ok(state.exit_code);
        };
        match child.try_wait() {
            Ok(Some(status)) => {
                let code = exit_status_code(status);
                state.exit_code = Some(code);
                state.child = None;
                Ok(Some(code))
            }
            Ok(None) => Ok(None),
            Err(e) => Err(format!("pipe try_wait error: {e}")),
        }
    }

    pub fn wait(&self, cx: &mut colibri::Ctx) -> Result<i64, String> {
        let child_arc = Arc::clone(&self.child);
        cx.run_async(move || {
            let mut nap = Duration::from_micros(100);
            loop {
                {
                    let mut state = lock(&child_arc);
                    if let Some(code) = state.exit_code {
                        return Ok(code);
                    }
                    let Some(child) = state.child.as_mut() else {
                        return Err("pipe child handle missing".to_string());
                    };
                    match child.try_wait() {
                        Ok(Some(status)) => {
                            let code = exit_status_code(status);
                            state.exit_code = Some(code);
                            state.child = None;
                            return Ok(code);
                        }
                        Ok(None) => {}
                        Err(e) => return Err(format!("pipe wait error: {e}")),
                    }
                }
                std::thread::sleep(nap);
                nap = (nap * 2).min(Duration::from_millis(5));
            }
        })
    }

    pub fn kill(&self) -> Result<(), String> {
        {
            let mut state = lock(&self.child);
            if let Some(mut child) = state.child.take() {
                let _ = child.kill();
                match child.wait() {
                    Ok(status) => {
                        state.exit_code = Some(exit_status_code(status));
                    }
                    Err(e) => {
                        return Err(format!("pipe kill/wait error: {e}"));
                    }
                }
            }
        }
        *lock(&self.stdin) = None;
        Ok(())
    }
}

pub fn pipe_spawn(
    program: String,
    args: Vec<String>,
    cwd: Option<String>,
    env_overrides: BTreeMap<String, String>,
    clear_env: bool,
) -> Result<PipeChild, String> {
    let mut cmd = Command::new(&program);
    cmd.args(&args);
    if let Some(dir) = cwd.as_deref() {
        cmd.current_dir(dir);
    }
    if clear_env {
        cmd.env_clear();
    }
    cmd.envs(&env_overrides);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("pipe_spawn `{program}` failed: {e}"))?;
    let pid = i64::from(child.id());
    let stdin = child.stdin.take();
    let stdout = child.stdout.take().map(BufReader::new);
    let stderr = child.stderr.take().map(BufReader::new);

    Ok(PipeChild {
        pid,
        stdin: Arc::new(Mutex::new(stdin)),
        stdout: Arc::new(Mutex::new(stdout)),
        stderr: Arc::new(Mutex::new(stderr)),
        child: Arc::new(Mutex::new(ChildState {
            child: Some(child),
            exit_code: None,
        })),
    })
}
