import type { Context } from 'cordis'
import * as admin from './admin'
import * as basic from './basic'
import * as forward from './forward'
import * as messages from './messages'
import * as qzone from './qzone'
import * as self from './self'
import { createKit, type HarnessTools } from './shared'
import * as social from './social'

// QQ tools for the Harness plugin's AI (`ctx.tools`, optional), as the logged-in account: friends and groups, members,
// notices, essence and files; forwarded messages (read and sent), voice, text in pictures, file addresses, reactions and stickers;
// group honors, sign-ins and clock-in; join and friend requests and group management; QZone; and, for owners, the
// account's own profile. Mounted per login, so the tools act as the account that is online and go away with it.
//
// Who may do what: the bot's owners are the command settings' (`ctx.commands.isOwner()`); harness tells a tool
// through `session.byOwner` whether every message of the running turn came from one. An owner's call runs at once.
// Anyone else's call that writes, or that reads the account's private view (friend list, group list, requests, QZone,
// another group), waits for an owner's approval. A non-owner may read freely only public profiles and the group they
// are talking in. Publishing to QZone and changing the account itself are for owners only.
//
// Left out on purpose: deleting friends, leaving groups, deleting group files or albums, QZone permissions, blocking,
// and the account's credentials (cookies, clientKey, pskey).

export type { HarnessTools }

export const name = 'nt-harness-tools'
export const inject = ['tools', 'qqProtocol', 'ntFriendApi', 'ntGroupApi', 'ntUserApi', 'ntWebApi', 'ntMsgApi', 'ntFileApi', 'store', 'app']

export function apply(ctx: Context) {
  const kit = createKit(ctx, ctx.get('tools') as HarnessTools)
  for (const part of [basic, messages, forward, social, admin, qzone, self]) part.apply(kit)
}
