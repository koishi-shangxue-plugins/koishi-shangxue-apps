# server-onebot usage

This plugin exposes a OneBot v11 server for Koishi. It can accept OneBot clients over a forward WebSocket server and can connect to OneBot backends through reverse WebSocket clients.

Enable at least one transport in the plugin configuration. Both transports share the same action registry and dispatcher.

## Typical topology

OneBot client -> server-onebot -> Koishi adapters -> target platform

For cross-instance calls:

OneBot client -> server-onebot on Koishi A -> adapter-satori -> server-satori on Koishi B -> platform adapter

## Optional Overflow mode

Leave `overflowMode` off to keep the original behavior. Turning it on affects every client on this instance. Message IDs become temporary integers, CQ codes in strings are parsed unless `auto_escape` is true, and some queries can return cached data. Group moderation uses mapped IDs and ban durations in seconds. Supported adapters can act on group join requests.

For official QQ bots, `autoPassiveReply` uses a recent message from the same conversation for up to `passiveReplyTtl` seconds (default 290). Set `qqTextImageLayout` to `markdown`, `media` or `original` to control mixed text and images.

`qqIdQueries` is off by default. Enabling it in Overflow mode handles `@机器人 群号` and `@机器人 @成员 查询` locally. Only QQ group owners and admins can query. **The entire group can see the returned OpenIDs.**

## Notes

- Configure a stable numeric `selfId` for each server instance.
- Use matching WebSocket paths and tokens on both sides.
- Enable debug logging when diagnosing request or response timeouts.
- The project is under active development. Issues and pull requests are welcome.
