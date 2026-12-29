const TOO_LONG =
  /context[ _]length[ _]exceeded|maximum context length|prompt is too long|input is too long|exceeds? (?:the )?(?:model'?s? )?context (?:window|limit|length)|request_too_large|max(?:imum)? tokens of \d+ exceeded/i;

/** A provider's words, or its code, for a prompt over the size of the model. */
export function isPromptTooLongText(text: string): boolean {
  return TOO_LONG.test(text);
}
