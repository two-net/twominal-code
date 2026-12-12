//! What is being installed or removed at the moment, so that two windows do
//! not do it at once.

use std::collections::HashSet;
use std::sync::Mutex;

use super::error::{Error, Result};

#[derive(Default)]
pub struct Busy(Mutex<HashSet<String>>);

/// Keeps a name busy for as long as it lives.
pub struct Guard<'a>(&'a Busy, String);

impl Busy {
    /// `what` says what it is, for the message: "agent" or "extension".
    pub fn start(&self, name: &str, what: &str) -> Result<Guard<'_>> {
        let mut names = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if !names.insert(name.to_owned()) {
            return Err(Error::new(
                "EBUSY",
                format!("this {what} is already being installed or removed"),
            ));
        }
        Ok(Guard(self, name.to_owned()))
    }

    pub fn has(&self, name: &str) -> bool {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(name)
    }

    pub fn any(&self) -> bool {
        !self.0.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
    }
}

impl Drop for Guard<'_> {
    fn drop(&mut self) {
        let mut names = self.0 .0.lock().unwrap_or_else(|e| e.into_inner());
        names.remove(&self.1);
    }
}
