// Limits on what one source file may hold, so a broken or crafted file cannot freeze the tab: every
// file is read on the page's own thread. Bank and broker exports are far below them.

export const MAX_FILE_BYTES = 50 * 1024 * 1024;
/** An .xlsx file is a zip: this is the limit for what is inside it. */
export const MAX_UNPACKED_BYTES = 200 * 1024 * 1024;
export const MAX_SHEET_ROWS = 200_000;
export const MAX_SHEET_COLUMNS = 200;

export class FileTooLargeError extends Error {
  constructor(bytes: number, limit: number) {
    super(`file too large: ${Math.round(bytes / 1024 / 1024)} MB, the limit is ${limit / 1024 / 1024} MB`);
  }
}

/** The size of a zip's files when unpacked, as its list of files states it; 0 for a file that is no zip. */
export function unpackedSize(bytes: Uint8Array): number {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 22 || v.getUint32(0, true) !== 0x04034b50) return 0;
  // the end record, at the end of the file, says where the list starts
  let end = bytes.length - 22;
  while (end > 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  let total = 0;
  let at = v.getUint32(end + 16, true);
  while (at + 46 <= bytes.length && v.getUint32(at, true) === 0x02014b50) {
    const extra = at + 46 + v.getUint16(at + 28, true);
    const size = v.getUint32(at + 24, true);
    // all ones: the size is in the ZIP64 field after the name (some export tools write every file so)
    total += size === 0xffffffff && extra + 8 <= bytes.length ? v.getUint32(extra + 4, true) : size;
    at = extra + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  return total;
}

/** Throws FileTooLargeError for a file over the size limit, packed or unpacked. */
export function checkFileSize(bytes: Uint8Array): void {
  if (bytes.length > MAX_FILE_BYTES) throw new FileTooLargeError(bytes.length, MAX_FILE_BYTES);
  const unpacked = unpackedSize(bytes);
  if (unpacked > MAX_UNPACKED_BYTES) throw new FileTooLargeError(unpacked, MAX_UNPACKED_BYTES);
}
