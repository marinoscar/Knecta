import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { CHAT_LIST_COLLAPSED_KEY, useChatListPreference } from '../../../components/data-agent/chatListPreference';

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useChatListPreference', () => {
  it('shows the list by default and writes nothing until the toggle', () => {
    const { result } = renderHook(() => useChatListPreference());
    expect(result.current.chatListCollapsed).toBe(false);
    expect(window.localStorage.getItem(CHAT_LIST_COLLAPSED_KEY)).toBeNull();
  });

  it('persists each toggle', () => {
    const { result } = renderHook(() => useChatListPreference());
    act(() => result.current.toggleChatListCollapsed());
    expect(result.current.chatListCollapsed).toBe(true);
    expect(window.localStorage.getItem(CHAT_LIST_COLLAPSED_KEY)).toBe('true');
    act(() => result.current.toggleChatListCollapsed());
    expect(result.current.chatListCollapsed).toBe(false);
    expect(window.localStorage.getItem(CHAT_LIST_COLLAPSED_KEY)).toBe('false');
  });

  it('reads the stored choice', () => {
    window.localStorage.setItem(CHAT_LIST_COLLAPSED_KEY, 'true');
    const { result } = renderHook(() => useChatListPreference());
    expect(result.current.chatListCollapsed).toBe(true);
  });

  it('still works when storage refuses both reads and writes', () => {
    vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const { result } = renderHook(() => useChatListPreference());
    expect(result.current.chatListCollapsed).toBe(false);
    act(() => result.current.toggleChatListCollapsed());
    expect(result.current.chatListCollapsed).toBe(true);
  });
});
