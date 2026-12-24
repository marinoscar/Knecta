/** Text files as parts of a generation context (#643). They are read in the browser; no file is uploaded. */

export const CONTEXT_FILE_EXTENSIONS = ['.md', '.txt', '.csv', '.yaml', '.yml', '.json'];
/** The transport limit of the routes that carry a context: a larger file can never be sent. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;

const bytesOf = (file: File): Promise<ArrayBuffer> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });

/** The text of a file, or the sentence that says why it cannot be used. */
export async function readContextFile(file: File): Promise<{ text: string } | { refused: string }> {
  const name = file.name;
  if (!CONTEXT_FILE_EXTENSIONS.some((e) => name.toLowerCase().endsWith(e))) {
    return { refused: `${name} was not added: only text files can be (${CONTEXT_FILE_EXTENSIONS.join(', ')}).` };
  }
  if (file.size > MAX_FILE_BYTES) return { refused: `${name} was not added: it is larger than the 20 MB one request can carry.` };
  let text: string;
  try {
    const bytes = new Uint8Array(await bytesOf(file));
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return { refused: `${name} was not added: it is not a text file in UTF-8. Save it as UTF-8 text, then add it again.` };
    }
  } catch {
    return { refused: `${name} was not added: the browser could not read it.` };
  }
  if (text.includes('\u0000')) return { refused: `${name} was not added: it is a binary file, not text.` };
  if (!/\S/.test(text)) return { refused: `${name} was not added: it is empty.` };
  return { text };
}
