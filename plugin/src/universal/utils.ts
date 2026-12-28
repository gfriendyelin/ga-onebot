import h from '@satorijs/element'
import * as NT from '../api'
import { faceConfig } from '../api'
import { decodeForwardReference } from '../ntqqapi/helper/forwardReference'
import * as Universal from '@satorijs/protocol'
import { Context } from 'cordis'
import { ObjectToSnake } from 'ts-case-convert'

interface User {
  uin: number | string
  nick: string
  remark?: string
}

const robotUinRanges = [
  {
    minUin: 3328144510,
    maxUin: 3328144510
  },
  {
    minUin: 2854196301,
    maxUin: 2854216399
  },
  {
    minUin: 66600000,
    maxUin: 66600000
  },
  {
    minUin: 3889000000,
    maxUin: 3889999999
  },
  {
    minUin: 4010000000,
    maxUin: 4019999999
  }
]

export function decodeUser(user: User): ObjectToSnake<Universal.User> {
  return {
    id: user.uin.toString(),
    name: user.nick,
    avatar: `http://q.qlogo.cn/headimg_dl?dst_uin=${user.uin}&spec=640`,
    is_bot: robotUinRanges.some(e => +user.uin >= +e.minUin && +user.uin <= +e.maxUin)
  }
}

export function decodeGuildChannelId(data: {
  chatType: NT.ChatType,
  peerUid: string,
  peerUin: number
}): [string | undefined, string] {
  if (data.chatType === NT.ChatType.Group) {
    return [data.peerUid, data.peerUid]
  } else {
    return [undefined, 'private:' + data.peerUin]
  }
}

interface ForwardExpandState {
  read: (resId: string) => Promise<{ msgList: NT.RawMessage[] }>
  ancestors: Set<string>
  archives: Set<string>
  remaining: number
  depth: number
}

const MAX_FORWARD_DEPTH = 8
const MAX_FORWARD_MESSAGES = 1000
const MAX_FORWARD_ARCHIVES = 16

