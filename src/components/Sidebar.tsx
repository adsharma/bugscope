import type { Dispatch, SetStateAction } from 'react'
import type { Database, GraphNode, LlmClusterNamingConfig } from '../types/graph.ts'
import { AUTO_DISPLAY_COLUMN } from '../graph/display.ts'

interface DisplayColumnOption {
  label: string
  columns: string[]
}

interface DatabaseListProps {
  databases: Database[]
  selectedId: number
  onSelectDatabase: (id: number) => void
}

function DatabaseList({ databases, selectedId, onSelectDatabase }: DatabaseListProps) {
  if (databases.length === 0) {
    return <p style={{ color: 'var(--text-secondary)', padding: '16px' }}>No databases found</p>
  }

  return (
    <ul className="file-list">
      {databases.map(db => (
        <li
          key={db.id}
          className={`file-item ${selectedId === db.id ? 'active' : ''}`}
          onClick={() => onSelectDatabase(db.id)}
          title={db.relativePath}
        >
          {db.name}
        </li>
      ))}
    </ul>
  )
}

interface DisplayColumnsPanelProps {
  displayColumnOptions: DisplayColumnOption[]
  displayColumnsByLabel: Record<string, string>
  setDisplayColumnsByLabel: Dispatch<SetStateAction<Record<string, string>>>
}

function DisplayColumnsPanel({ displayColumnOptions, displayColumnsByLabel, setDisplayColumnsByLabel }: DisplayColumnsPanelProps) {
  return (
    <div className="display-column-settings">
      <div className="panel-title">Node Labels</div>
      <div className="display-column-list">
        {displayColumnOptions.map(({ label, columns }) => {
          const selectedColumn = displayColumnsByLabel[label]
          const selectedValue = selectedColumn && columns.includes(selectedColumn)
            ? selectedColumn
            : AUTO_DISPLAY_COLUMN

          return (
            <label className="display-column-row" key={label}>
              <span title={label}>{label}</span>
              <select
                value={selectedValue}
                onChange={event => {
                  const value = event.target.value
                  setDisplayColumnsByLabel(current => ({
                    ...current,
                    [label]: value,
                  }))
                }}
              >
                <option value={AUTO_DISPLAY_COLUMN}>Auto</option>
                {columns.map(column => (
                  <option key={column} value={column}>{column}</option>
                ))}
              </select>
            </label>
          )
        })}
      </div>
    </div>
  )
}

interface NodeSearchPanelProps {
  nodeSearch: string
  setNodeSearch: Dispatch<SetStateAction<string>>
  runNodeSearch: () => void
  searching: boolean
  searchError: string | null
  searchResults: GraphNode[]
  exploreSearchResult: (node: GraphNode) => void
  getDisplayName: (node: GraphNode) => string
}

