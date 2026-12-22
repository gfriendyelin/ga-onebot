import * as NT from '../../api'
import * as Universal from '@satorijs/protocol'
import type { NormalizeHost } from '../types'

export async function parseFriendRequest(
  bot: NormalizeHost,
  data: NT.FriendRequestEvent
) {
  return bot.event('friend-request', {
    user: {
      id: data.initiatorUin.toString()
    },
    message: {
      id: data.initiatorUid,
      content: data.comment
    }
  })
}

export async function parseFriendAdded(
  bot: NormalizeHost,
  data: NT.FriendAddedEvent
) {
  const id = data.uin.toString()
  return bot.event('friend-added', {
    user: { id },
    friend: { user: { id } },
    channel: {
      id: `private:${id}`,
      type: Universal.Channel.Type.DIRECT
    }
  })
}

export async function parseFriendRemoved(
  bot: NormalizeHost,
  data: NT.FriendRemovedEvent
) {
  const id = data.uin.toString()
  return bot.event('friend-deleted', {
    user: { id },
    friend: { user: { id } },
    channel: {
      id: `private:${id}`,
      type: Universal.Channel.Type.DIRECT
    }
  })
}

export async function parseFriendNudge(
  bot: NormalizeHost,
  data: NT.FriendNudgeEvent
) {
  const peerId = data.uin.toString()
  const senderId = data.isSelfSend ? bot.selfId : peerId
  return bot.event('internal', {
    channel: {
      id: `private:${peerId}`,
      type: Universal.Channel.Type.DIRECT
    },
    user: { id: senderId },
    operator: { id: senderId },
    _type: 'ntqq/friend-nudge',
    _data: { ...data },
  })
}
