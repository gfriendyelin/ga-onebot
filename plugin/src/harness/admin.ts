import Schema from 'schemastery'
import { FriendReqType, GroupNotificationType, RequestState } from '../ntqqapi/types'
import {
  type Kit, clip, currentGroup, fail, groupIdParam, groupOf, readableGroup, limitParam, ok, ownerOnly, time,
  UNTRUSTED,
} from './shared'

const GROUP_REQUEST: Record<number, string> = {
  [GroupNotificationType.JoinRequest]: '申请加群',
  [GroupNotificationType.Invitation]: '邀请机器人进群',
  [GroupNotificationType.InvitedJoinRequest]: '被邀请加群',
}
const REQUEST_STATE: Record<number, string> = {
  [RequestState.Unhandle]: '待处理',
  [RequestState.Agreed]: '已同意',
  [RequestState.Refused]: '已拒绝',
  [RequestState.Ignored]: '已忽略',
}
const FRIEND_STATE: Record<number, string> = {
  [FriendReqType.PeerInitiator]: '待处理',
  [FriendReqType.MeAgreed]: '已同意',
  [FriendReqType.MeAgreedAndAdded]: '已同意',
  [FriendReqType.MeRefused]: '已拒绝',
  [FriendReqType.MeIgnored]: '已忽略',
}

