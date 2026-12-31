// Checks an updater signature the way installed apps do (minisign, as Tauri writes it), with the public
// key alone: no private key is needed to know whether a release will be accepted.
import { createHash, createPublicKey, verify } from "node:crypto";

const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");
const text = (base64) => Buffer.from(base64.trim(), "base64").toString("utf8").split("\n");

/**
 * Why `bytes` would be refused, or null. `signature` and `pubkey` as in latest.json and tauri.conf.json;
 * `names`: what the file may have been called when it was signed.
 */
export function signatureProblem({ bytes, signature, pubkey, names, version }) {
  const key = Buffer.from(text(pubkey)[1] ?? "", "base64");
  if (key.length !== 42) return "the app's public key is not readable";
  const [, line = "", comment = "", global = ""] = text(signature);
  const sig = Buffer.from(line, "base64");
  const prefix = "trusted comment: ";
  if (sig.length !== 74 || !comment.startsWith(prefix)) return "it is not an updater signature";
  if (!sig.subarray(2, 10).equals(key.subarray(2, 10))) return "it was made with another key than the app trusts";

  const publicKey = createPublicKey({
    key: Buffer.concat([SPKI_ED25519, key.subarray(10)]),
    format: "der",
    type: "spki",
  });
  const kind = sig.subarray(0, 2).toString("latin1");
  if (kind !== "ED" && kind !== "Ed") return "its kind is unknown";
  // "ED" signs the hash of the file, the older "Ed" the file itself
  const signed = kind === "ED" ? createHash("blake2b512").update(bytes).digest() : bytes;
  if (!verify(null, signed, publicKey, sig.subarray(10))) return "it does not belong to this file";

  const trusted = comment.slice(prefix.length).replace(/\r$/, "");
  const whole = Buffer.concat([sig.subarray(10), Buffer.from(trusted)]);
  if (!verify(null, whole, publicKey, Buffer.from(global, "base64"))) return "its comment was changed";
  const fact = (kind) =>
    trusted
      .split("\t")
      .find((f) => f.startsWith(`${kind}:`))
      ?.slice(kind.length + 1);
  const file = fact("file") ?? "";
  if (!names.includes(file)) return `it was made for ${file || "a file without a name"}`;
  // older signatures name the version only in the file's name
  if (fact("version") !== version && (fact("version") !== undefined || !file.includes(`_${version}_`)))
    return `it was not made for version ${version}`;
  return null;
}