async function decodeElement(ctx: Context, data: NT.RawMessage, quoted = false, forwardState?: ForwardExpandState) {
  const buffer: h[] = []
  const hasMarkdown = data.elements.some(e => Boolean(e.markdownElement?.content?.trim()))
  for (const v of data.elements) {
    if (v.textElement && v.textElement.atType !== NT.AtType.Unknown) {
      const { atUin, atType, content } = v.textElement
      if (atType === NT.AtType.All) {
        buffer.push(h.at(undefined, { type: 'all' }))
      } else if (atType === NT.AtType.One) {
        buffer.push(h.at(atUin.toString(), { name: content.replace('@', '') }))
      }
    } else if (v.textElement && v.textElement.content) {
      if (!hasMarkdown) buffer.push(h.text(v.textElement.content))
    } else if (v.replyElement && !quoted) {
      const peer = {
        chatType: data.chatType,
        peerUid: data.peerUid,
        guildId: ''
      }
      try {
        const { replyMsgSeq, replyMsgTime, replyMsgClientSeq } = v.replyElement
        let replyMsg = ctx.store.getMsgBySeq(peer.peerUid, replyMsgSeq)
        if (!replyMsg) {
          const { msgList } = await ctx.ntMsgApi.getSingleMsg(peer, replyMsgSeq)
          replyMsg = msgList[0]
        }
        if (!replyMsg && peer.chatType !== NT.ChatType.Group) {
          const { msgList } = await ctx.ntMsgApi.getC2CMsgsByTimeAndCount(peer, replyMsgTime + 1, 3, true)
          replyMsg = msgList.find(e => e.clientSeq === replyMsgClientSeq)
        }
        if (!replyMsg) {
          ctx.logger.warn('引用消息获取失败', v.replyElement)
          continue
        }
        const elements = await decodeElement(ctx, replyMsg, true, forwardState)
        buffer.push(h('quote', {
          id: encodeMessageId(
            peer.chatType,
            peer.peerUid,
            replyMsg.msgSeq
          )
        }, elements))
      } catch (e) {
        ctx.logger.error('获取不到引用的消息', e, v.replyElement, (e as Error).stack)
      }
    } else if (v.picElement) {
      const src = await ctx.ntFileApi.getImageUrl(v.picElement.originImageUrl, v.picElement.md5HexStr, {
        fileUuid: v.picElement.fileUuid,
        isGroup: data.chatType === NT.ChatType.Group,
        peerUid: data.peerUid,
        fileSize: v.picElement.fileSize,
        fileName: v.picElement.fileName,
        picWidth: v.picElement.picWidth,
        picHeight: v.picElement.picHeight,
        picType: v.picElement.picType,
      })
      buffer.push(h.img(src, {
        width: v.picElement.picWidth,
        height: v.picElement.picHeight,
        subType: v.picElement.picSubType
      }))
    } else if (v.pttElement) {
      const src = await ctx.ntFileApi.getPttUrl(v.pttElement.fileUuid, data.chatType === NT.ChatType.Group)
      buffer.push(h.audio(src, { duration: v.pttElement.duration }))
    } else if (v.videoElement) {
      const src = await ctx.ntFileApi.getVideoUrl(v.videoElement.fileUuid, data.chatType === NT.ChatType.Group)
      buffer.push(h.video(src))
    } else if (v.fileElement) {
      // No address here, as with OneBot: it costs a request and expires. `id` gets one when it is wanted, through
      // bot.internal.getGroupFileUrl({ group_id, file_id }) or getPrivateFileUrl({ file_id })
      const { fileUuid, fileName, fileSize, fileMd5 } = v.fileElement
      ctx.store.addFileCache({
        msgTime: +data.msgTime,
        peerUid: data.peerUid,
        chatType: data.chatType,
        elementType: v.elementType,
        fileName,
        fileUuid,
        fileSize: String(fileSize),
        md5HexStr: fileMd5,
      })
      buffer.push(h('file', { id: fileUuid, title: fileName, size: Number(fileSize) }))
    } else if (v.marketFaceElement) {
      const { emojiId, imageWidth, imageHeight } = v.marketFaceElement
      const dir = emojiId.substring(0, 2)
      const src = `https://gxh.vip.qq.com/club/item/parcel/item/${dir}/${emojiId}/raw${imageWidth}.gif`
      buffer.push(h('ntqq:market-face', {
        emojiPackageId: v.marketFaceElement.emojiPackageId,
        emojiId,
        key: v.marketFaceElement.key,
        summary: v.marketFaceElement.faceName
      }, [h.image(src, { width: imageWidth, height: imageHeight })]))
    } else if (v.faceElement) {
      const { faceIndex, faceType } = v.faceElement
      const name = faceName(faceIndex, v.faceElement.faceText)
      buffer.push(h('face', {
        id: String(faceIndex),
        type: String(faceType),
        ...(name ? { name } : {}),
      }))
    } else if (v.arkElement) {
      const prompt = arkPrompt(v.arkElement.bytesData)
      buffer.push(h('ntqq:ark', {
        data: v.arkElement.bytesData
      }, prompt ? [h.text(prompt)] : []))
    } else if (v.multiForwardMsgElement) {
      const node = await decodeMultiForward(ctx, v.multiForwardMsgElement, forwardState)
      if (node) buffer.push(node)
    } else if (v.structLongMsgElement) {
      const node = await decodeStructLongMsg(ctx, v.structLongMsgElement, forwardState)
      if (node) buffer.push(node)
    } else if (v.markdownElement?.content) {
      // From an official bot; an account cannot send it
      buffer.push(h('markdown', {}, v.markdownElement.content))
    } else if (v.inlineKeyboardElement?.rows) {
      for (const row of v.inlineKeyboardElement.rows) {
        buffer.push(h('button-group', {}, (row.buttons ?? []).map(decodeKeyboardButton)))
      }
    }
  }
  return buffer
}

