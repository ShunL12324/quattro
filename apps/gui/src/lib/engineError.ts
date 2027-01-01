import i18n from "i18next";

/** Why an engine cannot be used, in the app's language where it is one of the two known reasons (nobody is signed in,
 *  the program is not there). The command to type stays as the engine gave it; any other text is the engine's own. */
export function engineErrorText(error: string): string {
  const program = /^starting (\S+) \(is it installed and on PATH\?\)/.exec(error)?.[1];
  if (program) return i18n.t("settings:engines.notFound", { program });
  if (
    error.length > 200 ||
    !/\bnot (signed|logged) in\b|\b(authentication|sign-?in|log-?in) (is )?required\b/i.test(error)
  )
    return error;
  const named = /`([^`]+)`|\brun\s+((?:[\w.-]+\s+)*?\/?login)\b/i.exec(error);
  const command = named?.[1] ?? named?.[2];
  return command ? i18n.t("settings:engines.signInWith", { command }) : i18n.t("settings:engines.signedOut");
}
