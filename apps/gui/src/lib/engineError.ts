import i18n from "i18next";

/** What only the boss can repair after a failed turn. */
export type RepairKind = "missing" | "certificate" | "usage" | "signIn";

/** Nobody is signed in, as the engines put it. */
const SIGNED_OUT = /\bnot (signed|logged) in\b|\b(authentication|sign-?in|log-?in) (is )?required\b/i;

/** The words the daemon knows for what no later try gets past (`STAYS` in crates/quattro/src/engine/passing.rs). */
const STAYS: [RepairKind, RegExp][] = [
  // (`starting claude (is Claude Code installed and on PATH?)`, the same of every engine)
  ["missing", /^starting .+ \(is .+ installed and on PATH\?\)/],
  ["certificate", /certificate/i],
  // (before the sign-in: an engine may offer another account for it)
  ["usage", /usage limit/i],
  ["signIn", new RegExp(`${SIGNED_OUT.source}|sign[- ]in|log[- ]in|/login|authenticat|unauthorized|api key`, "i")],
];

/** Which of them an engine's error is; undefined for any other. */
export const repairKind = (error: string): RepairKind | undefined => STAYS.find(([, said]) => said.test(error))?.[0];

/** Why an engine cannot be used, in the app's language where it is one of the two known reasons (nobody is signed in,
 *  the program is not there). The command to type stays as the engine gave it; any other text is the engine's own. */
export function engineErrorText(error: string): string {
  const program = /^starting (\S+) \(is it installed and on PATH\?\)/.exec(error)?.[1];
  if (program) return i18n.t("settings:engines.notFound", { program });
  if (error.length > 200 || !SIGNED_OUT.test(error)) return error;
  const named = /`([^`]+)`|\brun\s+((?:[\w.-]+\s+)*?\/?login)\b/i.exec(error);
  const command = named?.[1] ?? named?.[2];
  return command ? i18n.t("settings:engines.signInWith", { command }) : i18n.t("settings:engines.signedOut");
}
