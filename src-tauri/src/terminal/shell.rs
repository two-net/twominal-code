//! Shells that say where each command starts and ends (shell integration,
//! SRS EXT-6). A script of ours (`src-tauri/shell/`) runs after the user's own
//! files, and writes the marks that VS Code documents (`OSC 633`) between the
//! output. Only a plain shell gets it: not one that runs a command and ends,
//! and none with arguments that we do not know.

use std::path::Path;

use portable_pty::CommandBuilder;
use serde::Deserialize;

use crate::platform::error::Result;
use crate::platform::fs::atomic_write;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Integration {
    /// Command lines that come with it are the shell's, not something that a
    /// program prints.
    nonce: String,
    /// What extensions change in the environment after the user's files ran,
    /// as `shell/env.sh` reads it.
    env: String,
}

const SCRIPTS: [(&str, &str); 7] = [
    ("env.sh", include_str!("../../shell/env.sh")),
    ("bash.sh", include_str!("../../shell/bash.sh")),
    ("fish.fish", include_str!("../../shell/fish.fish")),
    ("pwsh.ps1", include_str!("../../shell/pwsh.ps1")),
    ("zsh/.zshenv", include_str!("../../shell/zsh/.zshenv")),
    ("zsh/.zprofile", include_str!("../../shell/zsh/.zprofile")),
    ("zsh/.zshrc", include_str!("../../shell/zsh/.zshrc")),
];

