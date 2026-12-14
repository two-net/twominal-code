//! The terminal service (SRS WB-8, ARC-1): a pty per integrated terminal.
//!
//! A terminal belongs to the window that made it and ends with it. Output
//! goes to the webview over a channel as raw bytes (xterm.js decodes UTF-8
//! across chunks); input is queued to a writer thread so keystrokes stay in
//! order and a full pty never blocks the app. The shell runs with the login
//! shell's environment (`platform::env`), `TERM=xterm-256color`,
//! `COLORTERM=truecolor` and `TERM_PROGRAM`. A plain shell also runs a script
//! of ours, so that it says where commands start and end (`shell`).

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;
use std::time::Duration;

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};

use crate::platform::env;
use crate::platform::paths::AppPaths;

mod shell;

/// What TERM_PROGRAM says to programs in the terminal.
const TERM_PROGRAM: &str = "twominal-code";
/// How long to gather output after a message to the page, and how much goes
/// into one. This is also as fast as a program can write: some 8 MB a second,
/// which the page can draw.
const PAUSE: Duration = Duration::from_millis(8);
const MAX_MESSAGE: usize = 64 * 1024;
/// How many pieces wait for that. With more, the program has to.
const WAITING: usize = 64;

struct Session {
    window: String,
    /// The shell's process id.
    pid: Option<u32>,
    master: Box<dyn MasterPty + Send>,
    input: Sender<Vec<u8>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

impl Session {
    /// Ends the shell, and closes the terminal.
    fn end(mut self) -> std::io::Result<()> {
        let killed = self.killer.kill();
        self.close();
        killed
    }

    /// Windows closes a terminal once its last output is read, and ends what
    /// still runs in there. Nobody here may wait for that.
    fn close(self) {
        if cfg!(windows) {
            std::thread::spawn(move || drop(self));
        }
    }
}

#[derive(Default)]
pub struct Terminals {
    sessions: Mutex<HashMap<u32, Session>>,
    next_id: AtomicU32,
}

impl Terminals {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<u32, Session>> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn with<T>(&self, id: u32, f: impl FnOnce(&mut Session) -> T) -> Result<T, String> {
        self.lock()
            .get_mut(&id)
            .map(f)
            .ok_or_else(|| format!("terminal {id} has ended"))
    }

