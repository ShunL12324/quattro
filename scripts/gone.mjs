import { setTimeout as sleep } from "node:timers/promises";

/**
 * For tests: whether a stopped process is gone, given up to `limit` ms. Outside Windows a killed
 * child stays listed until Node has taken note of its end, which it does only between two steps.
 */
export async function gone(pid, limit = 5000) {
  const end = Date.now() + limit;
  while (Date.now() < end) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await sleep(20);
  }
  return false;
}
