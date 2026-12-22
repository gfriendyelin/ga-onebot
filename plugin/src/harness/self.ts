import Schema from 'schemastery'
import { type Kit, fail, ok, requireOwner } from './shared'
import { STATUS } from './social'

const STATUS_CODE = Object.fromEntries(Object.entries(STATUS).map(([code, label]) => [label, +code]))
const GENDER_CODE = { male: 1, female: 2, unknown: 0 } as const

// The account itself: its profile, avatar and online state, and how it names and sorts its friends. Owners only:
// no approval lets anyone else change who the bot is
export function apply({ ctx, register, uidOf, imageFile }: Kit) {
  const mine = () => false

  register({
    name: 'qq_self_profile_set',
    description: '修改机器人 QQ 账号的资料：昵称、个性签名、性别、生日。只给要改的项。仅主人可用。',
    parameters: Schema.object({
      nick: Schema.string().min(1).max(36).description('昵称'),
      bio: Schema.string().max(80).description('个性签名；空字符串清除'),
      gender: Schema.union(['male', 'female', 'unknown']).description('性别'),
      birthday: Schema.string().pattern(/^\d{4}-\d{1,2}-\d{1,2}$/).description('生日，格式 2000-01-31'),
    }),
    policy: 'ask',
    needsApproval: mine,
    async execute({ nick, bio, gender, birthday }, { session }) {
      requireOwner(session)
      const [year, month, day] = birthday ? birthday.split('-').map(Number) : []
      if (nick === undefined && bio === undefined && gender === undefined && !birthday) return fail('没有要改的资料')
      const result = await ctx.ntUserApi.modifySelfProfile({
        nick,
        bio,
        gender: gender && GENDER_CODE[gender as keyof typeof GENDER_CODE],
        birthdayYear: year,
        birthdayMonth: month,
        birthdayDay: day,
      })
      if (result.errorCode !== 0) return fail(`修改资料失败：${result.errorMsg}`)
      return ok('已修改机器人的资料')
    },
  })

  register({
    name: 'qq_self_avatar_set',
    description: '更换机器人 QQ 账号的头像（图片网址，或 harness 开发区里的文件）。仅主人可用。',
    parameters: Schema.object({
      image: Schema.string().required().min(1).description('图片网址或开发区文件路径'),
    }),
    policy: 'ask',
    needsApproval: mine,
    async execute({ image }, { session }) {
      requireOwner(session)
      const { file, cleanup } = await imageFile(session, image)
      try {
        const result = await ctx.ntUserApi.setSelfAvatar(file)
        if (result.result !== 0) return fail(`换头像失败：${result.errMsg}`)
      } finally {
        await cleanup()
      }
      return ok('已更换机器人的头像')
    },
  })

  register({
    name: 'qq_self_status_set',
    description: `设置机器人 QQ 账号的在线状态：${Object.values(STATUS).join('、')}。仅主人可用。`,
    parameters: Schema.object({
      status: Schema.union(Object.values(STATUS)).required().description('在线状态'),
    }),
    policy: 'ask',
    needsApproval: mine,
    async execute({ status }, { session }) {
      requireOwner(session)
      const result = await ctx.ntUserApi.setSelfStatus(STATUS_CODE[status], 0, 0)
      if (result.retCode !== 0) return fail(`设置状态失败：${result.message}`)
      return ok(`机器人现在是「${status}」`)
    },
  })

  register({
    name: 'qq_friend_remark_set',
    description: '修改机器人给好友的备注；remark 为空字符串表示清除。仅主人可用。',
    parameters: Schema.object({
      userId: Schema.natural().required().description('好友 QQ 号'),
      remark: Schema.string().max(40).required().description('备注；空字符串清除'),
    }),
    policy: 'ask',
    needsApproval: mine,
    async execute({ userId, remark }, { session }) {
      requireOwner(session)
      const result = await ctx.ntFriendApi.setFriendRemark(await uidOf(userId), remark)
      if (result.errorCode !== 0) return fail(`修改备注失败：${result.errorMsg}`)
      return ok(remark ? `已把 ${userId} 的备注改为「${remark}」` : `已清除 ${userId} 的备注`)
    },
  })

  register({
    name: 'qq_friend_category_set',
    description: '把好友移到另一个分组。不给 categoryId 则列出分组和它们的 ID。仅主人可用。',
    parameters: Schema.object({
      userId: Schema.natural().description('好友 QQ 号'),
      categoryId: Schema.natural().description('分组 ID'),
    }),
    policy: 'ask',
    needsApproval: mine,
    async execute({ userId, categoryId }, { session }) {
      requireOwner(session)
      const { categories } = await ctx.ntFriendApi.getFriends(false)
      if (categoryId === undefined || !userId) {
        const lines = [...categories.values()].sort((a, b) => a.categorySortId - b.categorySortId)
          .map(category => `#${category.categoryId} ${category.categoryName}（${category.categoryMemberCount} 人）`)
        return ok(`好友分组：\n${lines.join('\n')}`)
      }
      const category = categories.get(categoryId)
      if (!category) return fail(`没有 ID 为 ${categoryId} 的分组`)
      const result = await ctx.ntFriendApi.setFriendCategory(await uidOf(userId), categoryId)
      if (result.errorCode !== 0) return fail(`移动分组失败：${result.errorMsg}`)
      return ok(`已把 ${userId} 移到分组「${category.categoryName}」`)
    },
  })
}
