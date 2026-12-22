import { useCallback, useState } from 'react';

/** Where the choice to hide the chat list beside a chat is kept, per browser. */
export const CHAT_LIST_COLLAPSED_KEY = 'knecta.dataAgent.chatListCollapsed';

function readStored(): boolean {
  try {
    return window.localStorage.getItem(CHAT_LIST_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

/**
 * Whether the chat list beside a chat (`/agent/:id`, from `md` up) is hidden.
 * Absent means shown, and a default is never written back, so a later change
 * to the default reaches everyone who never touched the toggle.
 */
export function useChatListPreference(): { chatListCollapsed: boolean; toggleChatListCollapsed: () => void } {
  const [chatListCollapsed, setChatListCollapsed] = useState(readStored);
  const toggleChatListCollapsed = useCallback(() => {
    setChatListCollapsed((previous) => {
      const next = !previous;
      try {
        window.localStorage.setItem(CHAT_LIST_COLLAPSED_KEY, String(next));
      } catch {
        // Storage refused (private mode, quota): the choice still holds for this session.
      }
      return next;
    });
  }, []);
  return { chatListCollapsed, toggleChatListCollapsed };
}
