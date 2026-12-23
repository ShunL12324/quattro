// `pnpm contract`: writes contract/contract.ts from core/src/contract.rs.
import { spawnSync } from "node:child_process";

const args = ["test", "-p", "quattro-core", "--features", "ts", "--test", "contract"];
process.exit(spawnSync("cargo", args, { stdio: "inherit", env: { ...process.env, UPDATE: "1" } }).status ?? 1);
