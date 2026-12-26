// Register every mode tree before any test runs. The mode registry starts empty
// at import (modes are discovered at runtime from `shared/trees/`), so tests
// that call `getModeDefinition` need the trees registered first. Mechanics tests
// use the `test` tree, which exists only for tests and is never served.
import { loadTree } from '@game/shared'
import testTreeFile from '@game/shared/test-trees/test.json'
// Every tree file, keyed by file name — default mode first, as the live client
// receives them.
import { BUNDLED_TREES } from '../src/dev/bundled-modes.js'

for (const [mode, tree] of BUNDLED_TREES) loadTree(mode, tree)
loadTree('test', testTreeFile)
