/** A document's text without its frontmatter (summary, by): the page shows those itself. */
export const withoutFrontmatter = (text: string) =>
  text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "").trimStart();