/// What is set in the shell's environment.
type Variables = Vec<(&'static str, String)>;

/// The arguments that start a shell with our script in place of `args`, and
/// variables for it. None if it is no shell that we know, or not a plain one.
fn arrange(
    program: &str,
    args: &[String],
    folder: &Path,
    zdotdir: Option<&str>,
) -> Option<(Vec<String>, Variables)> {
    let name = Path::new(program).file_name()?.to_string_lossy();
    let name = name.strip_suffix(".exe").unwrap_or(&name).to_lowercase();
    let path = |name: &str| folder.join(name).to_string_lossy().into_owned();
    // Unix shells on Windows, such as Git Bash, want "/" between folders.
    let file = |name: &str| {
        if cfg!(windows) {
            path(name).replace('\\', "/")
        } else {
            path(name)
        }
    };
    let only = |known: &[&str]| args.iter().all(|arg| known.contains(&arg.as_str()));
    let is_login = args.iter().any(|arg| arg == "-l" || arg == "--login");
    let same = args.to_vec();
    match name.as_str() {
        "zsh" if only(&["-l", "--login", "-i"]) => Some((
            same,
            vec![
                ("ZDOTDIR", file("zsh")),
                ("TWOMINAL_USER_ZDOTDIR", zdotdir.unwrap_or("").to_owned()),
            ],
        )),
        // bash takes a file of ours only if it is no login shell; the script
        // does what a login shell would.
        "bash" if only(&["-l", "--login", "-i"]) => Some((
            vec!["--init-file".to_owned(), file("bash.sh")],
            if is_login {
                vec![("TWOMINAL_SHELL_LOGIN", "1".to_owned())]
            } else {
                Vec::new()
            },
        )),
        "fish" if only(&["-l", "--login", "-i", "--interactive"]) => {
            let script = file("fish.fish").replace('\\', "\\\\").replace('\'', "\\'");
            let more = ["--init-command".to_owned(), format!("source '{script}'")];
            Some(([same, more.to_vec()].concat(), Vec::new()))
        }
        "pwsh" | "powershell" if args.iter().all(|arg| is_plain_powershell(arg)) => {
            let script = path("pwsh.ps1").replace('\'', "''");
            // Windows may not let scripts run at all.
            let run = format!("try {{ . '{script}' }} catch {{}}");
            let more = ["-NoExit".to_owned(), "-Command".to_owned(), run];
            Some(([same, more.to_vec()].concat(), Vec::new()))
        }
        _ => None,
    }
}

fn is_plain_powershell(arg: &str) -> bool {
    ["-nologo", "-login", "-l", "-noexit"].contains(&arg.to_lowercase().as_str())
}

/// Has `cmd`, which starts `program` with `args`, run our script as well.
/// False if it cannot.
pub fn integrate(
    cmd: &mut CommandBuilder,
    program: &str,
    args: &[String],
    integration: &Integration,
    data_dir: &Path,
) -> Result<bool> {
    let folder = data_dir.join("shell");
    let zdotdir = cmd
        .get_env("ZDOTDIR")
        .map(|v| v.to_string_lossy().into_owned());
    let Some((args, env)) = arrange(program, args, &folder, zdotdir.as_deref()) else {
        return Ok(false);
    };
    for (name, text) in SCRIPTS {
        let path = folder.join(name);
        if std::fs::read(&path).ok().as_deref() != Some(text.as_bytes()) {
            atomic_write(&path, text.as_bytes())?;
        }
    }
    let argv = cmd.get_argv_mut();
    argv.truncate(1);
    argv.extend(args.into_iter().map(Into::into));
    for (name, value) in env {
        cmd.env(name, value);
    }
    cmd.env("TWOMINAL_SHELL_NONCE", &integration.nonce);
    cmd.env("TWOMINAL_SHELL_ENV", &integration.env);
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::env::which;
    use portable_pty::{native_pty_system, PtySize};
    use std::io::{Read, Write};
    use std::sync::mpsc::{channel, Receiver};
    use std::time::{Duration, Instant};

    fn strings(args: &[&str]) -> Vec<String> {
        args.iter().map(|arg| (*arg).to_owned()).collect()
    }

    #[test]
    fn only_plain_shells_are_arranged() {
        let folder = Path::new("/data/it's");
        let of_powershell = folder
            .join("pwsh.ps1")
            .to_string_lossy()
            .replace('\'', "''");
        let arranged = |program: &str, args: &[&str]| {
            arrange(program, &strings(args), folder, Some("/dots")).map(|(args, _)| args)
        };
        assert_eq!(arranged("/bin/zsh", &["-l"]), Some(strings(&["-l"])));
        assert_eq!(
            arranged("/bin/bash", &["-l"]),
            Some(strings(&["--init-file", "/data/it's/bash.sh"]))
        );
        assert_eq!(
            arranged("fish", &[]),
            Some(strings(&[
                "--init-command",
                "source '/data/it\\'s/fish.fish'"
            ]))
        );
        assert_eq!(
            arranged("pwsh", &["-NoLogo"]),
            Some(strings(&[
                "-NoLogo",
                "-NoExit",
                "-Command",
                &format!("try {{ . '{of_powershell}' }} catch {{}}")
            ]))
        );
        assert_eq!(arranged("/bin/zsh", &["-c", "ls"]), None);
        assert_eq!(arranged("/bin/bash", &["--norc"]), None);
        assert_eq!(arranged("/usr/bin/python3", &[]), None);
        let (_, env) = arrange("zsh", &[], folder, Some("/dots")).unwrap();
        assert_eq!(env[1], ("TWOMINAL_USER_ZDOTDIR", "/dots".to_owned()));
    }

    struct Shell {
        output: Receiver<Vec<u8>>,
        input: Box<dyn Write + Send>,
        text: String,
        child: Box<dyn portable_pty::Child + Send + Sync>,
        _master: Box<dyn portable_pty::MasterPty + Send>,
    }

    impl Shell {
        fn wait_for(&mut self, text: &str) -> String {
            let start = Instant::now();
            loop {
                if let Some(at) = self.text.find(text) {
                    let rest = self.text.split_off(at + text.len());
                    return std::mem::replace(&mut self.text, rest);
                }
                assert!(
                    start.elapsed() < Duration::from_secs(30),
                    "no {text:?} in {:?}",
                    self.text
                );
                if let Ok(bytes) = self.output.recv_timeout(Duration::from_millis(100)) {
                    self.text.push_str(&String::from_utf8_lossy(&bytes));
                    // PowerShell asks where the cursor is, and waits for it.
                    if bytes.windows(4).any(|four| four == b"\x1b[6n") {
                        self.input.write_all(b"\x1b[1;1R").unwrap();
                    }
                    // fish asks what the terminal is.
                    if bytes.windows(3).any(|three| three == b"\x1b[c") {
                        self.input.write_all(b"\x1b[?1;2c").unwrap();
                    }
                }
            }
        }
        fn type_line(&mut self, line: &str) {
            self.input
                .write_all(format!("{line}\r").as_bytes())
                .unwrap();
        }
        /// What the shell says of a command: its line, its output, and its end.
        fn run(&mut self, line: &str) -> (String, String, String) {
            self.type_line(line);
            self.wait_for("\x1b]633;E;");
            let command = self.wait_for("\x07");
            self.wait_for("\x1b]633;C\x07");
            let output = self.wait_for("\x1b]633;D");
            let end = self.wait_for("\x07");
            self.wait_for("\x1b]633;B\x07");
            let trim = |text: &str| text.trim_end_matches('\x07').to_owned();
            let output = output.strip_suffix("\x1b]633;D").unwrap();
            (trim(&command), output.to_owned(), trim(&end))
        }
    }
    impl Drop for Shell {
        fn drop(&mut self) {
            let _ = self.child.kill();
        }
    }

    /// Starts a shell with a home folder of its own; None if it is not here.
    fn shell(
        name: &str,
        args: &[&str],
        files: &[(&str, &str)],
    ) -> Option<(Shell, tempfile::TempDir)> {
        let program = if cfg!(windows) && name == "bash" {
            // What is on the PATH there may start Linux.
            "C:\\Program Files\\Git\\bin\\bash.exe".to_owned()
        } else {
            which(name)?.to_string_lossy().into_owned()
        };
        let home = tempfile::tempdir().unwrap();
        for (path, text) in files {
            let path = home.path().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let mut cmd = CommandBuilder::new(&program);
        if cfg!(windows) {
            cmd.env("USERPROFILE", home.path());
        } else {
            cmd.env_clear();
            cmd.env("PATH", "/usr/bin:/bin");
        }
        cmd.env("HOME", home.path());
        cmd.env("XDG_CONFIG_HOME", home.path().join(".config"));
        cmd.env("XDG_DATA_HOME", home.path().join(".local"));
        cmd.env("TERM", "xterm-256color");
        cmd.env("OLD", "old");
        // PowerShell keeps its locks there.
        cmd.env("TMPDIR", std::env::temp_dir());
        cmd.cwd(home.path());
        let integration = Integration {
            nonce: "n1".to_owned(),
            env: format!(
                "~ PATH {}\n= NEW a\\\\b c;\\nd\n+ OLD +\n^ OLD -\n= BAD-NAME x\n",
                if cfg!(windows) {
                    "C:\\\\ext\\\\bin;"
                } else {
                    "/ext/bin:"
                }
            ),
        };
        let data = home.path().join("app data");
        assert!(integrate(&mut cmd, &program, &strings(args), &integration, &data).unwrap());
        let size = PtySize {
            rows: 24,
            cols: 200,
            pixel_width: 0,
            pixel_height: 0,
        };
        let pair = native_pty_system().openpty(size).unwrap();
        let child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let (send, output) = channel();
        std::thread::spawn(move || {
            let mut buffer = [0u8; 4096];
            while let Ok(n @ 1..) = reader.read(&mut buffer) {
                if send.send(buffer[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
        let input = pair.master.take_writer().unwrap();
        let mut shell = Shell {
            output,
            input,
            text: String::new(),
            child,
            _master: pair.master,
        };
        shell.wait_for("\x1b]633;B\x07");
        Some((shell, home))
    }

    /// What every shell has to do, whatever it is.
    fn says_what_it_runs(shell: &mut Shell, home: &Path) {
        let (command, output, end) = shell.run("echo \"one;two\"");
        assert_eq!(command, "echo \"one\\x3btwo\";n1");
        assert!(output.contains("one;two"), "{output:?}");
        assert_eq!(end, ";0");
        // An empty line runs nothing.
        shell.type_line("");
        shell.wait_for("\x1b]633;A\x07");
        assert!(!shell.wait_for("\x1b]633;B\x07").contains("633;C"));
        std::fs::create_dir(home.join("a b")).unwrap();
        shell.type_line("cd 'a b'");
        shell.wait_for("\x1b]633;P;Cwd=");
        let folder = shell.wait_for("\x07").replace("\\\\", "/");
        assert!(folder.ends_with("/a b\x07"), "{folder}");
        // As Windows writes it, also from a Unix shell.
        assert_eq!(folder.contains(":/"), cfg!(windows), "{folder}");
        shell.wait_for("\x1b]633;B\x07");
    }

    fn has_the_environment(shell: &mut Shell) {
        // On Windows with the program for Unix that comes with Git.
        let (_, output, _) = shell.run(if cfg!(windows) { "env" } else { "/usr/bin/env" });
        // The shell may have something for the terminal before the first line.
        let has = |wanted: &str| output.lines().any(|line| line.trim_end().ends_with(wanted));
        // Windows has it as "Path".
        let path = if cfg!(windows) {
            "PATH=/C/EXT/BIN:"
        } else {
            "PATH=/EXT/BIN:"
        };
        assert!(output.to_uppercase().contains(path), "{output}");
        for wanted in ["NEW=a\\b c;", "d", "OLD=-old+"] {
            assert!(has(wanted), "no {wanted:?} in {output}");
        }
        assert!(!output.contains("TWOMINAL_"), "{output}");
    }

    #[test]
    fn zsh_says_what_it_runs() {
        let files = [
            // Ubuntu's own zshrc would ask about folders of the computer.
            (".zshenv", "skip_global_compinit=1\nZDOTDIR=$HOME/dots\n"),
            ("dots/.zprofile", "path=(/profile $path)\n"),
            (
                "dots/.zshrc",
                "PS1='$ '\nprecmd() { PS1='> ' }\nFROM_RC=$ZDOTDIR\n",
            ),
            ("dots/.zlogin", "FROM_LOGIN=yes\n"),
        ];
        let Some((mut shell, home)) = shell("zsh", &["-l"], &files) else {
            return;
        };
        says_what_it_runs(&mut shell, home.path());
        has_the_environment(&mut shell);
        let (_, output, _) = shell.run("print -r -- $FROM_RC $ZDOTDIR $FROM_LOGIN $HISTFILE");
        let dots = home.path().join("dots");
        let dots = dots.to_string_lossy();
        assert!(output.contains(&format!("{dots} {dots} yes")), "{output:?}");
        assert!(!output.contains("app data"), "{output:?}");
        assert_eq!(shell.run("(exit 3)").2, ";3");
    }

    #[test]
    fn bash_says_what_it_runs() {
        let files = [
            (".bash_profile", "FROM_PROFILE=yes\n. ~/.bashrc\n"),
            (
                ".bashrc",
                "PS1='$ '\nHISTCONTROL=ignoreboth\nPROMPT_COMMAND='last=$?'\n",
            ),
        ];
        for args in [&["-l"][..], &[]] {
            let Some((mut shell, home)) = shell("bash", args, &files) else {
                return;
            };
            says_what_it_runs(&mut shell, home.path());
            has_the_environment(&mut shell);
            let profile = if args.is_empty() { "" } else { "yes" };
            let (_, output, _) = shell.run("echo \"[$FROM_PROFILE]\"");
            assert!(output.contains(&format!("[{profile}]")), "{output:?}");
            assert_eq!(shell.run("(exit 3)").2, ";3");
            // What the user's prompt sees, and a line that is not in the history.
            let (command, output, _) = shell.run(" echo $last | cat");
            assert!(command.starts_with(" echo $last") || command.starts_with("echo $last"));
            assert!(output.contains('3'), "{output:?}");
            assert_eq!(shell.run("true && false; true | false").2, ";1");
        }
    }

    #[test]
    fn fish_says_what_it_runs() {
        let files = [(
            ".config/fish/config.fish",
            "set -g fish_greeting\nfunction fish_prompt; echo -n \"$status> \"; end\n",
        )];
        let Some((mut shell, home)) = shell("fish", &["-l"], &files) else {
            return;
        };
        says_what_it_runs(&mut shell, home.path());
        has_the_environment(&mut shell);
        assert_eq!(shell.run("sh -c 'exit 3'").2, ";3");
        shell.type_line("sh -c 'exit 4'");
        shell.wait_for("\x1b]633;A\x07");
        assert!(shell.wait_for("\x1b]633;B\x07").contains("4>"));
    }

    #[test]
    fn powershell_says_what_it_runs() {
        let files = [(
            ".config/powershell/profile.ps1",
            "function prompt { \"$?,$LASTEXITCODE> \" }\n",
        )];
        let names = if cfg!(windows) {
            &["pwsh", "powershell"][..]
        } else {
            &["pwsh"]
        };
        for name in names {
            let Some((mut shell, home)) = shell(name, &["-NoLogo"], &files) else {
                return;
            };
            says_what_it_runs(&mut shell, home.path());
            has_the_environment(&mut shell);
            assert_eq!(shell.run("sh -c 'exit 3'").2, ";3");
            // The profile is in "Documents" on Windows, wherever that is.
            if !cfg!(windows) {
                shell.type_line("sh -c 'exit 4'");
                shell.wait_for("\x1b]633;A\x07");
                assert!(shell.wait_for("\x1b]633;B\x07").contains("False,4>"));
            }
        }
    }
}
