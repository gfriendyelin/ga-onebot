import Schema from 'schemastery'
import { SendElement } from '../ntqqapi/entities'
import { ChatType, type Peer, type RawMessage, type SendMessageElement } from '../ntqqapi/types'
import { OB11Entities } from '../onebot/entities'
import { transformOutgoingSegments } from '../onebot/transform/message/outgoing'
import { decodeMessageId, encodeMessageId } from '../universal/utils'
import { type AgentSession, type Kit, type ToolContext, chatChannel, currentGroup, isOwner, ok } from './shared'

// Sending a forwarded-messages card: real messages by their ids, which keep who sent them, and the bot's own text
// and pictures. A node of the bot's own always shows as the bot: the model may not make up what someone else said.
//
// Who may do what: owners at once. Anyone else sends to the chat being talked in, with messages of that chat and
// pictures from public addresses; another chat, messages of another chat, or pictures from local files or the
// bot's own network wait for an owner's approval.

const MAX_NODES = 100
const MAX_IMAGES = 9

interface Node {
  messageId?: string
  text?: string
  images?: string[]
}
interface Args {
  nodes: Node[]
  groupId?: number
  userId?: number
  title?: string
  summary?: string
}

/** An address on the bot's own machine or network, by its name: what anyone but owners may not have fetched */
export function isPrivateAddress(source: string): boolean {
  let host: string
  try {
    host = new URL(source).hostname.toLowerCase().replace(/^\[|\]$/g, '')
  } catch {
    return true
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true
  if (!host.includes('.') && !host.includes(':')) return true
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host)
  if (v4) {
    const [a, b] = [+v4[1], +v4[2]]
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168)
  }
  return host.includes(':') && (host === '::1' || host === '::' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host) || host.startsWith('::ffff:'))
}

