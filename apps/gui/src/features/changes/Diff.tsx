// A unified diff, line by line (additions, removals, hunk headers, file headers).
import { useTranslation } from "react-i18next";

export function Diff({ text }: { text: string }) {
  const { t } = useTranslation("changes");
  if (!text.trim()) return <div className="diff-empty">{t("noDiff")}</div>;
  return (
    <pre className="diff">
      {text.split("\n").map((line, i) => {
        const kind = /^(\+\+\+|---|diff |index |new file|deleted file|similarity|rename )/.test(line)
          ? "meta"
          : line.startsWith("@@")
            ? "hunk"
            : line.startsWith("+")
              ? "add"
              : line.startsWith("-")
                ? "del"
                : "ctx";
        return (
          <span key={i} className={`diff-line diff-line--${kind}`}>
            {line || " "}
            {"\n"}
          </span>
        );
      })}
    </pre>
  );
}
