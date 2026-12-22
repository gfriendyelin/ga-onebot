import h from '@satorijs/element'
import { Channel } from '@satorijs/protocol'
import { Context } from 'cordis'
import { describe, expect, it, vi } from 'vitest'
import { ChatType, ElementType, type RawMessage } from '../../src/ntqqapi/types'
import { decodeMessage } from '../../src/universal/utils'
import { parseFriendAdded, parseFriendNudge, parseFriendRemoved } from '../../src/universal/event/friend'
import {
  parseGroupAdminChanged,
  parseGroupDisband,
  parseGroupEssenceChanged,
  parseGroupMemberCardChanged,
  parseGroupMemberTitleChanged,
  parseGroupMute,
  parseGroupNudge,
  parseGroupWholeMute,
  parsePinChanged,
  parseProfileLike,
} from '../../src/universal/event/notice'
import type { NormalizeHost, SatoriEvent } from '../../src/universal/types'

const SAMPLE_FORWARD_XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<msg serviceID="35" templateID="1" action="viewMultiMsg" brief="[聊天记录]" m_resid="res-xml-001" m_fileName="MultiMsg">
  <item layout="1">
    <title>群聊的聊天记录</title>
    <title>小明: 你好 &amp; &lt;世界&gt;</title>
    <summary>查看2条转发消息</summary>
  </item>
