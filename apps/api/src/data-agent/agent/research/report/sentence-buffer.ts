/**
 * Streams the report text sentence by sentence (DA4.14, #347): the model's
 * deltas are held until a sentence or line ends, then sent with their slot
 * ids replaced. A slot id is never shown raw, even when it arrives split over
 * several deltas.
 */

/** A sentence ends at `.`, `!` or `?` followed by white space, or at a line break. */
const BOUNDARY = /[.!?](?=\s)|\n/g;

export class SentenceBuffer {
  private pending = '';

  constructor(private readonly place: (text: string) => string) {}

  /** Adds a delta; returns the text ready to send (placed), or '' while a sentence is open. */
  push(delta: string): string {
    this.pending += delta ?? '';
    let cut = -1;
    for (const m of this.pending.matchAll(BOUNDARY)) cut = m.index! + m[0].length;
    if (cut <= 0) return '';
    let ready = this.pending.slice(0, cut);
    // A slot id still open at the cut waits for its closing braces
    const open = ready.lastIndexOf('{{');
    if (open >= 0 && ready.indexOf('}}', open) < 0) {
      ready = ready.slice(0, open);
      cut = open;
    }
    // A single brace at the end may start a slot id
    if (ready.endsWith('{')) {
      ready = ready.slice(0, -1);
      cut -= 1;
    }
    if (!ready) return '';
    this.pending = this.pending.slice(cut);
    return this.place(ready);
  }

  /** The rest, placed (end of the stream). */
  flush(): string {
    const rest = this.pending;
    this.pending = '';
    return rest ? this.place(rest) : '';
  }
}
