//! The desktop app; all of it is in the library beside this file (lib.rs).
// A release build opens no console window on Windows. Do not remove.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![expect(unused_crate_dependencies, reason = "the library uses them; this file only starts it")]

fn main() {
    quattro_gui_lib::run();
}
