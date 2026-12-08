import { cp, rename } from 'node:fs/promises'

const output = new URL('../dist/', import.meta.url)
await rename(new URL('index.html', output), new URL('admin/index.html', output))
await cp(new URL('./dist/', import.meta.url), output, { recursive: true })
