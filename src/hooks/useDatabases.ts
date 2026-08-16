import { useEffect, useState } from 'react'
import type { Database } from '../types/graph.ts'
import { invokeCommand } from '../services/ipc.ts'

/**
 * The attached database list and the current selection.
 *
 * `error` is the app-wide data-error banner rather than a databases-only error. It is
 * created here, not in useGraphData, because `fetchDatabases` writes it and this is the
 * first hook App calls: every other data hook depends on `databases`/`selectedId`, so
 * nothing can be ordered ahead of it to own the state instead.
 */
export function useDatabases() {
  const [databases, setDatabases] = useState<Database[]>([])
  const [selectedId, setSelectedId] = useState(0)
  const [error, setError] = useState<string | null>(null)

  const fetchDatabases = () => {
    Promise.all([
      invokeCommand<Database[]>('get_databases'),
      invokeCommand<number | null>('get_initial_database_id'),
    ])
      .then(([items, initialId]) => {
        setDatabases(items)
        if (typeof initialId === 'number') {
          setSelectedId(initialId)
        }
      })
      .catch(err => setError(String(err)))
  }

  useEffect(() => {
    fetchDatabases()
  }, [])

  return { databases, selectedId, setSelectedId, error, setError, fetchDatabases }
}