</msg>`

function makeRaw(elements: RawMessage['elements'], overrides: Partial<RawMessage> = {}): RawMessage {
  return {
    chatType: ChatType.Group,
    peerUid: '595858270',
    peerUin: 595858270,
    peerName: '测试群',
    msgSeq: 100,
    msgTime: 1700000000,
    senderUin: 10001,
    senderUid: 'u_10001',
    sendNickName: '阿明',
    sendMemberName: '阿明名片',
    memberRole: 2,
    elements,
    ...overrides,
  } as unknown as RawMessage
}

function makeHost(selfId = '3485296518'): NormalizeHost {
  let sn = 0
  return {
    ctx: {} as Context,
    selfId,
    event(type: string, data: Partial<SatoriEvent>): SatoriEvent {
      return {
        sn: ++sn,
        type,
        self_id: selfId,
        platform: 'ntqq',
        timestamp: 1700000000000,
        ...data,
      } as SatoriEvent
    },
  }
}

describe('decodeMessage: merged forward and structLongMsg elements', () => {
  it('decodes standalone multiForwardMsgElement from XML and from structured fields using standard Satori attributes', async () => {
    const ctx = {} as Context
    const fromXml = await decodeMessage(ctx, makeRaw([{
      elementType: ElementType.MultiForward,
      multiForwardMsgElement: {
        xmlContent: SAMPLE_FORWARD_XML,
        resId: '',
        fileName: '',
        nodes: [],
        title: null,
        preview: null,
        summary: null,
        prompt: null,
      },
    }]))

    expect(fromXml?.id).toBe('2|595858270|100')
    const parsedXml = h.parse(fromXml!.content!)
    expect(parsedXml).toHaveLength(1)
    expect(parsedXml[0].type).toBe('message')
    expect(parsedXml[0].attrs).toEqual({ id: 'res-xml-001', forward: true })
    expect(parsedXml[0].children).toEqual([h.text('群聊的聊天记录 | 小明: 你好 & <世界> | 查看2条转发消息')])

    const fromFields = await decodeMessage(ctx, makeRaw([{
      elementType: ElementType.MultiForward,
      multiForwardMsgElement: {
        xmlContent: '',
        resId: 'res-direct-1',
        fileName: 'MultiMsg',
        nodes: [],
        title: '私聊记录',
        preview: ['A: 你好', 'B: 收到'],
        summary: '查看2条消息',
        prompt: '[聊天记录]',
      },
    }], { chatType: ChatType.C2C, peerUid: 'u_friend', peerUin: 20002, peerName: '小雪' }))

    expect(fromFields?.channel).toEqual({ id: 'private:20002', name: '小雪', type: Channel.Type.DIRECT })
    const parsedFields = h.parse(fromFields!.content!)
    expect(parsedFields[0].attrs).toEqual({ id: 'res-direct-1', forward: true })
    expect(parsedFields[0].children).toEqual([h.text('私聊记录 | A: 你好 | B: 收到 | 查看2条消息')])
  })

  it('decodes mixed text + forward and populates quoted forward messages recursively', async () => {
    const forwardMsg = makeRaw([{
      elementType: ElementType.MultiForward,
      multiForwardMsgElement: {
        xmlContent: '',
        resId: 'res-quoted-1',
        fileName: 'MultiMsg',
        nodes: [],
        title: '群聊记录',
        preview: ['条目1'],
        summary: null,
        prompt: null,
      },
    }], { msgSeq: 300 })

    const ctx = {
      store: { getMsgBySeq: vi.fn((_peer: string, seq: number) => (seq === 300 ? forwardMsg : undefined)) },
      ntMsgApi: { getSingleMsg: vi.fn() },
    } as unknown as Context

    const mixed = await decodeMessage(ctx, makeRaw([
      { elementType: ElementType.Text, textElement: { atType: 0, content: '看看这个' } } as any,
      forwardMsg.elements[0],
    ], { msgSeq: 301 }))
    const mixedEls = h.parse(mixed!.content!)
    expect(mixedEls.map(el => el.type)).toEqual(['text', 'message'])
    expect(mixedEls[1].attrs).toEqual({ id: 'res-quoted-1', forward: true })

    const quoted = await decodeMessage(ctx, makeRaw([
      { elementType: ElementType.Reply, replyElement: { replyMsgSeq: 300, replyMsgTime: 1700000000, replyMsgClientSeq: 1 } } as any,
      { elementType: ElementType.Text, textElement: { atType: 0, content: '总结一下' } } as any,
    ], { msgSeq: 302 }))
    const quotedEls = h.parse(quoted!.content!)
    expect(quotedEls.map(el => el.type)).toEqual(['quote', 'text'])
    expect(quotedEls[0].attrs.id).toBe('2|595858270|300')
    expect(quotedEls[0].children[0].type).toBe('message')
    expect(quotedEls[0].children[0].attrs).toEqual({ id: 'res-quoted-1', forward: true })
    expect(quotedEls[0].children[0].children).toEqual([h.text('群聊记录 | 条目1')])
  })

  it('expands multiForwardMsgElement recursively into Satori <message><author/>...</message> nodes and handles nested forwards, cycles, and errors gracefully', async () => {
    const innerImageMsg = makeRaw([
      { elementType: ElementType.Text, textElement: { atType: 0, content: '第一条' } } as any,
      {
        elementType: ElementType.Pic,
        picElement: { originImageUrl: '/pic', md5HexStr: 'abc', fileUuid: 'u1', fileSize: 10, fileName: 'a.png', picWidth: 100, picHeight: 80, picType: 1001, picSubType: 0 },
      } as any,
    ], { senderUin: 10001, sendNickName: '小明', sendMemberName: '', forwardAvatar: 'https://example.com/a.png' })

    const nestedForwardMsg = makeRaw([
      {
        elementType: ElementType.MultiForward,
        multiForwardMsgElement: {
          xmlContent: '',
          resId: 'res-nested',
          fileName: 'inner.msg',
          nodes: [],
          title: '内层记录',
          preview: null,
          summary: null,
          prompt: null,
        },
      },
    ], { senderUin: 10002, sendNickName: '小红', sendMemberName: '小红群名片' })

    const deepMsg = makeRaw([
      { elementType: ElementType.Text, textElement: { atType: 0, content: '内层真实内容' } } as any,
      {
        elementType: ElementType.MultiForward,
        multiForwardMsgElement: {
          xmlContent: '',
          resId: 'res-outer',
          fileName: 'MultiMsg',
          nodes: [],
          title: '循环引用',
          preview: null,
          summary: null,
          prompt: null,
        },
      },
    ], { senderUin: 10003, sendNickName: '小刚', sendMemberName: '' })

    const reader = vi.fn(async (resId: string) => {
      if (resId === 'res-outer') return { msgList: [innerImageMsg, nestedForwardMsg] }
      if (resId === 'res-nested') return { msgList: [deepMsg] }
      throw new Error('not found')
    })
    const warn = vi.fn()
    const ctx = {
      logger: { warn },
      ntMsgApi: { createForwardMsgReader: vi.fn(() => reader) },
      ntFileApi: { getImageUrl: vi.fn(async () => 'https://example.com/resolved.png') },
    } as unknown as Context

    const decoded = await decodeMessage(ctx, makeRaw([{
      elementType: ElementType.MultiForward,
      multiForwardMsgElement: {
        xmlContent: '',
        resId: 'res-outer',
        fileName: 'MultiMsg',
        nodes: [],
        title: '外层记录',
        preview: null,
        summary: null,
        prompt: null,
      },
    }]))

    expect(ctx.ntMsgApi.createForwardMsgReader).toHaveBeenCalledOnce()
    expect(reader).toHaveBeenCalledTimes(2)
    const root = h.parse(decoded!.content!)
    expect(root).toHaveLength(1)
    expect(root[0].type).toBe('message')
    expect(root[0].attrs).toEqual({ id: 'res-outer', forward: true })
    expect(root[0].children).toHaveLength(2)

    const child1 = root[0].children[0]
    expect(child1.type).toBe('message')
    expect(child1.children[0]).toEqual(h('author', { id: '10001', name: '小明', avatar: 'https://example.com/a.png' }))
    expect(child1.children[1]).toEqual(h.text('第一条'))
    expect(child1.children[2].type).toBe('img')
    expect(child1.children[2].attrs.src).toBe('https://example.com/resolved.png')

    const child2 = root[0].children[1]
    expect(child2.children[0]).toMatchObject({ type: 'author', attrs: { id: '10002', name: '小红群名片' } })
    const nested = child2.children[1]
    expect(nested.type).toBe('message')
    expect(nested.attrs).toEqual({ id: 'res-nested', forward: true })
    const deep = nested.children[0]
    expect(deep.children[0]).toMatchObject({ type: 'author', attrs: { id: '10003', name: '小刚' } })
    expect(deep.children[1]).toEqual(h.text('内层真实内容'))
    expect(deep.children[2].attrs).toEqual({ id: 'res-outer', forward: true })
    expect(deep.children[2].children).toEqual([h.text('循环引用')])
    expect(warn).toHaveBeenCalled()

    const failed = await decodeMessage(ctx, makeRaw([{
      elementType: ElementType.MultiForward,
      multiForwardMsgElement: {
        xmlContent: '',
        resId: 'res-broken',
        fileName: 'MultiMsg',
        nodes: [],
        title: '失败回退预览',
        preview: null,
        summary: null,
        prompt: null,
      },
    }]))
    const failedRoot = h.parse(failed!.content!)
    expect(failedRoot[0].attrs).toEqual({ id: 'res-broken', forward: true })
    expect(failedRoot[0].children).toEqual([h.text('失败回退预览')])
  })

  it('decodes structLongMsgElement as <message forward> for MultiMsg XML and <ntqq:xml> otherwise', async () => {
    const ctx = {} as Context
    const multiMsg = await decodeMessage(ctx, makeRaw([{
      elementType: ElementType.StructLongMsg,
      structLongMsgElement: { resId: 'res-struct-1', xmlContent: SAMPLE_FORWARD_XML },
    }]))
    const multiEls = h.parse(multiMsg!.content!)
    expect(multiEls[0].type).toBe('message')
    expect(multiEls[0].attrs).toEqual({ id: 'res-struct-1', forward: true })

    const genericXml = await decodeMessage(ctx, makeRaw([{
      elementType: ElementType.StructLongMsg,
      structLongMsgElement: { resId: 'xml-1', xmlContent: '<msg><title>卡片标题</title></msg>' },
    }]))
    const xmlEls = h.parse(genericXml!.content!)
    expect(xmlEls[0].type).toBe('ntqq:xml')
    expect(xmlEls[0].attrs).toEqual({ id: 'xml-1', data: '<msg><title>卡片标题</title></msg>' })
    expect(xmlEls[0].children).toEqual([h.text('卡片标题')])
  })
})

describe('universal NTQQ nudge, friend, and notice event parsers', () => {
  it('converts group and friend nudges to Satori internal events with pure native _data', async () => {
    const host = makeHost('3485296518')

    const groupRaw = {
      groupCode: 595858270,
      senderUin: 1872581107,
      senderUid: 'u_sender',
      receiverUin: 3485296518,
      receiverUid: 'u_bot',
      displayAction: '拍了拍',
      displaySuffix: '的小脑袋',
      displayActionImgUrl: 'https://example.com/poke.png',
    }
    const groupNudge = await parseGroupNudge(host, groupRaw)
    expect(groupNudge).toMatchObject({
      type: 'internal',
      _type: 'ntqq/group-nudge',
      guild: { id: '595858270' },
      channel: { id: '595858270', type: Channel.Type.TEXT },
      user: { id: '1872581107' },
      operator: { id: '1872581107' },
      _data: groupRaw,
    })

    const friendRaw = {
      uin: 20002,
      uid: 'u_friend',
      isSelfSend: false,
      isSelfReceive: true,
      displayAction: '戳了戳',
      displaySuffix: '的脸颊',
      displayActionImgUrl: '',
    }
    const incomingFriend = await parseFriendNudge(host, friendRaw)
    expect(incomingFriend).toMatchObject({
      type: 'internal',
      _type: 'ntqq/friend-nudge',
      channel: { id: 'private:20002', type: Channel.Type.DIRECT },
      user: { id: '20002' },
      operator: { id: '20002' },
      _data: friendRaw,
    })

    const selfFriend = await parseFriendNudge(host, { ...friendRaw, isSelfSend: true, isSelfReceive: false })
    expect(selfFriend).toMatchObject({
      user: { id: '3485296518' },
      operator: { id: '3485296518' },
    })
  })

  it('maps events with Satori standard equivalents to standard event types with _type/_data extensions, and keeps others internal', async () => {
    const host = makeHost()
    const events = [
      await parseFriendAdded(host, { uin: 20001, uid: 'u_1' }),
      await parseFriendRemoved(host, { uin: 20001, uid: 'u_1' }),
      await parseGroupDisband(host, { groupCode: 595858270, operatorUin: 10001, operatorUid: 'u_op' }),
      await parseGroupAdminChanged(host, { groupCode: 595858270, targetUin: 10002, targetUid: 'u_t', operatorUin: 10001, operatorUid: 'u_op', isSet: true }),
      await parseGroupMute(host, { groupCode: 595858270, memberUin: 10002, memberUid: 'u_t', operatorUin: 10001, operatorUid: 'u_op', duration: 600 }),
      await parseGroupWholeMute(host, { groupCode: 595858270, operatorUin: 10001, operatorUid: 'u_op', isMute: true }),
      await parseGroupEssenceChanged(host, { groupCode: 595858270, msgId: '1', msgSeq: 777, msgRandom: 2, senderUin: 10002, senderUid: 'u_t', operatorUin: 10001, operatorUid: 'u_op', isSet: true }),
      await parseGroupEssenceChanged(host, { groupCode: 595858270, msgId: '1', msgSeq: 777, msgRandom: 2, senderUin: 10002, senderUid: 'u_t', operatorUin: 10001, operatorUid: 'u_op', isSet: false }),
      await parseGroupMemberCardChanged(host, { groupCode: 595858270, uin: 10002, uid: 'u_t', oldCardName: '旧名片', newCardName: '新名片' }),
      await parseGroupMemberTitleChanged(host, { groupCode: 595858270, uin: 10002, uid: 'u_t', newSpecialTitle: '龙王' }),
      await parseProfileLike(host, { uin: 10003, uid: 'u_3', nick: '点赞侠', times: 10 }),
      await parsePinChanged(host, { chatType: ChatType.Group, peerUid: '595858270', peerUin: 595858270, isPinned: true }),
    ]

    expect(events.map(e => [e.type, e._type])).toEqual([
      ['friend-added', undefined],
      ['friend-deleted', undefined],
      ['guild-removed', 'ntqq/group-disband'],
      ['guild-member-updated', 'ntqq/group-admin-changed'],
      ['internal', 'ntqq/group-mute'],
      ['internal', 'ntqq/group-whole-mute'],
      ['message-pinned', 'ntqq/group-essence-message-changed'],
      ['message-unpinned', 'ntqq/group-essence-message-changed'],
      ['guild-member-updated', 'ntqq/group-member-card-name-changed'],
      ['guild-member-updated', 'ntqq/group-member-special-title-changed'],
      ['internal', 'ntqq/profile-like'],
      ['internal', 'ntqq/pin-changed'],
    ])
    expect(events[0]).toMatchObject({ type: 'friend-added', user: { id: '20001' }, friend: { user: { id: '20001' } } })
    expect(events[3].member?.roles).toEqual([{ id: '3', name: 'admin' }])
    expect(events[6].message?.id).toBe('2|595858270|777')
    expect(events[8].member?.nick).toBe('新名片')
    expect(events[9].member?.title).toBe('龙王')
    expect(events[10].user).toEqual({ id: '10003', name: '点赞侠' })
  })
})
