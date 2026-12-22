import * as NT from '../../api'
import * as Universal from '@satorijs/protocol'
import type { NormalizeHost } from '../types'
import { decodeGuildChannelId, encodeMessageId } from '../utils'

function groupContext(groupCode: number) {
  const id = groupCode.toString()
  return {
    id,
    guild: { id },
    channel: { id, type: Universal.Channel.Type.TEXT },
  }
}

export async function parseGroupNudge(
  bot: NormalizeHost,
  data: NT.GroupNudgeEvent
) {
  const { guild, channel } = groupContext(data.groupCode)
  const senderId = data.senderUin.toString()
  return bot.event('internal', {
    guild,
    channel,
    user: { id: senderId },
    operator: { id: senderId },
    _type: 'ntqq/group-nudge',
    _data: { ...data },
  })
}

export async function parseGroupDisband(
  bot: NormalizeHost,
  data: NT.GroupDisbandEvent
) {
  const { guild, channel } = groupContext(data.groupCode)
  const operatorId = data.operatorUin ? data.operatorUin.toString() : undefined
  return bot.event('guild-removed', {
    guild,
    channel,
    ...(operatorId ? { operator: { id: operatorId } } : {}),
    _type: 'ntqq/group-disband',
    _data: { ...data },
  })
}

export async function parseGroupAdminChanged(
  bot: NormalizeHost,
  data: NT.GroupAdminChangedEvent
) {
  const { guild, channel } = groupContext(data.groupCode)
  const targetId = data.targetUin.toString()
  const operatorId = data.operatorUin ? data.operatorUin.toString() : undefined
  return bot.event('guild-member-updated', {
    guild,
    channel,
    user: { id: targetId },
    member: {
      user: { id: targetId },
      roles: [data.isSet ? { id: '3', name: 'admin' } : { id: '2', name: 'member' }],
    },
    ...(operatorId ? { operator: { id: operatorId } } : {}),
    _type: 'ntqq/group-admin-changed',
    _data: { ...data },
  })
}

export async function parseGroupMute(
  bot: NormalizeHost,
  data: NT.GroupMuteEvent
) {
  const { guild, channel } = groupContext(data.groupCode)
  const memberId = data.memberUin.toString()
  const operatorId = data.operatorUin ? data.operatorUin.toString() : undefined
  return bot.event('internal', {
    guild,
    channel,
    user: { id: memberId },
    member: { user: { id: memberId } },
    ...(operatorId ? { operator: { id: operatorId } } : {}),
    _type: 'ntqq/group-mute',
    _data: { ...data },
  })
}

export async function parseGroupWholeMute(
  bot: NormalizeHost,
  data: NT.GroupWholeMuteEvent
) {
  const { guild, channel } = groupContext(data.groupCode)
  const operatorId = data.operatorUin ? data.operatorUin.toString() : undefined
  return bot.event('internal', {
    guild,
    channel,
    ...(operatorId ? { operator: { id: operatorId } } : {}),
    _type: 'ntqq/group-whole-mute',
    _data: { ...data },
  })
}

export async function parseGroupEssenceChanged(
  bot: NormalizeHost,
  data: NT.GroupEssenceMessageChangedEvent
) {
  const { id: groupId, guild, channel } = groupContext(data.groupCode)
  const senderId = data.senderUin ? data.senderUin.toString() : undefined
  const operatorId = data.operatorUin ? data.operatorUin.toString() : undefined
  const messageId = encodeMessageId(NT.ChatType.Group, groupId, data.msgSeq)
  return bot.event(data.isSet ? 'message-pinned' : 'message-unpinned', {
    guild,
    channel,
    message: { id: messageId },
    ...(senderId ? { user: { id: senderId } } : {}),
    ...(operatorId ? { operator: { id: operatorId } } : {}),
    _type: 'ntqq/group-essence-message-changed',
    _data: { ...data },
  })
}

export async function parseGroupMemberCardChanged(
  bot: NormalizeHost,
  data: NT.GroupMemberCardNameChangedEvent
) {
  const { guild, channel } = groupContext(data.groupCode)
  const userId = data.uin.toString()
  return bot.event('guild-member-updated', {
    guild,
    channel,
    user: { id: userId },
    member: { user: { id: userId }, nick: data.newCardName },
    _type: 'ntqq/group-member-card-name-changed',
    _data: { ...data },
  })
}

export async function parseGroupMemberTitleChanged(
  bot: NormalizeHost,
  data: NT.GroupMemberSpecialTitleChangedEvent
) {
  const { guild, channel } = groupContext(data.groupCode)
  const userId = data.uin.toString()
  return bot.event('guild-member-updated', {
    guild,
    channel,
    user: { id: userId },
    member: { user: { id: userId }, title: data.newSpecialTitle },
    _type: 'ntqq/group-member-special-title-changed',
    _data: { ...data },
  })
}

export async function parseProfileLike(
  bot: NormalizeHost,
  data: NT.ProfileLikeEvent
) {
  const userId = data.uin.toString()
  return bot.event('internal', {
    user: { id: userId, ...(data.nick ? { name: data.nick } : {}) },
    channel: { id: `private:${userId}`, type: Universal.Channel.Type.DIRECT },
    _type: 'ntqq/profile-like',
    _data: { ...data },
  })
}

export async function parsePinChanged(
  bot: NormalizeHost,
  data: NT.PinChangedEvent
) {
  const [guildId, channelId] = decodeGuildChannelId({
    chatType: data.chatType,
    peerUid: data.peerUid,
    peerUin: data.peerUin,
  })
  return bot.event('internal', {
    ...(guildId ? { guild: { id: guildId } } : {}),
    channel: {
      id: channelId,
      type: guildId ? Universal.Channel.Type.TEXT : Universal.Channel.Type.DIRECT,
    },
    _type: 'ntqq/pin-changed',
    _data: { ...data },
  })
}
