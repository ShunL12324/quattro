// Attachments under a message: image previews and file chips.

import { Icon } from "../../design";
import { fileName } from "../../lib/format";
const isImage = (p: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(p);

export function Files({ paths }: { paths: string[] }) {
  if (!paths.length) return null;
  return (
    <div className="bubble-files">
      {paths.map((p) => (
        <span className="att" key={p} title={p}>
          <span className="att-thumb">
            <Icon name={isImage(p) ? "image" : "file"} size={14} />
          </span>
          <span className="att-name">{fileName(p)}</span>
        </span>
      ))}
    </div>
  );
}
