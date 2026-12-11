fn main() {
    link_clang_runtime();
    tauri_build::build()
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
