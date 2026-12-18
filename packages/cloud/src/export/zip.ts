/** Minimal streaming ZIP writer using the stored (uncompressed) method. */

const encoder = new TextEncoder();

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(ms: number): { time: number; date: number } {
  const date = new Date(ms);
  const year = Math.max(1980, date.getFullYear());
  const time =
    (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, date: day };
}

interface CentralEntry {
  name: Uint8Array;
  crc: number;
  size: number;
  offset: number;
  time: number;
  date: number;
  flags: number;
}

function writeU16(view: DataView, offset: number, value: number): void {
  view.setUint16(offset, value, true);
}

function writeU32(view: DataView, offset: number, value: number): void {
  view.setUint32(offset, value >>> 0, true);
}

export class ZipWriter {
  private readonly entries: CentralEntry[] = [];
  private offset = 0;
  private readonly now: number;

  constructor(
    private readonly emit: (chunk: Uint8Array) => void | Promise<void>,
    now = Date.now(),
  ) {
    this.now = now;
  }

  private async write(chunk: Uint8Array): Promise<void> {
    this.offset += chunk.length;
    await this.emit(chunk);
  }

  private localHeader(
    name: Uint8Array,
    time: number,
    date: number,
    flags: number,
    crc: number,
    size: number,
  ): Uint8Array {
    const header = new Uint8Array(30 + name.length);
    const view = new DataView(header.buffer);
    writeU32(view, 0, 0x04034b50);
    writeU16(view, 4, 20);
    writeU16(view, 6, flags);
    writeU16(view, 8, 0);
    writeU16(view, 10, time);
    writeU16(view, 12, date);
    writeU32(view, 14, crc);
    writeU32(view, 18, size);
    writeU32(view, 22, size);
    writeU16(view, 26, name.length);
    writeU16(view, 28, 0);
    header.set(name, 30);
    return header;
  }

  async addFile(name: string, content: string | Uint8Array): Promise<void> {
    const nameBytes = encoder.encode(name);
    const data = typeof content === "string" ? encoder.encode(content) : content;
    const crc = crc32(data);
    const { time, date } = dosDateTime(this.now);
    const offset = this.offset;
    await this.write(this.localHeader(nameBytes, time, date, 0x0800, crc, data.length));
    await this.write(data);
    this.entries.push({
      name: nameBytes,
      crc,
      size: data.length,
      offset,
      time,
      date,
      flags: 0x0800,
    });
  }

  /**
   * Starts an entry whose bytes arrive in chunks. CRC and sizes are emitted in
   * a trailing data descriptor so large paged files do not need buffering.
   */
  beginStream(name: string): {
    write: (text: string | Uint8Array) => Promise<void>;
    end: () => Promise<void>;
  } {
    const nameBytes = encoder.encode(name);
    const { time, date } = dosDateTime(this.now);
    const offset = this.offset;
    const header = this.localHeader(nameBytes, time, date, 0x0808, 0, 0);
    let started = false;
    let crc = 0xffffffff;
    let size = 0;
    let ended = false;
    return {
      write: async (text: string | Uint8Array) => {
        if (ended) throw new Error("zip entry already ended");
        if (!started) {
          started = true;
          await this.write(header);
        }
        const data = typeof text === "string" ? encoder.encode(text) : text;
        if (data.length === 0) return;
        for (let i = 0; i < data.length; i += 1) {
          crc = CRC_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
        }
        size += data.length;
        await this.write(data);
      },
      end: async () => {
        if (ended) return;
        ended = true;
        if (!started) {
          started = true;
          await this.write(header);
        }
        const finalCrc = (crc ^ 0xffffffff) >>> 0;
        const descriptor = new Uint8Array(16);
        const view = new DataView(descriptor.buffer);
        writeU32(view, 0, 0x08074b50);
        writeU32(view, 4, finalCrc);
        writeU32(view, 8, size);
        writeU32(view, 12, size);
        await this.write(descriptor);
        this.entries.push({
          name: nameBytes,
          crc: finalCrc,
          size,
          offset,
          time,
          date,
          flags: 0x0808,
        });
      },
    };
  }

  async finish(): Promise<void> {
    const centralOffset = this.offset;
    let centralSize = 0;
    for (const entry of this.entries) {
      const header = new Uint8Array(46 + entry.name.length);
      const view = new DataView(header.buffer);
      writeU32(view, 0, 0x02014b50);
      writeU16(view, 4, 20);
      writeU16(view, 6, 20);
      writeU16(view, 8, entry.flags);
      writeU16(view, 10, 0);
      writeU16(view, 12, entry.time);
      writeU16(view, 14, entry.date);
      writeU32(view, 16, entry.crc);
      writeU32(view, 20, entry.size);
      writeU32(view, 24, entry.size);
      writeU16(view, 28, entry.name.length);
      writeU16(view, 30, 0);
      writeU16(view, 32, 0);
      writeU16(view, 34, 0);
      writeU16(view, 36, 0);
      writeU32(view, 38, 0);
      writeU32(view, 42, entry.offset);
      header.set(entry.name, 46);
      await this.write(header);
      centralSize += header.length;
    }
    const end = new Uint8Array(22);
    const view = new DataView(end.buffer);
    writeU32(view, 0, 0x06054b50);
    writeU16(view, 4, 0);
    writeU16(view, 6, 0);
    writeU16(view, 8, this.entries.length);
    writeU16(view, 10, this.entries.length);
    writeU32(view, 12, centralSize);
    writeU32(view, 16, centralOffset);
    writeU16(view, 20, 0);
    await this.write(end);
  }
}
