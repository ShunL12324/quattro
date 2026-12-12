// Putting files into a group's library: one from this computer, or a chat attachment (which may be
// on a paired computer: its bytes come through the local daemon, then go to that group's library).
import { type Api, ApiError } from "./api";
import { fileName } from "./format";

/** A file as a new library document under its own name. A Markdown file needs a summary: its name
 *  until someone writes a better one. */
export function addToLibrary(api: Api, groupId: number, name: string, file: Blob) {
  const md = /\.md$/i.test(name);
  return api.libraryWrite(groupId, name, file, { mode: "add", ...(md ? { summary: name.replace(/\.md$/i, "") } : {}) });
}

/** A message's attachments into the group's library (each change shows in the chat). */
export async function saveToLibrary(api: Api, groupId: number, paths: string[]) {
  for (const p of paths) {
    const res = await fetch(api.attachmentUrl(groupId, p));
    if (!res.ok) throw ApiError.from(await res.text());
    await addToLibrary(api, groupId, fileName(p), await res.blob());
  }
}
