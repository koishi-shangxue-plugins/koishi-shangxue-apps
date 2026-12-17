# server-onebot usage

This plugin exposes a OneBot v11 server for Koishi. It can accept OneBot clients over a forward WebSocket server and can connect to OneBot backends through reverse WebSocket clients.

Enable at least one transport in the plugin configuration. Both transports share the same action registry and dispatcher.

## Typical topology

OneBot client -> server-onebot -> Koishi adapters -> target platform

For cross-instance calls:

OneBot client -> server-onebot on Koishi A -> adapter-satori -> server-satori on Koishi B -> platform adapter

## IDs and replies

Each adapter account and channel has its own routing scope. Use the numeric user and group IDs from events or lists. Keep the `onebot_identity` table when moving databases. After an upgrade refresh IDs in backend configurations. Legacy database IDs work when they resolve to one destination.

In both modes, message IDs are temporary positive 32-bit integers. Quotes, lookups, deletions and request flags depend on the last 50,000 cached entries. `autoPassiveReply` reuses a session from the same conversation for up to `passiveReplyTtl` seconds (default 290).

Enable `overflowMode` for CQ codes in strings and a lifecycle frame on forward WebSocket connection. Set `auto_escape: true` for literal text. Ban durations use seconds.

## Optional settings for all adapters

- `textImageLayout` replaces `qqTextImageLayout`. The default is `original`. Choose `media` for image-first layout or `markdown` for capable encoders. Markdown conversion can read local images and fetch client-supplied URLs.
- `idQueries` replaces `qqIdQueries` and defaults to off. Group owners and admins can use `@机器人 群号` and `@机器人 @成员 查询` to see raw and mapped IDs. **The entire channel can see the reply.**

## Notes

- Configure a stable numeric `selfId` for each server instance.
- Use matching WebSocket paths and tokens on both sides.
- Enable debug logging when diagnosing request or response timeouts.
- The project is under active development. Issues and pull requests are welcome.
