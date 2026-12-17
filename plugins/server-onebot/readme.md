# koishi-plugin-server-onebot

[![npm](https://img.shields.io/npm/v/koishi-plugin-server-onebot?style=flat-square)](https://www.npmjs.com/package/koishi-plugin-server-onebot)

A lightweight OneBot v11 server implementation for Koishi.

> This project is under active development.

<hr>

<table border="1" cellpadding="8" cellspacing="0" width="100%">
  <tr>
    <td align="center" width="18%">
      <b>OneBot clients</b><br>
      NoneBot2, Yunzai<br>
      AstrBot and others
    </td>
    <td align="center" width="10%">
      <b>OneBot</b><br>
      &lt;-&gt;
    </td>
    <td align="center" width="18%">
      <b>server-onebot</b><br>
      Protocol conversion<br>
      Message routing
    </td>
    <td align="center" width="10%">
      <b>Satori</b><br>
      &lt;-&gt;
    </td>
    <td align="center" width="18%">
      <b>Koishi Core</b><br>
      adapter-iirose<br>
      adapter-bilibili and others
    </td>
    <td align="center" width="16%">
      <b>Target platforms</b><br>
      iirose, bilibili<br>
      QQ and others
    </td>
  </tr>
</table>

<hr>

<details>
<summary>Cross-instance function calls</summary>

> Use `adapter-satori` + `server-onebot` + `server-satori` to call functions across Koishi instances.

<table border="1" cellpadding="6" cellspacing="0" width="100%">
  <tr>
    <td align="center" width="10%"><b>OneBot client</b></td>
    <td align="center" width="4%">-&gt;</td>
    <td align="center" width="10%"><b>server-onebot</b><br>Koishi A</td>
    <td align="center" width="4%">-&gt;</td>
    <td align="center" width="10%"><b>Koishi A</b><br>adapter-satori</td>
    <td align="center" width="4%">-&gt;</td>
    <td align="center" width="10%"><b>server-satori</b><br>Koishi B</td>
    <td align="center" width="4%">-&gt;</td>
    <td align="center" width="10%"><b>Koishi B</b><br>adapter-iirose</td>
    <td align="center" width="4%">-&gt;</td>
    <td align="center" width="30%"><b>Target platform</b><br>iirose and others</td>
  </tr>
</table>

- **Koishi A** enables `adapter-satori` and `server-onebot`; the OneBot client connects to A.
- **Koishi B** enables `server-satori`; A's `adapter-satori` connects to B's `server-satori`.

**Result:** Koishi B can call all functions exposed by the OneBot client as if the client were connected directly to Koishi B.

</details>

<hr>

### Message format conversion

The plugin converts messages between Satori and OneBot formats.

### Satori to OneBot

```javascript

[
  { type: 'text', attrs: { content: 'Hello ' } },
  { type: 'at', attrs: { id: '123456', name: 'user' } },
  { type: 'image', attrs: { src: 'https://example.com/image.jpg' } }
]


[
  { type: 'text', data: { text: 'Hello ' } },
  { type: 'at', data: { qq: '279730983062796', name: 'user' } },
  { type: 'image', data: { file: 'https://example.com/image.jpg' } }
]
```

### OneBot to Satori

```javascript

[
  { type: 'text', data: { text: 'Hello ' } },
  { type: 'at', data: { qq: 'all' } },
  { type: 'face', data: { id: '123' } }
]


[
  h.text('Hello '),
  h('at', { type: 'all' }),
  h('face', { id: '123' })
]
```

## Numeric IDs and adapter routing

Both WebSocket directions and `ctx.onebot.invoke()` share the same mappings. Set `selfId` to a stable numeric login for the bridge. The adapter's account ID can be any string.

- Every user and channel gets a positive JSON-safe integer. The plugin hashes the platform, adapter account, identity kind and exact source ID. Channel identities also include their guild. The `onebot_identity` table stores the reverse mapping and resolves collisions with unique indexes. Back up this table with the Koishi database.
- Each Satori channel has its own OneBot `group_id`. Two issues in the same repository can receive independent replies. Member and moderation actions use the parent guild. A user's private channel is recorded separately from their user ID.
- OneBot `message_id` values are positive signed 32-bit integers in both modes. Message IDs, quotes and request flags use a shared 50,000-entry memory cache scoped by adapter account and conversation. Treat them as temporary. Restarting the plugin or evicting an entry ends its lifetime.
- Use the returned numbers for actions and the decimal string of a mapped user number in the OneBot `at` segment's `qq` field. Unknown destinations, mismatched adapter accounts and cross-conversation quotes fail before delivery.
- Use seconds for `set_group_ban.duration`. Join and friend approvals use the flag from the corresponding request event. Queries can return cached or partial information when the adapter lacks a method or permission.

### Upgrading

New events use the new numbers, including for previously bound users and groups. Refresh stored IDs in backend permissions and subscriptions using current events or lists. The plugin accepts legacy `binding.aid` and `bindingchannel.aid` targets when the old records identify one destination. Ambiguous legacy IDs fail. Previous in-memory IDs cannot be recovered from the database.

### Message settings

| Setting | Default | Behavior |
| --- | --- | --- |
| `overflowMode` | `false` | Parse CQ codes in strings and send a lifecycle frame on forward WebSocket connection. Use `auto_escape: true` for literal strings. |
| `autoPassiveReply` | `true` | Reuse the latest inbound session from the same account and conversation when no explicit quote is present. |
| `passiveReplyTtl` | `290` | Keep reply context and recent history for 1–300 seconds. |
| `textImageLayout` | `original` | Preserve element order. Choose `media` to put a single image first, or `markdown` to use a capable encoder with a media fallback. |
| `idQueries` | `false` | Allow group owners and admins to query original and mapped IDs with `@机器人 群号` or `@机器人 @成员 查询`. Everyone in the channel can see the result. |

Replace the previous `qqTextImageLayout` and `qqIdQueries` settings with the new options explicitly. They apply to every attached adapter. Markdown conversion can read local files and fetch image URLs supplied by the client.

## License

MIT

## Extending OneBot actions

`server-onebot` starts the configured WebSocket server and/or reverse WebSocket clients, registers built-in actions, converts Koishi events into OneBot events, and dispatches incoming OneBot requests.

The implementation is exposed as the `onebot` Koishi service. Other plugins can inject it and add protocol extensions:

```ts
import { Context } from 'koishi'
import { OneBotActionError } from 'koishi-plugin-server-onebot'

export const inject = {
  required: ['onebot'],
}

export function apply(ctx: Context) {
  ctx.onebot.registerAction('get_custom_status', async (params, client, request) => {
    return {
      self_id: request?.endpoint.selfId,
      status: 'ready',
    }
  })

  ctx.onebot.useAction('get_group_info', async (request, next) => {
    const response = await next()
    if (response.status === 'failed') {
      throw new OneBotActionError('group info is unavailable', 1404)
    }
    return response
  })
}
```

`registerAction()` returns an unregister function. Existing actions are protected by default; pass `{ override: true }` only when intentionally replacing a built-in action. `invoke()` uses the same action registry without WebSocket transport:

```ts
const status = await ctx.onebot.invoke('get_custom_status')
```

Forward WebSocket connections and reverse WebSocket connections use the same action registry and dispatcher. Handlers receive the original request, connection state, and endpoint metadata.
