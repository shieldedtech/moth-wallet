fn main() {
    let a: Vec<String> = std::env::args().collect();
    let pp = std::ffi::CString::new(a[1].clone()).unwrap();
    let web = std::ffi::CString::new(a[2].clone()).unwrap();
    // The page below is served from http://127.0.0.1:8765; let it call the prover.
    // SAFETY: no other thread has started yet.
    unsafe { std::env::set_var("MOTH_PROVER_DEV_ORIGIN", "http://127.0.0.1:8765") };
    // Optional third and fourth arguments: prover port (default 6300) and workers (default 2,
    // as the apps use), so the harness can run beside another server and be sized for a desktop.
    let port: u16 = a.get(3).and_then(|p| p.parse().ok()).unwrap_or(6300);
    let workers: u32 = a.get(4).and_then(|w| w.parse().ok()).unwrap_or(2);
    let prover = moth_native::mn_prover_start(pp.as_ptr(), port, workers);
    let stat = moth_native::mn_static_start(web.as_ptr(), 8765);
    println!("prover {prover} static {stat}");
    // Until killed: an hour-long sleep ended benchmarks part-way through.
    loop {
        std::thread::sleep(std::time::Duration::from_secs(3600));
    }
}
