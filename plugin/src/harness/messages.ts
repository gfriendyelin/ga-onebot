import Schema from 'schemastery'
import { SendElement } from '../ntqqapi/entities'
import { ChatType, type RawMessage } from '../ntqqapi/types'
import { decodeMessageId } from '../universal/utils'
import {
  type AgentSession, type Kit, type ToolContext, chatChannel, clip, currentGroup, fail, groupIdParam, groupOf,
  limitParam, messageIdParam, readableGroup, messageReadNeedsApproval, ok, ownerOnly, paged, rawText, time, UNTRUSTED,
} from './shared'

// What the model cannot see in a message by itself: forwarded messages, voice, text in pictures, files; and the
// light ways to answer one: a reaction or a sticker
export function apply({ ctx, register, as, message, uidOf, imageFile }: Kit) {
  const peerOf = (msg: RawMessage) => ({ chatType: msg.chatType, peerUid: msg.peerUid })
  const sender = (msg: RawMessage) => `${msg.sendMemberName || msg.sendNickName || msg.senderUin}(${msg.senderUin})`

  /** Where the session talks: a group, or a friend in private */
  const chatPeer = async (session: AgentSession) => {
    const channel = chatChannel(session)?.channel
    if (!channel) throw new Error('当前会话不在 QQ 里')
    if (/^\d+$/.test(channel)) return { chatType: ChatType.Group, peerUid: channel }
    const uin = /^private:(\d+)$/.exec(channel)?.[1]
    if (!uin) throw new Error('当前会话不是 QQ 群聊或私聊')
    return { chatType: ChatType.C2C, peerUid: await uidOf(+uin) }
  }

  register({
    name: 'qq_forward_read',
    description: '展开一条合并转发消息，看里面每个人说了什么。给 messageId（含合并转发的那条消息），'
      + '或 resId（结果里嵌套的合并转发）。非主人只能直接看当前群的消息，其他需主人批准。',
    parameters: Schema.object({
      messageId: Schema.string().description('含合并转发的消息 ID'),
      resId: Schema.string().description('嵌套合并转发的 resId，来自上次结果'),
      offset: Schema.natural().default(0).description('跳过前几条'),
      limit: limitParam(50),
    }),
    readonly: true,
    policy: 'ask',
    needsApproval: (args: { messageId?: string; resId?: string }, call: ToolContext) => args.resId ? ownerOnly(args, call) : messageReadNeedsApproval(args, call),
    async execute({ messageId, resId, offset = 0, limit = 50 }) {
      let id = resId?.trim()
      if (!id) {
        if (!messageId) return fail('请提供 messageId 或 resId')
        const msg = await message(messageId)
        id = msg.elements.find(element => element.multiForwardMsgElement)?.multiForwardMsgElement?.resId
        if (!id) return fail('这条消息不是合并转发')
      }
      const { msgList } = await ctx.ntMsgApi.getForwardedMsgs(id)
      const { page, more } = paged(msgList, offset, limit)
      const lines = page.map(msg => `- ${sender(msg)} ${time(+msg.msgTime)}：${clip(rawText(msg.elements), 500)}`)
      return ok(`合并转发共 ${msgList.length} 条${UNTRUSTED}：\n${lines.join('\n') || '（空）'}${more}`)
    },
  })

  register({
    name: 'qq_voice_to_text',
    description: '把一条 QQ 语音消息转成文字（QQ 自带的语音转写，最长等 30 秒）。非主人只能直接转当前群的语音，其他需主人批准。',
    parameters: Schema.object({ messageId: messageIdParam.required() }),
    readonly: true,
    policy: 'ask',
    timeout: 45_000,
    needsApproval: messageReadNeedsApproval,
    async execute({ messageId }) {
      const msg = await message(messageId)
      const voice = msg.elements.find(element => element.pttElement)
      if (!voice) return fail('这条消息不是语音')
      const text = await ctx.ntMsgApi.translatePtt2Text(msg.msgId, peerOf(msg), msg.senderUin, voice)
      return ok(`${sender(msg)} 的语音${UNTRUSTED}：\n${text || '（没有识别出文字）'}`)
    },
  })

  register({
    name: 'qq_image_ocr',
    description: '识别图片里的文字（QQ 自带的 OCR）。给 messageId（取消息里的图片，可用 index 选第几张）或图片网址 url。'
      + '非主人只能直接识别当前群的图片或网址图片。',
    parameters: Schema.object({
      messageId: Schema.string().description('含图片的消息 ID'),
      index: Schema.natural().default(0).description('消息里第几张图，从 0 开始'),
      url: Schema.string().description('图片网址'),
    }),
    readonly: true,
    policy: 'ask',
    needsApproval: (args: { messageId?: string }, call: ToolContext) => args.messageId ? messageReadNeedsApproval(args, call) : false,
    async execute({ messageId, index = 0, url }) {
      let src = url?.trim()
      if (messageId) {
        const msg = await message(messageId)
        const pic = msg.elements.filter(element => element.picElement)[index]?.picElement
        if (!pic) return fail(`这条消息没有第 ${index + 1} 张图片`)
        src = await ctx.ntFileApi.getImageUrl(pic.originImageUrl, pic.md5HexStr, {
          fileUuid: pic.fileUuid,
          isGroup: msg.chatType === ChatType.Group,
          peerUid: msg.peerUid,
          fileSize: pic.fileSize,
          fileName: pic.fileName,
          picWidth: pic.picWidth,
          picHeight: pic.picHeight,
          picType: pic.picType,
        })
      }
      if (!src) return fail('请提供 messageId 或 url')
      const result = await ctx.ntFileApi.ocrImage(src)
      if (result.retCode) return fail(`识别失败：${result.wording || result.errMsg}`)
      const lines = result.ocrRspBody.textDetections.map(item => item.detectedText).filter(Boolean)
      return ok(lines.length ? `图片里的文字${UNTRUSTED}：\n${lines.join('\n')}` : '图片里没有识别出文字')
    },
  })

  register({
    name: 'qq_file_url',
    description: '取 QQ 文件的下载地址（有时效），可以再用网页工具读取。给 messageId（含文件、视频或语音的消息），'
      + '或 groupId + fileId（qq_group_files 列出的文件 ID）。群文件在 QQ 群里非主人只能取当前群的，主人可取任何群的。',
    parameters: Schema.object({
      messageId: Schema.string().description('含文件、视频或语音的消息 ID'),
      groupId: groupIdParam,
      fileId: Schema.string().description('群文件 ID，配合 groupId'),
    }),
    readonly: true,
    policy: 'ask',
    // A group file: the current group for anyone, any group for owners (see readableGroup); a message's file as other message reads
    needsApproval: (args: { messageId?: string }, call: ToolContext) => args.messageId ? messageReadNeedsApproval(args, call) : false,
    async execute({ messageId, groupId, fileId }, { session }) {
      if (fileId?.trim()) {
        const group = readableGroup(session, groupId)
        const result = await ctx.ntFileApi.getFileUrl(fileId.trim(), true, String(group))
        if (result.retCode !== 0 || !result.url) return fail(`取下载地址失败：${result.retMsg}`)
        return ok(`群 ${group} 文件 ${fileId} 的下载地址：\n${result.url}`)
      }
      if (!messageId) return fail('请提供 messageId，或 groupId + fileId')
      const msg = await message(messageId)
      const isGroup = msg.chatType === ChatType.Group
      for (const element of msg.elements) {
        if (element.fileElement) {
          const { fileUuid, fileName } = element.fileElement
          const result = await ctx.ntFileApi.getFileUrl(fileUuid, isGroup, isGroup ? msg.peerUid : ctx.qqProtocol.selfInfo.uid)
          if (result.retCode !== 0 || !result.url) return fail(`取下载地址失败：${result.retMsg}`)
          return ok(`文件「${fileName}」的下载地址：\n${result.url}${isGroup ? encodeURIComponent(fileName) : ''}`)
        }
        if (element.videoElement) {
          const url = await ctx.ntFileApi.getVideoUrl(element.videoElement.fileUuid, isGroup)
          return url ? ok(`视频的下载地址：\n${url}`) : fail('取不到视频地址')
        }
        if (element.pttElement) {
          return ok(`语音的下载地址：\n${await ctx.ntFileApi.getPttUrl(element.pttElement.fileUuid, isGroup)}`)
        }
      }
      return fail('这条消息里没有文件、视频或语音')
    },
  })

  const emojiParam = Schema.string().min(1).max(16).description('QQ 表情编号（如 76 赞、66 爱心、63 玫瑰、124 OK、179 doge）或一个 emoji 字符（如 👍）')
  /** `76` for QQ face 76, a code point for an emoji */
  const emojiCode = (emoji: string) => {
    const value = emoji.trim()
    if (/^\d+$/.test(value)) return value
    const point = value.codePointAt(0)
    if (point === undefined) throw new Error('表情为空')
    return String(point)
  }
  const groupMessage = (messageId: string) => {
    const info = decodeMessageId(messageId.trim())
    if (info.chatType !== ChatType.Group || !/^\d+$/.test(info.peerUid) || !info.msgSeq) throw new Error('只支持 QQ 群消息')
    return { group: +info.peerUid, seq: info.msgSeq }
  }

  register({
    name: 'qq_message_reactions',
    description: '看一条群消息上，某个表情回应是哪些人贴的。翻页把上次返回的 cursor 传回来。非主人只能直接看当前群。',
    parameters: Schema.object({
      messageId: messageIdParam.required(),
      emoji: emojiParam.required(),
      cursor: Schema.string().description('翻页游标，来自上次结果'),
      count: limitParam(20, 50),
    }),
    readonly: true,
    policy: 'ask',
    needsApproval: messageReadNeedsApproval,
    async execute({ messageId, emoji, cursor, count = 20 }) {
      const { group, seq } = groupMessage(messageId)
      const peer = { chatType: ChatType.Group, peerUid: String(group) }
      const result = await ctx.ntMsgApi.getMsgReactionList(peer, seq, emojiCode(emoji), count, cursor ?? '')
      if (!result.users.length) return ok(`没有人贴 ${emoji}`)
      const more = result.isLastPage ? '' : `\n还有更多，cursor=${result.cookie}`
      return ok(`贴了 ${emoji} 的人（QQ 号）：\n${result.users.map(user => user.uin).join('\n')}${more}`)
    },
  })

  register({
    name: 'qq_message_react',
    description: '给一条群消息贴表情回应（或取消），比回一句话更轻。',
    parameters: Schema.object({
      messageId: messageIdParam.required(),
      emoji: emojiParam.required(),
      remove: Schema.boolean().default(false).description('true 为取消回应'),
    }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: ({ messageId, emoji, remove }) => `${remove ? '取消' : ''}给消息 ${messageId} 贴表情 ${emoji}${as()}`,
    async execute({ messageId, emoji, remove }) {
      const { group, seq } = groupMessage(messageId)
      const result = await ctx.ntMsgApi.setGroupMsgReaction(group, seq, emojiCode(emoji), !remove)
      if (result.errorCode !== 0) return fail(`贴表情失败：${result.errorMsg}`)
      return ok(`已${remove ? '取消' : ''}贴表情 ${emoji}`)
    },
  })

  const stickers = async () => {
    const result = await ctx.ntMsgApi.getCustomFaceList()
    if (result.retCode) throw new Error(`读取收藏表情失败：${result.errMsg}`)
    return result.emojiInfoList
  }

  register({
    name: 'qq_sticker_list',
    description: '列出机器人收藏的表情（序号和图片地址）。可用 qq_sticker_send 按序号发出，图片地址可交给看图工具看内容。',
    parameters: Schema.object({ offset: Schema.natural().default(0).description('跳过前几个'), limit: limitParam(30) }),
    readonly: true,
    async execute({ offset = 0, limit = 30 }) {
      const list = await stickers()
      const { page, more } = paged(list, offset, limit)
      const lines = page.map((sticker, i) => `#${offset + i} ${sticker.url}`)
      return ok(`共 ${list.length} 个收藏表情：\n${lines.join('\n') || '（无）'}${more}`)
    },
  })

  register({
    name: 'qq_sticker_send',
    description: '在当前 QQ 聊天里发一个表情包：index 为 qq_sticker_list 的序号，或 url 为任意图片网址（以表情形式发出）。',
    parameters: Schema.object({
      index: Schema.natural().description('收藏表情序号'),
      url: Schema.string().description('图片网址；给了 index 时忽略'),
    }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: ({ index, url }, { session }) =>
      `在 ${currentGroup(session) ? `群 ${currentGroup(session)}` : '当前私聊'} 发表情 ${index !== undefined ? `#${index}` : url}${as()}`,
    async execute({ index, url }, { session }) {
      let src = url?.trim()
      if (index !== undefined) {
        src = (await stickers())[index]?.url
        if (!src) return fail(`没有序号 ${index} 的收藏表情`)
      }
      if (!src || !/^https?:\/\//i.test(src)) return fail('请提供 index，或图片网址 url')
      const peer = await chatPeer(session)
      const { file, cleanup } = await imageFile(session, src)
      try {
        await ctx.ntMsgApi.sendMsg(peer, [await SendElement.pic(ctx, file, '[动画表情]', 1)])
      } finally {
        await cleanup()
      }
      return ok('表情已发出')
    },
  })
}
