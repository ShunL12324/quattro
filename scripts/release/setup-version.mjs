// The version a Windows installer carries inside, whatever its file is called.

const RESOURCES = 2; // place in the header's list of tables
const VERSION_INFO = 16; // type of resource
const FIXED = Buffer.from([0xbd, 0x04, 0xef, 0xfe]); // starts the part with the numbers

/** The product version of a Windows program as `A.B.C.D`, or null when these bytes have none. */
export function productVersion(bytes) {
  try {
    const pe = bytes.readUInt32LE(0x3c);
    if (bytes.toString("latin1", 0, 2) !== "MZ" || bytes.toString("latin1", pe, pe + 4) !== "PE\0\0") return null;
    const header = pe + 24;
    const tables = header + (bytes.readUInt16LE(header) === 0x20b ? 112 : 96);
    const sections = header + bytes.readUInt16LE(pe + 20);
    /** Where in the file something is that has this address in memory. */
    const inFile = (address) => {
      for (let i = 0; i < bytes.readUInt16LE(pe + 6); i++) {
        const [size, start, rawSize, raw] = [8, 12, 16, 20].map((at) => bytes.readUInt32LE(sections + i * 40 + at));
        if (address >= start && address < start + Math.max(size, rawSize)) return raw + address - start;
      }
      throw new RangeError("no such address");
    };
    const root = inFile(bytes.readUInt32LE(tables + RESOURCES * 8));
    // type, then name, then language: each a folder of (id, offset) pairs
    const entries = (folder) => {
      const count = bytes.readUInt16LE(folder + 12) + bytes.readUInt16LE(folder + 14);
      return Array.from({ length: count }, (_, i) => ({
        id: bytes.readUInt32LE(folder + 16 + i * 8),
        at: root + (bytes.readUInt32LE(folder + 20 + i * 8) & 0x7fffffff),
      }));
    };
    const type = entries(root).find((e) => e.id === VERSION_INFO);
    if (!type) return null;
    const about = entries(entries(type.at)[0].at)[0].at;
    const start = inFile(bytes.readUInt32LE(about));
    const info = bytes.subarray(start, start + bytes.readUInt32LE(about + 4));
    const fixed = info.indexOf(FIXED);
    if (fixed < 0) return null;
    return [18, 16, 22, 20].map((at) => info.readUInt16LE(fixed + at)).join(".");
  } catch (e) {
    if (e instanceof RangeError || e instanceof TypeError) return null; // cut off, or not a program
    throw e;
  }
}
