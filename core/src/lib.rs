//! Quattro's core: posts, their members' work and everything that must go on while no window is open.
//! Dependencies only point down: entries (api, cli) → flow → schedule → engine, prompt → store → model.

pub mod contract;
