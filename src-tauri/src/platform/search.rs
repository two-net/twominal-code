//! Text search across a folder (SRS WB-7), with the options of VS Code's
//! Search view: regular expression or literal text, match case, whole
//! word, and patterns over several lines. Files are walked in parallel as
//! VS Code's file search walks them (`walk.rs`), and results stream to the
//! window file by file over a channel until the search ends, is cancelled
//! or reaches `search.maxResults`.
//!
//! Regular expressions use the `regex` crate; one it cannot compile, such
//! as one with lookaround or backreferences, falls back to PCRE2, as
//! ripgrep's `--auto-hybrid-regex` does.

use super::error::{Error, Result};
use super::globs::{glob_set, relative};
use super::walk::{self, WalkOptions};
use ignore::WalkState;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{Runtime, State, WebviewWindow};

/// Files larger than this are not searched.
const MAX_FILE_SIZE: u64 = 256 * 1024 * 1024;
/// A preview shows at most this many characters of a long line.
const PREVIEW_CHARS: usize = 250;
/// How long results wait to be sent together.
const BATCH_DELAY: Duration = Duration::from_millis(40);

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextQuery {
    pub pattern: String,
    #[serde(default)]
    pub is_reg_exp: bool,
    #[serde(default)]
    pub is_case_sensitive: bool,
    #[serde(default)]
    pub is_word_match: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    #[serde(flatten)]
    pub walk: WalkOptions,
    /// Globs on paths relative to the folder; a file must match one, if any.
    #[serde(default)]
    pub includes: Vec<String>,
    /// Files searched elsewhere, such as those open in editors.
    #[serde(default)]
    pub skip: Vec<PathBuf>,
    /// `search.maxResults`: the most matches to report.
    pub max_results: Option<usize>,
    /// `files.encoding`, for files without a byte order mark.
    pub encoding: Option<String>,
}

/// One match. Lines count from 0 and columns are UTF-16 offsets, as the
/// editor counts them.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TextMatch {
    pub line: u32,
    pub column: u32,
    pub end_line: u32,
    pub end_column: u32,
    /// The first line of the match, shortened around it if long.
    pub preview: String,
    /// The column of `line` where `preview` starts.
    pub preview_column: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileResult {
    pub path: String,
    pub matches: Vec<TextMatch>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SearchEvent {
    Files { files: Vec<FileResult> },
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SearchSummary {
    /// The search stopped at `max_results`.
    pub limit_hit: bool,
    pub cancelled: bool,
    pub files_searched: usize,
}

// ---- Matching ----

enum Engine {
    Rust(regex::bytes::Regex),
    Pcre(pcre2::bytes::Regex),
}

pub struct Matcher {
    engine: Engine,
    word: bool,
    /// The pattern can match across lines.
    pub multiline: bool,
}

/// Whether a regular expression mentions a line break, so that it is
/// matched against whole files rather than line by line, as VS Code does.
fn is_multiline(pattern: &str, is_reg_exp: bool) -> bool {
    if !is_reg_exp {
        return pattern.contains('\n');
    }
    let mut chars = pattern.chars();
    while let Some(c) = chars.next() {
        match c {
            '\n' => return true,
            '\\' => {
                if matches!(chars.next(), Some('n')) {
                    return true;
                }
            }
            _ => {}
        }
    }
    false
}

/// `\n` matches Windows line ends too, as in VS Code: outside character
/// classes it becomes `\r?\n`.
fn fix_newlines(pattern: &str) -> String {
    let mut out = String::with_capacity(pattern.len());
    let mut in_class = false;
    let mut chars = pattern.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => match chars.next() {
                Some('n') if !in_class => out.push_str("\\r?\\n"),
                Some(next) => {
                    out.push('\\');
                    out.push(next);
                }
                None => out.push('\\'),
            },
            '\n' if !in_class => out.push_str("\\r?\\n"),
            '[' => {
                in_class = true;
                out.push(c);
            }
            ']' => {
                in_class = false;
                out.push(c);
            }
            _ => out.push(c),
        }
    }
    out
}