// Join requests and friend requests; notices, special titles, admins and muting the whole group. Muting or kicking
// one member and recalling messages are harness's own guild_mute / guild_kick / message_delete
export function apply({ ctx, register, as, uidOf, uinOf }: Kit) {
  const groupRequests = async () => {
    const [normal, doubt] = await Promise.all([
      ctx.ntGroupApi.getGroupNotifications(false, 50),
      ctx.ntGroupApi.getGroupNotifications(true, 50),
    ])
    return [
      ...normal.notifications.map(item => ({ ...item, doubt: false })),
      ...doubt.notifications.map(item => ({ ...item, doubt: true })),
    ].filter(item => item.type in GROUP_REQUEST)
  }

  register({
    name: 'qq_group_requests',
    description: '看机器人管理的群收到的加群申请和进群邀请（申请人、理由、状态、seq）。用 qq_group_request_handle 按 seq 处理。'
      + '给 groupId 只看一个群；pendingOnly 默认只看待处理的。非主人调用需主人批准。',
    parameters: Schema.object({
      groupId: Schema.natural().description('只看这个群'),
      pendingOnly: Schema.boolean().default(true).description('只看待处理的'),
    }),
    readonly: true,
    policy: 'ask',
    needsApproval: ownerOnly,
    async execute({ groupId, pendingOnly = true }) {
      const requests = (await groupRequests()).filter(item => (!groupId || item.group.groupCode === groupId)
        && (!pendingOnly || item.requestState === RequestState.Unhandle))
      if (!requests.length) return ok(pendingOnly ? '没有待处理的加群申请' : '没有加群申请')
      const lines = await Promise.all(requests.map(async item => {
        const user = item.type === GroupNotificationType.Invitation ? item.user2 ?? item.user1 : item.user1
        const uin = user ? await uinOf(user.uid) : undefined
        const inviter = item.type === GroupNotificationType.InvitedJoinRequest && item.user2 ? `，邀请人 ${item.user2.nickName}` : ''
        return `- seq ${item.sequence} 群 ${item.group.groupName}(${item.group.groupCode}) ${GROUP_REQUEST[item.type]}：`
          + `${user?.nickName ?? '?'}(${uin ?? user?.uid ?? '?'})${inviter}${item.doubt ? '（被过滤的可疑申请）' : ''}`
          + ` ${time(item.time ?? 0)} [${REQUEST_STATE[item.requestState] ?? item.requestState}]`
          + `${item.comment ? `\n    理由：${clip(item.comment, 200)}` : ''}`
      }))
      return ok(`加群申请${UNTRUSTED}：\n${lines.join('\n')}`)
    },
  })

  register({
    name: 'qq_group_request_handle',
    description: '同意或拒绝一条加群申请或进群邀请（seq 来自 qq_group_requests）。拒绝时可附理由。同意邀请会让机器人进群。',
    parameters: Schema.object({
      seq: Schema.natural().required().description('申请的 seq'),
      approve: Schema.boolean().required().description('true 同意，false 拒绝'),
      reason: Schema.string().max(100).description('拒绝理由'),
    }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: ({ seq, approve, reason }) => `${approve ? '同意' : '拒绝'}加群申请 seq ${seq}${reason ? `，理由「${reason}」` : ''}${as()}`,
    async execute({ seq, approve, reason }) {
      const request = (await groupRequests()).find(item => item.sequence === seq)
      if (!request) return fail(`找不到 seq ${seq} 的加群申请`)
      if (request.requestState !== RequestState.Unhandle) return fail(`这条申请${REQUEST_STATE[request.requestState] ?? '已处理'}`)
      const result = await ctx.ntGroupApi.setGroupRequest(request.doubt, request.group.groupCode, seq, request.type, approve, reason ?? '')
      if (result.errorCode !== 0) return fail(`处理失败：${result.errorMsg}`)
      return ok(`已${approve ? '同意' : '拒绝'}群 ${request.group.groupCode} 的申请 seq ${seq}`)
    },
  })

  const friendRequests = async (limit = 30) => {
    const [normal, doubt] = await Promise.all([
      ctx.ntFriendApi.getFriendRequests(limit),
      ctx.ntFriendApi.getDoubtFriendRequests(limit),
    ])
    return [
      ...normal.filter(item => !item.isInitiator).map(item => ({
        uid: item.friendUid, nick: '', comment: item.comment, source: item.source, time: item.timestamp, state: item.state, doubt: false,
      })),
      ...doubt.map(item => ({
        uid: item.sourceUid, nick: item.sourceNickname, comment: item.comment, source: item.source, time: item.timestamp,
        state: FriendReqType.PeerInitiator, doubt: true,
      })),
    ]
  }

  register({
    name: 'qq_friend_requests',
    description: '看别人发给机器人的好友申请（QQ 号、验证消息、来源、状态）。用 qq_friend_request_handle 按 QQ 号处理。非主人调用需主人批准。',
    parameters: Schema.object({
      pendingOnly: Schema.boolean().default(true).description('只看待处理的'),
      limit: limitParam(20, 50),
    }),
    readonly: true,
    policy: 'ask',
    needsApproval: ownerOnly,
    async execute({ pendingOnly = true, limit = 20 }) {
      const requests = (await friendRequests(limit)).filter(item => !pendingOnly || item.state === FriendReqType.PeerInitiator)
      if (!requests.length) return ok(pendingOnly ? '没有待处理的好友申请' : '没有好友申请')
      const lines = await Promise.all(requests.map(async item => {
        const uin = await uinOf(item.uid)
        return `- ${item.nick ? `${item.nick}` : ''}(${uin ?? item.uid}) ${time(item.time)} 来自${item.source || '未知'}`
          + `${item.doubt ? '（被过滤的可疑申请）' : ''} [${FRIEND_STATE[item.state] ?? item.state}]`
          + `${item.comment ? `\n    验证消息：${clip(item.comment, 200)}` : ''}`
      }))
      return ok(`好友申请${UNTRUSTED}：\n${lines.join('\n')}`)
    },
  })

  register({
    name: 'qq_friend_request_handle',
    description: '同意或拒绝一个人的好友申请（userId 来自 qq_friend_requests）。被过滤的可疑申请只能同意。',
    parameters: Schema.object({
      userId: Schema.natural().required().description('申请人 QQ 号'),
      approve: Schema.boolean().required().description('true 同意，false 拒绝'),
    }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: ({ userId, approve }) => `${approve ? '同意' : '拒绝'} ${userId} 的好友申请${as()}`,
    async execute({ userId, approve }) {
      const requests = (await friendRequests(50)).filter(item => item.state === FriendReqType.PeerInitiator)
      let request
      for (const item of requests) {
        if (await uinOf(item.uid) === userId) {
          request = item
          break
        }
      }
      if (!request) return fail(`没有 ${userId} 待处理的好友申请`)
      if (request.doubt && !approve) return fail('被过滤的可疑申请不能拒绝，不理会即可')
      const result = request.doubt
        ? await ctx.ntFriendApi.approvalDoubtFriendRequest(request.uid)
        : await ctx.ntFriendApi.approvalFriendRequest(request.uid, approve)
      if (result.errorCode !== 0) return fail(`处理失败：${result.errorMsg}`)
      return ok(`已${approve ? '同意' : '拒绝'} ${userId} 的好友申请`)
    },
  })

  register({
    name: 'qq_group_notice_publish',
    description: '发布群公告（需要机器人是管理员或群主）。pinned 置顶；confirmRequired 要求群成员确认。',
    parameters: Schema.object({
      groupId: groupIdParam,
      content: Schema.string().required().min(1).max(1000).description('公告正文'),
      pinned: Schema.boolean().default(false).description('置顶'),
      confirmRequired: Schema.boolean().default(false).description('需要群成员确认收到'),
    }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: ({ groupId, content, pinned }, { session }) =>
      `在群 ${groupId ?? currentGroup(session) ?? '?'} 发布${pinned ? '置顶' : ''}公告${as()}：\n${content}`,
    async execute({ groupId, content, pinned, confirmRequired }, { session }) {
      const group = groupOf(session, groupId)
      const result = await ctx.ntWebApi.publishGroupBulletin(group, content, +!!pinned, 1, 0, 0, +!!confirmRequired) as { ec: number; em: string }
      if (result.ec !== 0) return fail(`发布公告失败（需要管理员权限）：${result.em}`)
      return ok(`已在群 ${group} 发布公告`)
    },
  })

  register({
    name: 'qq_group_notice_delete',
    description: '删除一条群公告（需要机器人是管理员或群主）。noticeId 来自 qq_group_notices 的公告 ID。',
    parameters: Schema.object({
      groupId: groupIdParam,
      noticeId: Schema.string().required().min(1).description('公告 ID'),
    }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: ({ groupId, noticeId }, { session }) => `删除群 ${groupId ?? currentGroup(session) ?? '?'} 的公告 ${noticeId}${as()}`,
    async execute({ groupId, noticeId }, { session }) {
      const group = groupOf(session, groupId)
      const result = await ctx.ntWebApi.deleteGroupBulletin(group, noticeId) as { ec: number; em: string }
      if (result.ec !== 0) return fail(`删除公告失败：${result.em}`)
      return ok(`已删除群 ${group} 的公告 ${noticeId}`)
    },
  })

  register({
    name: 'qq_group_special_title',
    description: '给群成员设置专属头衔（需要机器人是群主）。title 为空字符串表示清除。',
    parameters: Schema.object({
      groupId: groupIdParam,
      userId: Schema.natural().required().description('成员 QQ 号'),
      title: Schema.string().max(18).required().description('头衔；空字符串清除'),
    }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: ({ groupId, userId, title }, { session }) =>
      `把群 ${groupId ?? currentGroup(session) ?? '?'} 里 ${userId} 的头衔${title ? `设为「${title}」` : '清除'}${as()}`,
    async execute({ groupId, userId, title }, { session }) {
      const group = groupOf(session, groupId)
      const result = await ctx.ntGroupApi.setGroupMemberSpecialTitle(group, await uidOf(userId, group), title)
      if (result.errorCode !== 0) return fail(`设置头衔失败（需要群主权限）：${result.errorMsg}`)
      return ok(title ? `已把群 ${group} 里 ${userId} 的头衔设为「${title}」` : `已清除群 ${group} 里 ${userId} 的头衔`)
    },
  })

  register({
    name: 'qq_group_admin_set',
    description: '设置或取消群管理员（需要机器人是群主）。',
    parameters: Schema.object({
      groupId: groupIdParam,
      userId: Schema.natural().required().description('成员 QQ 号'),
      remove: Schema.boolean().default(false).description('true 为取消管理员'),
    }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: ({ groupId, userId, remove }, { session }) =>
      `${remove ? '取消' : '设置'}群 ${groupId ?? currentGroup(session) ?? '?'} 里 ${userId} 的管理员${as()}`,
    async execute({ groupId, userId, remove }, { session }) {
      const group = groupOf(session, groupId)
      const result = await ctx.ntGroupApi.setGroupMemberAdmin(group, await uidOf(userId, group), !remove)
      if (result.errorCode !== 0) return fail(`${remove ? '取消' : '设置'}管理员失败（需要群主权限）：${result.errorMsg}`)
      return ok(`已${remove ? '取消' : '设置'}群 ${group} 里 ${userId} 的管理员`)
    },
  })

  register({
    name: 'qq_group_mute_all',
    description: '开启或解除全员禁言（需要机器人是管理员或群主）。',
    parameters: Schema.object({
      groupId: groupIdParam,
      off: Schema.boolean().default(false).description('true 为解除全员禁言'),
    }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: ({ groupId, off }, { session }) => `${off ? '解除' : '开启'}群 ${groupId ?? currentGroup(session) ?? '?'} 的全员禁言${as()}`,
    async execute({ groupId, off }, { session }) {
      const group = groupOf(session, groupId)
      const result = await ctx.ntGroupApi.muteGroup(group, !off)
      if (result.errorCode !== 0) return fail(`${off ? '解除' : '开启'}全员禁言失败（需要管理员权限）：${result.errorMsg}`)
      return ok(`已${off ? '解除' : '开启'}群 ${group} 的全员禁言`)
    },
  })

  register({
    name: 'qq_group_at_all_remain',
    description: '看机器人今天在群里还能 @全体成员 几次。在 QQ 群里非主人只能看当前群，主人可看任何群。',
    parameters: Schema.object({ groupId: groupIdParam }),
    readonly: true,
    async execute({ groupId }, { session }) {
      const group = readableGroup(session, groupId)
      const result = await ctx.ntGroupApi.getGroupRemainAtTimes(group)
      if (!result.canAtAll) return ok(`机器人在群 ${group} 不能 @全体成员${result.canNotAtAllMsg ? `：${result.canNotAtAllMsg}` : ''}`)
      return ok(`机器人今天在群 ${group} 还能 @全体成员 ${result.remainAtAllCountForUin} 次（全群还剩 ${result.remainAtAllCountForGroup} 次）`)
    },
  })
}
