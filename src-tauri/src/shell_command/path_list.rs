//! Editing a Windows `Path` value: entries separated by `;`, compared without
//! regard to case or a trailing backslash.

/// Returns `list` with `dir` appended, or `None` if it is already there.
pub fn add(list: &str, dir: &str) -> Option<String> {
    if list.split(';').any(|entry| same_dir(entry, dir)) {
        return None;
    }
    let rest = list.trim_end_matches(';');
    Some(if rest.trim().is_empty() {
        dir.to_owned()
    } else {
        format!("{rest};{dir}")
    })
}

/// Returns `list` without any entry equal to `dir`, or `None` if there was
/// none. Every other entry is kept exactly as it was.
pub fn remove(list: &str, dir: &str) -> Option<String> {
    let entries: Vec<&str> = list.split(';').collect();
    let kept: Vec<&str> = entries
        .iter()
        .copied()
        .filter(|entry| !same_dir(entry, dir))
        .collect();
    (kept.len() != entries.len()).then(|| kept.join(";"))
}

fn same_dir(a: &str, b: &str) -> bool {
    let normalize = |s: &str| s.trim().trim_end_matches(['\\', '/']).to_lowercase();
    let a = normalize(a);
    !a.is_empty() && a == normalize(b)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIR: &str = r"C:\Users\me\AppData\Local\Twominal Code";

    #[test]
    fn add_appends() {
        assert_eq!(
            add(r"C:\Windows;%USERPROFILE%\bin", DIR).as_deref(),
            Some(r"C:\Windows;%USERPROFILE%\bin;C:\Users\me\AppData\Local\Twominal Code")
        );
    }

    #[test]
    fn add_to_empty_or_trailing_separator() {
        assert_eq!(add("", DIR).as_deref(), Some(DIR));
        assert_eq!(
            add(r"C:\Windows;", DIR).as_deref(),
            Some(r"C:\Windows;C:\Users\me\AppData\Local\Twominal Code")
        );
    }

    #[test]
    fn add_skips_existing_entry_ignoring_case_and_trailing_backslash() {
        let list = r"C:\Windows;c:\users\me\appdata\local\twominal code\";
        assert_eq!(add(list, DIR), None);
    }

    #[test]
    fn remove_drops_only_matching_entries() {
        let list = r"C:\Windows;C:\Users\me\AppData\Local\Twominal Code\;D:\tools";
        assert_eq!(remove(list, DIR).as_deref(), Some(r"C:\Windows;D:\tools"));
    }

    #[test]
    fn remove_returns_none_when_absent() {
        assert_eq!(remove(r"C:\Windows;D:\tools", DIR), None);
        assert_eq!(remove("", DIR), None);
    }

    #[test]
    fn empty_entries_never_match() {
        assert_eq!(remove(";;", ""), None);
    }
}
