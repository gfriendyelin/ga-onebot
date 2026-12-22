import Schema from 'schemastery'
import { type Kit, currentGroup, fail, groupIdParam, groupOf, readableGroup, limitParam, ok, ownerOnly, paged, time } from './shared'

/** Online states of `getFriendsStatus` / `setSelfStatus` */
export const STATUS: Record<number, string> = { 10: '在线', 30: '离开', 40: '隐身', 50: '忙碌', 60: 'Q我吧', 70: '请勿打扰' }

// Group honors and sign-ins, the bot's own clock-in, who liked the bot, friends' online states
export function apply({ ctx, register, as, selfUin, uinOf }: Kit) {
  register({
    name: 'qq_group_clock_in',
    description: '在 QQ 群里打卡（签到）。',
    parameters: Schema.object({ groupId: groupIdParam }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: ({ groupId }, { session }) => `在群 ${groupId ?? currentGroup(session) ?? '?'} 打卡${as()}`,
    async execute({ groupId }, { session }) {
      const group = groupOf(session, groupId)
      const result = await ctx.ntGroupApi.groupClockIn(group)
      if (result.errorCode !== 0) return fail(`打卡失败：${result.errorMsg}`)
      return ok(`已在群 ${group} 打卡`)
    },
  })

  register({
    name: 'qq_group_signed_list',
    description: '看今天在群里打卡的人（名次、群名片、时间）。在 QQ 群里非主人只能看当前群，主人可看任何群。',
    parameters: Schema.object({ groupId: groupIdParam }),
    readonly: true,
    async execute({ groupId }, { session }) {
      const group = readableGroup(session, groupId)
      const result = await ctx.ntWebApi.getDaySignedList(group)
      if (result.retCode !== 0 || (result.response.ret && result.response.ret.code !== '0')) {
        return fail(`读取打卡列表失败：${result.response.ret?.msg ?? result.retCode}`)
      }
      const infos = (result.response.page ?? []).flatMap(page => page.infos ?? [])
      if (!infos.length) return ok(`群 ${group} 今天还没有人打卡`)
      const lines = infos.map(info => `${info.signInRank}. ${info.uidGroupNick}(${info.uid}) ${time(+info.signedTimeStamp)}`)
      return ok(`群 ${group} 今天 ${infos.length} 人打卡：\n${lines.join('\n')}`)
    },
  })

  register({
    name: 'qq_group_honor',
    description: '看群荣誉：龙王（talkative）、群聊之火（performer）、群聊炽焰（legend）、快乐源泉（emotion）。type 省略看全部。在 QQ 群里非主人只能看当前群，主人可看任何群。',
    parameters: Schema.object({
      groupId: groupIdParam,
      type: Schema.union(['all', 'talkative', 'performer', 'legend', 'emotion']).default('all').description('荣誉类型'),
    }),
    readonly: true,
    async execute({ groupId, type = 'all' }, { session }) {
      const group = readableGroup(session, groupId)
      const pSkey = (await ctx.ntUserApi.getPSkey(['qun.qq.com'])).get('qun.qq.com')
      if (!pSkey) return fail('取不到群网页登录凭证')
      const want = (name: string) => type === 'all' || type === name
      const sections: string[] = []
      const person = (user: { uin: number; nick: string; day_count: number }) => `${user.nick}(${user.uin}) ${user.day_count} 天`
      if (want('talkative')) {
        const result = await ctx.ntWebApi.getGroupHonorTalkative(group, pSkey)
        if (result.retcode !== 0) return fail(`读取龙王失败：${result.msg}`)
        const current = result.data.current_talkative
        const history = result.data.talkative_list.slice(0, 10).map(user => `  ${user.nick}(${user.uin})`).join('\n')
        sections.push(`🐲 龙王：${current ? person(current) : '无'}${history ? `\n历届：\n${history}` : ''}`)
      }
      const continuous = [['performer', 2, '🔥 群聊之火'], ['legend', 3, '🔥 群聊炽焰']] as const
      for (const [name, code, label] of continuous) {
        if (!want(name)) continue
        const result = await ctx.ntWebApi.getGroupHonorContinuous(group, code, pSkey)
        if (result.retcode !== 0) return fail(`读取${label}失败：${result.msg}`)
        sections.push(`${label}：${result.data.continuous_list.slice(0, 10).map(person).join('，') || '无'}`)
      }
      if (want('emotion')) {
        const result = await ctx.ntWebApi.getGroupHonorEmotion(group, pSkey)
        if (result.retcode !== 0) return fail(`读取快乐源泉失败：${result.msg}`)
        sections.push(`😄 快乐源泉：${result.data.emotion_list.slice(0, 10).map(person).join('，') || '无'}`)
      }
      return ok(`群 ${group} 的荣誉：\n${sections.join('\n')}`)
    },
  })

  register({
    name: 'qq_profile_likes_received',
    description: '看谁给机器人的 QQ 资料卡点过赞（昵称、QQ 号、次数、最近时间），可以配合 qq_profile_like 回赞。',
    parameters: Schema.object({ offset: Schema.natural().default(0).description('跳过前几个'), limit: limitParam(20, 50) }),
    readonly: true,
    async execute({ offset = 0, limit = 20 }) {
      const result = await ctx.ntUserApi.getProfileLikeMe(ctx.qqProtocol.selfInfo.uid, offset, limit)
      const { voteInfo } = result.userLikeInfo
      if (!voteInfo.users.length) return ok('还没有人给机器人点赞')
      const lines = await Promise.all(voteInfo.users.map(async user => {
        const uin = await uinOf(user.uid)
        return `${user.nick}(${uin ?? user.uid}) 共 ${user.count} 次，今天 ${user.bTodayVotedCnt} 次，最近 ${time(user.latestTime)}`
      }))
      return ok(`QQ ${selfUin()} 共收到 ${voteInfo.totalCount} 个赞，第 ${offset + 1} 起：\n${lines.join('\n')}`)
    },
  })

  register({
    name: 'qq_friends_status',
    description: '看机器人好友的在线状态（只列不是离线的）。非主人调用需主人批准。',
    parameters: Schema.object({ offset: Schema.natural().default(0).description('跳过前几个'), limit: limitParam(50) }),
    readonly: true,
    policy: 'ask',
    needsApproval: ownerOnly,
    async execute({ offset = 0, limit = 50 }) {
      const [list, { friends }] = await Promise.all([ctx.ntFriendApi.getFriendsStatus(), ctx.ntFriendApi.getFriends(false)])
      const byUid = new Map(friends.map(friend => [friend.uid, friend]))
      const online = list.filter(item => item.status && item.status !== 20)
      const { page, more } = paged(online, offset, limit)
      const lines = page.map(item => {
        const friend = byUid.get(item.uid)
        const who = friend ? `${friend.remark || friend.nick}(${friend.uin})` : item.uid
        return `${who} ${STATUS[item.status] ?? `状态 ${item.status}`}`
      })
      return ok(`${online.length} 个好友不在离线状态：\n${lines.join('\n') || '（无）'}${more}`)
    },
  })
}
