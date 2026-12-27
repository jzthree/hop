/**
 * The last `max` characters of a stream, as the chunks they came in.
 *
 * A program that prints in small pieces leaves tens of thousands of chunks in
 * a full buffer, and dropping the oldest with Array.shift() moves all the rest
 * each time: 70% of the host's work on 2026-12-27. The oldest are stepped over
 * here, and the array is cut once half of it is stepped over.
 */
export class ChunkRing {
  private chunks: string[] = [];
  private head = 0;
  /** Characters held. */
  size = 0;
  /** Characters dropped from the front since the start. */
  dropped = 0;

  constructor(private readonly max: number, first = "") {
    if (first) this.push(first);
  }

  push(data: string) {
    if (!data) return;
    this.chunks.push(data);
    this.size += data.length;
    // Whole chunks, while what is left still fills the buffer.
    while (this.chunks.length - this.head > 1 && this.size - this.chunks[this.head].length >= this.max) {
      const n = this.chunks[this.head].length;
      this.size -= n;
      this.dropped += n;
      this.chunks[this.head++] = ""; // let its text go now
    }
    if (this.head > 1024 && this.head * 2 > this.chunks.length) {
      this.chunks = this.chunks.slice(this.head);
      this.head = 0;
    }
    // A single chunk larger than the whole buffer (giant seed/paste): slice once.
    if (this.chunks.length - this.head === 1 && this.size > this.max) {
      const only = this.chunks[this.head].slice(-this.max);
      this.dropped += this.size - only.length;
      this.chunks = [only];
      this.head = 0;
      this.size = only.length;
    }
  }

  /** At most the last `n` characters; the rest is never flattened. */
  tail(n: number): string {
    if (this.size === 0 || n <= 0) return "";
    const cap = Math.min(n, this.size);
    let i = this.chunks.length;
    for (let got = 0; i > this.head && got < cap; ) got += this.chunks[--i].length;
    const joined = this.chunks.slice(i).join("");
    return joined.length > cap ? joined.slice(joined.length - cap) : joined;
  }
}
