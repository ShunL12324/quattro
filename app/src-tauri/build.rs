fn main() {
    // the shown name, also read by the pages (app/src/text.ts) and the installer (windows/hooks.nsh)
    let file = std::fs::read_to_string("name.json").expect("name.json");
    let name = file.split('"').nth(3).expect("a name in name.json");
    println!("cargo:rerun-if-changed=name.json");
    println!("cargo:rustc-env=QUATTRO_SHOWN_NAME={name}");
    tauri_build::build()
}
