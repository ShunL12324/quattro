// A file's glyph in its kind's tone (design/css/files.css .kind, tokens --kind-*): folders, source code,
// documents, configuration, pictures, archives and the rest each read at a glance, as in 「银雕」.
import { Icon, type IconSize } from "../design";
import { type FileKind, fileKind, kindIcon } from "../lib/fileKind";

export function KindIcon({
  name,
  dir = false,
  open = false,
  size,
  kind,
}: {
  name: string;
  dir?: boolean;
  /** A folder shown open. */
  open?: boolean;
  size?: IconSize;
  /** The kind when it is known otherwise (a library document); else from the name. */
  kind?: FileKind;
}) {
  const k = kind ?? fileKind(name, dir);
  return (
    <span className="kind" data-kind={k}>
      <Icon name={kindIcon(k, open)} size={size} />
    </span>
  );
}