    /// The window closed: its terminals end.
    pub fn window_destroyed(&self, label: &str) {
        let mut sessions = self.lock();
        let ids: Vec<u32> = sessions
            .iter()
            .filter(|(_, s)| s.window == label)
            .map(|(id, _)| *id)
            .collect();
        for id in ids {
            if let Some(session) = sessions.remove(&id) {
                let _ = session.end();
            }
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangeKind {
    Replace,
    Append,
    Prepend,
}

#[derive(Debug, Deserialize)]
pub struct EnvChange {
    name: String,
    kind: ChangeKind,
    value: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnOptions {
    /// The shell (a path or a name on the PATH); the user's shell if none.
    #[serde(default)]
    pub shell: Option<String>,
    #[serde(default)]
    pub args: Option<Vec<String>>,
    #[serde(default)]
    pub cwd: Option<PathBuf>,
    /// Variables to set; `null` removes one.
    #[serde(default)]
    pub env: HashMap<String, Option<String>>,
    /// The environment is only `env`.
    #[serde(default)]
    pub strict_env: bool,
    /// What extensions change in the environment, in this order, after `env`.
    #[serde(default)]
    pub changes: Vec<EnvChange>,
    /// Have the shell say what it runs, if it is one that we have a script for.
    #[serde(default)]
    pub integration: Option<shell::Integration>,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Spawned {
    pub id: u32,
    pub pid: Option<u32>,
    /// The program that runs, as resolved.
    pub shell: String,
    pub args: Vec<String>,
    /// The shell runs our script.
    pub integrated: bool,
    /// Of Windows, whose builds treat a terminal differently.
    pub windows_build: Option<u32>,
}

#[cfg(not(windows))]
fn windows_build() -> Option<u32> {
    None
}

#[cfg(windows)]
fn windows_build() -> Option<u32> {
    use windows_sys::Wdk::System::SystemServices::RtlGetVersion;
    use windows_sys::Win32::System::SystemInformation::OSVERSIONINFOW;
    let mut version = OSVERSIONINFOW {
        dwOSVersionInfoSize: size_of::<OSVERSIONINFOW>() as u32,
        // SAFETY: only numbers and an array of them.
        ..unsafe { std::mem::zeroed() }
    };
    // SAFETY: the struct is ours and says how large it is.
    (unsafe { RtlGetVersion(&mut version) } == 0).then_some(version.dwBuildNumber)
}

/// What cmd is to run, in a variable. It reads quotes in a way of its own, so
/// a line with some cannot be an argument like those of other programs.
const CMD_LINE: &str = "TWOMINAL_CMD_LINE";

/// The arguments of cmd with the line after "/c" or "/k" taken out, and that
/// line. None if it is no line that cmd would misread.
fn line_for_cmd(program: &str, args: &[String]) -> Option<(Vec<String>, String)> {
    let name = program.rsplit(['\\', '/']).next()?.to_lowercase();
    if name.strip_suffix(".exe").unwrap_or(&name) != "cmd" {
        return None;
    }
    let at = args
        .iter()
        .position(|arg| ["/c", "/k"].contains(&arg.to_lowercase().as_str()))?;
    let line = args[at + 1..].join(" ");
    if !line.contains('"') {
        return None;
    }
    let mut args = args[..=at].to_vec();
    args.push(format!("%{CMD_LINE}%"));
    Some((args, line))
}

/// `%NAME%` as cmd replaces it. It does not look at what comes from a variable once more.
fn expand_for_cmd(line: &str, lookup: impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        rest = &rest[start..];
        let value = rest[1..]
            .find('%')
            .and_then(|len| Some((len + 2, lookup(&rest[1..=len])?)));
        let (len, text) = value.unwrap_or((1, "%".to_owned()));
        out.push_str(&text);
        rest = &rest[len..];
    }
    out.push_str(rest);
    out
}

/// The shell to run and its arguments: the user's login shell by default
/// (with `-l` on macOS, as VS Code does).
pub fn default_shell() -> (String, Vec<String>) {
    // Windows has none. What is there comes from a Unix shell, with a name that only that knows.
    let shell = env::login_var("SHELL")
        .filter(|s| !s.is_empty() && !cfg!(windows))
        .unwrap_or_else(env::user_shell);
    let args = if cfg!(target_os = "macos") {
        vec!["-l".to_owned()]
    } else {
        Vec::new()
    };
    (shell, args)
}

/// The login shell's environment, and what says which terminal this is.
fn usual_env(cmd: &mut CommandBuilder, version: &str) {
    for (key, value) in env::login_env() {
        if !matches!(
            key.as_str(),
            "TERM" | "COLORTERM" | "TERM_PROGRAM" | "TERM_PROGRAM_VERSION" | "TERM_SESSION_ID"
        ) {
            cmd.env(key, value);
        }
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", TERM_PROGRAM);
    cmd.env("TERM_PROGRAM_VERSION", version);
    // A GUI app often has no locale; shells and tools then fall back to ASCII.
    if cfg!(target_os = "macos") && !env::login_env().contains_key("LANG") {
        cmd.env("LANG", "en_US.UTF-8");
    }
}

fn command(options: &SpawnOptions, version: &str) -> (CommandBuilder, String, Vec<String>) {
    let (shell, args) = match options.shell.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(shell) => (shell.to_owned(), options.args.clone().unwrap_or_default()),
        None => default_shell(),
    };
    let program = env::which(&shell)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| shell.clone());
    let mut cmd = CommandBuilder::new(&program);
    cmd.args(&args);
    cmd.env_clear();
    if !options.strict_env {
        usual_env(&mut cmd, version);
    }
    for (key, value) in &options.env {
        match value {
            Some(value) => {
                let value = expand_env(value, |name| {
                    cmd.get_env(name).map(|v| v.to_string_lossy().into_owned())
                });
                cmd.env(key, value)
            }
            None => cmd.env_remove(key),
        }
    }
    for EnvChange { name, kind, value } in &options.changes {
        let now = cmd.get_env(name).map(|v| v.to_string_lossy().into_owned());
        let now = now.unwrap_or_default();
        match kind {
            ChangeKind::Replace => cmd.env(name, value),
            ChangeKind::Append => cmd.env(name, now + value),
            ChangeKind::Prepend => cmd.env(name, format!("{value}{now}")),
        }
    }
    let cwd = options
        .cwd
        .clone()
        .filter(|dir| dir.is_dir())
        .or_else(env::home)
        .unwrap_or_else(|| PathBuf::from(std::path::MAIN_SEPARATOR_STR));
    cmd.cwd(cwd);
    if cfg!(windows) {
        if let Some((args, line)) = line_for_cmd(&program, &args) {
            let line = expand_for_cmd(&line, |name| {
                cmd.get_env(name).map(|v| v.to_string_lossy().into_owned())
            });
            let argv = cmd.get_argv_mut();
            argv.truncate(1);
            argv.extend(args.into_iter().map(Into::into));
            cmd.env(CMD_LINE, line);
        }
    }
    (cmd, program, args)
}

/// Replaces `${env:NAME}` with the variable's value (empty if unset), as in
/// VS Code's `terminal.integrated.env.*` values.
fn expand_env(value: &str, lookup: impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(start) = rest.find("${env:") {
        let Some(len) = rest[start..].find('}') else {
            break;
        };
        out.push_str(&rest[..start]);
        let name = &rest[start + 6..start + len];
        out.push_str(&lookup(name).unwrap_or_default());
        rest = &rest[start + len + 1..];
    }
    out.push_str(rest);
    out
}

/// Gives on what a program writes, until it ends or nobody takes it.
///
/// A program that writes much does so in pieces of a kilobyte, and each
/// message costs the page as much as one that is a hundred times as long. So
/// what comes shortly after another message goes together. The first piece
/// after a while goes at once: the echo of a key does not wait.
fn forward(output: &mpsc::Receiver<Vec<u8>>, send: impl Fn(Vec<u8>) -> bool) {
    while let Ok(mut bytes) = output.recv() {
        while bytes.len() < MAX_MESSAGE {
            let Ok(more) = output.try_recv() else { break };
            bytes.extend_from_slice(&more);
        }
        if !send(bytes) {
            break;
        }
        std::thread::sleep(PAUSE);
    }
}

/// Starts a terminal; its output comes on `on_data` (raw bytes) and its exit
/// code on `on_exit`.
#[tauri::command]
pub async fn terminal_spawn<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    options: SpawnOptions,
    on_data: Channel<InvokeResponseBody>,
    on_exit: Channel<Option<i32>>,
) -> Result<Spawned, String> {
    let size = PtySize {
        rows: options.rows.max(1),
        cols: options.cols.max(1),
        pixel_width: 0,
        pixel_height: 0,
    };
    let pair = native_pty_system()
        .openpty(size)
        .map_err(|e| format!("cannot open a pty: {e}"))?;
    let version = app.package_info().version.to_string();
    let (mut cmd, program, args) = command(&options, &version);
    let integrated = match &options.integration {
        Some(integration) => {
            let data = AppPaths::resolve(&app).map_err(|e| e.to_string())?.data_dir;
            // Without the scripts it is still a terminal.
            shell::integrate(&mut cmd, &program, &args, integration, &data)
                .inspect_err(|e| log::warn!("cannot set up the shell integration: {e}"))
                .unwrap_or(false)
        }
        None => false,
    };
    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("cannot start {program}: {e}"))?;
    // The child has its own copy; holding ours would keep the pty open after it exits.
    drop(pair.slave);
    let pid = child.process_id();
    let killer = child.clone_killer();
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let mut writer = pair.master.take_writer().map_err(|e| e.to_string())?;

    let terminals = app.state::<Terminals>();
    let id = terminals.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    let (input, queue) = mpsc::channel::<Vec<u8>>();
    terminals.lock().insert(
        id,
        Session {
            window: window.label().to_owned(),
            pid,
            master: pair.master,
            input,
            killer,
        },
    );

    std::thread::spawn(move || {
        for bytes in queue {
            if writer
                .write_all(&bytes)
                .and_then(|_| writer.flush())
                .is_err()
            {
                break;
            }
        }
    });

    let (read, output) = mpsc::sync_channel::<Vec<u8>>(WAITING);
    std::thread::spawn(move || {
        let mut buffer = vec![0u8; 64 * 1024];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(n) => {
                    // Windows cannot close a terminal while its output is not read.
                    if read.send(buffer[..n].to_vec()).is_err() && !cfg!(windows) {
                        break;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                // EIO once the child has gone.
                Err(_) => break,
            }
        }
    });

    let app_handle = app.clone();
    let end = move || {
        let mut child = child;
        let code = child.wait().ok().map(|status| status.exit_code() as i32);
        if let Some(session) = app_handle.state::<Terminals>().lock().remove(&id) {
            session.close();
        }
        code
    };
    // On Windows the output goes on until we close the terminal, so its shell is waited for.
    #[cfg(windows)]
    let end = {
        let ending = std::thread::spawn(end);
        move || ending.join().ok().flatten()
    };
    std::thread::spawn(move || {
        forward(&output, |bytes| {
            on_data.send(InvokeResponseBody::Raw(bytes)).is_ok()
        });
        // Then nobody has to read any more.
        drop(output);
        let _ = on_exit.send(end());
    });

    Ok(Spawned {
        id,
        pid,
        shell: program,
        args,
        integrated,
        windows_build: windows_build(),
    })
}

#[tauri::command]
pub fn terminal_write(
    terminals: State<'_, Terminals>,
    id: u32,
    data: String,
) -> Result<(), String> {
    terminals.with(id, |s| {
        s.input
            .send(data.into_bytes())
            .map_err(|_| "ended".to_owned())
    })?
}

#[tauri::command]
pub fn terminal_resize(
    terminals: State<'_, Terminals>,
    id: u32,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    terminals.with(id, |s| {
        s.master
            .resize(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())
    })?
}

#[tauri::command]
pub fn terminal_kill(terminals: State<'_, Terminals>, id: u32) -> Result<(), String> {
    match terminals.lock().remove(&id) {
        Some(session) => session.end().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessInfo {
    /// The program in the foreground ("zsh", "node"), for the tab title.
    pub name: Option<String>,
    /// The shell's current folder. Windows does not say it of another
    /// program; there the shell itself does (`shell`).
    pub cwd: Option<String>,
}

#[tauri::command]
pub fn terminal_process(terminals: State<'_, Terminals>, id: u32) -> ProcessInfo {
    #[cfg(unix)]
    {
        let Ok((leader, pid)) = terminals.with(id, |s| (s.master.process_group_leader(), s.pid))
        else {
            return ProcessInfo::default();
        };
        ProcessInfo {
            name: leader.and_then(process_name),
            cwd: pid.and_then(|pid| process_cwd(pid as libc::pid_t)),
        }
    }
    #[cfg(windows)]
    {
        let shell = terminals.with(id, |s| s.pid).ok().flatten();
        ProcessInfo {
            name: shell.and_then(|shell| youngest(&processes(), shell)),
            cwd: None,
        }
    }
}

#[cfg(any(windows, test))]
struct Process {
    id: u32,
    parent: u32,
    name: String,
}

/// The program in the foreground. Windows does not know one, so it is what
/// the shell started last, and what that started.
#[cfg(any(windows, test))]
fn youngest(all: &[Process], shell: u32) -> Option<String> {
    let mut at = all.iter().find(|p| p.id == shell)?;
    // Ids are used again, so a child could seem to have started its parent.
    for _ in 0..all.len() {
        let mut started = all
            .iter()
            .filter(|p| p.parent == at.id && p.id != at.id)
            // The terminal's own part, which each program in a window without one has.
            .filter(|p| !["conhost.exe", "OpenConsole.exe"].contains(&p.name.as_str()));
        match started.next_back() {
            Some(next) => at = next,
            None => break,
        }
    }
    let name = at.name.strip_suffix(".exe").unwrap_or(&at.name);
    Some(name.to_owned())
}

/// What runs on this computer, the oldest first as far as Windows orders it.
#[cfg(windows)]
fn processes() -> Vec<Process> {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    let mut found = Vec::new();
    // SAFETY: the handle is new and ours, and the entry says how large it is.
    unsafe {
        let handle = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if handle == INVALID_HANDLE_VALUE {
            return found;
        }
        let list = OwnedHandle::from_raw_handle(handle);
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(list.as_raw_handle(), &mut entry);
        while more != 0 {
            let name = &entry.szExeFile;
            let end = name.iter().position(|&c| c == 0).unwrap_or(name.len());
            found.push(Process {
                id: entry.th32ProcessID,
                parent: entry.th32ParentProcessID,
                name: String::from_utf16_lossy(&name[..end]),
            });
            more = Process32NextW(list.as_raw_handle(), &mut entry);
        }
    }
    found
}

/// A page that reloads starts over: the terminals it had end.
#[tauri::command]
pub fn terminal_kill_window<R: Runtime>(terminals: State<'_, Terminals>, window: WebviewWindow<R>) {
    terminals.window_destroyed(window.label());
}

/// Which of `programs` (names or paths) can run, as paths.
#[tauri::command]
pub async fn terminal_which(programs: Vec<String>) -> Vec<Option<String>> {
    programs
        .iter()
        .map(|p| {
            let p = expand_env(p, env::login_var);
            env::which(&p).map(|path| path.to_string_lossy().into_owned())
        })
        .collect()
}

/// The shell a terminal runs when no profile says otherwise.
#[tauri::command]
pub async fn terminal_default_shell() -> String {
    default_shell().0
}

#[cfg(target_os = "macos")]
fn process_name(pid: libc::pid_t) -> Option<String> {
    let mut buffer = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY: the buffer is as large as the size passed.
    let len = unsafe { libc::proc_name(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
    if len <= 0 {
        return None;
    }
    buffer.truncate(len as usize);
    String::from_utf8(buffer).ok()
}

#[cfg(target_os = "macos")]
fn process_cwd(pid: libc::pid_t) -> Option<String> {
    let mut info: libc::proc_vnodepathinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_vnodepathinfo>() as libc::c_int;
    // SAFETY: `info` is as large as the size passed.
    let len = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDVNODEPATHINFO,
            0,
            (&mut info as *mut libc::proc_vnodepathinfo).cast(),
            size,
        )
    };
    if len != size {
        return None;
    }
    let path = &info.pvi_cdir.vip_path;
    // SAFETY: vip_path is a MAXPATHLEN buffer holding a NUL-terminated path.
    let bytes: &[u8] =
        unsafe { std::slice::from_raw_parts(path.as_ptr().cast(), std::mem::size_of_val(path)) };
    let end = bytes.iter().position(|&b| b == 0)?;
    String::from_utf8(bytes[..end].to_vec())
        .ok()
        .filter(|p| !p.is_empty())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn process_name(pid: libc::pid_t) -> Option<String> {
    std::fs::read_to_string(format!("/proc/{pid}/comm"))
        .ok()
        .map(|s| s.trim().to_owned())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn process_cwd(pid: libc::pid_t) -> Option<String> {
    std::fs::read_link(format!("/proc/{pid}/cwd"))
        .ok()
        .map(|p| p.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    /// Runs a command in a terminal as a window does: what it writes, how it
    /// ends, and whether it is gone from the list then.
    fn run_in_terminal(shell: &str, args: &[&str]) -> (String, Option<i32>, bool) {
        let app = tauri::test::mock_builder()
            .manage(Terminals::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
            .build()
            .unwrap();
        let (data, output) = mpsc::channel();
        let (exit, ended) = mpsc::channel();
        let options = SpawnOptions {
            shell: Some(shell.to_owned()),
            args: Some(args.iter().map(|arg| (*arg).to_owned()).collect()),
            cols: 80,
            rows: 24,
            ..Default::default()
        };
        let spawned = tauri::async_runtime::block_on(terminal_spawn(
            app.handle().clone(),
            window,
            options,
            Channel::new(move |body| {
                if let InvokeResponseBody::Raw(bytes) = body {
                    let _ = data.send(bytes);
                }
                Ok(())
            }),
            Channel::new(move |body| {
                let _ = exit.send(body.deserialize::<Option<i32>>().unwrap());
                Ok(())
            }),
        ))
        .unwrap();
        // Windows asks where the cursor is, before anything else.
        if cfg!(windows) {
            terminal_write(app.state(), spawned.id, "\x1b[1;1R".into()).unwrap();
        }
        let code = ended.recv_timeout(Duration::from_secs(60)).unwrap();
        let gone = app.state::<Terminals>().lock().is_empty();
        let text = output.try_iter().collect::<Vec<_>>().concat();
        (String::from_utf8_lossy(&text).into_owned(), code, gone)
    }

    #[test]
    fn cmd_gets_a_line_with_quotes_as_it_is() {
        let args = |args: &[&str]| args.iter().map(|arg| (*arg).to_owned()).collect::<Vec<_>>();
        let line = |program: &str, words: &[&str]| line_for_cmd(program, &args(words));
        assert_eq!(
            line(r"C:\Windows\System32\cmd.exe", &["/d", "/C", "\"a b\" c"]),
            Some((
                args(&["/d", "/C", "%TWOMINAL_CMD_LINE%"]),
                "\"a b\" c".to_owned()
            ))
        );
        assert_eq!(line("cmd", &["/d", "/c", "echo hi"]), None);
        assert_eq!(line("cmd", &[]), None);
        assert_eq!(line("pwsh", &["/c", "\"a\""]), None);
        let lookup = |name: &str| (name == "A").then(|| "%B%".to_owned());
        assert_eq!(
            expand_for_cmd("%A% 5% %C%%A% 100%", lookup),
            "%B% 5% %C%%B% 100%"
        );
    }

    #[cfg(windows)]
    #[test]
    fn cmd_runs_a_line_with_quotes_and_pipes() {
        let folder = tempfile::tempdir().unwrap();
        let script = folder.path().join("a b.cmd");
        std::fs::write(&script, "@echo [%~1] [%OS%]\r\n").unwrap();
        let line = format!(
            "\"{}\" \"x  y\" | findstr \"x\" & echo %OS%& exit 4",
            script.display()
        );
        let (text, code, _) = run_in_terminal("cmd", &["/d", "/c", &line]);
        assert!(text.contains("[x  y] [Windows_NT]"), "{text:?}");
        assert_eq!(code, Some(4));
        let (text, code, _) = run_in_terminal(
            "powershell",
            &[
                "-NoProfile",
                "-Command",
                "Write-Output 'a  b' \"c d\"; exit 5",
            ],
        );
        assert!(text.contains("a  b") && text.contains("c d"), "{text:?}");
        assert_eq!(code, Some(5));
    }

    #[test]
    fn a_terminal_says_when_its_shell_has_ended() {
        let (shell, args) = if cfg!(windows) {
            ("cmd", ["/d", "/c", "echo first & echo last & exit 3"])
        } else {
            ("sh", ["-e", "-c", "echo first; echo last; exit 3"])
        };
        let (text, code, gone) = run_in_terminal(shell, &args);
        assert!(text.contains("first") && text.contains("last"), "{text:?}");
        assert_eq!(code, Some(3));
        assert!(gone);
    }

    /// The shell ends long before all of this is read.
    #[test]
    fn no_output_is_lost_when_the_shell_ends() {
        let (shell, args) = if cfg!(windows) {
            let script = "1..3000 | % { \"line $_ of it\" }";
            ("powershell", vec!["-NoProfile", "-Command", script])
        } else {
            let script = "i=1; while [ $i -le 3000 ]; do echo line $i of it; i=$((i+1)); done";
            ("sh", vec!["-c", script])
        };
        let (text, code, _) = run_in_terminal(shell, &args);
        assert_eq!(code, Some(0));
        for line in ["line 1 of it", "line 1500 of it", "line 3000 of it"] {
            assert!(text.contains(line), "no {line:?}");
        }
    }

    #[test]
    fn the_program_in_the_foreground_is_the_last_one_started() {
        let process = |id, parent, name: &str| Process {
            id,
            parent,
            name: name.to_owned(),
        };
        let all = [
            process(4, 4, "System"),
            process(10, 4, "explorer.exe"),
            process(20, 10, "pwsh.exe"),
            process(21, 20, "conhost.exe"),
            process(30, 20, "git.exe"),
            process(40, 20, "npm.cmd"),
            process(41, 40, "node.exe"),
            process(50, 60, "a.exe"),
            process(60, 50, "b.exe"),
        ];
        assert_eq!(youngest(&all, 20).as_deref(), Some("node"));
        assert_eq!(youngest(&all, 41).as_deref(), Some("node"));
        assert_eq!(youngest(&all[..4], 20).as_deref(), Some("pwsh"));
        assert_eq!(youngest(&all, 99), None);
        // One that seems to have started what it was started by.
        assert!(youngest(&all, 50).is_some());
    }

    #[cfg(windows)]
    #[test]
    fn the_list_of_processes_has_this_one() {
        let own = std::process::id();
        let name = processes().into_iter().find(|p| p.id == own).unwrap().name;
        assert!(name.ends_with(".exe"), "{name}");
    }

    /// What arrives, if this is written as fast as it goes.
    fn messages(pieces: Vec<Vec<u8>>) -> Vec<Vec<u8>> {
        let (read, output) = mpsc::sync_channel(WAITING);
        std::thread::spawn(move || pieces.into_iter().all(|piece| read.send(piece).is_ok()));
        let sent = Mutex::new(Vec::new());
        forward(&output, |bytes| {
            sent.lock().unwrap().push(bytes);
            true
        });
        sent.into_inner().unwrap()
    }

    #[test]
    fn much_output_comes_whole_and_in_few_messages() {
        let pieces: Vec<Vec<u8>> = (0..2000u32)
            .map(|n| format!("{n:>1000}\r\n").into_bytes())
            .collect();
        let sent = messages(pieces.clone());
        assert_eq!(sent.concat(), pieces.concat());
        assert!(sent.len() < 200, "{} messages", sent.len());
        assert!(sent.iter().all(|m| m.len() <= MAX_MESSAGE + 2000));
    }

    #[test]
    fn the_first_output_does_not_wait_for_more() {
        let (read, output) = mpsc::sync_channel(WAITING);
        let (seen, sent) = mpsc::channel();
        std::thread::spawn(move || forward(&output, |bytes| seen.send(bytes).is_ok()));
        for echo in [b"l", b"s"] {
            read.send(echo.to_vec()).unwrap();
            // Nothing else is written.
            let got = sent.recv_timeout(Duration::from_secs(10)).unwrap();
            assert_eq!(got, echo);
        }
        drop(read);
        assert!(sent.recv_timeout(Duration::from_secs(10)).is_err());
    }

    #[test]
    fn it_ends_when_nobody_takes_the_output() {
        let (read, output) = mpsc::sync_channel(WAITING);
        read.send(vec![1]).unwrap();
        forward(&output, |_| false);
        drop(output);
        assert!(read.send(vec![2]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn the_command_has_the_terminal_variables() {
        let mut env = HashMap::new();
        env.insert("FOO".to_owned(), Some("bar".to_owned()));
        env.insert("TERM_SESSION_ID".to_owned(), None);
        let options = SpawnOptions {
            shell: Some("sh".into()),
            args: Some(vec!["-c".into(), "true".into()]),
            cwd: Some(PathBuf::from("/definitely/not/here")),
            env,
            strict_env: false,
            changes: [
                (ChangeKind::Append, "+"),
                (ChangeKind::Prepend, "-"),
                (ChangeKind::Append, "!"),
            ]
            .map(|(kind, value)| EnvChange {
                name: "FOO".to_owned(),
                kind,
                value: value.to_owned(),
            })
            .into(),
            integration: None,
            cols: 80,
            rows: 24,
        };
        let (cmd, program, args) = command(&options, "1.2.3");
        assert_eq!(args, ["-c", "true"]);
        assert!(program.ends_with("/sh"));
        assert_eq!(cmd.get_env("TERM").unwrap(), "xterm-256color");
        assert_eq!(cmd.get_env("COLORTERM").unwrap(), "truecolor");
        assert_eq!(cmd.get_env("TERM_PROGRAM").unwrap(), TERM_PROGRAM);
        assert_eq!(cmd.get_env("TERM_PROGRAM_VERSION").unwrap(), "1.2.3");
        assert_eq!(cmd.get_env("FOO").unwrap(), "-bar+!");
        let strict = SpawnOptions {
            shell: Some("sh".into()),
            env: HashMap::from([("ONLY".to_owned(), Some("this".to_owned()))]),
            strict_env: true,
            ..Default::default()
        };
        let (strict, _, _) = command(&strict, "1.2.3");
        assert!(strict.get_env("TERM").is_none() && strict.get_env("PATH").is_none());
        assert_eq!(strict.get_env("ONLY").unwrap(), "this");
        // A folder that is gone falls back to the home folder.
        assert_ne!(
            cmd.get_cwd().map(PathBuf::from),
            Some(PathBuf::from("/definitely/not/here"))
        );
    }

    #[test]
    fn expands_env_references() {
        let lookup = |name: &str| (name == "PATH").then(|| "/usr/bin".to_owned());
        assert_eq!(
            expand_env("/opt/bin:${env:PATH}", lookup),
            "/opt/bin:/usr/bin"
        );
        assert_eq!(expand_env("${env:NOPE}x${env:PATH}", lookup), "x/usr/bin");
        assert_eq!(expand_env("plain ${env:PATH", lookup), "plain ${env:PATH");
    }

    #[cfg(unix)]
    #[test]
    fn reads_a_process_name_and_folder() {
        let pid = std::process::id() as libc::pid_t;
        assert!(process_name(pid).is_some_and(|name| !name.is_empty()));
        let cwd = std::env::current_dir().unwrap().canonicalize().unwrap();
        let reported = PathBuf::from(process_cwd(pid).unwrap())
            .canonicalize()
            .unwrap();
        assert_eq!(reported, cwd);
    }

    #[cfg(unix)]
    #[test]
    fn a_pty_echoes_and_exits() {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let options = SpawnOptions {
            shell: Some("/bin/sh".into()),
            args: Some(vec![
                "-c".into(),
                "printf 'cols=%s\\n' \"$(tput cols 2>/dev/null || stty size | cut -d' ' -f2)\"; exit 3".into(),
            ]),
            cols: 80,
            rows: 24,
            ..Default::default()
        };
        let (cmd, _, _) = command(&options, "0");
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut output = String::new();
        let mut buffer = [0u8; 1024];
        while let Ok(n) = reader.read(&mut buffer) {
            if n == 0 {
                break;
            }
            output.push_str(&String::from_utf8_lossy(&buffer[..n]));
        }
        assert!(output.contains("cols=80"), "{output:?}");
        assert_eq!(child.wait().unwrap().exit_code(), 3);
    }
}
