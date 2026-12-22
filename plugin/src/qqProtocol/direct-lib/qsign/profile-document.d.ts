export interface QSignQQFields {
  readonly version: string
  readonly build: number
  readonly appId: number
  readonly subAppId: number
  readonly appClientVersion: number
  readonly qua: string
}

export interface QSignProfileDocument {
  readonly schemaVersion: 1
  readonly id: string
  readonly adapter: 'qsign-linux'
  readonly adapterVersion: 1
  readonly qq: QSignQQFields
}

export declare const PROFILE_SCHEMA_VERSION: 1
export declare const PROFILE_ADAPTER: 'qsign-linux'
export declare const PROFILE_ADAPTER_VERSION: 1
export declare const PROFILE_FILE_MAX_BYTES: number
export declare const PROFILE_ID_PATTERN: RegExp
export declare const PROFILE_VERSION_PATTERN: RegExp
export declare const PROFILE_UINT_MAX: 4294967295
export declare const DEFAULT_PROFILE_ID: 'linux-3.2.36-55173'
export declare const DEFAULT_PROFILE_DOCUMENT: QSignProfileDocument

export type ProfileDocumentErrorCode = 'PROFILE_FIELD_INVALID' | 'PROFILE_ID_CONFLICT'

export declare class ProfileDocumentError extends Error {
  readonly code: ProfileDocumentErrorCode
  readonly field: string
  constructor(code: ProfileDocumentErrorCode, field: string, message: string)
}

export declare function profileRuntime(document: QSignProfileDocument): string
export declare function profileProtocolTuple(document: QSignProfileDocument): ReadonlyArray<string | number>
export declare function serializeProfileProtocolTuple(document: QSignProfileDocument): string
export declare function parseProfileDocument(input: unknown): QSignProfileDocument
export declare function describeProfileDocument(document: QSignProfileDocument): {
  id: string
  runtime: string
  adapter: string
  adapterVersion: number
  version: string
  build: number
  appId: number
  subAppId: number
  appClientVersion: number
  qua: string
  builtin: boolean
}
