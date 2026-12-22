import type { ProtocolProfile, SessionProfile } from './types'
import { WTLOGIN_SERVER_PUB_192K1 } from './linux'
import { DEFAULT_PROFILE_DOCUMENT, type QSignProfileDocument } from '../qsign/profile-document'
import { DEFAULT_SESSION_NAMESPACE } from '../qsign/profile-identity'

/** B5.5 的旧 QSign 会话标识；只作为默认预设（内容完全一致）的命名空间。 */
export const QSIGN_SESSION_PROFILE: SessionProfile = DEFAULT_SESSION_NAMESPACE

// 协议模板：封包布局、握手顺序、帧字段和公钥仍由适配器提供，JSON 只提供版本数据。
const QSIGN_LINUX_TEMPLATE = {
  name: 'linux' as const, family: 'nt' as const,
  loginMethods: Object.freeze(['qr'] as const),
  appIdQrCode: 0x200000013,
  mainSigMap: 169742560, subSigMap: 0, miscBitmap: 12058620, miscBitmapT116: 12058620,
  ssoVersion: 19, ssoVersionTransEmp: 19,
  packageName: 'com.tencent.qq', ptVersion: '2.0.0',
  wtLoginSdk: 'nt.wtlogin.0.0.1', ntLoginType: 1, sdkBuildTime: 0,
  os: 'Linux', kernel: 'Linux', vendorOs: 'linux', devType: 'Linux', osVer: '', systemKernel: '', vendorName: '', vendorOsName: 'linux', imPlat: 1,
  wtLoginCurve: 'secp192k1' as const, wtLoginCipherSuite: 0x0102,
  // wtLoginFrameVer 是帧参数，不是 appClientVersion，即使默认值碰巧相等也不联动。
  wtLoginFrameByte: 19, wtLoginFrameVer: 13172,
  ssoProtocolVersion: 12, ssoHeadField12: 2052,
  reserveVariant: 'qsign-linux' as const,
}

/**
 * 由已校验的版本文档构造 QSign Linux Profile。
 * 只复制模板中的可变 Buffer，导入文档或 UI 拿不到可变引用。
 */
export function buildQSignLinuxProfile(document: QSignProfileDocument, sessionNamespace: SessionProfile): ProtocolProfile {
  const runtime = `${document.qq.version}-${document.qq.build}`
  return {
    ...QSIGN_LINUX_TEMPLATE,
    profileId: sessionNamespace,
    appId: document.qq.appId,
    subAppId: document.qq.subAppId,
    appClientVersion: document.qq.appClientVersion,
    qua: document.qq.qua,
    currentVersion: runtime,
    buildVer: runtime,
    ssoHeadVersion: runtime,
    wtLoginServerPub: Buffer.from(WTLOGIN_SERVER_PUB_192K1),
    ssoFixedHeader: Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0]),
    ntLoginWire: Object.freeze({ qrMiscFlag: 0, qrMiscBitmap: 12058620, zeroDeviceInfoPrefix: true, deviceInfoName: 'device', challengeHex: '00010d000001' }),
  }
}

/** 默认预设：与 B5.5 的已知字段逐字段等价。 */
export const QSIGN_LINUX_PROFILE: ProtocolProfile = buildQSignLinuxProfile(DEFAULT_PROFILE_DOCUMENT, DEFAULT_SESSION_NAMESPACE)
