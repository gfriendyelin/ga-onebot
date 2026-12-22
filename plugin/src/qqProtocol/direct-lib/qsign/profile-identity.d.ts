export type NativeSessionProfile = 'linux' | 'windows' | 'macos' | 'watch' | 'ipad' | 'iphone' | 'harmonypad' | 'harmony'
export type QSignSessionNamespace = 'qsign-linux-55173' | `qsign-p1-${string}`

export interface QSignSessionIdentity {
  readonly namespace: QSignSessionNamespace
  readonly profileFingerprint: string
  readonly legacy: boolean
}

export declare const DEFAULT_PROFILE_FINGERPRINT: '8ca30689359b142e34dafb3cbaa191db0c0bfdef73b497301a296c35cd1ec421'
export declare const DEFAULT_SESSION_NAMESPACE: 'qsign-linux-55173'
export declare const DYNAMIC_NAMESPACE_PREFIX: 'qsign-p1-'
export declare const PROFILE_FINGERPRINT_PATTERN: RegExp
export declare const DYNAMIC_NAMESPACE_PATTERN: RegExp
export declare const NATIVE_SESSION_PROFILES: readonly NativeSessionProfile[]

export declare function sessionNamespaceForFingerprint(profileFingerprint: string): QSignSessionNamespace
export declare function parseSessionNamespace(value: unknown): QSignSessionIdentity | null
export declare function isQSignSessionNamespace(value: unknown): value is QSignSessionNamespace
export declare function isNativeSessionProfile(value: unknown): value is NativeSessionProfile
export declare function sessionFileSuffix(profile: string): string
export declare function qsignSessionFileName(uin: string, namespace: string): string
export declare function shortProfileFingerprint(profileFingerprint: string): string
