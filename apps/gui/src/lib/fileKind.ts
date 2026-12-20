// What kind of file a name is, by its extension: the glyph and the tone it is drawn in (KindIcon).

export type FileKind = "folder" | "code" | "doc" | "config" | "image" | "video" | "archive" | "other";

export const isImageFile = (name: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
/** Video formats the daemon serves inline with HTTP Range (#card-870). */
export const isVideoFile = (name: string) => /\.(mp4|m4v|webm|mov)$/i.test(name);

const KINDS: [FileKind, RegExp][] = [
  ["image", /^(png|jpe?g|gif|webp|bmp|svg|ico|avif|heic|tiff?)$/],
  ["video", /^(mp4|m4v|webm|mov|mkv|avi|ogv)$/],
  [
    "code",
    /^(tsx?|jsx?|mjs|cjs|rs|py|go|java|kt|swift|c|h|cc|cpp|hpp|cs|rb|php|lua|dart|scala|css|scss|less|html?|vue|svelte|sql|sh|bash|zsh|ps1|bat|cmd)$/,
  ],
  ["doc", /^(md|mdx|txt|rst|pdf|docx?|rtf|odt|pptx?|xlsx?)$/],
  [
    "config",
    /^(json|jsonc|toml|ya?ml|ini|cfg|conf|env|lock|xml|csv|tsv|plist|properties|editorconfig|gitignore|gitattributes)$/,
  ],
  ["archive", /^(zip|tar|gz|tgz|bz2|xz|7z|rar|zst|dmg|iso|msi|exe|deb|rpm|whl|jar)$/],
];

/** The extension (lower case) or, for a dotfile like `.gitignore`, its name. */
const ext = (name: string) => {
  const base = name.split("/").pop() ?? name;
  const at = base.lastIndexOf(".");
  return at > 0 ? base.slice(at + 1).toLowerCase() : at === 0 ? base.slice(1).toLowerCase() : "";
};

export function fileKind(name: string, dir = false): FileKind {
  if (dir) return "folder";
  const e = ext(name);
  return KINDS.find(([, re]) => re.test(e))?.[0] ?? "other";
}

/** The glyph a kind is drawn with. */
export function kindIcon(kind: FileKind, open = false) {
  switch (kind) {
    case "folder":
      return open ? "folder-open" : "folder";
    case "code":
      return "code";
    case "doc":
      return "book";
    case "config":
      return "gear";
    case "image":
      return "image";
    case "video":
      return "video";
    case "archive":
      return "archive";
    default:
      return "file";
  }
}
