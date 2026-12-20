import type { ProtocolProfile } from './types'
import { WTLOGIN_SERVER_PUB_192K1 } from './linux'

export const QSIGN_SESSION_PROFILE = 'qsign-linux-55173' as const

export const QSIGN_LINUX_PROFILE: ProtocolProfile = {
  name: 'linux', profileId: QSIGN_SESSION_PROFILE, family: 'nt',
  loginMethods: Object.freeze(['qr'] as const),
  appId: 1600001615, subAppId: 537404842, appIdQrCode: 0x200000013,
  mainSigMap: 169742560, subSigMap: 0, miscBitmap: 12058620, miscBitmapT116: 12058620,
  ssoVersion: 19, ssoVersionTransEmp: 19, appClientVersion: 13172,
  qua: 'V1_LNX_NQ_3.2.36_55173_GW_B', packageName: 'com.tencent.qq', ptVersion: '2.0.0',
  wtLoginSdk: 'nt.wtlogin.0.0.1', ntLoginType: 1, currentVersion: '3.2.36-55173', buildVer: '3.2.36-55173', sdkBuildTime: 0,
  os: 'Linux', kernel: 'Linux', vendorOs: 'linux', devType: 'Linux', osVer: '', systemKernel: '', vendorName: '', vendorOsName: 'linux', imPlat: 1,
  wtLoginCurve: 'secp192k1', wtLoginCipherSuite: 0x0102, wtLoginServerPub: Buffer.from(WTLOGIN_SERVER_PUB_192K1),
  wtLoginFrameByte: 19, wtLoginFrameVer: 13172,
  ssoProtocolVersion: 12, ssoHeadField12: 2052,
  ssoFixedHeader: Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0]),
  ssoHeadVersion: '3.2.36-55173', reserveVariant: 'qsign-linux',
  ntLoginWire: Object.freeze({ qrMiscFlag: 0, qrMiscBitmap: 12058620, zeroDeviceInfoPrefix: true, deviceInfoName: 'device', challengeHex: '00010d000001' }),
}
