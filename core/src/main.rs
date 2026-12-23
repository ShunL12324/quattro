fn main() -> std::process::ExitCode {
    match quattro_core::cli::main() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("quattro: {e:#}");
            std::process::ExitCode::FAILURE
        }
    }
}