/** `呲牙` for face 13: what the fallback of a face shows where faces cannot be sent. */
function faceName(id: number, text?: string): string {
  const known = faceConfig.sysface.find(face => face.QSid === String(id))?.QDes
  return (known || text || '').replace(/^\//, '').replace(/^\[(.*)\]$/, '$1')
}

/** The line a card shows in the chat list, e.g. `[分享]标题`: the card's text for whoever reads it as text. */
function arkPrompt(data: string): string {
  try {
    const prompt = JSON.parse(data)?.prompt
    return typeof prompt === 'string' ? prompt : ''
  } catch {
    return ''
  }
}

const MAX_XML_CHARS = 65_536
const MAX_FORWARD_PREVIEW_LINES = 6
const MAX_FORWARD_PREVIEW_CHARS = 320
const XML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
  '#44': ',',
  '#91': '[',
  '#93': ']',
}
const XML_ENTITY_RE = /&(amp|lt|gt|quot|#39|#44|#91|#93);/g

function decodeXmlEntities(text: string): string {
  return text.includes('&') ? text.replace(XML_ENTITY_RE, (m, key: string) => XML_ENTITIES[key] ?? m) : text
}

function parseForwardXml(rawXml: string | undefined) {
  const trimmed = String(rawXml ?? '').slice(0, MAX_XML_CHARS).trim()
  if (!trimmed) return { resId: '', preview: '', isMultiMsg: false }
  const resId = decodeXmlEntities(trimmed.match(/\b(?:m_resid|resid)\s*=\s*["']([^"']+)["']/i)?.[1] ?? '').trim()
  const isMultiMsg = /\bserviceID\s*=\s*["']35["']|\baction\s*=\s*["']viewMultiMsg["']/i.test(trimmed)

  const lines: string[] = []
  const push = (raw?: string | null) => {
    if (!raw) return
    const cleaned = decodeXmlEntities(raw).replace(/\s+/g, ' ').trim()
    if (cleaned && !lines.includes(cleaned)) lines.push(cleaned)
  }
  for (const match of trimmed.matchAll(/<title\b[^>]*>([^<]+)<\/title>/gi)) {
    if (lines.length >= MAX_FORWARD_PREVIEW_LINES) break
    push(match[1])
  }
  push(trimmed.match(/<summary\b[^>]*>([^<]+)<\/summary>/i)?.[1])
  if (!lines.length) push(trimmed.match(/\bbrief\s*=\s*["']([^"']+)["']/i)?.[1])

  return { resId, preview: lines.join(' | ').slice(0, MAX_FORWARD_PREVIEW_CHARS), isMultiMsg }
}

function ensureForwardState(ctx: Context, existing?: ForwardExpandState): ForwardExpandState | undefined {
  if (existing) return existing
  const create = ctx.ntMsgApi?.createForwardMsgReader
  if (typeof create !== 'function') return undefined
  return {
    read: create.call(ctx.ntMsgApi),
    ancestors: new Set<string>(),
    archives: new Set<string>(),
    remaining: MAX_FORWARD_MESSAGES,
    depth: 0,
  }
}

async function expandForwardChildren(
  ctx: Context,
  resId: string,
  state?: ForwardExpandState,
): Promise<h[] | undefined> {
  if (!resId) return undefined
  const active = ensureForwardState(ctx, state)
  if (!active) return undefined

  const reference = decodeForwardReference(resId)
  const key = JSON.stringify([reference.resId, reference.fileName ?? 'MultiMsg'])
  if (active.depth >= MAX_FORWARD_DEPTH || active.ancestors.has(key) || active.remaining <= 0) {
    ctx.logger?.warn('合并转发展开达到限制或遇到循环引用', resId)
    return undefined
  }
  if (!active.archives.has(reference.resId) && active.archives.size >= MAX_FORWARD_ARCHIVES) {
    ctx.logger?.warn('合并转发资源包数量超过限制', resId)
    return undefined
  }
  active.archives.add(reference.resId)
  active.ancestors.add(key)
  active.depth++
  try {
    const { msgList } = await active.read(resId)
    if (!msgList.length) return undefined
    if (msgList.length > active.remaining) {
      ctx.logger?.warn('合并转发消息数量超过限制', resId)
      return undefined
    }
    active.remaining -= msgList.length

    const nodes: h[] = []
    for (const msg of msgList) {
      const inner = await decodeElement(ctx, msg, true, active)
      if (!inner.length) continue
      const uin = msg.senderUin ? String(msg.senderUin) : ''
      const name = msg.sendMemberName || msg.sendNickName || uin
      const avatar = msg.forwardAvatar || (uin ? `http://q.qlogo.cn/headimg_dl?dst_uin=${uin}&spec=640` : undefined)
      const authorAttrs: Record<string, string> = {}
      if (uin) authorAttrs.id = uin
      if (name) authorAttrs.name = name
      if (avatar) authorAttrs.avatar = avatar
      const children = Object.keys(authorAttrs).length ? [h('author', authorAttrs), ...inner] : inner
      nodes.push(h('message', {}, children))
    }
    return nodes.length ? nodes : undefined
  } catch (error) {
    ctx.logger?.warn('合并转发展开失败，回退为预览文本：', (error as Error).message)
    return undefined
  } finally {
    active.depth--
    active.ancestors.delete(key)
  }
}

async function buildForwardNode(
  ctx: Context,
  resId: string,
  preview: string,
  forwardState?: ForwardExpandState,
): Promise<h | undefined> {
  const expanded = await expandForwardChildren(ctx, resId, forwardState)
  if (!resId && !preview && !expanded?.length) return
  const attrs: Record<string, unknown> = { forward: true }
  if (resId) attrs.id = resId
  const children = expanded ?? (preview ? [h.text(preview)] : [])
  return h('message', attrs, children)
}

async function decodeMultiForward(
  ctx: Context,
  el: NT.MultiForwardMsgElement,
  forwardState?: ForwardExpandState,
): Promise<h | undefined> {
  const xml = parseForwardXml(el.xmlContent)
  const resId = (el.resId ?? '').trim() || xml.resId
  const lines: string[] = []
  const push = (raw: unknown) => {
    if (typeof raw !== 'string') return
    const cleaned = raw.replace(/\s+/g, ' ').trim()
    if (cleaned && !lines.includes(cleaned)) lines.push(cleaned)
  }
  push(el.title)
  if (Array.isArray(el.preview)) {
    for (const line of el.preview.slice(0, MAX_FORWARD_PREVIEW_LINES)) push(line)
  } else {
    push(el.preview)
  }
  push(el.summary)
  const preview = (lines.length ? lines.join(' | ') : xml.preview || (el.prompt ?? '').trim())
    .slice(0, MAX_FORWARD_PREVIEW_CHARS)
    .trim()
  return buildForwardNode(ctx, resId, preview, forwardState)
}

async function decodeStructLongMsg(
  ctx: Context,
  el: NT.StructLongMsgElement,
  forwardState?: ForwardExpandState,
): Promise<h | undefined> {
  const xmlContent = (el.xmlContent ?? '').trim()
  const xml = parseForwardXml(xmlContent)
  const resId = (el.resId ?? '').trim() || xml.resId
  if (xml.isMultiMsg) return buildForwardNode(ctx, resId, xml.preview, forwardState)
  if (!resId && !xmlContent) return
  const attrs: Record<string, string> = {}
  if (resId) attrs.id = resId
  if (xmlContent) attrs.data = xmlContent
  return h('ntqq:xml', attrs, xml.preview ? [h.text(xml.preview)] : [])
}

// NT kinds: 0 jumps, 1 calls back, 2 puts the command in the input box (sending it right away with `enter`)
function decodeKeyboardButton(button: NT.InlineKeyboardElementRowButton): h {
  const label = button.label || button.data
  if (button.type === 0) return h('button', { type: 'link', href: button.data }, label)
  if (button.type === 1) return h('button', { type: 'action', id: button.id, data: button.data }, label)
  return h('button', { type: 'input', text: button.data }, label)
}

export async function decodeMessage(
  ctx: Context,
  data: NT.RawMessage,
  message: ObjectToSnake<Universal.Message> = {}
) {
  const [guildId, channelId] = decodeGuildChannelId(data)
  const elements = await decodeElement(ctx, data)

  if (elements.length === 0) return

  message.id = encodeMessageId(data.chatType, data.peerUid, data.msgSeq)
  message.content = elements.join('')
  message.channel = {
    id: channelId!,
    name: data.peerName,
    type: guildId ? Universal.Channel.Type.TEXT : Universal.Channel.Type.DIRECT
  }
  message.user = {
    id: data.senderUin.toString(),
    name: data.sendNickName,
    avatar: `http://q.qlogo.cn/headimg_dl?dst_uin=${data.senderUin}&spec=640`,
    is_bot: robotUinRanges.some(e => data.senderUin >= e.minUin && data.senderUin <= e.maxUin)
  }
  message.created_at = +data.msgTime * 1000
  if (!message.user.name) {
    const u = await ctx.ntUserApi.getUserByUid(data.senderUid)
    message.user.name = u.nick
  }
  if (!message.channel.name && message.channel.type === Universal.Channel.Type.DIRECT) {
    const u = await ctx.ntUserApi.getUserByUid(data.peerUid)
    message.channel.name = u.nick
  }
  if (guildId) {
    message.guild = {
      id: guildId,
      name: data.peerName,
      avatar: `https://p.qlogo.cn/gh/${guildId}/${guildId}/640`
    }
    message.member = {
      user: message.user,
      nick: data.sendMemberName
    }
  }

  return message
}

export function decodeGuildMember(data: NT.GroupMember): ObjectToSnake<Universal.GuildMember> {
  return {
    user: decodeUser(data),
    nick: data.cardName || data.nick,
    avatar: `http://q.qlogo.cn/headimg_dl?dst_uin=${data.uin}&spec=640`,
    joined_at: data.joinedAt * 1000,
    roles: [{
      id: data.role.toString(),
      name: {
        [NT.GroupMemberRole.Owner]: 'owner',
        [NT.GroupMemberRole.Admin]: 'admin',
        [NT.GroupMemberRole.Normal]: 'member',
        [NT.GroupMemberRole.NotApplicable]: 'member'
      }[data.role]
    }]
  }
}

export function decodeGuild(
  data: { groupCode: string | number, groupName: string }
): ObjectToSnake<Universal.Guild> {
  return {
    id: data.groupCode.toString(),
    name: data.groupName,
    avatar: `https://p.qlogo.cn/gh/${data.groupCode}/${data.groupCode}/640`
  }
}

export async function getPeer(ctx: Context, channelId: string): Promise<NT.Peer> {
  if (channelId.startsWith('private:')) {
    const uin = channelId.replace('private:', '')
    const uid = await ctx.ntUserApi.getUidByUin(+uin)
    if (!uid) throw new Error('无法获取用户信息')
    const isBuddy = await ctx.ntFriendApi.isFriend(uid)
    if (!isBuddy) {
      return {
        chatType: NT.ChatType.TempC2CFromGroup,
        peerUid: uid
      }
    }
    return {
      chatType: NT.ChatType.C2C,
      peerUid: uid
    }
  } else {
    return {
      chatType: NT.ChatType.Group,
      peerUid: channelId
    }
  }
}

export function encodeMessageId(chatType: NT.ChatType, peerUid: string, msgSeq: number) {
  return `${chatType}|${peerUid}|${msgSeq}`
}

export function decodeMessageId(messageId: string) {
  const [chatType, peerUid, msgSeq] = messageId.split('|')
  return {
    chatType: +chatType as NT.ChatType,
    peerUid,
    msgSeq: +msgSeq
  }
}

export function encodeGroupRequestFlag(groupCode: number, seq: number, type: number, doubt: boolean) {
  return `${groupCode}|${seq}|${type}|${doubt ? 1 : 0}`
}

export function decodeGroupRequestFlag(flag: string) {
  const flagitem = flag.split('|')
  const groupCode = +flagitem[0]
  const seq = +flagitem[1]
  const type = +flagitem[2]
  const doubt = flagitem[3] === '1'
  return {
    groupCode,
    seq,
    type,
    doubt
  }
}
