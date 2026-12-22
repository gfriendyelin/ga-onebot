// Copy the side-by-side declarations of the shared pure-ESM profile modules into the emitted
// lib/declarations tree. The upstream build only emits declarations for TypeScript sources, so these
// files are otherwise missing from the published type graph even though lib/declarations imports them.
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(process.argv[2] || process.cwd())
const source = path.join(root, 'src/qqProtocol/direct-lib/qsign')
const target = path.join(root, 'lib/declarations/qqProtocol/direct-lib/qsign')
const declarations = existsSync(source)
  ? readdirSync(source).filter(name => [
    'profile-document.d.ts', 'profile-identity.d.ts', 'profile-adapters.d.ts',
    'profile-node.d.ts', 'state-validation.d.ts',
  ].includes(name)).sort()
  : []
if (declarations.length === 0) throw new Error('No shared profile declarations found in ' + source)
if (!existsSync(path.join(root, 'lib/declarations'))) throw new Error('Run the plugin build before copying profile declarations')
mkdirSync(target, { recursive: true })
for (const name of declarations) copyFileSync(path.join(source, name), path.join(target, name))
console.log(`Copied ${declarations.length} shared profile declarations into lib/declarations`)
