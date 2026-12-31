// File limits: an oversized file is refused before it is parsed; a sheet that claims a huge range
// is read only up to its last real cell.
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { decodeText } from "./decode";
import { checkFileSize, FileTooLargeError, MAX_FILE_BYTES, unpackedSize } from "./limits";
import { parseCsv, parseXlsx } from "./tables";

describe("file limits", () => {
  it("refuses a file over the size limit", () => {
    expect(() => decodeText(new Uint8Array(MAX_FILE_BYTES + 1))).toThrow(FileTooLargeError);
  });

  /** A zip's list of files with one file of the given size: its entry, then the end record. No content. */
  const zipOf = (size: number, zip64?: number): Uint8Array => {
    const extra = zip64 === undefined ? 0 : 12;
    const v = new DataView(new ArrayBuffer(4 + 46 + 5 + extra + 22));
    v.setUint32(0, 0x04034b50, true);
    v.setUint32(4, 0x02014b50, true);
    v.setUint32(4 + 24, size, true);
    v.setUint16(4 + 28, 5, true); // the name's length
    v.setUint16(4 + 30, extra, true);
    if (zip64 !== undefined) {
      v.setUint16(4 + 46 + 5, 1, true);
      v.setUint16(4 + 46 + 5 + 2, 8, true);
      v.setUint32(4 + 46 + 5 + 4, zip64, true);
    }
    v.setUint32(4 + 46 + 5 + extra, 0x06054b50, true);
    v.setUint32(4 + 46 + 5 + extra + 16, 4, true); // where the list starts
    return new Uint8Array(v.buffer);
  };

  it("refuses a small packed file that is too large when unpacked", () => {
    const mb = 1024 * 1024;
    expect(() => parseXlsx(zipOf(333 * mb))).toThrow("file too large: 333 MB, the limit is 200 MB");
    expect(() => checkFileSize(zipOf(200 * mb))).not.toThrow();
    // a size written the ZIP64 way
    expect(unpackedSize(zipOf(0xffffffff, 3 * mb))).toBe(3 * mb);
    expect(() => checkFileSize(zipOf(0xffffffff, 333 * mb))).toThrow(FileTooLargeError);
  });

  it("reads the unpacked size of a real workbook, and none for text", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["date"], ["2024-01-01"]]), "s");
    const write = (compression: boolean) => new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx", compression }) as ArrayBuffer);
    expect(unpackedSize(write(true))).toBe(unpackedSize(write(false)));
    expect(unpackedSize(write(true))).toBeGreaterThan(write(true).length);
    expect(unpackedSize(new TextEncoder().encode("date;amount\n2024-01-01;5\n"))).toBe(0);
  });

  it("cuts a CSV at the row and column limits, and says how many rows", () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => `2024-01-01;${i}`).join("\n");
    const over = parseCsv(`date;amount\n${rows(12)}\n\n`, { delimiter: ";", maxRows: 10 });
    expect(over.rows).toHaveLength(10);
    expect(over.cut).toEqual({ kept: 10, dropped: 2 });
    expect(parseCsv(`date;amount\n${rows(10)}\n\n`, { delimiter: ";", maxRows: 10 }).cut).toBeUndefined();
    expect(parseCsv(`date;amount\n${rows(200_001)}`, { delimiter: ";" }).cut).toEqual({ kept: 200_000, dropped: 1 });
    const wide = Array.from({ length: 201 }, (_, i) => `c${i}`).join(";");
    expect(parseCsv(`${wide}\n${wide}`, { delimiter: ";" }).headers).toHaveLength(200);
  });

  it("reads a sheet only up to its last real cell, not the range it claims", () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ["date", "amount"],
      ["2024-01-01", "5"],
    ]);
    // claims 50 columns and 5 000 rows; the writer fills the claimed range with empty cells
    ws["!ref"] = "A1:AX5000";
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "s");
    const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
    const t = parseXlsx(bytes);
    expect(t.headers).toEqual(["date", "amount"]);
    expect(t.rows).toEqual([["2024-01-01", "5"]]);
  });

  // synthetic rows; a small limit stands in for MAX_SHEET_ROWS
  const sheetBytes = (dataRows: number): Uint8Array => {
    const aoa = [
      ["date", "amount"],
      ...Array.from({ length: dataRows }, (_, i) => [`2024-01-${String((i % 28) + 1).padStart(2, "0")}`, String(i)]),
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), "s");
    return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
  };

  it("reports the kept and dropped rows when a sheet is over the row limit", () => {
    const t = parseXlsx(sheetBytes(12), { maxRows: 10 });
    expect(t.rows).toHaveLength(10);
    expect(t.cut).toEqual({ kept: 10, dropped: 2 });
  });

  it("reports no cut for a sheet at the row limit", () => {
    const t = parseXlsx(sheetBytes(10), { maxRows: 10 });
    expect(t.rows).toHaveLength(10);
    expect(t.cut).toBeUndefined();
  });

  const sheetBytesFrom = (aoa: string[][], ref: string): Uint8Array => {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!ref"] = ref;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "s");
    return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
  };

  it("counts the cut in absolute sheet rows when the sheet starts below row 1", () => {
    // header in row 3, data in rows 4-15 (12 data rows); the limit keeps sheet rows 1-11
    const aoa: string[][] = [[], [], ["date", "amount"], ...Array.from({ length: 12 }, (_, i) => ["2024-01-01", String(i)])];
    const t = parseXlsx(sheetBytesFrom(aoa, "A3:B15"), { maxRows: 10 });
    expect(t.rows).toHaveLength(8);
    expect(t.cut).toEqual({ kept: 8, dropped: 4 });
  });

  it("reports a cut when the row at the limit is blank and data follows", () => {
    // header row 1, data rows 2-10, blank row 11, data rows 12-13; the limit keeps sheet rows 1-11
    const aoa: string[][] = [
      ["date", "amount"],
      ...Array.from({ length: 9 }, (_, i) => ["2024-01-01", String(i)]),
      [],
      ["2024-02-01", "1"],
      ["2024-02-02", "2"],
    ];
    const t = parseXlsx(sheetBytesFrom(aoa, "A1:B13"), { maxRows: 10 });
    expect(t.rows).toHaveLength(9);
    expect(t.cut).toEqual({ kept: 9, dropped: 2 });
  });
});
