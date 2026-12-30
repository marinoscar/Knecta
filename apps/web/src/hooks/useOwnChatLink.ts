import { useEffect, useState } from 'react';
import { getChatShareStatus } from '../services/api';

/**
 * Whether a chat of the person has a public link, asked only while `ask` is
 * true: when they cannot make one, "Share" stays for a link they can still
 * revoke (ACC.8, #1382). False while it loads and when it fails.
 */
export function useOwnChatLink(chatId: string | undefined, ask: boolean): boolean {
  const [linkedChat, setLinkedChat] = useState<string | null>(null);
  useEffect(() => {
    if (!chatId || !ask) return undefined;
    let live = true;
    getChatShareStatus(chatId)
      .then(() => live && setLinkedChat(chatId))
      .catch(() => live && setLinkedChat(null));
    return () => {
      live = false;
    };
  }, [chatId, ask]);
  return linkedChat !== null && linkedChat === chatId;
}
