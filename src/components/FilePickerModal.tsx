import { useEffect, useRef, useState } from 'react'
import { invokeCommand } from '../services/ipc.ts'

interface DirectoryEntry {
  name: string
  path: string
  type: string
}

interface DirectoryListing {
  current: string
  parent: string
  directories: DirectoryEntry[]
  files: DirectoryEntry[]
}

interface FilePickerModalProps {
  // Called after a database was added: the parent refreshes its list and closes the modal.
  onAdded: () => void
  onClose: () => void
}

export function FilePickerModal({ onAdded, onClose }: FilePickerModalProps) {
  const [currentDir, setCurrentDir] = useState<string>('')
  const [dirs, setDirs] = useState<DirectoryEntry[]>([])
  const [files, setFiles] = useState<DirectoryEntry[]>([])
  const [parentDir, setParentDir] = useState<string>('')
  const [manualPath, setManualPath] = useState<string>('')
  const [pickerError, setPickerError] = useState<string | null>(null)

  // The IPC half of `fetchDirectories`, split out so the initial listing can be kicked
  // off from an effect without a synchronous setState in the effect body. On mount
  // `pickerError` is already null, so skipping the reset there changes nothing.
  const loadDirectories = (dir: string) => {
    invokeCommand<DirectoryListing>('get_directories', { path: dir || null })
      .then(data => {
        setCurrentDir(data.current || dir || '')
        setParentDir(data.parent || '')
        setDirs(data.directories || [])
        setFiles(data.files || [])
      })
      .catch(err => {
        setPickerError(String(err))
        setCurrentDir(dir || 'Failed to load')
        setDirs([])
        setFiles([])
      })
  }

  const fetchDirectories = (dir: string) => {
    setPickerError(null)
    loadDirectories(dir)
  }

  // Opening the picker used to reset manualPath/pickerError and list the root directory.
  // Mounting with fresh state is the reset; this is the listing.
  //
  // The listing is a one-shot command, not a subscription, and it used to run from the
  // "+ Add" click handler — so it must stay at exactly one request per open. StrictMode
  // mounts effects twice in development, hence the guard. Closing the picker unmounts
  // this component, so the next open gets a fresh ref and lists again.
  const initialListingRef = useRef(false)
  useEffect(() => {
    if (initialListingRef.current) return
    initialListingRef.current = true
    loadDirectories('')
  }, [])

  const navigateToDir = (dir: string) => {
    fetchDirectories(dir)
  }

  const addDatabase = async (filePath: string) => {
    try {
      await invokeCommand('add_database', { filePath })
      onAdded()
      setPickerError(null)
      setManualPath('')
    } catch (err) {
      setPickerError(String(err))
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="file-picker-modal" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Add Database</h3>
          <button className="close-btn" onClick={onClose}>×</button>
        </div>
        <div className="modal-path">
          <button onClick={() => navigateToDir(parentDir)} disabled={!parentDir || parentDir === currentDir}>↑ Up</button>
          <span className="current-path">{currentDir || 'Loading...'}</span>
        </div>
        {pickerError ? (
          <div style={{ padding: '16px', color: '#ff6b6b', backgroundColor: 'rgba(255, 107, 107, 0.15)', borderBottom: '1px solid var(--border-color)', textAlign: 'center' }}>
            <strong>Error:</strong> {pickerError}
          </div>
        ) : (
          <div className="dir-list">
            {(dirs || []).map(dir => (
              <div key={dir.path} className="dir-item" onClick={() => navigateToDir(dir.path)}>
                📁 {dir.name}
              </div>
            ))}
            {(files || []).map(file => (
              <div key={file.path} className="file-item" onClick={() => addDatabase(file.path)}>
                🗄️ {file.name}
              </div>
            ))}
            {(!dirs || dirs.length === 0) && (!files || files.length === 0) && <p style={{ color: 'var(--text-secondary)', padding: '8px' }}>No items</p>}
          </div>
        )}
        <div className="modal-footer">
          <input
            type="text"
            value={manualPath}
            placeholder="Enter full path to .lbdb file..."
            onChange={e => setManualPath(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && manualPath.trim()) {
                addDatabase(manualPath.trim())
              }
            }}
            style={{ borderColor: pickerError ? '#ff6b6b' : undefined }}
          />
          {pickerError && manualPath && (
            <div style={{ marginTop: '8px', color: '#ff6b6b', fontSize: '13px' }}>
              {pickerError}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
