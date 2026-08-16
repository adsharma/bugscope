import { useRef, useState } from 'react'

interface QueryBoxProps {
  value: string
  // Must apply the new value synchronously — the parent mirrors it into the ref that
  // `fetchGraphData` reads, including from the debounce timer below.
  onChange: (value: string) => void
  onRun: () => void
  onReset: () => void
}

export function QueryBox({ value, onChange, onRun, onReset }: QueryBoxProps) {
  const [isCustomQuery, setIsCustomQuery] = useState(false)
  const [queryActivated, setQueryActivated] = useState(false)
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  return (
    <div className="query-box">
      <textarea
        value={value}
        placeholder="Enter Cypher query (e.g., MATCH (n) RETURN n LIMIT 100)"
        onChange={e => {
          const val = e.target.value
          onChange(val)
          setIsCustomQuery(val.trim().length > 0)
          // After first activation, debounce auto-execution
          if (queryActivated && val.trim()) {
            if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current)
            debounceTimerRef.current = setTimeout(() => {
              onRun()
            }, 3000)
          }
        }}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && value.trim()) {
            e.preventDefault()
            if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current)
            setQueryActivated(true)
            onRun()
          }
        }}
        className="query-input"
        rows={5}
      />
      <div className="query-actions">
        <button
          className="query-btn"
          onClick={() => {
            if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current)
            setQueryActivated(true)
            onRun()
          }}
          disabled={!value.trim()}
        >
          Run
        </button>
        {isCustomQuery && (
          <button
            className="query-btn secondary"
            onClick={() => {
              if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current)
              onReset()
              setIsCustomQuery(false)
              setQueryActivated(false)
            }}
          >
            Reset
          </button>
        )}
      </div>
    </div>
  )
}