impl Matcher {
    pub fn new(query: &TextQuery) -> Result<Self> {
        if query.pattern.is_empty() {
            return Err(Error::invalid("empty search pattern"));
        }
        let multiline = is_multiline(&query.pattern, query.is_reg_exp);
        let mut pattern = if query.is_reg_exp {
            query.pattern.clone()
        } else {
            regex::escape(&query.pattern)
        };
        if multiline {
            pattern = fix_newlines(&pattern);
        }
        let rust = regex::bytes::RegexBuilder::new(&pattern)
            .case_insensitive(!query.is_case_sensitive)
            .multi_line(true)
            .crlf(true)
            .size_limit(64 << 20)
            .dfa_size_limit(64 << 20)
            .build();
        let engine = match rust {
            Ok(regex) => Engine::Rust(regex),
            Err(err) if query.is_reg_exp => {
                let pcre = pcre2::bytes::RegexBuilder::new()
                    .caseless(!query.is_case_sensitive)
                    .multi_line(true)
                    .crlf(true)
                    .utf(true)
                    .ucp(true)
                    .jit_if_available(true)
                    .build(&pattern);
                match pcre {
                    Ok(regex) => Engine::Pcre(regex),
                    // The regex crate's message says more.
                    Err(_) => return Err(Error::invalid(regex_error(&err))),
                }
            }
            Err(err) => return Err(Error::invalid(regex_error(&err))),
        };
        Ok(Self {
            engine,
            word: query.is_word_match,
            multiline,
        })
    }

    fn find_at(&self, hay: &[u8], start: usize) -> Option<(usize, usize)> {
        match &self.engine {
            Engine::Rust(regex) => regex.find_at(hay, start).map(|m| (m.start(), m.end())),
            Engine::Pcre(regex) => regex
                .find_at(hay, start)
                .ok()
                .flatten()
                .map(|m| (m.start(), m.end())),
        }
    }

    fn is_match(&self, hay: &[u8]) -> bool {
        match &self.engine {
            Engine::Rust(regex) => regex.is_match(hay),
            Engine::Pcre(regex) => regex.is_match(hay).unwrap_or(false),
        }
    }

    /// The matches in `hay`, each `[start, end)`; with whole word, only
    /// those with no word character just before or after.
    pub fn find_all(&self, hay: &[u8], limit: usize) -> Vec<(usize, usize)> {
        let mut found = Vec::new();
        let mut at = 0;
        while at <= hay.len() && found.len() < limit {
            let Some((start, end)) = self.find_at(hay, at) else {
                break;
            };
            if self.word && !(word_boundary_before(hay, start) && word_boundary_after(hay, end)) {
                at = next_char(hay, start);
                continue;
            }
            // Empty matches (`^`, `x*`) show nothing and are skipped, as in VS Code.
            if end > start {
                found.push((start, end));
            }
            at = if end > start {
                end
            } else {
                next_char(hay, end)
            };
        }
        found
    }
}

fn regex_error(err: &regex::Error) -> String {
    match err {
        regex::Error::Syntax(message) => message
            .lines()
            .rfind(|l| l.starts_with("error:"))
            .map(|l| {
                format!(
                    "Regex parse error: {}",
                    l.trim_start_matches("error:").trim()
                )
            })
            .unwrap_or_else(|| message.clone()),
        other => other.to_string(),
    }
}

fn next_char(hay: &[u8], at: usize) -> usize {
    let mut next = at + 1;
    while next < hay.len() && (hay[next] & 0xC0) == 0x80 {
        next += 1;
    }
    next
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn word_boundary_before(hay: &[u8], at: usize) -> bool {
    let before = &hay[..at];
    let start = before.iter().rposition(|b| (b & 0xC0) != 0x80).unwrap_or(0);
    match std::str::from_utf8(&before[start..])
        .ok()
        .and_then(|s| s.chars().next())
    {
        Some(c) => !is_word(c),
        None => true,
    }
}

fn word_boundary_after(hay: &[u8], at: usize) -> bool {
    let after = &hay[at..];
    let len = match after.first() {
        None => return true,
        Some(b) if *b < 0x80 => 1,
        Some(b) if *b >= 0xF0 => 4,
        Some(b) if *b >= 0xE0 => 3,
        Some(_) => 2,
    };
    match std::str::from_utf8(&after[..len.min(after.len())])
        .ok()
        .and_then(|s| s.chars().next())
    {
        Some(c) => !is_word(c),
        None => true,
    }
}

// ---- Files ----

/// The file's text as UTF-8, or `None` if it is binary. A byte order mark
/// decides the encoding, else `encoding`, else UTF-8.
fn decode<'a>(
    bytes: &'a [u8],
    encoding: Option<&'static encoding_rs::Encoding>,
) -> Option<Cow<'a, [u8]>> {
    if let Some((found, bom)) = encoding_rs::Encoding::for_bom(bytes) {
        if found == encoding_rs::UTF_8 {
            let text = &bytes[bom..];
            return memchr::memchr(0, text)
                .is_none()
                .then_some(Cow::Borrowed(text));
        }
        let (text, _) = found.decode_without_bom_handling(&bytes[bom..]);
        return Some(Cow::Owned(text.into_owned().into_bytes()));
    }
    if memchr::memchr(0, bytes).is_some() {
        return None;
    }
    match encoding {
        Some(encoding) if encoding != encoding_rs::UTF_8 => {
            let (text, _) = encoding.decode_without_bom_handling(bytes);
            Some(Cow::Owned(text.into_owned().into_bytes()))
        }
        _ => Some(Cow::Borrowed(bytes)),
    }
}

