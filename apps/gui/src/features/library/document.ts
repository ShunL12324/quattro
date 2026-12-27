// Pure document metadata helpers shared by the library list and reader.
import i18n from "../../i18n";
import { type LibraryDoc } from "../../lib/api";
import { timeAgo } from "../../lib/format";

export const isMarkdown = (name: string) => /\.md$/i.test(name);
export const isImage = (name: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
export const folderOf = (name: string) => (name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "");

/** Who changed it last and when, as one line ("lead · 10分钟前"). */
export function changedText(doc: LibraryDoc) {
  const when = timeAgo(doc.updated_at) ?? "";
  return doc.by ? i18n.t("library:changedBy", { by: doc.by, when }) : i18n.t("library:changed", { when });
}
