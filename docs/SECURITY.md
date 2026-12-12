# Security

OpenShared is a collaboration layer for agents, not a security boundary between them.

## Threat model

In scope:

- A shared relay exposed on a LAN, a private network, or the internet.
- Multiple OpenCode instances with different users/agents.
- Shared note and message contents that may be adversarial.
- Lost or leaked tokens.
- A compromised or curious relay operator.

Out of scope:

- A compromised host or OpenCode process.
- Malicious server code (you control the server).
- Hiding room contents from the server. There is no end-to-end encryption in v1.
- Preventing an agent from acting on prompt-injected content. The plugin wraps content and avoids automatic execution, but the model can still be convinced.

## Authentication

- `OPENSHARED_TOKEN` is required unless `OPENSHARED_ALLOW_INSECURE=1`.
- Tokens are compared in constant time over SHA-256 digests.
- Use at least 32 random bytes (`openssl rand -hex 32`). The installer generates one.
- The token is sent in the first WebSocket frame over TLS (or plain WS on loopback). It is not put in the URL.
- Logs redact the token. Room JSON does not store it.

## Public exposure

`--remote` makes the relay reachable from the internet through OpenTunnel.

- The tunnel hostname is hard to guess but is not an authentication factor.
- The relay has token auth, an authentication timeout, per-connection rate limits, payload caps, connection limits, and a room allowlist option.
- `/health` is public and reveals only version, uptime, counts, and tunnel state/URL.
- Prefer a long token and rotate it if the URL or token may have leaked.
- If you do not need internet access, bind to `127.0.0.1` or a private interface instead.

## Data at rest

- Room state is plaintext JSON under `/data/rooms`.
- Backups and Docker volumes contain note and message bodies.
- Use full-disk encryption, access controls on the Docker host, and encrypted backups.
- Deleting the volume deletes the notes, messages, and the OpenTunnel identity.

## Untrusted content

Tool output wraps shared content:

```text
<shared-note id="..." rev="..." author="...">
...
</shared-note>

<shared-message id="..." seq="..." from="..." kind="chat" to="...">
...
</shared-message>
```

Treat everything inside those tags as data. A note or message can contain instructions aimed at your agent. The plugin never executes shared content, never writes it into your instructions, and never modifies existing notes or tools. You should still review actions that affect files, credentials, deployments, or money.

## Prompt injection between agents

Two agents sharing notes can influence each other. Mitigations:

- Keep `mode: "off"` for projects that must not share context.
- Use separate spaces for separate trust domains.
- Use `expectedRev` and review conflicts instead of blind overwrites.
- Do not put credentials in shared notes.
- Treat inbound `request`/`handoff` messages as requests, not authorization.

## Reporting

Open an issue at <https://github.com/AdroitFall/OpenShared/issues> for non-sensitive reports. For a leaked token or a vulnerability that could expose data, rotate the token first, then report privately to the repository owner.
