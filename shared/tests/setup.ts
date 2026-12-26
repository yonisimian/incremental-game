// Register the trees before any test runs. The mode registry starts empty at
// import (modes are loaded at runtime via `loadTree`), so tests that call
// `getModeDefinition` need the trees registered first. Mechanics tests use the
// `test` tree, which exists only for tests and changes only when a test needs
// it; `idler` is the shipped tree, for tests about the shipped content.
import { loadTree } from '../src/index.js'
import idlerTreeFile from '../trees/idler.json' with { type: 'json' }
import testTreeFile from '../test-trees/test.json' with { type: 'json' }

loadTree('idler', idlerTreeFile)
loadTree('test', testTreeFile)
