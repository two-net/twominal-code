use std::path::Path;

fn main() {
    link_clang_runtime();
    embed_locales();
    tauri_build::build()
}

/// The languages of the interface, for `src/platform/l10n.rs`: every JSON file in
/// `src/locales` of the page. There need not be any.
fn embed_locales() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/locales");
    // A folder that is not there would have this run every time.
    let watched = if dir.is_dir() {
        dir.clone()
    } else {
        Path::new("build.rs").to_owned()
    };
    println!("cargo::rerun-if-changed={}", watched.display());
    let mut files: Vec<_> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "json")
        })
        .collect();
    files.sort();
    let entries: String = files
        .iter()
        .map(|path| {
            let tag = path.file_stem().unwrap_or_default().to_string_lossy();
            format!("    ({:?}, include_str!({:?})),\n", tag, path)
        })
        .collect();
    let out = std::env::var_os("OUT_DIR").expect("cargo sets OUT_DIR");
    std::fs::write(
        Path::new(&out).join("locales.rs"),
        format!("const LOCALES: &[(&str, &str)] = &[\n{entries}];\n"),
    )
    .expect("cannot write locales.rs");
}

/// PCRE2's JIT, compiled into the app, checks the macOS version with
/// `__builtin_available`, which calls `__isPlatformVersionAtLeast`. The
/// standard library defines it, but the release profile's LTO drops it, since
/// no Rust code uses it. Linking clang's own runtime library supplies it; the
/// linker takes it from there only when nothing else defines it.
fn link_clang_runtime() {
    let target = std::env::var("TARGET").unwrap_or_default();
    if !target.ends_with("apple-darwin") {
        return;
    }
    let output = std::process::Command::new("xcrun")
        .args(["clang", "--print-resource-dir"])
        .output();
    let Ok(output) = output else {
        println!("cargo::warning=cannot run xcrun clang to find clang's runtime library");
        return;
    };
    let resource_dir = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let dir = std::path::Path::new(&resource_dir)
        .join("lib")
        .join("darwin");
    if dir.join("libclang_rt.osx.a").is_file() {
        println!("cargo::rustc-link-search=native={}", dir.display());
        println!("cargo::rustc-link-lib=static=clang_rt.osx");
    } else {
        println!(
            "cargo::warning=clang's runtime library is not in {}",
            dir.display()
        );
    }
}
