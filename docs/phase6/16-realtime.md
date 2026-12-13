# Realtime updates

Open pages learn about changes by push instead of waiting for a poll.

**How it works.** Triggers (migration 028) on the work, review, team and access tables send
`NOTIFY wf_change, '<topic>'`. The topic is one of `work`, `reviews`, `design`, `teams`, `access`; the
notification holds no row, id or team. The API keeps one `LISTEN` connection (Supabase **Session**
pooler or direct, not the transaction pooler) and forwards topic names on `GET /api/events`
(Server-Sent Events, bearer token in the header). A page that receives a topic it cares about
refetches through the normal API, so role and team rules apply exactly as they do today. People
receive only the topics they may read (`access` only for platform admins).

**Why not Supabase Realtime.** It would expose table rows to the browser and need row-level security
policies that mirror the API's rules. This design cannot leak another team's data because no data is
sent. It also works the same for Cloudflare Access and Supabase sign-in, and needs nothing enabled in
the Supabase dashboard.

**Fallbacks.** Streams end after 10 minutes and reconnect with a fresh token (a removed person drops
off). If the stream or the database connection drops, pages poll every 15 s while it reconnects with
backoff, and after the gap every stream is told to refetch. While connected, a 60 s poll remains as a
safety net. A person may hold at most 8 streams. `audit.log` is not pushed (reading some pages writes
an audit row, which would loop); the audit page polls.

**Forms.** Pushes only refresh lists. An open task form keeps its own state.