fn utf16_len(bytes: &[u8]) -> u32 {
    String::from_utf8_lossy(bytes).encode_utf16().count() as u32
}

/// The line `[start, end)` of `text` (without its line break) for a match
/// starting at `at` in it, shortened to `PREVIEW_CHARS` around the match.
fn preview(line: &[u8], at: usize) -> (String, u32) {
    let text = String::from_utf8_lossy(line);
    let before = String::from_utf8_lossy(&line[..at.min(line.len())]);
    let match_char = before.chars().count();
    let total = text.chars().count();
    if total <= PREVIEW_CHARS {
        return (text.into_owned(), 0);
    }
    let first = match_char.saturating_sub(PREVIEW_CHARS / 5);
    let shown: String = text.chars().skip(first).take(PREVIEW_CHARS).collect();
    let column: usize = text.chars().take(first).map(char::len_utf16).sum();
    (shown, column as u32)
}

/// Line starts of `text`: offsets just after each `\n`, with 0 first.
fn line_starts(text: &[u8]) -> Vec<usize> {
    std::iter::once(0)
        .chain(memchr::memchr_iter(b'\n', text).map(|i| i + 1))
        .collect()
}

fn line_end(text: &[u8], starts: &[usize], line: usize) -> usize {
    let end = starts.get(line + 1).map_or(text.len(), |next| next - 1);
    if end > starts[line] && text.get(end - 1) == Some(&b'\r') {
        end - 1
    } else {
        end
    }
}

/// The matches of `matcher` in `text`, at most `limit`.
pub fn search_text(matcher: &Matcher, text: &[u8], limit: usize) -> Vec<TextMatch> {
    if limit == 0 || !matcher.is_match(text) {
        return Vec::new();
    }
    let starts = line_starts(text);
    let mut matches = Vec::new();
    let make = |start: usize, end: usize, line: usize, end_line: usize| {
        let line_start = starts[line];
        let first_line = &text[line_start..line_end(text, &starts, line)];
        let (preview, preview_column) = preview(first_line, start - line_start);
        let end_line_start = starts[end_line];
        TextMatch {
            line: line as u32,
            column: utf16_len(&text[line_start..start]),
            end_line: end_line as u32,
            end_column: utf16_len(&text[end_line_start..end]),
            preview,
            preview_column,
        }
    };
    if matcher.multiline {
        for (start, end) in matcher.find_all(text, limit) {
            let line = starts.partition_point(|&s| s <= start) - 1;
            let end_line = starts.partition_point(|&s| s <= end) - 1;
            matches.push(make(start, end, line, end_line));
        }
    } else {
        for line in 0..starts.len() {
            if matches.len() >= limit {
                break;
            }
            let (from, to) = (starts[line], line_end(text, &starts, line));
            for (start, end) in matcher.find_all(&text[from..to], limit - matches.len()) {
                matches.push(make(from + start, from + end, line, line));
            }
        }
    }
    matches
}

