// A unified diff, line by line (additions, removals, hunk headers, file headers).
export function Diff({ text }: { text: string }) {
  if (!text.trim()) return <div className="diff-empty">没有差异</div>;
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
