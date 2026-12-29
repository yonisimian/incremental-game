import type { KnipConfig } from 'knip'

const config: KnipConfig = {
  ignoreBinaries: ['playwright'],
  workspaces: {
    shared: {
      entry: ['src/index.ts'],
    },
  },
}

export default config
