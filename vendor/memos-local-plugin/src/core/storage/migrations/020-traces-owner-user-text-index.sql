-- Index the owner's traces by text, so a read of the traces whose text starts
-- with a prefix (`TraceListFilter.userTextPrefix`, which lists an owner's
-- learned procedures) seeks a range instead of scanning every trace of the
-- owner. The filter is a `user_text` range that this index serves; on an
-- account with ~51k traces the read drops from ~2.4s cold to ~2ms. The index
-- adds about 6 MB at that size.

CREATE INDEX IF NOT EXISTS idx_traces_owner_user_text ON traces(owner_agent_kind, owner_profile_id, user_text);
