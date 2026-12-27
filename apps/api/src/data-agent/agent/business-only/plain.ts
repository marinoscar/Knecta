/**
 * Text of the business model as plain words (#1232). A chat and a share link
 * show an answer as Markdown, so an image or a link inside a definition would
 * load or lead to an address its author chose.
 */
const INLINE = /!?\[([^[\]]*)\]\([^()]*(?:\([^()]*\)[^()]*)*\)/g;
const REFERENCE = /!?\[([^[\]]*)\]\[[^[\]]*\]/g;
/** Links inside links are undone this many times; the brackets that are left are parted. */
const PASSES = 4;

/** The words of a text on one line, without images, links, HTML and web addresses that would become a link. */
export function plain(text: string): string {
  let out = text.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < PASSES; i++) out = out.replace(INLINE, '$1').replace(REFERENCE, '$1');
  return out
    .replace(/\](?=[([:])/g, '] ')
    .replace(/<(?=[a-z/!?])/gi, '< ')
    .replace(/&(?=#?\w+;)/g, '& ')
    .replace(/(?:[a-z][a-z0-9+.-]{0,30}:\/\/+|www\.)+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}
