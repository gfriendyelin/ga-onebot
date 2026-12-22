import ts from 'typescript'
import path from 'node:path'

// Keep this check equivalent to the upstream nativeTypes.test.ts assertion.
// That test has a fixed 15s timeout, which is too short for constrained Linux builders.
const program = ts.createProgram([path.resolve('test/types/nativeInternal.ts')], {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  noEmit: true,
  esModuleInterop: true,
  resolveJsonModule: true,
})

const errors = ts.getPreEmitDiagnostics(program)
if (errors.length > 0) {
  const diagnostics = errors.map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
  console.error(diagnostics.join('\n\n'))
  process.exitCode = 1
} else {
  console.log('Native SDK type declarations passed.')
}
