// Compile this after scripts/build.mjs and the declaration copy, with skipLibCheck=false.
import type { ProfileBinding, TransactionIdentity } from '../../lib/declarations/qqProtocol/direct-lib/qsign/profile-migration'
export type MigrationCheck = { binding: ProfileBinding, identity: TransactionIdentity }