function NodeSearchPanel({
  nodeSearch,
  setNodeSearch,
  runNodeSearch,
  searching,
  searchError,
  searchResults,
  exploreSearchResult,
  getDisplayName,
}: NodeSearchPanelProps) {
  return (
    <div className="node-search">
      <div className="panel-title">Find Node</div>
      <div className="node-search-row">
        <input
          value={nodeSearch}
          placeholder="Search name, label, or id"
          onChange={event => setNodeSearch(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              runNodeSearch()
            }
          }}
        />
        <button onClick={runNodeSearch} disabled={searching || !nodeSearch.trim()}>
          {searching ? '...' : 'Go'}
        </button>
      </div>
      {searchError && <div className="search-error">{searchError}</div>}
      {searchResults.length > 0 && (
        <div className="search-results">
          {searchResults.map(result => (
            <button
              key={result.id}
              className="search-result"
              onClick={() => exploreSearchResult(result)}
              title={`${result.label}: ${getDisplayName(result)}`}
            >
              <span>{getDisplayName(result)}</span>
              <small>{result.label} · {result.id}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

interface LlmSettingsPanelProps {
  llmSettingsOpen: boolean
  setLlmSettingsOpen: Dispatch<SetStateAction<boolean>>
  llmClusterConfig: LlmClusterNamingConfig
  updateLlmClusterConfig: (patch: Partial<LlmClusterNamingConfig>) => void
  onApplyClusterNaming: () => void
  applyDisabled: boolean
}

function LlmSettingsPanel({
  llmSettingsOpen,
  setLlmSettingsOpen,
  llmClusterConfig,
  updateLlmClusterConfig,
  onApplyClusterNaming,
  applyDisabled,
}: LlmSettingsPanelProps) {
  return (
    <div className="llm-cluster-settings">
      <button
        className="llm-cluster-summary"
        onClick={() => setLlmSettingsOpen(open => !open)}
      >
        <span>Cluster Names</span>
        <small>{llmClusterConfig.accessToken.trim() ? 'LLM on' : 'Local'}</small>
      </button>
      {llmSettingsOpen && (
        <div className="llm-cluster-fields">
          <input
            type="password"
            value={llmClusterConfig.accessToken}
            placeholder="LLM access token"
            autoComplete="off"
            onChange={event => updateLlmClusterConfig({ accessToken: event.target.value })}
          />
          <input
            value={llmClusterConfig.model || ''}
            placeholder="Model"
            onChange={event => updateLlmClusterConfig({ model: event.target.value })}
          />
          <input
            value={llmClusterConfig.endpoint || ''}
            placeholder="OpenAI-compatible endpoint"
            onChange={event => updateLlmClusterConfig({ endpoint: event.target.value })}
          />
        </div>
      )}
      <div className="llm-cluster-actions">
        <span>{llmClusterConfig.accessToken.trim() ? 'Visible only' : 'Using local names'}</span>
        <button
          onClick={onApplyClusterNaming}
          disabled={applyDisabled}
        >
          Apply
        </button>
      </div>
    </div>
  )
}

interface SidebarProps extends DisplayColumnsPanelProps, NodeSearchPanelProps, LlmSettingsPanelProps {
  sidebarOpen: boolean
  databases: Database[]
  selectedId: number
  onSelectDatabase: (id: number) => void
  onAddDatabase: () => void
}

export function Sidebar({
  sidebarOpen,
  databases,
  selectedId,
  onSelectDatabase,
  onAddDatabase,
  displayColumnOptions,
  displayColumnsByLabel,
  setDisplayColumnsByLabel,
  nodeSearch,
  setNodeSearch,
  runNodeSearch,
  searching,
  searchError,
  searchResults,
  exploreSearchResult,
  getDisplayName,
  llmSettingsOpen,
  setLlmSettingsOpen,
  llmClusterConfig,
  updateLlmClusterConfig,
  onApplyClusterNaming,
  applyDisabled,
}: SidebarProps) {
  return (
    <div className={`sidebar ${sidebarOpen ? '' : 'collapsed'}`}>
      <div className="sidebar-header">
        <h2 className="sidebar-title">Graphs</h2>
        <button className="add-db-btn" onClick={onAddDatabase}>+ Add</button>
      </div>
        <div className="sidebar-content">
        <DatabaseList
          databases={databases}
          selectedId={selectedId}
          onSelectDatabase={onSelectDatabase}
        />
        {displayColumnOptions.length > 0 && (
          <DisplayColumnsPanel
            displayColumnOptions={displayColumnOptions}
            displayColumnsByLabel={displayColumnsByLabel}
            setDisplayColumnsByLabel={setDisplayColumnsByLabel}
          />
        )}
        <NodeSearchPanel
          nodeSearch={nodeSearch}
          setNodeSearch={setNodeSearch}
          runNodeSearch={runNodeSearch}
          searching={searching}
          searchError={searchError}
          searchResults={searchResults}
          exploreSearchResult={exploreSearchResult}
          getDisplayName={getDisplayName}
        />
        <LlmSettingsPanel
          llmSettingsOpen={llmSettingsOpen}
          setLlmSettingsOpen={setLlmSettingsOpen}
          llmClusterConfig={llmClusterConfig}
          updateLlmClusterConfig={updateLlmClusterConfig}
          onApplyClusterNaming={onApplyClusterNaming}
          applyDisabled={applyDisabled}
        />
      </div>
    </div>
  )
}
