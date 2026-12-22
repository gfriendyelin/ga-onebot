import Schema from 'schemastery'
import { ChatType } from '../ntqqapi/types'
import { decodeMessageId } from '../universal/utils'
import {
  type AgentSession, type Kit, clip, currentGroup, decodeEntities, errorText, fail, GENDER, groupIdParam, groupOf,
  readableGroup, isOwner, keyword, ok, ownerOnly, paged, ROLE, time, UNTRUSTED,
} from './shared'

// Friends, groups, members, notices, essence and files; pokes, profile likes, group cards and essence messages
export function apply({ ctx, register, selfUin, as, uidOf }: Kit) {
  // ---- Reads -------------------------------------------------------------------------------------------------------

  register({
    name: 'qq_friend_list',
    description: '列出机器人 QQ 账号的好友（QQ 号、昵称、备注、分组）。好友可能很多，用 keyword 筛选或用 offset 翻页。非主人调用需主人批准。',
    parameters: Schema.object({
      keyword,
      offset: Schema.natural().default(0).description('跳过前几条'),
      limit: Schema.natural().min(1).max(100).default(30).description('最多返回几条'),
    }),
    readonly: true,
    policy: 'ask',
    needsApproval: ownerOnly,
    async execute({ keyword, offset = 0, limit = 30 }) {
      const { friends } = await ctx.ntFriendApi.getFriends(false)
      const word = keyword?.trim().toLowerCase()
      const matched = friends.filter(friend => !friend.isSelf && (!word
        || String(friend.uin).includes(word) || friend.nick.toLowerCase().includes(word) || friend.remark.toLowerCase().includes(word)))
      const { page, more } = paged(matched, offset, limit)
      const lines = page.map(friend => `${friend.uin} ${friend.nick}${friend.remark ? `（备注 ${friend.remark}）` : ''} [${friend.categoryName || '默认分组'} #${friend.categoryId}]`)
      return ok(`共 ${matched.length} 个好友${word ? `匹配「${keyword}」` : ''}，第 ${offset + 1}-${offset + page.length} 个：\n${lines.join('\n') || '（无）'}${more}`)
    },
  })

  register({
    name: 'qq_group_list',
    description: '列出机器人 QQ 账号加入的群（群号、群名、人数、机器人在群里的身份）。用 keyword 筛选或 offset 翻页。非主人调用需主人批准。',
    parameters: Schema.object({
      keyword,
      offset: Schema.natural().default(0).description('跳过前几条'),
      limit: Schema.natural().min(1).max(100).default(30).description('最多返回几条'),
    }),
    readonly: true,
    policy: 'ask',
    needsApproval: ownerOnly,
    async execute({ keyword, offset = 0, limit = 30 }) {
      const groups = await ctx.ntGroupApi.getGroups(false)
      const word = keyword?.trim().toLowerCase()
      const matched = groups.filter(group => !word || String(group.groupCode).includes(word)
        || group.groupName.toLowerCase().includes(word) || group.remark.toLowerCase().includes(word))
      const { page, more } = paged(matched, offset, limit)
      const lines = page.map(group => `${group.groupCode} ${group.groupName}${group.remark ? `（备注 ${group.remark}）` : ''} ${group.memberCount}/${group.maxMemberCount} 人，机器人是${ROLE[group.memberRole] ?? '成员'}`)
      return ok(`共 ${matched.length} 个群${word ? `匹配「${keyword}」` : ''}，第 ${offset + 1}-${offset + page.length} 个：\n${lines.join('\n') || '（无）'}${more}`)
    },
  })

  register({
    name: 'qq_user_info',
    description: '查看一个 QQ 号的公开资料（昵称、签名、性别、年龄、等级、地区、会员）；若是机器人的好友，再附上备注和分组（仅主人可见）。',
    parameters: Schema.object({
      userId: Schema.natural().required().description('QQ 号'),
    }),
    readonly: true,
    async execute({ userId }, { session }) {
      const user = await ctx.ntUserApi.getUserByUin(userId)
      const lines = [
        `QQ ${user.uin} ${user.nick}`,
        user.bio && `签名：${clip(user.bio)}`,
        `性别 ${GENDER[user.gender] ?? '未知'}，年龄 ${user.age || '未知'}，等级 ${user.level}`,
        [user.country, user.city].filter(Boolean).length ? `地区：${[user.country, user.city].filter(Boolean).join(' ')}` : '',
        user.school && `学校：${user.school}`,
        user.isSvip ? `超级会员 ${user.vipLevel} 级` : user.isVip ? `会员 ${user.vipLevel} 级` : '',
        user.registerTime ? `注册于 ${time(user.registerTime)}` : '',
      ]
      if (isOwner(session)) {
        const friend = (await ctx.ntFriendApi.getFriends(false)).friends.find(friend => friend.uin === userId)
        lines.push(friend ? `是好友，备注「${friend.remark || '无'}」，分组「${friend.categoryName || '默认分组'}」` : '不是好友')
      }
      return ok(lines.filter(Boolean).join('\n'))
    },
  })

  register({
    name: 'qq_group_member_info',
    description: '查看群成员：给 userId 看一个人的群名片、头衔、等级、身份、入群和最后发言时间；不给则按 keyword 搜成员列表。在 QQ 群里非主人只能查当前群，主人可查任何群。',
    parameters: Schema.object({
      groupId: groupIdParam,
      userId: Schema.natural().description('成员 QQ 号；省略则列出成员'),
      keyword,
      offset: Schema.natural().default(0).description('列成员时跳过前几条'),
      limit: Schema.natural().min(1).max(100).default(30).description('列成员时最多返回几条'),
    }),
    readonly: true,
    async execute({ groupId, userId, keyword, offset = 0, limit = 30 }, { session }) {
      const group = readableGroup(session, groupId)
      const describe = (member: { uin: number; nick: string; cardName: string; specialTitle: string; level: number; role: number; joinedAt: number; lastSpokeAt: number; shutupExpireTime: number }) =>
        `${member.uin} ${member.cardName || member.nick}${member.cardName ? `（昵称 ${member.nick}）` : ''} ${ROLE[member.role] ?? '成员'}`
        + `${member.specialTitle ? `，头衔「${member.specialTitle}」` : ''}，等级 ${member.level}`
      if (userId) {
        const member = await ctx.ntGroupApi.getGroupMemberByUin(group, userId, false)
        if (!member) return fail(`群 ${group} 里没有 ${userId}`)
        const muted = member.shutupExpireTime * 1000 > Date.now() ? `\n禁言到 ${time(member.shutupExpireTime)}` : ''
        return ok(`群 ${group}：${describe(member)}\n入群 ${time(member.joinedAt)}，最后发言 ${time(member.lastSpokeAt)}${muted}`)
      }
      const members = await ctx.ntGroupApi.getGroupMembers(group, false)
      const word = keyword?.trim().toLowerCase()
      const matched = members.filter(member => !word || String(member.uin).includes(word)
        || member.nick.toLowerCase().includes(word) || member.cardName.toLowerCase().includes(word))
      const { page, more } = paged(matched, offset, limit)
      return ok(`群 ${group} 共 ${matched.length} 个成员${word ? `匹配「${keyword}」` : ''}：\n${page.map(describe).join('\n') || '（无）'}${more}`)
    },
  })

  register({
    name: 'qq_group_notices',
    description: '读取机器人所在群的群公告（公告 ID、发布者、时间、标题、正文，最近 20 条）。任何人可用，不需要主人批准。',
    parameters: Schema.object({
      groupId: groupIdParam,
      limit: Schema.natural().min(1).max(20).default(10).description('最多返回几条'),
    }),
    // Notices are for every member to read: free for anyone, in any group of the bot
    readonly: true,
    async execute({ groupId, limit = 10 }, { session }) {
      const group = groupOf(session, groupId)
      const result = await ctx.ntWebApi.getGroupBulletinList(group)
      if (result.ec !== 0) return fail(`读取群公告失败：${result.em}`)
      const notices = [...result.inst ?? [], ...result.feeds ?? []].slice(0, limit)
      if (!notices.length) return ok(`群 ${group} 没有公告`)
      const lines = notices.map(notice => {
        const title = notice.msg.title ? `「${decodeEntities(notice.msg.title)}」` : ''
        const pics = notice.msg.pics?.length ? ` [${notice.msg.pics.length} 张图]` : ''
        return `- [公告 ID ${notice.fid}] ${time(notice.pubt)} ${notice.u}${notice.pinned ? ' 置顶' : ''} ${title}${clip(decodeEntities(notice.msg.text), 500)}${pics}`
      })
      return ok(`群 ${group} 的公告${UNTRUSTED}：\n${lines.join('\n')}`)
    },
  })

  register({
    name: 'qq_group_essence',
    description: '读取群精华消息列表（发送者、内容、设精华的人和时间）。在 QQ 群里非主人只能读当前群，主人可读任何群。',
    parameters: Schema.object({
      groupId: groupIdParam,
      page: Schema.natural().default(0).description('页码，从 0 开始'),
      pageSize: Schema.natural().min(1).max(50).default(20).description('每页几条'),
    }),
    readonly: true,
    async execute({ groupId, page = 0, pageSize = 20 }, { session }) {
      const group = readableGroup(session, groupId)
      const result = await ctx.ntWebApi.getGroupEssenceList(group, page, pageSize)
      if (result.retcode !== 0) return fail(`读取群精华失败：${result.retmsg}`)
      const list = result.data.msg_list ?? []
      if (!list.length) return ok(`群 ${group} 第 ${page} 页没有精华消息`)
      const lines = list.map(item => {
        const content = item.msg_content.map(part => part.text ?? (part.image_url ? '[图片]' : '')).join('')
        return `- seq ${item.msg_seq} ${item.sender_nick}(${item.sender_uin}) ${time(item.sender_time)}：${clip(content)}（${item.add_digest_nick} 设于 ${time(item.add_digest_time)}）`
      })
      const more = result.data.is_end ? '' : `\n还有更多，page=${page + 1} 继续`
      return ok(`群 ${group} 的精华消息${UNTRUSTED}：\n${lines.join('\n')}${more}`)
    },
  })

  register({
    name: 'qq_group_files',
    description: '列出群文件（文件夹、文件名、文件 ID、大小、上传者、时间）。文件 ID 可交给 qq_file_url 取下载地址。folderId 用返回里的文件夹 ID 进入子文件夹，默认根目录。在 QQ 群里非主人只能看当前群，主人可看任何群。',
    parameters: Schema.object({
      groupId: groupIdParam,
      folderId: Schema.string().default('/').description('文件夹 ID，根目录为 /'),
      offset: Schema.natural().default(0).description('跳过前几条'),
      limit: Schema.natural().min(1).max(100).default(50).description('最多返回几条'),
    }),
    readonly: true,
    async execute({ groupId, folderId = '/', offset = 0, limit = 50 }, { session }) {
      const group = readableGroup(session, groupId)
      const result = await ctx.ntGroupApi.getGroupFileList(group, folderId || '/', offset, limit)
      if (result.retCode !== 0) return fail(`读取群文件失败：${result.clientWording || result.retMsg}`)
      const size = (bytes: number) => bytes >= 1 << 30 ? `${(bytes / (1 << 30)).toFixed(1)}G` : bytes >= 1 << 20 ? `${(bytes / (1 << 20)).toFixed(1)}M` : `${Math.ceil(bytes / 1024)}K`
      const lines = result.items.map(item => item.folderInfo
        ? `📁 ${item.folderInfo.folderName}（ID ${item.folderInfo.folderId}，${item.folderInfo.totalFileCount} 个文件，${item.folderInfo.creatorName} 创建）`
        : item.fileInfo
          ? `📄 ${item.fileInfo.fileName}（文件 ID ${item.fileInfo.fileId}）${size(item.fileInfo.fileSize)}，${item.fileInfo.uploaderName}(${item.fileInfo.uploaderUin}) ${time(item.fileInfo.uploadedTime)} 上传，下载 ${item.fileInfo.downloadedTimes} 次`
          : '')
        .filter(Boolean)
      const more = result.isEnd ? '' : `\n还有更多，offset=${result.nextIndex} 继续`
      return ok(`群 ${group} 文件夹 ${folderId} 共 ${result.allFileCount} 项：\n${lines.join('\n') || '（空）'}${more}`)
    },
  })

  // ---- Writes: as the bot account; owners at once, anyone else after an owner's approval -------------------------

  register({
    name: 'qq_poke',
    description: '戳一戳（拍一拍）某人。在群里戳群成员要给 groupId（QQ 群聊里省略则当前群）；私聊戳好友设 private=true。',
    parameters: Schema.object({
      userId: Schema.natural().required().description('被戳的 QQ 号'),
      groupId: groupIdParam,
      private: Schema.boolean().default(false).description('在私聊里戳好友'),
    }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: ({ userId, groupId, private: direct }, { session }) => direct
      ? `私聊戳一戳好友 ${userId}${as()}`
      : `在群 ${groupId ?? currentGroup(session) ?? '?'} 戳一戳 ${userId}${as()}`,
    async execute({ userId, groupId, private: direct }, { session }) {
      const result = direct
        ? await ctx.ntFriendApi.sendFriendNudge(userId, false)
        : await ctx.ntGroupApi.sendGroupNudge(groupOf(session, groupId), userId)
      if (result.errorCode !== 0) return fail(`戳一戳失败：${result.errorMsg}`)
      return ok(`已戳了戳 ${userId}`)
    },
  })

  register({
    name: 'qq_profile_like',
    description: '给某人的 QQ 资料卡点赞。每天对同一个人有次数上限（普通约 10 次，会员更多），超出会失败。',
    parameters: Schema.object({
      userId: Schema.natural().required().description('QQ 号'),
      times: Schema.natural().min(1).max(20).default(1).description('赞几次'),
    }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: ({ userId, times = 1 }) => `给 ${userId} 的资料卡点赞 ${times} 次${as()}`,
    async execute({ userId, times = 1 }) {
      const result = await ctx.ntUserApi.sendProfileLike(await uidOf(userId), times)
      if (result.errorCode !== 0) return fail(`点赞失败（可能今天的次数用完了）：${result.errorMsg}`)
      return ok(`已给 ${userId} 的资料卡点赞 ${times} 次`)
    },
  })

  register({
    name: 'qq_group_card_set',
    description: '修改群名片：改自己的（userId 为机器人 QQ 号或省略）随时可以；改别人的需要机器人是管理员或群主。card 为空字符串表示清除名片。',
    parameters: Schema.object({
      groupId: groupIdParam,
      userId: Schema.natural().description('成员 QQ 号；省略为机器人自己'),
      card: Schema.string().max(60).required().description('新名片；空字符串清除'),
    }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: ({ groupId, userId, card }, { session }) =>
      `把群 ${groupId ?? currentGroup(session) ?? '?'} 里 ${userId ?? selfUin()} 的群名片改为「${card}」${as()}`,
    async execute({ groupId, userId, card }, { session }) {
      const group = groupOf(session, groupId)
      const uin = userId ?? +selfUin()
      const result = await ctx.ntGroupApi.setGroupMemberCard(group, await uidOf(uin, group), card)
      if (result.errorCode !== 0) return fail(`修改群名片失败（改别人的需要管理员权限）：${result.errorMsg}`)
      return ok(card ? `已把群 ${group} 里 ${uin} 的名片改为「${card}」` : `已清除群 ${group} 里 ${uin} 的名片`)
    },
  })

  type EssenceArgs = { messageId?: string; groupId?: number; messageSeq?: number; remove?: boolean }
  const essenceTarget = (session: AgentSession, { messageId, groupId, messageSeq }: EssenceArgs) => {
    if (messageId?.trim()) {
      const info = decodeMessageId(messageId.trim())
      if (info.chatType !== ChatType.Group || !/^\d+$/.test(info.peerUid) || !info.msgSeq) throw new Error('messageId 不是 QQ 群消息的 ID')
      return { group: +info.peerUid, seq: info.msgSeq }
    }
    if (!messageSeq) throw new Error('请提供 messageId，或 messageSeq（配合 groupId）')
    return { group: groupOf(session, groupId), seq: messageSeq }
  }

  register<EssenceArgs>({
    name: 'qq_group_essence_set',
    description: '把一条群消息设为精华或取消精华（需要机器人是管理员或群主）。用 messageId（聊天记录里的消息 ID），'
      + '或 messageSeq + groupId（qq_group_essence 列出的 seq）。',
    parameters: Schema.object({
      messageId: Schema.string().description('消息 ID'),
      groupId: groupIdParam,
      messageSeq: Schema.natural().description('消息 seq，配合 groupId'),
      remove: Schema.boolean().default(false).description('true 为取消精华'),
    }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: (args, { session }) => {
      try {
        const { group, seq } = essenceTarget(session, args)
        return `${args.remove ? '取消' : '设置'}群 ${group} 消息 seq ${seq} 的精华${as()}`
      } catch (error) {
        return `${args.remove ? '取消' : '设置'}精华：${errorText(error)}`
      }
    },
    async execute(args, { session }) {
      const { group, seq } = essenceTarget(session, args)
      let message = ctx.store.getMsgBySeq(String(group), seq)
      if (!message) message = (await ctx.ntMsgApi.getSingleMsg({ chatType: ChatType.Group, peerUid: String(group), }, seq)).msgList[0]
      if (!message) return fail(`找不到群 ${group} 的消息 seq ${seq}`)
      const result = args.remove
        ? await ctx.ntGroupApi.removeGroupEssence(group, seq, message.msgRandom)
        : await ctx.ntGroupApi.addGroupEssence(group, seq, message.msgRandom)
      if (result.retCode !== 0) return fail(`${args.remove ? '取消' : '设置'}精华失败（需要管理员权限）：${result.retMsg}`)
      return ok(`已${args.remove ? '取消' : '设置'}群 ${group} 消息 seq ${seq} 的精华`)
    },
  })
}
