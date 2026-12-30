import { ForbiddenException } from '@nestjs/common';

export const PUBLIC_LINKS_DISABLED = 'PUBLIC_LINKS_DISABLED';

/** The one message of a public link that no longer opens, whatever the reason (ACC.8, #1382). */
export const SHARED_CHAT_UNAVAILABLE = 'This shared conversation is no longer available';

/** 403 on making a public link while `access.publicChatLinks.enabled` is off. */
export class PublicLinksDisabledException extends ForbiddenException {
  constructor() {
    super({ code: PUBLIC_LINKS_DISABLED, message: 'Public links to chats are switched off. An administrator can switch them on' });
  }
}
