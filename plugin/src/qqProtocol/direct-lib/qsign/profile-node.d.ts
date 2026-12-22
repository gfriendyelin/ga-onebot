import type { ResolvedQSignProfile } from './profile-adapters'
import type { QSignProfileDocument } from './profile-document'

export type ProfileFileErrorCode =
  | 'PROFILE_FILE_MISSING'
  | 'PROFILE_FILE_TYPE'
  | 'PROFILE_FILE_TOO_LARGE'
  | 'PROFILE_FILE_UNREADABLE'
  | 'PROFILE_JSON_INVALID'

export declare class ProfileFileError extends Error {
  readonly code: ProfileFileErrorCode
  constructor(code: ProfileFileErrorCode, message: string)
}

export declare function profileFingerprint(document: QSignProfileDocument): string
export declare function resolveProfileDocument(input: unknown): ResolvedQSignProfile
export declare function resolveBuiltinProfile(id: string): ResolvedQSignProfile | null
export declare function parseProfileJson(text: string): unknown
export declare function readProfileFile(file: string): ResolvedQSignProfile
export declare function previewProfileText(text: string): ResolvedQSignProfile
export declare function isBuiltinProfileId(id: string): boolean
