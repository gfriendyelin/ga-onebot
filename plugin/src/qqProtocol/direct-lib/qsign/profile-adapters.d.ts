import type { QSignProfileDocument } from './profile-document'

export interface ProfileCapabilities {
  readonly platform: 'linux'
  readonly loginMethods: readonly ['qr']
}

export interface ResolvedQSignProfile {
  readonly document: QSignProfileDocument
  readonly runtime: string
  readonly profileFingerprint: string
  readonly sessionNamespace: string
  readonly adapter: 'qsign-linux'
  readonly adapterVersion: 1
  readonly capabilities: ProfileCapabilities
}

export interface ProfileSummary {
  id: string
  runtime: string
  profileFingerprint: string
  profileFingerprintShort: string
  sessionNamespace: string
  adapter: string
  adapterVersion: number
  platform: 'linux'
  loginMethods: Array<'qr'>
  version: string
  build: number
  appId: number
  appClientVersion: number
  builtin: boolean
}

export declare const PROFILE_ADAPTERS: Readonly<Record<'qsign-linux', { readonly version: 1; readonly capabilities: ProfileCapabilities }>>
export declare const BUILTIN_PROFILE_DOCUMENTS: Readonly<Record<string, QSignProfileDocument>>
export declare function builtinProfileIds(): string[]
export declare function resolveProfile(document: QSignProfileDocument, profileFingerprint: string): ResolvedQSignProfile
export declare function profileSummary(profile: ResolvedQSignProfile): ProfileSummary
