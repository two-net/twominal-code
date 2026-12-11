//! The error every platform command returns to the webview.
//!
//! `code` follows the POSIX names the frontend already knows from VS Code's
//! file service (`ENOENT`, `EEXIST`, ...), so it can react to a missing file
//! or a save conflict without parsing messages.

use serde::Serialize;

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Error {
    pub code: &'static str,
    pub message: String,
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    /// A request the frontend got wrong, such as a missing argument.
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("EINVAL", message)
    }
}

impl From<std::io::Error> for Error {
    fn from(err: std::io::Error) -> Self {
        use std::io::ErrorKind::*;
        let code = match err.kind() {
            NotFound => "ENOENT",
            PermissionDenied => "EACCES",
            AlreadyExists => "EEXIST",
            NotADirectory => "ENOTDIR",
            IsADirectory => "EISDIR",
            DirectoryNotEmpty => "ENOTEMPTY",
            InvalidInput | InvalidData => "EINVAL",
            _ => "EIO",
        };
        Self::new(code, err.to_string())
    }
}

impl From<tauri::Error> for Error {
    fn from(err: tauri::Error) -> Self {
        Self::new("EIO", err.to_string())
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for Error {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn io_errors_map_to_posix_codes() {
        let missing = std::fs::read("/definitely/not/here").unwrap_err();
        assert_eq!(Error::from(missing).code, "ENOENT");
    }
}
