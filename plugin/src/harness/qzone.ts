import Schema from 'schemastery'
import type { QzoneCommentItem, QzoneFeedItem, QzoneFeedTarget, QzoneMediaItem, QzoneMoodVisibility } from '../ntqqapi/types/qzone'
import { type Kit, clip, fail, isOwner, limitParam, ok, ownerOnly, time, UNTRUSTED } from './shared'

const FEED_CACHE = 300
const VISIBILITY: Record<QzoneMoodVisibility, string> = { public: '所有人可见', friends: '仅好友可见', private: '仅自己可见' }

// QZone: profiles, feeds, comments and likes, guestbooks, visitors, albums; liking, commenting, guestbook posts and,
// for owners only, publishing
export function apply({ ctx, register, selfUin, as, image }: Kit) {
  // QZone feed handles: like and comment work best with the ids a listing returned, the model passes uin + feedId
  const feeds = new Map<string, QzoneFeedItem>()
  const remember = (feed: QzoneFeedItem) => {
    const key = `${feed.uin}:${feed.feedId}`
    feeds.delete(key)
    feeds.set(key, feed)
    if (feeds.size > FEED_CACHE) feeds.delete(feeds.keys().next().value!)
  }
  const target = (uin: string, feedId: string): QzoneFeedTarget & { likeKey?: string } => {
    const feed = feeds.get(`${uin}:${feedId}`)
    return feed
      ? { uin, feedId, unionIdBase64: feed.unionIdBase64 || undefined, recomInfoBase64: feed.recomInfoBase64 || undefined, likeKey: feed.likeKey || undefined }
      : { uin, feedId }
  }

  // ---- QZone reads -------------------------------------------------------------------------------------------------

  const feedLine = (feed: QzoneFeedItem) => {
    remember(feed)
    const media = feed.media.length ? ` [${feed.media.length} 个图片/视频]` : ''
    const forwarded = feed.forwarded ? `\n    转发自 ${feed.forwarded.nickname}(${feed.forwarded.uin})：${clip(feed.forwarded.content, 150)}` : ''
    const comments = feed.comments.slice(0, 3).map(comment => `\n    💬 ${comment.nickname}(${comment.uin})：${clip(comment.content, 100)}`).join('')
    return `- uin ${feed.uin} feedId ${feed.feedId} ${feed.nickname} ${time(feed.createdAt)}：${clip(feed.content, 400)}${media}`
      + `\n    赞 ${feed.likeCount}${feed.isLiked ? '（已赞）' : ''}，评论 ${feed.commentCount}，浏览 ${feed.viewCount}${forwarded}${comments}`
  }

  register({
    name: 'qzone_profile',
    description: '查看一个人的 QQ 空间主页概况（昵称、签名、说说数、相片数、留言数、访客数）。uin 省略为机器人自己。',
    parameters: Schema.object({
      uin: Schema.natural().description('QQ 号；省略为机器人自己'),
    }),
    readonly: true,
    async execute({ uin }) {
      const head = await ctx.ntWebApi.getQzoneMainPageHead(uin ? { uin } : {})
      const { counts } = head
      return ok(`${head.nickname}(${head.uin}) 的空间${head.signature ? `，签名：${clip(head.signature)}` : ''}\n`
        + `说说 ${counts.feeds}，相片 ${counts.photos}，留言 ${counts.messages}，访客 ${counts.visitors}（今日 ${counts.todayVisitors}）`)
    },
  })

  register({
    name: 'qzone_feeds',
    description: '读 QQ 空间动态：scope=user 看某人的说说（uin 省略为机器人自己），scope=friends 看好友动态流。'
      + '只能看对机器人可见的空间，设了权限的会失败。返回的 uin + feedId 用于 qzone_comments / qzone_like / qzone_comment。'
      + '翻页把上次返回的 cursor 传回来。非主人调用需主人批准。',
    parameters: Schema.object({
      scope: Schema.union(['user', 'friends']).default('user').description('user 某人的说说；friends 好友动态'),
      uin: Schema.natural().description('scope=user 时的 QQ 号；省略为机器人自己'),
      cursor: Schema.string().description('翻页游标，来自上次结果'),
      count: Schema.natural().min(1).max(20).default(10).description('scope=user 时每页几条'),
    }),
    readonly: true,
    policy: 'ask',
    needsApproval: ownerOnly,
    async execute({ scope = 'user', uin, cursor, count = 10 }) {
      const result = scope === 'friends'
        ? await ctx.ntWebApi.getQzoneFriendFeeds({ attachInfo: cursor, filterAds: true })
        : await ctx.ntWebApi.getQzoneUserFeeds({ uin: uin ?? undefined, attachInfo: cursor, count, filterAds: true })
      const title = scope === 'friends' ? '好友动态' : `${uin ?? selfUin()} 的说说`
      if (!result.feeds.length) return ok(`${title}：没有内容（可能没有权限查看）`)
      const more = result.hasMore ? `\n还有更多，cursor=${result.attachInfo}` : ''
      return ok(`${title}${UNTRUSTED}：\n${result.feeds.map(feedLine).join('\n')}${more}`)
    },
  })

  const commentLine = (comment: QzoneCommentItem) => `- ${comment.nickname}(${comment.uin}) ${time(comment.createdAt)} [评论 ID ${comment.id}]：`
    + `${clip(comment.content, 200)}${comment.images.length ? ` [${comment.images.length} 张图]` : ''}`
    + comment.replies.slice(0, 5).map(reply => `\n    ↳ ${reply.nickname}(${reply.uin})${reply.targetNickname ? ` 回复 ${reply.targetNickname}` : ''}：${clip(reply.content, 150)}`).join('')

  register({
    name: 'qzone_comments',
    description: '读一条 QQ 空间说说的评论（含楼中楼前几条）。uin 是说说作者，feedId 来自 qzone_feeds。非主人调用需主人批准。',
    parameters: Schema.object({
      uin: Schema.natural().required().description('说说作者 QQ 号'),
      feedId: Schema.string().required().min(1).description('说说 feedId'),
      cursor: Schema.string().description('翻页游标，来自上次结果'),
    }),
    readonly: true,
    policy: 'ask',
    needsApproval: ownerOnly,
    async execute({ uin, feedId, cursor }) {
      const { likeKey: _, ...feed } = target(String(uin), feedId)
      const result = await ctx.ntWebApi.getQzoneFeedComments({ ...feed, attachInfo: cursor })
      if (!result.comments.length) return ok('这条说说没有评论')
      const more = result.hasMore ? `\n还有更多，cursor=${result.attachInfo}` : ''
      return ok(`共 ${result.total} 条评论${UNTRUSTED}：\n${result.comments.map(commentLine).join('\n')}${more}`)
    },
  })

  register({
    name: 'qzone_like',
    description: '给一条 QQ 空间说说点赞或取消点赞。uin 是说说作者，feedId 来自 qzone_feeds。',
    parameters: Schema.object({
      uin: Schema.natural().required().description('说说作者 QQ 号'),
      feedId: Schema.string().required().min(1).description('说说 feedId'),
      unlike: Schema.boolean().default(false).description('true 为取消点赞'),
    }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: ({ uin, feedId, unlike }) => {
      const feed = feeds.get(`${uin}:${feedId}`)
      const what = feed ? `「${clip(feed.content, 60)}」` : feedId
      return `${unlike ? '取消点赞' : '点赞'} ${uin} 的说说 ${what}${as()}`
    },
    async execute({ uin, feedId, unlike }) {
      const result = await ctx.ntWebApi.likeQzoneFeed({ ...target(String(uin), feedId), like: !unlike })
      if (!result.ok) return fail(`${unlike ? '取消点赞' : '点赞'}失败：${result.message ?? result.code}`)
      return ok(`已${unlike ? '取消点赞' : '点赞'}，现在 ${result.likeCount} 个赞`)
    },
  })

  register({
    name: 'qzone_comment',
    description: '评论一条 QQ 空间说说，或回复其中一条评论（给 replyCommentId 和 replyTargetUin，来自 qzone_comments）。'
      + '评论以机器人账号公开发出，对方和共同好友都看得到。',
    parameters: Schema.object({
      uin: Schema.natural().required().description('说说作者 QQ 号'),
      feedId: Schema.string().required().min(1).description('说说 feedId'),
      content: Schema.string().required().min(1).max(500).description('评论内容'),
      replyCommentId: Schema.string().description('要回复的评论 ID'),
      replyTargetUin: Schema.natural().description('被回复的人的 QQ 号'),
    }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: ({ uin, feedId, content, replyCommentId, replyTargetUin }) => {
      const feed = feeds.get(`${uin}:${feedId}`)
      const what = feed ? `「${clip(feed.content, 60)}」` : feedId
      const reply = replyCommentId ? `中回复 ${replyTargetUin ?? ''} 的评论 ${replyCommentId}` : ''
      return `在 ${uin} 的说说 ${what}${reply}发表评论${as()}：\n${content}`
    },
    async execute({ uin, feedId, content, replyCommentId, replyTargetUin }) {
      const { likeKey: _, ...feed } = target(String(uin), feedId)
      const result = await ctx.ntWebApi.commentQzoneFeed({
        ...feed,
        hostUin: uin,
        content,
        replyCommentId: replyCommentId || undefined,
        replyTargetUin: replyCommentId ? replyTargetUin : undefined,
      })
      if (!result.ok) return fail(`评论失败：${result.message ?? result.code}`)
      return ok(`已评论${result.commentId ? `（评论 ID ${result.commentId}）` : ''}`)
    },
  })

  const mediaLines = (media: QzoneMediaItem[]) => media.map(item => item.type === 'video'
    ? `\n    🎬 ${item.videoUrl || item.originUrl}${item.duration ? `（${Math.round(item.duration / 1000)} 秒）` : ''}`
    : `\n    🖼 ${item.originUrl || item.thumbUrl}`).join('')

  register({
    name: 'qzone_feed_detail',
    description: '看一条 QQ 空间说说的全文、图片和视频地址、点赞的人和评论。uin 是说说作者，feedId 来自 qzone_feeds。非主人调用需主人批准。',
    parameters: Schema.object({
      uin: Schema.natural().required().description('说说作者 QQ 号'),
      feedId: Schema.string().required().min(1).description('说说 feedId'),
    }),
    readonly: true,
    policy: 'ask',
    needsApproval: ownerOnly,
    async execute({ uin, feedId }) {
      const { likeKey: _, ...feed } = target(String(uin), feedId)
      const { feed: detail } = await ctx.ntWebApi.getQzoneFeedDetail(feed)
      if (!detail) return fail('读不到这条说说（可能已删除或没有权限）')
      remember(detail)
      const forwarded = detail.forwarded
        ? `\n转发自 ${detail.forwarded.nickname}(${detail.forwarded.uin})：${detail.forwarded.content}${mediaLines(detail.forwarded.media)}`
        : ''
      const likers = detail.likeUsers.slice(0, 20).map(user => `${user.nickname}(${user.uin})`).join('，')
      const comments = detail.comments.map(commentLine).join('\n')
      return ok(`${detail.nickname}(${detail.uin}) ${time(detail.createdAt)} 的说说${UNTRUSTED}：\n${detail.content}${mediaLines(detail.media)}${forwarded}\n`
        + `赞 ${detail.likeCount}${detail.isLiked ? '（已赞）' : ''}${likers ? `：${likers}` : ''}，评论 ${detail.commentCount}，浏览 ${detail.viewCount}`
        + `${detail.deviceName ? `，来自 ${detail.deviceName}` : ''}${comments ? `\n${comments}` : ''}`)
    },
  })

  register({
    name: 'qzone_comment_replies',
    description: '看 QQ 空间说说里一条评论下的全部楼中楼回复。commentId 来自 qzone_comments。非主人调用需主人批准。',
    parameters: Schema.object({
      uin: Schema.natural().required().description('说说作者 QQ 号'),
      feedId: Schema.string().required().min(1).description('说说 feedId'),
      commentId: Schema.string().required().min(1).description('评论 ID'),
      cursor: Schema.string().description('翻页游标，来自上次结果'),
    }),
    readonly: true,
    policy: 'ask',
    needsApproval: ownerOnly,
    async execute({ uin, feedId, commentId, cursor }) {
      const { likeKey: _, ...feed } = target(String(uin), feedId)
      const result = await ctx.ntWebApi.getQzoneCommentReplies({ ...feed, commentId, replyAttachInfo: cursor, pageSize: 20 })
      if (!result.replies.length) return ok('这条评论没有回复')
      const lines = result.replies.map(reply => `- ${reply.nickname}(${reply.uin})${reply.targetNickname ? ` 回复 ${reply.targetNickname}` : ''}`
        + ` ${time(reply.createdAt)}：${clip(reply.content, 300)}`)
      const more = result.hasMore ? `\n还有更多，cursor=${result.attachInfo}` : ''
      return ok(`共 ${result.total} 条回复${UNTRUSTED}：\n${lines.join('\n')}${more}`)
    },
  })

  register({
    name: 'qzone_like_list',
    description: '看一条 QQ 空间说说被哪些人点了赞。非主人调用需主人批准。',
    parameters: Schema.object({
      uin: Schema.natural().required().description('说说作者 QQ 号'),
      feedId: Schema.string().required().min(1).description('说说 feedId'),
      count: limitParam(50),
    }),
    readonly: true,
    policy: 'ask',
    needsApproval: ownerOnly,
    async execute({ uin, feedId, count = 50 }) {
      const feed = feeds.get(`${uin}:${feedId}`)
      const result = await ctx.ntWebApi.getQzoneLikeList({ uin, feedId, feedUrl: feed?.feedUrl || undefined, count })
      if (!result.likes.length) return ok('这条说说还没有人点赞')
      const lines = result.likes.map(user => `${user.nickname}(${user.uin})${user.address ? ` ${user.address}` : ''}`)
      return ok(`共 ${result.total} 个赞${result.isLiked ? '（机器人也赞了）' : ''}：\n${lines.join('\n')}`)
    },
  })

  register({
    name: 'qzone_visitors',
    description: '看机器人 QQ 空间的访客（最近谁来看过），direction=outgoing 看机器人最近去过谁的空间。非主人调用需主人批准。',
    parameters: Schema.object({
      direction: Schema.union(['incoming', 'outgoing']).default('incoming').description('incoming 谁来看过；outgoing 去看过谁'),
      page: Schema.natural().default(0).description('页码，从 0 开始'),
    }),
    readonly: true,
    policy: 'ask',
    needsApproval: ownerOnly,
    async execute({ direction = 'incoming', page = 0 }) {
      const result = await ctx.ntWebApi.getQzoneVisitors({ direction: direction as 'incoming' | 'outgoing', page })
      const title = direction === 'outgoing' ? '机器人最近去过的空间' : `空间访客（今天 ${result.todayCount}，总共 ${result.totalCount}）`
      if (!result.visitors.length) return ok(`${title}：无`)
      const lines = result.visitors.map(visitor => `${visitor.nickname}(${visitor.uin}) ${time(visitor.visitedAt)}${visitor.source ? ` ${visitor.source}` : ''}`)
      return ok(`${title}：\n${lines.join('\n')}`)
    },
  })

  register({
    name: 'qzone_guestbook',
    description: '读一个人 QQ 空间的留言板（uin 省略为机器人自己）。非主人调用需主人批准。',
    parameters: Schema.object({
      uin: Schema.natural().description('QQ 号；省略为机器人自己'),
      start: Schema.natural().default(0).description('跳过前几条'),
      num: limitParam(10, 30),
    }),
    readonly: true,
    policy: 'ask',
    needsApproval: ownerOnly,
    async execute({ uin, start = 0, num = 10 }) {
      const result = await ctx.ntWebApi.getQzoneGuestbook({ uin: uin ?? undefined, start, num })
      if (!result.items.length) return ok(`${result.uin} 的留言板没有留言（或没有权限）`)
      const lines = result.items.map(item => `- ${item.nickname}(${item.uin}) ${time(item.createdAt)}${item.isPrivate ? ' 私密' : ''}：${clip(item.content, 300)}`
        + item.replies.map(reply => `\n    ↳ ${reply.nickname}(${reply.uin})：${clip(reply.content, 150)}`).join(''))
      const more = result.hasMore ? `\n还有更多，start=${start + result.items.length} 继续` : ''
      return ok(`${result.uin} 的留言板共 ${result.total} 条${UNTRUSTED}：\n${lines.join('\n')}${more}`)
    },
  })

  register({
    name: 'qzone_guestbook_post',
    description: '在别人的 QQ 空间留言板留言（以机器人账号发出；private=true 为私密留言，只有对方看得到）。',
    parameters: Schema.object({
      uin: Schema.natural().required().description('对方 QQ 号'),
      content: Schema.string().required().min(1).max(500).description('留言内容'),
      private: Schema.boolean().default(false).description('私密留言'),
    }),
    policy: 'ask',
    needsApproval: ownerOnly,
    preview: ({ uin, content, private: secret }) => `在 ${uin} 的空间留言板${secret ? '私密' : ''}留言${as()}：\n${content}`,
    async execute({ uin, content, private: secret }) {
      const result = await ctx.ntWebApi.postQzoneGuestbook({ uin, content, isPrivate: !!secret })
      if (!result.ok) return fail(`留言失败：${result.message ?? result.code}`)
      return ok(`已在 ${uin} 的留言板留言`)
    },
  })

  register({
    name: 'qzone_publish',
    description: '以机器人账号发一条 QQ 空间说说，可带最多 9 张图（图片网址，或 harness 开发区里的文件）。'
      + '只有主人能用，且每次都要主人确认。',
    parameters: Schema.object({
      content: Schema.string().required().min(1).max(2000).description('说说正文'),
      images: Schema.array(Schema.string()).max(9).default([]).description('图片网址或开发区文件路径'),
      visibility: Schema.union(['public', 'friends', 'private']).default('public').description('public 所有人，friends 仅好友，private 仅自己'),
    }),
    policy: 'ask',
    // Not for anyone but owners: approval would only ask an owner to let someone else speak for the account
    needsApproval: (_, { session }) => isOwner(session),
    preview: ({ content, images = [], visibility = 'public' }) =>
      `发 QQ 空间说说（${VISIBILITY[visibility as QzoneMoodVisibility]}${images.length ? `，${images.length} 张图` : ''}）${as()}：\n${content}`
      + images.map(src => `\n🖼 ${src}`).join(''),
    async execute({ content, images = [], visibility = 'public' }, { session }) {
      if (!isOwner(session)) return fail('只有机器人主人可以发说说')
      const files = await Promise.all(images.map(src => image(session, src)))
      const result = await ctx.ntWebApi.publishQzoneMood({ content, images: files, visibility: visibility as QzoneMoodVisibility })
      if (!result.ok) return fail(`发说说失败：${result.message ?? result.code}`)
      if (result.feed) remember(result.feed)
      return ok(`已发说说${result.feedId ? `（feedId ${result.feedId}）` : ''}${result.feedUrl ? `\n${result.feedUrl}` : ''}`)
    },
  })

  register({
    name: 'qzone_albums',
    description: '浏览 QQ 空间相册：不给 albumId 列出相册，给 albumId 列出其中的照片和视频地址。uin 省略为机器人自己。'
      + '翻页把上次返回的 cursor 传回来。非主人调用需主人批准。',
    parameters: Schema.object({
      uin: Schema.natural().description('QQ 号；省略为机器人自己'),
      albumId: Schema.string().description('相册 ID，来自相册列表'),
      cursor: Schema.string().description('翻页游标，来自上次结果'),
    }),
    readonly: true,
    policy: 'ask',
    needsApproval: ownerOnly,
    async execute({ uin, albumId, cursor }) {
      const owner = uin ?? selfUin()
      if (!albumId?.trim()) {
        const result = await ctx.ntWebApi.getQzoneAlbumList({ uin: owner, attachInfo: cursor, count: 30 })
        if (!result.albums.length) return ok(`${owner} 没有可见的相册`)
        const lines = result.albums.map(album => `- ${album.name}（相册 ID ${album.albumId}）${album.mediaCount} 张，`
          + `最近上传 ${time(album.lastUploadTime)}${album.desc ? `，${clip(album.desc, 100)}` : ''}`)
        const more = result.hasMore ? `\n还有更多，cursor=${result.attachInfo}` : ''
        return ok(`${owner} 的相册${UNTRUSTED}：\n${lines.join('\n')}${more}`)
      }
      const result = await ctx.ntWebApi.getQzoneAlbumMediaList({ uin: owner, albumId: albumId.trim(), attachInfo: cursor })
      if (!result.media.length) return ok('相册里没有内容（或没有权限）')
      const more = result.hasMore ? `\n还有更多，cursor=${result.attachInfo}` : ''
      return ok(`相册「${result.album?.name ?? albumId}」：${mediaLines(result.media)}${more}`)
    },
  })
}
