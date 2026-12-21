import { verifyInstanceLock } from './permissions.mjs'
try { verifyInstanceLock(process.env.LLBOT_DATA_DIR) }
catch { console.error('GA OneBot: instance filesystem lock is not held'); process.exitCode = 1 }
