import { PGlite } from '@electric-sql/pglite'

export function openDatabase(options = {}) {
  return new PGlite({
    ...options,
    extensions: { pgcrypto: new URL('pgcrypto.tar.gz', import.meta.resolve('@electric-sql/pglite')) },
  })
}
