//! Gives the program's main thread on Windows the stack it has on macOS (8 MB, not 1): in a debug
//! build, reading the command line alone takes more than 1 MB.

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_ENV").is_ok_and(|e| e == "msvc") {
        println!("cargo:rustc-link-arg-bins=/STACK:8388608");
    }
}