fn search_file(
    path: &Path,
    matcher: &Matcher,
    encoding: Option<&'static encoding_rs::Encoding>,
    limit: usize,
) -> Option<FileResult> {
    let size = std::fs::metadata(path).ok()?.len();
    if size == 0 || size > MAX_FILE_SIZE {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    let text = decode(&bytes, encoding)?;
    let matches = search_text(matcher, &text, limit);
    (!matches.is_empty()).then(|| FileResult {
        path: path.to_string_lossy().into_owned(),
        matches,
    })
}

/// Searches `folder`, sending results to `send` as they are found.
pub fn search_folder(
    folder: &Path,
    query: &TextQuery,
    options: &SearchOptions,
    cancelled: &AtomicBool,
    send: impl Fn(Vec<FileResult>) + Sync,
) -> Result<SearchSummary> {
    let matcher = Matcher::new(query)?;
    let includes = (!options.includes.is_empty()).then(|| glob_set(&options.includes));
    let skip: HashSet<&Path> = options.skip.iter().map(PathBuf::as_path).collect();
    let encoding = options
        .encoding
        .as_deref()
        .and_then(|label| encoding_rs::Encoding::for_label(label.as_bytes()));
    let max = options.max_results.unwrap_or(20_000).max(1);
    let found = AtomicUsize::new(0);
    let searched = AtomicUsize::new(0);
    let limit_hit = AtomicBool::new(false);
    let (tx, rx) = mpsc::channel::<FileResult>();

    std::thread::scope(|scope| {
        // Sends results in batches, so a search with many hits does not
        // flood the window with messages.
        let send = &send;
        scope.spawn(move || {
            let mut batch = Vec::new();
            let mut since = Instant::now();
            loop {
                match rx.recv_timeout(BATCH_DELAY) {
                    Ok(file) => {
                        if batch.is_empty() {
                            since = Instant::now();
                        }
                        batch.push(file);
                        if since.elapsed() < BATCH_DELAY && batch.len() < 200 {
                            continue;
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
                if !batch.is_empty() {
                    send(std::mem::take(&mut batch));
                }
            }
            if !batch.is_empty() {
                send(batch);
            }
        });

        walk::builder(folder, &options.walk)
            .build_parallel()
            .run(|| {
                let tx = tx.clone();
                let matcher = &matcher;
                let includes = &includes;
                let skip = &skip;
                let found = &found;
                let searched = &searched;
                let limit_hit = &limit_hit;
                Box::new(move |entry| {
                    if cancelled.load(Ordering::Relaxed) || limit_hit.load(Ordering::Relaxed) {
                        return WalkState::Quit;
                    }
                    let Ok(entry) = entry else {
                        return WalkState::Continue;
                    };
                    if !entry.file_type().is_some_and(|t| t.is_file())
                        || skip.contains(entry.path())
                    {
                        return WalkState::Continue;
                    }
                    if let Some(includes) = includes {
                        match relative(entry.path(), folder) {
                            Some(rel) if includes.is_match(&rel) => {}
                            _ => return WalkState::Continue,
                        }
                    }
                    searched.fetch_add(1, Ordering::Relaxed);
                    let room = max.saturating_sub(found.load(Ordering::Relaxed));
                    if room == 0 {
                        limit_hit.store(true, Ordering::Relaxed);
                        return WalkState::Quit;
                    }
                    if let Some(mut result) = search_file(entry.path(), matcher, encoding, room) {
                        // Another thread may have filled the rest meanwhile.
                        let before = found.fetch_add(result.matches.len(), Ordering::Relaxed);
                        if before >= max {
                            limit_hit.store(true, Ordering::Relaxed);
                            return WalkState::Quit;
                        }
                        if before + result.matches.len() >= max {
                            result.matches.truncate(max - before);
                            limit_hit.store(true, Ordering::Relaxed);
                        }
                        let _ = tx.send(result);
                    }
                    WalkState::Continue
                })
            });
        drop(tx);
    });

    Ok(SearchSummary {
        limit_hit: limit_hit.into_inner(),
        cancelled: cancelled.load(Ordering::Relaxed),
        files_searched: searched.into_inner(),
    })
}

// ---- Commands ----

/// Running searches, by window and the window's id for each.
#[derive(Default)]
pub struct Searches(Mutex<HashMap<(String, u32), Arc<AtomicBool>>>);

impl Searches {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<(String, u32), Arc<AtomicBool>>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn window_destroyed(&self, label: &str) {
        self.lock().retain(|(l, _), cancelled| {
            if l == label {
                cancelled.store(true, Ordering::Relaxed);
            }
            l != label
        });
    }
}

/// Searches `folder`; results arrive on `on_event` and the summary is the
/// answer, once the search has ended.
#[tauri::command]
pub async fn search_text_start<R: Runtime>(
    window: WebviewWindow<R>,
    searches: State<'_, Searches>,
    id: u32,
    folder: PathBuf,
    query: TextQuery,
    options: SearchOptions,
    on_event: Channel<SearchEvent>,
) -> Result<SearchSummary> {
    // Fail now on a bad pattern, before anything starts.
    Matcher::new(&query)?;
    let key = (window.label().to_owned(), id);
    let cancelled = Arc::new(AtomicBool::new(false));
    searches.lock().insert(key.clone(), cancelled.clone());
    let result = tauri::async_runtime::spawn_blocking(move || {
        search_folder(&folder, &query, &options, &cancelled, |files| {
            let _ = on_event.send(SearchEvent::Files { files });
        })
    })
    .await
    .map_err(|e| Error::new("EIO", e.to_string()));
    searches.lock().remove(&key);
    result?
}

#[tauri::command]
pub fn search_text_cancel<R: Runtime>(
    window: WebviewWindow<R>,
    searches: State<'_, Searches>,
    id: u32,
) {
    if let Some(cancelled) = searches.lock().remove(&(window.label().to_owned(), id)) {
        cancelled.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::globs::ExcludeSpec;
    use std::fs;

    fn query(pattern: &str) -> TextQuery {
        TextQuery {
            pattern: pattern.into(),
            is_reg_exp: false,
            is_case_sensitive: false,
            is_word_match: false,
        }
    }

    fn regex(pattern: &str) -> TextQuery {
        TextQuery {
            is_reg_exp: true,
            ..query(pattern)
        }
    }

    fn spans(q: &TextQuery, text: &str) -> Vec<(u32, u32, u32, u32)> {
        let matcher = Matcher::new(q).unwrap();
        search_text(&matcher, text.as_bytes(), 100)
            .into_iter()
            .map(|m| (m.line, m.column, m.end_line, m.end_column))
            .collect()
    }

    #[test]
    fn literal_text_ignores_case_unless_asked() {
        let text = "Foo foo\nfOO.bar";
        assert_eq!(
            spans(&query("foo"), text),
            vec![(0, 0, 0, 3), (0, 4, 0, 7), (1, 0, 1, 3)]
        );
        let exact = TextQuery {
            is_case_sensitive: true,
            ..query("foo")
        };
        assert_eq!(spans(&exact, text), vec![(0, 4, 0, 7)]);
        // Regex characters are literal.
        assert_eq!(spans(&query("o.b"), text), vec![(1, 2, 1, 5)]);
    }

    #[test]
    fn whole_words() {
        let q = TextQuery {
            is_word_match: true,
            ..query("foo")
        };
        assert_eq!(
            spans(&q, "foo food _foo foo_ (foo) éfoo"),
            vec![(0, 0, 0, 3), (0, 20, 0, 23)]
        );
        // A pattern that starts with a non-word character still works.
        let dash = TextQuery {
            is_word_match: true,
            ..query("-x")
        };
        assert_eq!(spans(&dash, "a -x b-xc"), vec![(0, 2, 0, 4)]);
    }

    // WB-7
    #[test]
    fn regex_lines_and_anchors() {
        let text = "let a = 1;\r\nlet bb = 22;\n";
        assert_eq!(
            spans(&regex(r"\d+;$"), text),
            vec![(0, 8, 0, 10), (1, 9, 1, 12)]
        );
        assert_eq!(
            spans(&regex(r"^let"), text),
            vec![(0, 0, 0, 3), (1, 0, 1, 3)]
        );
        // Without \n in the pattern, a match never spans lines.
        assert_eq!(spans(&regex(r"1;\s+let"), text), vec![]);
    }

    #[test]
    fn multiline_patterns() {
        let text = "one\r\ntwo\nthree";
        assert_eq!(spans(&regex(r"one\ntwo"), text), vec![(0, 0, 1, 3)]);
        assert_eq!(spans(&regex(r"o\n"), text), vec![(1, 2, 2, 0)]);
        // A literal search with a line break in it.
        assert_eq!(spans(&query("two\nth"), text), vec![(1, 0, 2, 2)]);
    }

    #[test]
    fn falls_back_to_pcre2() {
        // Lookbehind and backreferences are beyond the regex crate.
        assert_eq!(
            spans(&regex(r"(?<=\$)\w+"), "cost $total"),
            vec![(0, 6, 0, 11)]
        );
        assert_eq!(spans(&regex(r"(\w)\1"), "abba"), vec![(0, 1, 0, 3)]);
        let err = Matcher::new(&regex("a(b")).err().unwrap();
        assert!(
            err.message.starts_with("Regex parse error"),
            "{}",
            err.message
        );
    }

    #[test]
    fn columns_are_utf16() {
        assert_eq!(spans(&query("x"), "😀é x"), vec![(0, 4, 0, 5)]);
    }

    #[test]
    fn long_lines_are_shortened() {
        let line = format!("{}needle{}", "a".repeat(1000), "b".repeat(1000));
        let matcher = Matcher::new(&query("needle")).unwrap();
        let m = &search_text(&matcher, line.as_bytes(), 10)[0];
        assert_eq!(m.column, 1000);
        assert_eq!(m.preview.chars().count(), PREVIEW_CHARS);
        let at = (m.column - m.preview_column) as usize;
        assert_eq!(&m.preview[at..at + 6], "needle");
    }

    #[test]
    fn decodes_by_bom_and_skips_binary() {
        let utf16: Vec<u8> = [0xFF, 0xFE]
            .into_iter()
            .chain("hi".encode_utf16().flat_map(u16::to_le_bytes))
            .collect();
        assert_eq!(decode(&utf16, None).as_deref(), Some(&b"hi"[..]));
        assert!(decode(b"a\0b", None).is_none());
        let latin1 = decode(b"caf\xe9", encoding_rs::Encoding::for_label(b"latin1"));
        assert_eq!(latin1.as_deref(), Some("café".as_bytes()));
    }

    fn folder() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("src/deep")).unwrap();
        fs::create_dir_all(root.join("build")).unwrap();
        fs::create_dir_all(root.join("node_modules/x")).unwrap();
        fs::write(root.join(".gitignore"), "build/\n").unwrap();
        fs::write(root.join("src/a.ts"), "needle\nneedle\n").unwrap();
        fs::write(root.join("src/deep/b.css"), "needle").unwrap();
        fs::write(root.join("build/out.js"), "needle").unwrap();
        fs::write(root.join("node_modules/x/i.js"), "needle").unwrap();
        fs::write(root.join("readme.md"), "no match").unwrap();
        fs::write(root.join("bin.dat"), b"needle\0").unwrap();
        dir
    }

    fn options() -> SearchOptions {
        SearchOptions {
            walk: WalkOptions {
                excludes: vec![ExcludeSpec {
                    pattern: "**/node_modules".into(),
                    when: None,
                }],
                use_ignore_files: true,
                follow_symlinks: true,
                ..Default::default()
            },
            includes: vec![],
            skip: vec![],
            max_results: None,
            encoding: None,
        }
    }

    fn run(root: &Path, options: &SearchOptions) -> (Vec<String>, SearchSummary) {
        let files = Mutex::new(Vec::new());
        let summary = search_folder(
            root,
            &query("needle"),
            options,
            &AtomicBool::new(false),
            |batch| {
                for f in batch {
                    files
                        .lock()
                        .unwrap()
                        .push(relative(Path::new(&f.path), root).unwrap());
                }
            },
        )
        .unwrap();
        let mut files = files.into_inner().unwrap();
        files.sort();
        (files, summary)
    }

    // WB-7
    #[test]
    fn honours_ignore_files_excludes_and_includes() {
        let dir = folder();
        let (files, summary) = run(dir.path(), &options());
        assert_eq!(files, vec!["src/a.ts", "src/deep/b.css"]);
        assert!(!summary.limit_hit);

        let mut everything = options();
        everything.walk.use_ignore_files = false;
        everything.walk.excludes.clear();
        let (files, _) = run(dir.path(), &everything);
        assert_eq!(
            files,
            vec![
                "build/out.js",
                "node_modules/x/i.js",
                "src/a.ts",
                "src/deep/b.css"
            ]
        );

        let mut only_css = options();
        only_css.includes = vec!["**/*.css".into(), "**/*.css/**".into()];
        assert_eq!(run(dir.path(), &only_css).0, vec!["src/deep/b.css"]);

        let mut skip = options();
        skip.skip = vec![dir.path().join("src/a.ts")];
        assert_eq!(run(dir.path(), &skip).0, vec!["src/deep/b.css"]);
    }

    #[test]
    fn stops_at_the_limit() {
        let dir = folder();
        let mut limited = options();
        limited.max_results = Some(2);
        let found = AtomicUsize::new(0);
        let summary = search_folder(
            dir.path(),
            &query("needle"),
            &limited,
            &AtomicBool::new(false),
            |batch| {
                for f in batch {
                    found.fetch_add(f.matches.len(), Ordering::Relaxed);
                }
            },
        )
        .unwrap();
        assert_eq!(found.into_inner(), 2);
        assert!(summary.limit_hit);
    }

    #[test]
    fn cancelled_searches_stop() {
        let dir = folder();
        let summary = search_folder(
            dir.path(),
            &query("needle"),
            &options(),
            &AtomicBool::new(true),
            |_| panic!("no results once cancelled"),
        )
        .unwrap();
        assert!(summary.cancelled);
    }
}
