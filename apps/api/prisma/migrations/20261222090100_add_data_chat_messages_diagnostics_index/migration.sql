-- Administrator diagnostics list (DIAG.4): assistant messages of an ontology's chats in a time range
CREATE INDEX IF NOT EXISTS "data_chat_messages_chat_id_role_created_at_idx" ON "data_chat_messages"("chat_id", "role", "created_at");