export function apply({ ctx, register, as, message, uidOf, imageFile }: Kit) {
  /** The chat a call sends to: the one named, or the one being talked in */
  const target = async (session: AgentSession, { groupId, userId }: Pick<Args, 'groupId' | 'userId'>): Promise<{ peer: Peer; label: string }> => {
    if (groupId !== undefined && userId !== undefined) throw new Error('groupId 和 userId 只能给一个')
    if (groupId !== undefined) return { peer: { chatType: ChatType.Group, peerUid: String(groupId) }, label: `群 ${groupId}` }
    if (userId !== undefined) return { peer: { chatType: ChatType.C2C, peerUid: await uidOf(userId) }, label: `好友 ${userId}` }
    const channel = chatChannel(session)?.channel
    if (channel && /^\d+$/.test(channel)) return { peer: { chatType: ChatType.Group, peerUid: channel }, label: `群 ${channel}` }
    const uin = channel && /^private:(\d+)$/.exec(channel)?.[1]
    if (uin) return { peer: { chatType: ChatType.C2C, peerUid: await uidOf(+uin) }, label: `好友 ${uin}` }
    throw new Error('当前会话不是 QQ 群聊或私聊，请用 groupId 或 userId 指定发到哪里')
  }

  /** The chat being talked in, if it is one of QQ */
  const currentPeer = async (session: AgentSession): Promise<Peer | undefined> => {
    try {
      return (await target(session, {})).peer
    } catch {
      return undefined
    }
  }

  const sameChat = (a: Peer, b: Peer) => a.chatType === b.chatType && a.peerUid === b.peerUid

  const needsApproval = async (args: Args, { session }: ToolContext) => {
    if (isOwner(session)) return false
    const here = await currentPeer(session)
    if (!here) return true
    if (args.groupId !== undefined || args.userId !== undefined) {
      const there = await target(session, args).catch(() => undefined)
      if (!there || !sameChat(there.peer, here)) return true
    }
    for (const node of args.nodes ?? []) {
      if (node.messageId) {
        const info = decodeMessageId(node.messageId.trim())
        if (!sameChat({ chatType: info.chatType, peerUid: info.peerUid }, here)) return true
      }
      for (const image of node.images ?? []) {
        if (!/^https?:\/\//i.test(image.trim()) || isPrivateAddress(image.trim())) return true
      }
    }
    return false
  }

  /** A real message as a node: its own sender, time and content, through the OneBot conversion forwarding uses */
  const messageNode = async (raw: RawMessage, peer: Peer) => {
    const ob = await OB11Entities.message(ctx, raw)
    if (!ob) throw new Error(`消息 ${raw.msgSeq} 解析失败`)
    const inner = await transformOutgoingSegments(ctx, ob.message as never, peer, true)
    return {
      node: {
        senderUin: Number(raw.senderUin),
        senderName: raw.sendMemberName || raw.sendNickName || String(raw.senderUin),
        elements: inner.sendElements,
        msgSeq: Number(raw.msgSeq),
        msgTime: Number(raw.msgTime) || undefined,
      },
      files: inner.deleteAfterSentFiles,
    }
  }

  register<Args>({
    name: 'qq_forward_send',
    description: '发一条 QQ 合并转发（聊天记录卡片）。nodes 是其中的每一条，按顺序：给 messageId 转发一条真实消息'
      + '（保留原发送人和时间），或给 text / images 写机器人自己的一条（总是显示为机器人本人，不能冒充别人）。'
      + '默认发到当前聊天，也可用 groupId 或 userId（好友）指定。适合发长内容、整理过的多段结果、把几条消息打包转给别人。'
      + '非主人发到当前聊天、只转当前聊天的消息、只用公网图片时不用确认，其他情况要主人批准。',
    parameters: Schema.object({
      nodes: Schema.array(Schema.object({
        messageId: Schema.string().description('要转发的消息 ID；给了就忽略 text 和 images'),
        text: Schema.string().max(5000).description('机器人自己写的文字'),
        images: Schema.array(Schema.string()).max(MAX_IMAGES).description('机器人自己发的图片：网址，或 harness 开发区里的文件'),
      })).min(1).max(MAX_NODES).description('合并转发里的每一条，按顺序'),
      groupId: Schema.natural().description('发到这个群；和 userId 都不给时发到当前聊天'),
      userId: Schema.natural().description('发给这个好友（QQ 号）'),
      title: Schema.string().max(30).description('卡片标题，默认“群聊的聊天记录”或“聊天记录”'),
      summary: Schema.string().max(30).description('卡片底部文字，默认“查看 N 条转发消息”'),
    }),
    policy: 'ask',
    timeout: 120_000,
    needsApproval,
    async preview(args, { session }) {
      const where = await target(session, args).then(found => found.label, () => '（目标无效）')
      const lines = args.nodes.slice(0, 10).map((node, i) => node.messageId
        ? `${i + 1}. 转发消息 ${node.messageId}`
        : `${i + 1}. ${(node.text ?? '').slice(0, 80)}${node.images?.length ? ` [图片×${node.images.length}：${node.images.join('、')}]` : ''}`)
      const more = args.nodes.length > 10 ? `\n…共 ${args.nodes.length} 条` : ''
      return `向 ${where} 发合并转发${args.title ? `「${args.title}」` : ''}${as()}：\n${lines.join('\n')}${more}`
    },
    async execute(args, { session }) {
      const { peer, label } = await target(session, args)
      const self = ctx.qqProtocol.selfInfo
      const files: string[] = []
      const cleanups: (() => Promise<void>)[] = []
      try {
        const nodes = []
        const now = Math.floor(Date.now() / 1000)
        for (const [i, node] of args.nodes.entries()) {
          if (node.messageId) {
            const built = await messageNode(await message(node.messageId), peer)
            files.push(...built.files)
            nodes.push(built.node)
            continue
          }
          const elements: SendMessageElement[] = []
          if (node.text?.trim()) elements.push(SendElement.text(node.text))
          for (const source of node.images ?? []) {
            const { file, cleanup } = await imageFile(session, source)
            cleanups.push(cleanup)
            elements.push(await SendElement.pic(ctx, file))
          }
          if (!elements.length) throw new Error(`第 ${i + 1} 条是空的：给 messageId，或 text / images`)
          nodes.push({ senderUin: +self.uin, senderName: self.nick || self.uin, elements, msgSeq: 0, msgTime: now })
        }
        // Sequence numbers in order, as the OneBot action gives them
        const first = Math.trunc(Math.random() * 65_430)
        nodes.forEach((node, i) => { node.msgSeq = first + i })
        const card = SendElement.forward(nodes, args.title?.trim() || null, null, args.summary?.trim() || null)
        const sent = await ctx.app.sendMessage(ctx, peer, [card], files)
        const resId = sent.elements[0]?.multiForwardMsgElement?.resId
        return ok(`已向 ${label} 发出合并转发，共 ${nodes.length} 条。消息 ID：${encodeMessageId(sent.chatType, sent.peerUid, sent.msgSeq)}`,
          { resId })
      } finally {
        await Promise.all(cleanups.map(cleanup => cleanup().catch(() => {})))
      }
    },
  })
}
