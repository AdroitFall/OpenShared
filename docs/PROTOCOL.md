# Protocol

OpenShared uses one JSON protocol over a WebSocket. The plugin is always the client; the relay is always the server. Protocol version: `1`.

## Connect

```text
ws(s)://<host>/ws
```

The server allows 5 seconds (configurable) to send `hello`. No operation is accepted before authentication.

### Client → server

```json
{
  "t": "hello",
  "protocol": 1,
  "space": "default",
  "peer": { "id": "peer_ab12...", "name": "desk", "version": "0.1.0" },
  "token": "shared-token"
}
```

`Authorization: Bearer <token>` is also accepted instead of `token`.

The server validates the token, protocol, space name, and room allowlist, then replies.

### Server → client

```json
{
  "t": "welcome",
  "protocol": 1,
  "space": "default",
  "serverTime": "2026-12-12T21:00:00.000Z",
  "peers": [{ "id": "peer_ab12", "name": "desk", "version": "0.1.0" }],
  "room": { "notes": 1, "todos": 2, "messages": 10, "seq": 10 },
  "retention": 1000
}
```

A full snapshot follows immediately:

```json
{
  "t": "snapshot",
  "notes": [],
  "todos": [],
  "messages": [],
  "seq": 0
}
```

The client replays its offline queue after the snapshot.

## Operations

Client:

```json
{ "t": "op", "opID": "uuid", "op": { "type": "note.put", "note": { "id": "n1", "title": "Title", "body": "...", "tags": ["x"] }, "expectedRev": 2 } }
```

| `op.type` | Fields | Result |
|---|---|---|
| `note.put` | `note`, optional `expectedRev` | Upsert; server sets author, timestamps, and `rev`. |
| `note.delete` | `id`, optional `expectedRev` | Tombstone at the next revision. |
| `todo.put` | `todo`, optional `expectedRev` | Upsert. |
| `todo.delete` | `id`, optional `expectedRev` | Tombstone. |
| `message.send` | `message` | Append; server assigns `seq`; deduplicated by message `id`. |
| `sync.req` | `sinceSeq` | Server replies with a `sync` frame. |

Other client frames:

```json
{ "t": "ping", "at": 1765570000000 }
{ "t": "rooms" }
```

Server frames:

```json
{ "t": "delta", "note": { "...": "..." } }
{ "t": "delta", "todo": { "...": "..." } }
{ "t": "delta", "message": { "...": "..." } }
{ "t": "ack", "opID": "uuid", "id": "n1", "seq": 12 }
{ "t": "sync", "notes": [], "todos": [], "messages": [], "seq": 12 }
{ "t": "presence", "peers": [] }
{ "t": "rooms", "rooms": [] }
{ "t": "pong", "at": 1765570000000 }
{ "t": "error", "code": "conflict", "message": "Note n1 is at rev 3, not 2.", "opID": "uuid", "note": { "...": "..." } }
```

## Revision and sequence rules

- Notes and todos use a per-object integer `rev`, assigned by the server as `current + 1`.
- `expectedRev` is optional. If present and stale, the server returns `error code=conflict` with the current object and does not write.
- Without `expectedRev`, the last writer wins. Clients still merge deterministically by highest `rev`, then `updatedAt`, then author ID.
- Deletes are tombstones (`deleted: true`, body cleared) so a reconnecting client cannot resurrect an old note by replaying stale state.
- Messages are append-only. The server assigns a per-room monotonically increasing `seq`. `id` is client-generated and deduplicates retries.
- Directed messages (`to`) are persisted like any other message, but the server only pushes the delta to the target peer(s) and the sender. Offline targets receive it in their next snapshot.

## Errors and close codes

| Code | Meaning |
|---|---|
| `invalid` | Malformed operation or missing field. |
| `too_large` | Note, todo, or message over the configured limit. |
| `conflict` | `expectedRev` did not match. |
| `rate_limited` | More than `OPENSHARED_OPS_PER_MINUTE` operations in a minute. |
| `internal` | Unexpected server failure. |

WebSocket close codes:

| Code | Meaning |
|---|---|
| `1000` | Normal close / shutdown. |
| `1003` | Invalid JSON or frame type. |
| `1013` | Connection limit. |
| `4001` | Missing/invalid token or authentication timeout. |
| `4003` | Protocol version mismatch. |
| `4004` | Invalid or disallowed space. |

The client does not reconnect automatically on `4001`/`4003`/`4004`; fix the config and reconnect. Other closes use exponential backoff from 1s to 30s.

## Retention and limits

- Room state is stored as JSON under `data/rooms/<space>.json`.
- Messages are capped by `OPENSHARED_MESSAGE_RETENTION` (default 1000).
- Payload, note, message, connection, room, and rate limits are configured on the server.
- Presence is in-memory only and disappears on disconnect.
