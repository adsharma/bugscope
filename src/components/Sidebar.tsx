import type { Dispatch, SetStateAction } from 'react'
import type { Database, GraphNode, LlmClusterNamingConfig } from '../types/graph.ts'
import { AUTO_DISPLAY_COLUMN } from '../graph/display.ts'
import { LeverPanel } from './LeverPanel.tsx'
import {
  ANTIGRAVITY_LEVER_SCHEMA, FORCE_LEVER_SCHEMA, RENDER_LEVER_SCHEMA, STYLE_LEVER_SCHEMA,
} from '../lib/leverSchema.ts'
import type { LeverValue, LeverValues } from '../lib/leverSchema.ts'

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
  /** Every knob in the app, as one flat object (lib/leverSchema.ts). */
  levers: LeverValues
  setLever: (key: keyof LeverValues, value: LeverValue) => void
  /** Is antigravity mode live RIGHT NOW? Gates the mode's own two sections. */
  antigravity: boolean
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
  levers,
  setLever,
  antigravity,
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
        {/* THE LEVERS (lib/leverSchema.ts, components/LeverPanel.tsx). The force, labels and style
            sections are always live — one drives the kernel every picture runs on, the other two the
            label competition and the hover ring every picture also runs. The mode's own two sections
            exist only while the mode does: half of them describe physics that is not running
            otherwise, and the camera section describes a frame only the mode freezes. */}
        <LeverPanel
          title="Force"
          schema={FORCE_LEVER_SCHEMA}
          values={levers}
          onChange={setLever}
        />
        <LeverPanel
          title="Labels"
          schema={RENDER_LEVER_SCHEMA}
          values={levers}
          onChange={setLever}
        />
        <LeverPanel
          title="Style"
          schema={STYLE_LEVER_SCHEMA}
          values={levers}
          onChange={setLever}
        />
        {antigravity && (
          <LeverPanel
            title="Antigravity"
            schema={ANTIGRAVITY_LEVER_SCHEMA}
            values={levers}
            onChange={setLever}
            defaultOpen
          />
        )}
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
