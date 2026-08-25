use arrow_array::{builder::UInt64Builder, RecordBatch, UInt32Array, UInt64Array};
use arrow_ipc::writer::StreamWriter;
use arrow_schema::{DataType, Field, Schema};
#[cfg(feature = "icebug-analytics")]
use icebug::{GraphR, Leiden};
use lbug::{Connection, Database, SystemConfig, Value};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::ipc::Response;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Manager, State};
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DatabaseInfo {
    id: usize,
    name: String,
    path: String,
    #[serde(rename = "relativePath")]
    relative_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct GraphNode {
    id: String,
    name: String,
    label: String,
    #[serde(skip_serializing_if = "HashMap::is_empty", default)]
    properties: HashMap<String, String>,
    #[serde(rename = "tableId", skip_serializing_if = "Option::is_none")]
    table_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rowid: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    community: Option<u64>,
    #[serde(rename = "pageRank", skip_serializing_if = "Option::is_none")]
    page_rank: Option<f32>,
    #[serde(rename = "expansionKind", skip_serializing_if = "Option::is_none")]
    expansion_kind: Option<String>,
    #[serde(rename = "expandNodeId", skip_serializing_if = "Option::is_none")]
    expand_node_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    offset: Option<usize>,
    #[serde(rename = "hiddenCount", skip_serializing_if = "Option::is_none")]
    hidden_count: Option<usize>,
    #[serde(rename = "colorKey", skip_serializing_if = "Option::is_none")]
    color_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct GraphLink {
    source: String,
    target: String,
    label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct GraphCsr {
    indptr: Vec<u64>,
    indices: Vec<u64>,
    #[serde(rename = "edgeIds")]
    edge_ids: Option<Vec<u64>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct GraphCluster {
    #[serde(rename = "clusterId")]
    cluster_id: u64,
    label: String,
    size: usize,
    #[serde(rename = "parentClusterId", skip_serializing_if = "Option::is_none")]
    parent_cluster_id: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct GraphClusterLevel {
    level: usize,
    membership: Vec<u64>,
    clusters: Vec<GraphCluster>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct GraphClusterDebug {
    enabled: bool,
    status: String,
    message: String,
    #[serde(rename = "nodeCount")]
    node_count: usize,
    #[serde(rename = "edgeCount")]
    edge_count: usize,
    #[serde(rename = "undirectedEdgeCount")]
    undirected_edge_count: usize,
    levels: usize,
    clusters: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct GraphData {
    nodes: Vec<GraphNode>,
    links: Vec<GraphLink>,
    #[serde(skip_serializing_if = "Option::is_none")]
    csr: Option<GraphCsr>,
    #[serde(rename = "csrArrowIpc", skip_serializing_if = "Option::is_none")]
    csr_arrow_ipc: Option<Vec<u8>>,
    #[serde(rename = "clusterLevels", skip_serializing_if = "Option::is_none")]
    cluster_levels: Option<Vec<GraphClusterLevel>>,
    #[serde(rename = "clusterDebug")]
    cluster_debug: GraphClusterDebug,
}

#[derive(Debug, Clone, Deserialize)]
#[allow(dead_code)]
struct LlmClusterNamingConfig {
    #[serde(rename = "accessToken")]
    access_token: String,
    endpoint: Option<String>,
    model: Option<String>,
    #[serde(rename = "sampleSize")]
    sample_size: Option<usize>,
}

#[derive(Debug, Clone, Deserialize)]
struct LlmClusterNameRequest {
    key: String,
    #[serde(rename = "clusterId")]
    cluster_id: u64,
    labels: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
struct LlmClusterNameResult {
    key: String,
    name: Option<String>,
    error: Option<String>,
}

impl LlmClusterNamingConfig {
    fn enabled(&self) -> bool {
        !self.access_token.trim().is_empty()
    }

    fn endpoint(&self) -> String {
        let endpoint = self
            .endpoint
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or("https://openrouter.ai")
            .trim_end_matches('/')
            .to_string();

        if endpoint.ends_with("/chat/completions") {
            endpoint
        } else if endpoint.ends_with("/v1") || endpoint.ends_with("/api/v1") {
            format!("{endpoint}/chat/completions")
        } else {
            format!("{endpoint}/api/v1/chat/completions")
        }
    }

    fn model(&self) -> String {
        self.model
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or("deepseek-v4-flash")
            .to_string()
    }

    fn sample_size(&self) -> usize {
        self.sample_size.unwrap_or(LLM_CLUSTER_SAMPLE_SIZE).max(1)
    }
}

const SEED_NODE_COUNT: usize = 8;
const EXPAND_BATCH_SIZE: usize = 8;
const EDGE_SCAN_LIMIT: usize = 10_000;
/// Summary view size when a precomputed PageRank sidecar is present.
const SUMMARY_TOP_K: usize = 1_000;
const SUMMARY_NODE_LABEL: &str = "wikidata_node";
const SUMMARY_LINK_LABEL: &str = "related";
const NODE_SEARCH_SCAN_LIMIT: usize = 10_000;
const SEARCH_RESULT_LIMIT: usize = 30;
const SEARCH_NEIGHBOR_LIMIT: usize = 24;
/// Substring candidates collected before ranking. CONTAINS scans terminate
/// early once full, so this bounds both query time and rank lookups.
const SEARCH_SUBSTRING_SCAN_LIMIT: usize = 2_000;
/// Sanity guard only, NOT a target: the hierarchy loop runs until natural
/// convergence (a level stops refining or fewer than two clusters remain),
/// which for real graphs stops far below this. It exists so a pathological
/// input can never spin the aggregation loop forever.
#[cfg(feature = "icebug-analytics")]
const MAX_CLUSTER_LEVELS: usize = 32;
const LLM_CLUSTER_SAMPLE_SIZE: usize = 15;
const LLM_CLUSTER_NAME_LIMIT: usize = 24;
const EXPANDER_PREFIX: &str = "__expand__:";

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DirEntry {
    name: String,
    path: String,
    #[serde(rename = "type")]
    entry_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DirectoryListing {
    current: String,
    parent: String,
    directories: Vec<DirEntry>,
    files: Vec<DirEntry>,
}

struct AppState {
    custom_databases: Mutex<Vec<DatabaseInfo>>,
    initial_database_path: Option<String>,
    data_dir: PathBuf,
    /// Per-database graph built once per session and shared by `get_graph` and
    /// `get_graph_link_indices` so both payloads agree on node order.
    graph_cache: Mutex<HashMap<usize, Arc<GraphData>>>,
}

fn scan_for_databases(dir: &Path, base_dir: &Path) -> Vec<DatabaseInfo> {
    let mut databases = Vec::new();
    for entry in WalkDir::new(dir).into_iter().filter_map(|e| e.ok()) {
        let path = entry.path();
        if path.is_file() {
            let abs_path = path.to_string_lossy().to_string();
            // Let Database::new() validate by magic bytes — no extension whitelist.
            // A quick probe to skip obviously non-DB files without a full open.
            if !is_lbug_file_fast(&abs_path) {
                continue;
            }
            let name = path
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string();
            let relative_path = path
                .strip_prefix(base_dir)
                .unwrap_or(path)
                .to_string_lossy()
                .to_string();
            databases.push(DatabaseInfo {
                id: 0, // assigned later
                name,
                path: abs_path,
                relative_path,
            });
        }
    }
    databases
}

/// Quick check that a file starts with Lbug's magic bytes, without a full database open.
/// The Lbug magic is the 4-byte sequence `b"LBUG"` at offset 0.
fn is_lbug_file_fast(path: &str) -> bool {
    use std::io::Read;
    let mut file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(_) => return false,
    };
    let mut magic = [0u8; 4];
    if file.read_exact(&mut magic).is_err() {
        return false;
    }
    &magic == b"LBUG"
}

fn get_all_databases(state: &AppState) -> Vec<DatabaseInfo> {
    let scanned = scan_for_databases(&state.data_dir, &state.data_dir);
    let custom = state.custom_databases.lock().unwrap();
    let mut all: Vec<DatabaseInfo> = scanned.into_iter().chain(custom.iter().cloned()).collect();
    for (i, db) in all.iter_mut().enumerate() {
        db.id = i;
    }
    all
}

fn database_info_from_path(file_path: &str) -> Result<DatabaseInfo, String> {
    if file_path.is_empty() {
        return Err("filePath is required".to_string());
    }

    let abs_path = if Path::new(file_path).is_absolute() {
        PathBuf::from(file_path)
    } else {
        std::env::current_dir().unwrap_or_default().join(file_path)
    };

    if !abs_path.exists() {
        return Err("File not found".to_string());
    }

    // Extension check removed: Database::new() validates by magic bytes and returns a clear error

    let abs_path_str = abs_path.to_string_lossy().to_string();
    let name = abs_path
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();

    Ok(DatabaseInfo {
        id: 0,
        name,
        path: abs_path_str.clone(),
        relative_path: abs_path_str,
    })
}

fn value_to_string(val: &Value) -> String {
    match val {
        Value::String(s) => s.clone(),
        Value::Int64(n) => n.to_string(),
        Value::Int32(n) => n.to_string(),
        Value::Int16(n) => n.to_string(),
        Value::Int8(n) => n.to_string(),
        Value::UInt64(n) => n.to_string(),
        Value::UInt32(n) => n.to_string(),
        Value::UInt16(n) => n.to_string(),
        Value::UInt8(n) => n.to_string(),
        Value::Double(n) => n.to_string(),
        Value::Float(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        _ => format!("{}", val),
    }
}

fn non_empty_value_to_string(val: &Value) -> Option<String> {
    let value = value_to_string(val);
    if value.trim().is_empty() {
        None
    } else {
        Some(value)
    }
}

fn node_display_name(props: &[(String, Value)]) -> String {
    const PREFERRED_KEYS: &[&str] = &[
        "name",
        "title",
        "display_name",
        "displayname",
        "label",
        "summary",
        "subject",
        "key",
        "slug",
        "path",
        "filename",
        "file",
        "url",
        "uri",
        "email",
        "username",
        "user_name",
    ];

    for preferred_key in PREFERRED_KEYS {
        if let Some((_, value)) = props
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(preferred_key))
        {
            if let Some(name) = non_empty_value_to_string(value) {
                return name;
            }
        }
    }

    if let Some((_, value)) = props
        .iter()
        .find(|(key, value)| !key.eq_ignore_ascii_case("id") && matches!(value, Value::String(_)))
    {
        if let Some(name) = non_empty_value_to_string(value) {
            return name;
        }
    }

    if let Some((_, value)) = props
        .iter()
        .find(|(key, value)| key.eq_ignore_ascii_case("id") && matches!(value, Value::String(_)))
    {
        if let Some(name) = non_empty_value_to_string(value) {
            return name;
        }
    }

    props
        .iter()
        .find_map(|(_, value)| non_empty_value_to_string(value))
        .unwrap_or_else(|| "Node".to_string())
}

fn node_display_properties(props: &[(String, Value)]) -> HashMap<String, String> {
    props
        .iter()
        .filter_map(|(key, value)| {
            non_empty_value_to_string(value).map(|value| (key.clone(), value))
        })
        .collect()
}

fn value_to_score(val: &Value) -> f64 {
    match val {
        Value::Double(n) => *n,
        Value::Float(n) => *n as f64,
        Value::Int64(n) => *n as f64,
        Value::Int32(n) => *n as f64,
        Value::Int16(n) => *n as f64,
        Value::Int8(n) => *n as f64,
        _ => value_to_string(val).parse().unwrap_or(0.0),
    }
}

fn cypher_string(value: &str) -> String {
    format!("'{}'", value.replace('\\', "\\\\").replace('\'', "\\'"))
}

fn graph_node_from_value(val: &Value) -> Option<GraphNode> {
    let Value::Node(node_val) = val else {
        return None;
    };

    let props = node_val.get_properties();
    let name = node_display_name(props);
    let properties = node_display_properties(props);

    Some(GraphNode {
        id: id_to_string(node_val.get_node_id()),
        name,
        label: node_val.get_label_name().clone(),
        properties,
        table_id: Some(node_val.get_node_id().table_id),
        rowid: Some(node_val.get_node_id().offset),
        community: None,
        page_rank: None,
        expansion_kind: None,
        expand_node_id: None,
        offset: None,
        hidden_count: None,
        color_key: None,
    })
}

fn node_value_matches_query(val: &Value, query: &str) -> bool {
    let Value::Node(node_val) = val else {
        return false;
    };

    let node_id = id_to_string(node_val.get_node_id());
    let label = node_val.get_label_name();
    let props = node_val.get_properties();
    node_id.to_lowercase().contains(query)
        || label.to_lowercase().contains(query)
        || props.iter().any(|(key, prop_val)| {
            key.to_lowercase().contains(query)
                || value_to_string(prop_val).to_lowercase().contains(query)
        })
}

fn available_fts_indexes(conn: &Connection) -> Vec<(String, String)> {
    let Ok(mut result) = conn.query("CALL SHOW_INDEXES() RETURN *") else {
        return Vec::new();
    };

    let mut indexes = Vec::new();
    for row in &mut result {
        if row.len() < 3 {
            continue;
        }

        let table_name = value_to_string(&row[0]);
        let index_name = value_to_string(&row[1]);
        let index_type = value_to_string(&row[2]);
        let extension_loaded = row
            .get(4)
            .map(|val| matches!(val, Value::Bool(true)))
            .unwrap_or(true);

        if index_type.eq_ignore_ascii_case("FTS") && extension_loaded {
            indexes.push((table_name, index_name));
        }
    }
    indexes
}

fn search_nodes_with_fts(conn: &Connection, query: &str) -> Option<Vec<GraphNode>> {
    let indexes = available_fts_indexes(conn);
    if indexes.is_empty() {
        return None;
    }

    let query_literal = cypher_string(query);
    let mut scored_nodes: Vec<(GraphNode, f64)> = Vec::new();
    let mut seen = HashSet::new();

    for (table_name, index_name) in indexes {
        let cypher = format!(
            "CALL QUERY_FTS_INDEX({}, {}, {}, top := {}) RETURN node, score ORDER BY score DESC",
            cypher_string(&table_name),
            cypher_string(&index_name),
            query_literal,
            SEARCH_RESULT_LIMIT,
        );
        let Ok(mut result) = conn.query(&cypher) else {
            continue;
        };

        for row in &mut result {
            let Some(node) = row.first().and_then(graph_node_from_value) else {
                continue;
            };
            if !seen.insert(node.id.clone()) {
                continue;
            }
            let score = row.get(1).map(value_to_score).unwrap_or(0.0);
            scored_nodes.push((node, score));
        }
    }

    // Exact name matches first, then FTS score — a query for "United States"
    // should not bury the node actually named that under fuzzy hits.
    scored_nodes.sort_by(|a, b| {
        let a_exact = a.0.name.eq_ignore_ascii_case(query);
        let b_exact = b.0.name.eq_ignore_ascii_case(query);
        b_exact.cmp(&a_exact).then_with(|| {
            b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal)
        })
    });
    Some(
        scored_nodes
            .into_iter()
            .map(|(node, _)| node)
            .take(SEARCH_RESULT_LIMIT)
            .collect(),
    )
}

fn id_to_string(id: &lbug::InternalID) -> String {
    format!("{}:{}", id.table_id, id.offset)
}

fn make_expander_node(parent_id: &str, hidden_count: usize, offset: usize) -> GraphNode {
    GraphNode {
        id: format!("{EXPANDER_PREFIX}node:{parent_id}:{offset}"),
        name: format!("+{hidden_count}"),
        label: "More".to_string(),
        properties: HashMap::new(),
        table_id: None,
        rowid: None,
        community: None,
        page_rank: None,
        expansion_kind: Some("node".to_string()),
        expand_node_id: Some(parent_id.to_string()),
        offset: Some(offset),
        hidden_count: Some(hidden_count),
        color_key: None,
    }
}

fn merge_node(nodes: &mut HashMap<String, GraphNode>, node: GraphNode) {
    nodes.entry(node.id.clone()).or_insert(node);
}

fn merge_link(
    links: &mut Vec<GraphLink>,
    seen: &mut HashSet<(String, String, String)>,
    link: GraphLink,
) {
    let key = (link.source.clone(), link.target.clone(), link.label.clone());
    if seen.insert(key) {
        links.push(link);
    }
}

fn build_csr(nodes: &[GraphNode], links: &[GraphLink]) -> GraphCsr {
    let node_index: HashMap<&str, usize> = nodes
        .iter()
        .enumerate()
        .map(|(index, node)| (node.id.as_str(), index))
        .collect();
    let mut outgoing: Vec<Vec<(usize, usize)>> = vec![Vec::new(); nodes.len()];

    for (edge_index, link) in links.iter().enumerate() {
        let Some(&source) = node_index.get(link.source.as_str()) else {
            continue;
        };
        let Some(&target) = node_index.get(link.target.as_str()) else {
            continue;
        };
        outgoing[source].push((target, edge_index));
    }

    let mut indptr = Vec::with_capacity(nodes.len() + 1);
    let mut indices = Vec::new();
    let mut edge_ids = Vec::new();

    for neighbors in outgoing {
        indptr.push(indices.len() as u64);
        for (target, edge_index) in neighbors {
            indices.push(target as u64);
            edge_ids.push(edge_index as u64);
        }
    }
    indptr.push(indices.len() as u64);

    GraphCsr {
        indptr,
        indices,
        edge_ids: Some(edge_ids),
    }
}

fn nullable_u64_column(values: &[u64], row_count: usize) -> UInt64Array {
    let mut builder = UInt64Builder::with_capacity(row_count);
    for index in 0..row_count {
        if let Some(value) = values.get(index) {
            builder.append_value(*value);
        } else {
            builder.append_null();
        }
    }
    builder.finish()
}

fn csr_to_arrow_ipc(csr: &GraphCsr) -> Result<Vec<u8>, String> {
    let row_count = [
        csr.indptr.len(),
        csr.indices.len(),
        csr.edge_ids.as_ref().map(|items| items.len()).unwrap_or(0),
    ]
    .into_iter()
    .max()
    .unwrap_or(0);
    let edge_ids = csr.edge_ids.as_deref().unwrap_or(&[]);
    let schema = Arc::new(Schema::new(vec![
        Field::new("indptr", DataType::UInt64, true),
        Field::new("indices", DataType::UInt64, true),
        Field::new("edge_ids", DataType::UInt64, true),
    ]));
    let batch = RecordBatch::try_new(
        schema.clone(),
        vec![
            Arc::new(nullable_u64_column(&csr.indptr, row_count)),
            Arc::new(nullable_u64_column(&csr.indices, row_count)),
            Arc::new(nullable_u64_column(edge_ids, row_count)),
        ],
    )
    .map_err(|e| format!("Failed to build Arrow CSR batch: {e}"))?;

    let mut output = Cursor::new(Vec::new());
    {
        let mut writer = StreamWriter::try_new(&mut output, &schema)
            .map_err(|e| format!("Failed to create Arrow CSR writer: {e}"))?;
        writer
            .write(&batch)
            .map_err(|e| format!("Failed to write Arrow CSR batch: {e}"))?;
        writer
            .finish()
            .map_err(|e| format!("Failed to finish Arrow CSR stream: {e}"))?;
    }
    Ok(output.into_inner())
}

/// Deterministic node order: both the JSON payload (get_graph) and the binary
/// payload (get_graph_link_indices) are built from independent DB reads, so the
/// index space shared by the two channels must be a pure function of the graph.
fn sort_nodes_by_id(nodes: &mut [GraphNode]) {
    nodes.sort_by(|a, b| a.id.cmp(&b.id));
}

/// Serialize link endpoints as u32 node indices into one Arrow IPC stream.
///
/// Indices refer to positions in the `nodes` array of the JSON GraphData payload
/// (which `sort_nodes_by_id` keeps deterministic). This is the bulk column pair
/// for large graphs — two u32s per edge, zero strings, crossing IPC as raw
/// bytes instead of a JSON number array.
fn link_indices_to_arrow_ipc(nodes: &[GraphNode], links: &[GraphLink]) -> Result<Vec<u8>, String> {
    let mut index_of: HashMap<&str, u32> = HashMap::with_capacity(nodes.len());
    for (index, node) in nodes.iter().enumerate() {
        index_of.insert(node.id.as_str(), index as u32);
    }
    let mut source_idx = Vec::with_capacity(links.len());
    let mut target_idx = Vec::with_capacity(links.len());
    for link in links {
        let source = *index_of.get(link.source.as_str()).ok_or_else(|| {
            format!(
                "Link source {} missing from node index map", link.source
            )
        })?;
        let target = *index_of.get(link.target.as_str()).ok_or_else(|| {
            format!("Link target {} missing from node index map", link.target)
        })?;
        source_idx.push(source);
        target_idx.push(target);
    }
    let schema = Arc::new(Schema::new(vec![
        Field::new("source_idx", DataType::UInt32, false),
        Field::new("target_idx", DataType::UInt32, false),
    ]));
    let batch = RecordBatch::try_new(
        schema.clone(),
        vec![
            Arc::new(UInt32Array::from(source_idx)),
            Arc::new(UInt32Array::from(target_idx)),
        ],
    )
    .map_err(|e| format!("Failed to build link-index batch: {e}"))?;
    let mut output = Cursor::new(Vec::new());
    {
        let mut writer = StreamWriter::try_new(&mut output, &schema)
            .map_err(|e| format!("Failed to create link-index writer: {e}"))?;
        writer
            .write(&batch)
            .map_err(|e| format!("Failed to write link-index batch: {e}"))?;
        writer
            .finish()
            .map_err(|e| format!("Failed to finish link-index stream: {e}"))?;
    }
    Ok(output.into_inner())
}

#[cfg(feature = "icebug-analytics")]
fn build_undirected_csr(
    node_count: usize,
    links: &[GraphLink],
    node_index: &HashMap<String, usize>,
) -> GraphCsr {
    let mut outgoing: Vec<Vec<usize>> = vec![Vec::new(); node_count];
    for link in links {
        let Some(&source) = node_index.get(&link.source) else {
            continue;
        };
        let Some(&target) = node_index.get(&link.target) else {
            continue;
        };
        if source == target {
            continue;
        }
        outgoing[source].push(target);
        outgoing[target].push(source);
    }

    let mut indptr = Vec::with_capacity(node_count + 1);
    let mut indices = Vec::new();
    for mut neighbors in outgoing {
        neighbors.sort_unstable();
        neighbors.dedup();
        indptr.push(indices.len() as u64);
        indices.extend(neighbors.into_iter().map(|target| target as u64));
    }
    indptr.push(indices.len() as u64);

    GraphCsr {
        indptr,
        indices,
        edge_ids: None,
    }
}

#[cfg(feature = "icebug-analytics")]
fn leiden_membership(node_count: usize, csr: &GraphCsr) -> Result<Vec<u64>, String> {
    if node_count == 0 {
        return Ok(Vec::new());
    }
    if csr.indices.is_empty() {
        return Ok((0..node_count as u64).collect());
    }

    let graph = GraphR::from_csr(
        node_count as u64,
        false,
        UInt64Array::from(csr.indices.clone()),
        UInt64Array::from(csr.indptr.clone()),
    )
    .map_err(|e| format!("Failed to create Icebug CSR graph: {e}"))?;
    let mut leiden = Leiden::new(&graph, 3, true, 1.0)
        .map_err(|e| format!("Failed to create Leiden clustering: {e}"))?;
    leiden
        .run()
        .map_err(|e| format!("Leiden clustering failed: {e}"))?;
    let partition = leiden
        .partition()
        .map_err(|e| format!("Failed to read Leiden partition: {e}"))?;
    Ok(partition.membership)
}

#[cfg(feature = "icebug-analytics")]
fn remap_membership(membership: &[u64]) -> (Vec<u64>, HashMap<u64, u64>) {
    let mut ids: Vec<u64> = membership.to_vec();
    ids.sort_unstable();
    ids.dedup();
    let remap: HashMap<u64, u64> = ids
        .into_iter()
        .enumerate()
        .map(|(index, id)| (id, index as u64))
        .collect();
    let mapped = membership
        .iter()
        .map(|id| *remap.get(id).unwrap_or(&0))
        .collect();
    (mapped, remap)
}

#[cfg(feature = "icebug-analytics")]
fn node_cluster_label(node: &GraphNode) -> String {
    let label = node.label.trim();
    let name = node.name.trim();
    if name.is_empty() || name == label {
        label.to_string()
    } else {
        format!("{label}: {name}")
    }
}

fn clean_llm_cluster_name(value: &str) -> Option<String> {
    let name = value
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .trim_matches(['"', '\'', '.', ':', '-'])
        .trim();
    if name.is_empty() {
        return None;
    }
    Some(name.chars().take(80).collect())
}

fn llm_cluster_name(
    config: &LlmClusterNamingConfig,
    cluster_id: u64,
    sample_labels: &[String],
) -> Result<Option<String>, String> {
    if !config.enabled() || sample_labels.is_empty() {
        return Ok(None);
    }

    let label_list = sample_labels
        .iter()
        .map(|label| format!("- {label}"))
        .collect::<Vec<_>>()
        .join("\n");
    let body = json!({
        "model": config.model(),
        "messages": [
            {
                "role": "system",
                "content": "Name a graph cluster from sampled node labels. Return only a concise 2-5 word name, with no punctuation, quotes, or explanation."
            },
            {
                "role": "user",
                "content": format!("Cluster {cluster_id} sample labels:\n{label_list}")
            }
        ],
        "temperature": 0.2,
        "max_tokens": 24
    });

    let response: serde_json::Value = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|err| format!("Failed to create LLM client: {err}"))?
        .post(config.endpoint())
        .bearer_auth(config.access_token.trim())
        .json(&body)
        .send()
        .map_err(|err| format!("LLM request failed: {err}"))?
        .error_for_status()
        .map_err(|err| format!("LLM request returned an error: {err}"))?
        .json()
        .map_err(|err| format!("LLM response was not valid JSON: {err}"))?;

    let content = response
        .get("choices")
        .and_then(|choices| choices.get(0))
        .and_then(|choice| choice.get("message"))
        .and_then(|message| message.get("content"))
        .and_then(|content| content.as_str())
        .and_then(clean_llm_cluster_name);
    Ok(content)
}

#[cfg(feature = "icebug-analytics")]
fn cluster_records(
    membership: &[u64],
    parent_membership: Option<&[u64]>,
    nodes: &[GraphNode],
    llm_config: Option<&LlmClusterNamingConfig>,
    llm_name_budget: &mut usize,
) -> Vec<GraphCluster> {
    let mut counts: HashMap<u64, usize> = HashMap::new();
    let mut parents: HashMap<u64, u64> = HashMap::new();
    let mut labels_by_cluster: HashMap<u64, Vec<String>> = HashMap::new();
    for (index, cluster_id) in membership.iter().enumerate() {
        *counts.entry(*cluster_id).or_insert(0) += 1;
        if let Some(parent_ids) = parent_membership {
            if let Some(parent_id) = parent_ids.get(index) {
                parents.entry(*cluster_id).or_insert(*parent_id);
            }
        }
        if let Some(node) = nodes.get(index) {
            labels_by_cluster
                .entry(*cluster_id)
                .or_default()
                .push(node_cluster_label(node));
        }
    }

    let llm_enabled = llm_config.filter(|config| config.enabled()).is_some();
    let mut llm_cluster_ids = HashSet::new();
    if llm_enabled && *llm_name_budget > 0 {
        let mut candidates: Vec<(u64, usize)> = counts
            .iter()
            .filter_map(|(cluster_id, size)| (*size > 1).then_some((*cluster_id, *size)))
            .collect();
        candidates.sort_by_key(|(cluster_id, size)| (std::cmp::Reverse(*size), *cluster_id));
        let take_count = candidates.len().min(*llm_name_budget);
        llm_cluster_ids.extend(
            candidates
                .into_iter()
                .take(take_count)
                .map(|(cluster_id, _)| cluster_id),
        );
        eprintln!(
            "LLM cluster naming: naming {} cluster(s), {} budgeted call(s) remaining before this level.",
            llm_cluster_ids.len(),
            *llm_name_budget,
        );
    } else if llm_enabled {
        eprintln!("LLM cluster naming: budget exhausted; using fallback names for this level.");
    }

    let mut clusters: Vec<GraphCluster> = counts
        .into_iter()
        .map(|(cluster_id, size)| {
            let fallback_label = format!("Cluster {cluster_id}");
            let label = llm_config
                .filter(|config| config.enabled())
                .filter(|_| llm_cluster_ids.contains(&cluster_id))
                .and_then(|config| {
                    let mut sample = labels_by_cluster
                        .get(&cluster_id)
                        .cloned()
                        .unwrap_or_default();
                    sample.sort();
                    sample.dedup();
                    fastrand::shuffle(&mut sample);
                    sample.truncate(config.sample_size());
                    eprintln!(
                        "LLM cluster naming: requesting name for cluster {cluster_id} with {} sampled label(s).",
                        sample.len(),
                    );
                    *llm_name_budget = llm_name_budget.saturating_sub(1);
                    match llm_cluster_name(config, cluster_id, &sample) {
                        Ok(name) => {
                            if let Some(name) = &name {
                                eprintln!(
                                    "LLM cluster naming: cluster {cluster_id} named {name:?}."
                                );
                            } else {
                                eprintln!(
                                    "LLM cluster naming: cluster {cluster_id} returned no usable name; using fallback."
                                );
                            }
                            name
                        }
                        Err(err) => {
                            eprintln!("Cluster {cluster_id} LLM naming failed: {err}");
                            None
                        }
                    }
                })
                .unwrap_or(fallback_label);

            GraphCluster {
                cluster_id,
                label,
                size,
                parent_cluster_id: parents.get(&cluster_id).copied(),
            }
        })
        .collect();
    clusters.sort_by_key(|cluster| cluster.cluster_id);
    clusters
}

#[cfg(feature = "icebug-analytics")]
fn aggregate_cluster_edges(
    membership: &[u64],
    links: &[GraphLink],
    node_index: &HashMap<String, usize>,
) -> (usize, Vec<GraphLink>) {
    let cluster_count = membership
        .iter()
        .max()
        .map(|id| *id as usize + 1)
        .unwrap_or(0);
    let mut seen = HashSet::new();
    let mut links_out = Vec::new();

    for link in links {
        let Some(&source_index) = node_index.get(&link.source) else {
            continue;
        };
        let Some(&target_index) = node_index.get(&link.target) else {
            continue;
        };
        let source = membership[source_index];
        let target = membership[target_index];
        if source == target {
            continue;
        }
        let key = if source < target {
            (source, target)
        } else {
            (target, source)
        };
        if seen.insert(key) {
            links_out.push(GraphLink {
                source: key.0.to_string(),
                target: key.1.to_string(),
                label: "cluster".to_string(),
            });
        }
    }

    (cluster_count, links_out)
}

fn cluster_debug(
    enabled: bool,
    status: &str,
    message: String,
    node_count: usize,
    edge_count: usize,
    undirected_edge_count: usize,
    levels: usize,
    clusters: usize,
) -> GraphClusterDebug {
    GraphClusterDebug {
        enabled,
        status: status.to_string(),
        message,
        node_count,
        edge_count,
        undirected_edge_count,
        levels,
        clusters,
    }
}

/// How the base (level-0) partition was obtained, for the debug message.
#[cfg(feature = "icebug-analytics")]
enum ClusterBaseSource {
    Leiden,
    Sidecar,
}

#[cfg(feature = "icebug-analytics")]
fn compute_cluster_levels(
    nodes: &[GraphNode],
    links: &[GraphLink],
    llm_config: Option<&LlmClusterNamingConfig>,
    llm_name_budget: &mut usize,
    sidecar_communities: Option<&HashMap<u64, u64>>,
) -> (Option<Vec<GraphClusterLevel>>, GraphClusterDebug) {
    let node_count = nodes.len();
    if node_count < 2 {
        return (
            None,
            cluster_debug(
                true,
                "skipped",
                "Leiden skipped: fewer than two visible nodes.".to_string(),
                node_count,
                links.len(),
                0,
                0,
                0,
            ),
        );
    }
    if links.is_empty() {
        return (
            None,
            cluster_debug(
                true,
                "skipped",
                "Leiden skipped: the visible graph has no relationships.".to_string(),
                node_count,
                links.len(),
                0,
                0,
                0,
            ),
        );
    }

    let node_index: HashMap<String, usize> = nodes
        .iter()
        .enumerate()
        .map(|(index, node)| (node.id.clone(), index))
        .collect();

    let csr = build_undirected_csr(node_count, links, &node_index);
    let undirected_edge_count = csr.indices.len() / 2;
    if csr.indices.is_empty() {
        return (
            None,
            cluster_debug(
                true,
                "skipped",
                "Leiden skipped: relationships did not connect visible nodes after filtering."
                    .to_string(),
                node_count,
                links.len(),
                undirected_edge_count,
                0,
                0,
            ),
        );
    }

    // Base partition. When a precomputed communities sidecar covers every
    // visible node (matched through each node's rowid == csr_index), use it as
    // level 0 directly and never build the in-memory Leiden graph at all — on
    // a billion-edge graph that is the difference between a sidecar read and
    // a multi-gigabyte clustering run. Any node without a sidecar row falls
    // back to computing the partition with Leiden as before. Expander nodes
    // have no csr_index of their own; they inherit their parent's community so
    // they land in the same disc as the node they hang off.
    let sidecar_membership_of = |node: &GraphNode| -> Option<u64> {
        let sidecar = sidecar_communities?;
        if node.id.starts_with(EXPANDER_PREFIX) {
            let parent_index = node
                .expand_node_id
                .as_ref()?
                .rsplit_once(':')?
                .1
                .parse::<u64>()
                .ok();
            return parent_index.and_then(|index| sidecar.get(&index).copied());
        }
        // Only DB-backed nodes carry a csr_index in their rowid.
        node.table_id?;
        sidecar.get(&node.rowid?).copied()
    };
    let sidecar_base: Option<Vec<u64>> = nodes.iter().map(sidecar_membership_of).collect();
    let (level_zero, base_source) = match sidecar_base {
        Some(membership) => (membership, ClusterBaseSource::Sidecar),
        None => {
            let level_zero_raw = match leiden_membership(node_count, &csr) {
                Ok(membership) => membership,
                Err(err) => {
                    return (
                        None,
                        cluster_debug(
                            true,
                            "error",
                            format!("Leiden failed: {err}"),
                            node_count,
                            links.len(),
                            undirected_edge_count,
                            0,
                            0,
                        ),
                    );
                }
            };
            let (level_zero, _) = remap_membership(&level_zero_raw);
            (level_zero, ClusterBaseSource::Leiden)
        }
    };
    let mut levels = Vec::new();
    levels.push(GraphClusterLevel {
        level: 0,
        membership: level_zero.clone(),
        clusters: cluster_records(&level_zero, None, nodes, llm_config, llm_name_budget),
    });

    let mut node_membership = level_zero.clone();
    let mut graph_membership = level_zero;
    let mut current_links = links.to_vec();
    let mut current_node_index = node_index;

    // No fixed level count: aggregate until the partition stops refining
    // (the loop's own break conditions), bounded only by MAX_CLUSTER_LEVELS
    // as an infinite-loop guard.
    for level in 1..MAX_CLUSTER_LEVELS {
        let (cluster_count, aggregate_links) =
            aggregate_cluster_edges(&graph_membership, &current_links, &current_node_index);
        if cluster_count < 2
            || aggregate_links.is_empty()
            || cluster_count >= graph_membership.len()
        {
            break;
        }

        let cluster_nodes: Vec<GraphNode> = (0..cluster_count)
            .map(|index| GraphNode {
                id: index.to_string(),
                name: format!("Cluster {index}"),
                label: "Cluster".to_string(),
                properties: HashMap::new(),
                table_id: None,
                rowid: None,
                community: Some(index as u64),
                page_rank: None,
                expansion_kind: None,
                expand_node_id: None,
                offset: None,
                hidden_count: None,
                color_key: None,
            })
            .collect();
        let cluster_node_index: HashMap<String, usize> = cluster_nodes
            .iter()
            .enumerate()
            .map(|(index, node)| (node.id.clone(), index))
            .collect();
        let cluster_csr =
            build_undirected_csr(cluster_count, &aggregate_links, &cluster_node_index);
        let cluster_membership_raw = match leiden_membership(cluster_count, &cluster_csr) {
            Ok(membership) => membership,
            Err(err) => {
                eprintln!("Stopping hierarchical Leiden at level {level}: {err}");
                break;
            }
        };
        let (cluster_membership, _) = remap_membership(&cluster_membership_raw);
        let next_membership: Vec<u64> = node_membership
            .iter()
            .map(|cluster_id| cluster_membership[*cluster_id as usize])
            .collect();

        if next_membership == node_membership {
            break;
        }

        if let Some(previous) = levels.last_mut() {
            previous.clusters = cluster_records(
                &node_membership,
                Some(&next_membership),
                nodes,
                llm_config,
                llm_name_budget,
            );
        }
        levels.push(GraphClusterLevel {
            level,
            membership: next_membership.clone(),
            clusters: cluster_records(&next_membership, None, nodes, llm_config, llm_name_budget),
        });

        node_membership = next_membership;
        graph_membership = cluster_membership;
        current_links = aggregate_links;
        current_node_index = cluster_node_index;
    }

    let level_count = levels.len();
    let cluster_count = levels
        .first()
        .map(|level| level.clusters.len())
        .unwrap_or_default();
    let source_phrase = match base_source {
        ClusterBaseSource::Leiden => "Leiden",
        ClusterBaseSource::Sidecar => "precomputed communities sidecar (Leiden skipped)",
    };
    let message = format!(
        "{source_phrase} produced {level_count} level(s), with {cluster_count} cluster(s) at level 0 from {node_count} visible node(s), {edge_count} directed edge(s), {undirected_edge_count} undirected edge(s).",
        edge_count = links.len(),
    );

    (
        Some(levels),
        cluster_debug(
            true,
            "ready",
            message,
            node_count,
            links.len(),
            undirected_edge_count,
            level_count,
            cluster_count,
        ),
    )
}

#[cfg(not(feature = "icebug-analytics"))]
fn compute_cluster_levels(
    _nodes: &[GraphNode],
    links: &[GraphLink],
    _llm_config: Option<&LlmClusterNamingConfig>,
    _llm_name_budget: &mut usize,
    _sidecar_communities: Option<&HashMap<u64, u64>>,
) -> (Option<Vec<GraphClusterLevel>>, GraphClusterDebug) {
    (
        None,
        cluster_debug(
            false,
            "disabled",
            "Leiden disabled: run with `cargo tauri dev --features icebug-analytics`.".to_string(),
            _nodes.len(),
            links.len(),
            0,
            0,
            0,
        ),
    )
}

fn graph_data(
    nodes: Vec<GraphNode>,
    links: Vec<GraphLink>,
    llm_config: Option<&LlmClusterNamingConfig>,
    context: &str,
) -> GraphData {
    graph_data_with_sidecar_communities(nodes, links, llm_config, context, None)
}

/// Same as [`graph_data`], but with an optional precomputed community
/// membership map (csr_index → community id, read from a communities.lbdb
/// sidecar). When every node carries a rowid found in the map, clustering
/// starts from that partition instead of running Leiden over the visible
/// graph; higher levels are still discovered automatically on top of it.
fn graph_data_with_sidecar_communities(
    nodes: Vec<GraphNode>,
    links: Vec<GraphLink>,
    llm_config: Option<&LlmClusterNamingConfig>,
    context: &str,
    sidecar_communities: Option<&HashMap<u64, u64>>,
) -> GraphData {
    eprintln!(
        "Graph data [{context}]: building response for {} node(s), {} edge(s); visible LLM cluster naming {}.",
        nodes.len(),
        links.len(),
        if llm_config
            .filter(|config| config.enabled())
            .is_some()
        {
            "enabled"
        } else {
            "disabled"
        }
    );
    if let Some(config) = llm_config.filter(|config| config.enabled()) {
        eprintln!(
            "Graph data [{context}]: LLM model={}, endpoint={}, sample_size={}, max_visible_cluster_name_calls={}; naming is deferred until clusters are visible.",
            config.model(),
            config.endpoint(),
            config.sample_size(),
            LLM_CLUSTER_NAME_LIMIT,
        );
    }
    let mut nodes = nodes;
    sort_nodes_by_id(&mut nodes);
    let csr = build_csr(&nodes, &links);
    let csr_arrow_ipc = csr_to_arrow_ipc(&csr)
        .map_err(|err| {
            eprintln!("{err}");
            err
        })
        .ok();
    let mut llm_name_budget = LLM_CLUSTER_NAME_LIMIT;
    let (cluster_levels, cluster_debug) =
        compute_cluster_levels(&nodes, &links, None, &mut llm_name_budget, sidecar_communities);
    eprintln!("Cluster debug [{context}]: {}", cluster_debug.message);
    GraphData {
        nodes,
        links,
        csr: if csr_arrow_ipc.is_some() {
            None
        } else {
            Some(csr)
        },
        csr_arrow_ipc,
        cluster_levels,
        cluster_debug,
    }
}

fn graph_data_without_clusters(
    nodes: Vec<GraphNode>,
    links: Vec<GraphLink>,
    context: &str,
) -> GraphData {
    eprintln!(
        "Graph data [{context}]: building internal graph for {} node(s), {} edge(s); clustering deferred.",
        nodes.len(),
        links.len(),
    );
    let mut nodes = nodes;
    sort_nodes_by_id(&mut nodes);
    let csr = build_csr(&nodes, &links);
    let csr_arrow_ipc = csr_to_arrow_ipc(&csr)
        .map_err(|err| {
            eprintln!("{err}");
            err
        })
        .ok();
    GraphData {
        nodes,
        links,
        csr: if csr_arrow_ipc.is_some() {
            None
        } else {
            Some(csr)
        },
        csr_arrow_ipc,
        cluster_levels: None,
        cluster_debug: cluster_debug(
            false,
            "deferred",
            "Cluster computation deferred for internal full graph.".to_string(),
            0,
            0,
            0,
            0,
            0,
        ),
    }
}

fn collect_edge_graph(conn: &Connection, limit: usize) -> Result<GraphData, String> {
    let mut result = conn
        .query(&format!("MATCH (a)-[r]->(b) RETURN a, r, b LIMIT {limit}"))
        .map_err(|e| format!("Relationship query failed: {}", e))?;

    let mut nodes = HashMap::new();
    let mut links = Vec::new();
    let mut seen_links = HashSet::new();

    for row in &mut result {
        if row.len() < 3 {
            continue;
        }
        let (source_node, rel, target_node) = match (&row[0], &row[1], &row[2]) {
            (Value::Node(source_node), Value::Rel(rel), Value::Node(target_node)) => {
                (source_node, rel, target_node)
            }
            _ => continue,
        };

        let source = id_to_string(rel.get_src_node());
        let target = id_to_string(rel.get_dst_node());
        for node_val in [source_node, target_node] {
            let props = node_val.get_properties();
            let name = node_display_name(props);
            let properties = node_display_properties(props);
            merge_node(
                &mut nodes,
                GraphNode {
                    id: id_to_string(node_val.get_node_id()),
                    name,
                    label: node_val.get_label_name().clone(),
                    properties,
                    table_id: Some(node_val.get_node_id().table_id),
                    rowid: Some(node_val.get_node_id().offset),
                    community: None,
                    page_rank: None,
                    expansion_kind: None,
                    expand_node_id: None,
                    offset: None,
                    hidden_count: None,
                    color_key: None,
                },
            );
        }
        merge_link(
            &mut links,
            &mut seen_links,
            GraphLink {
                source,
                target,
                label: rel.get_label_name().clone(),
            },
        );
    }

    // Also fetch isolated (edgeless) nodes and merge them in, so a database with
    // nodes but few or no relationships doesn't render as an empty graph.
    let mut isolated_result = conn
        .query(&format!("MATCH (n) WHERE NOT (n)--() RETURN n LIMIT {limit}"))
        .map_err(|e| format!("Isolated node query failed: {}", e))?;

    for row in &mut isolated_result {
        for val in row.iter() {
            if let Some(node) = graph_node_from_value(val) {
                nodes.insert(node.id.clone(), node);
            }
        }
    }

    Ok(graph_data_without_clusters(
        nodes.into_values().collect(),
        links,
        "collect_edge_graph",
    ))
}

fn escaped_identifier(value: &str) -> String {
    value.replace('\\', "\\\\").replace('\'', "\\'")
}

fn table_properties(conn: &Connection, table_name: &str) -> Vec<(String, String, bool)> {
    let Ok(mut result) = conn.query(&format!(
        "CALL TABLE_INFO('{}') RETURN *;",
        escaped_identifier(table_name)
    )) else {
        return Vec::new();
    };

    let mut properties = Vec::new();
    for row in &mut result {
        let Some(name) = row.get(1).map(value_to_string) else {
            continue;
        };
        let property_type = row
            .get(2)
            .map(value_to_string)
            .unwrap_or_else(|| "UNKNOWN".to_string());
        let is_primary_key = row
            .get(4)
            .map(|value| matches!(value, Value::Bool(true)))
            .unwrap_or(false);
        properties.push((name, property_type, is_primary_key));
    }
    properties
}

fn schema_node_properties(
    conn: &Connection,
    table_name: &str,
    include_primary_key: bool,
) -> HashMap<String, String> {
    table_properties(conn, table_name)
        .into_iter()
        .map(|(name, property_type, is_primary_key)| {
            let value = if include_primary_key && is_primary_key {
                format!("{property_type} primary key")
            } else {
                property_type
            };
            (name, value)
        })
        .collect()
}

fn collect_schema_graph(conn: &Connection) -> Result<GraphData, String> {
    let mut tables = conn
        .query("CALL show_tables() RETURN *;")
        .map_err(|e| format!("Schema table query failed: {e}"))?;

    let mut node_tables = Vec::new();
    let mut rel_tables = Vec::new();
    for row in &mut tables {
        if row.len() < 3 {
            continue;
        }
        let table_name = value_to_string(&row[1]);
        let table_type = value_to_string(&row[2]);
        if table_type.eq_ignore_ascii_case("NODE") {
            node_tables.push(table_name);
        } else if table_type.eq_ignore_ascii_case("REL") {
            rel_tables.push(table_name);
        }
    }

    node_tables.sort();
    rel_tables.sort();

    let nodes: Vec<GraphNode> = node_tables
        .iter()
        .map(|table_name| GraphNode {
            id: table_name.clone(),
            name: table_name.clone(),
            label: "Node Table".to_string(),
            properties: schema_node_properties(conn, table_name, true),
            table_id: None,
            rowid: None,
            community: None,
            page_rank: None,
            expansion_kind: None,
            expand_node_id: None,
            offset: None,
            hidden_count: None,
            color_key: Some(format!("schema-node:{table_name}")),
        })
        .collect();

    let node_table_set: HashSet<&str> = node_tables.iter().map(String::as_str).collect();
    let mut links = Vec::new();
    let mut seen_links = HashSet::new();

    for rel_table in &rel_tables {
        let Ok(mut result) = conn.query(&format!(
            "CALL SHOW_CONNECTION('{}') RETURN *;",
            escaped_identifier(rel_table)
        )) else {
            continue;
        };

        for row in &mut result {
            if row.len() < 2 {
                continue;
            }
            let source = value_to_string(&row[0]);
            let target = value_to_string(&row[1]);
            if !node_table_set.contains(source.as_str())
                || !node_table_set.contains(target.as_str())
            {
                continue;
            }
            merge_link(
                &mut links,
                &mut seen_links,
                GraphLink {
                    source,
                    target,
                    label: rel_table.clone(),
                },
            );
        }
    }

    Ok(graph_data_without_clusters(nodes, links, "collect_schema_graph"))
}

fn add_expanders(
    graph: &GraphData,
    visible_ids: &HashSet<String>,
    nodes: &mut Vec<GraphNode>,
    links: &mut Vec<GraphLink>,
) {
    let known_ids: HashSet<String> = graph.nodes.iter().map(|node| node.id.clone()).collect();
    let mut neighbors: HashMap<String, HashSet<String>> = HashMap::new();
    for link in &graph.links {
        neighbors
            .entry(link.source.clone())
            .or_default()
            .insert(link.target.clone());
        neighbors
            .entry(link.target.clone())
            .or_default()
            .insert(link.source.clone());
    }

    for node_id in visible_ids {
        let hidden_count = neighbors
            .get(node_id)
            .map(|items| {
                items
                    .iter()
                    .filter(|neighbor_id| {
                        !visible_ids.contains(*neighbor_id) && known_ids.contains(*neighbor_id)
                    })
                    .count()
            })
            .unwrap_or(0);
        if hidden_count == 0 {
            continue;
        }

        let expander = make_expander_node(node_id, hidden_count, 0);
        links.push(GraphLink {
            source: node_id.clone(),
            target: expander.id.clone(),
            label: "more".to_string(),
        });
        nodes.push(expander);
    }
}

fn seed_graph_from_full(
    full_graph: GraphData,
    llm_config: Option<&LlmClusterNamingConfig>,
) -> GraphData {
    let mut degrees: HashMap<String, usize> = HashMap::new();
    for node in &full_graph.nodes {
        degrees.entry(node.id.clone()).or_insert(0);
    }
    for link in &full_graph.links {
        *degrees.entry(link.source.clone()).or_insert(0) += 1;
        *degrees.entry(link.target.clone()).or_insert(0) += 1;
    }

    let mut ranked_nodes = full_graph.nodes.clone();
    ranked_nodes.sort_by_key(|node| std::cmp::Reverse(*degrees.get(&node.id).unwrap_or(&0)));
    let visible_ids: HashSet<String> = ranked_nodes
        .iter()
        .take(SEED_NODE_COUNT)
        .map(|node| node.id.clone())
        .collect();

    let mut nodes: Vec<GraphNode> = ranked_nodes
        .into_iter()
        .filter(|node| visible_ids.contains(&node.id))
        .collect();
    let mut links: Vec<GraphLink> = full_graph
        .links
        .iter()
        .filter(|link| visible_ids.contains(&link.source) && visible_ids.contains(&link.target))
        .cloned()
        .collect();

    add_expanders(&full_graph, &visible_ids, &mut nodes, &mut links);
    graph_data(nodes, links, llm_config, "seed_graph_from_full")
}

fn expand_node_from_full(
    full_graph: GraphData,
    node_id: &str,
    visible_node_ids: &[String],
    offset: usize,
    llm_config: Option<&LlmClusterNamingConfig>,
) -> GraphData {
    let visible_order: Vec<String> = visible_node_ids
        .iter()
        .filter(|id| !id.starts_with(EXPANDER_PREFIX))
        .cloned()
        .collect();
    let visible_ids: HashSet<String> = visible_order.iter().cloned().collect();

    let mut degrees: HashMap<String, usize> = HashMap::new();
    for link in &full_graph.links {
        *degrees.entry(link.source.clone()).or_insert(0) += 1;
        *degrees.entry(link.target.clone()).or_insert(0) += 1;
    }

    let mut neighbor_ids: Vec<String> = full_graph
        .links
        .iter()
        .filter_map(|link| {
            if link.source == node_id {
                Some(link.target.clone())
            } else if link.target == node_id {
                Some(link.source.clone())
            } else {
                None
            }
        })
        .filter(|neighbor_id| !visible_ids.contains(neighbor_id))
        .collect();
    neighbor_ids.sort();
    neighbor_ids.dedup();
    neighbor_ids.sort_by_key(|id| std::cmp::Reverse(*degrees.get(id).unwrap_or(&0)));

    let selected_ids: HashSet<String> = neighbor_ids
        .iter()
        .skip(offset)
        .take(EXPAND_BATCH_SIZE)
        .cloned()
        .collect();

    let full_node_by_id: HashMap<String, GraphNode> = full_graph
        .nodes
        .iter()
        .map(|node| (node.id.clone(), node.clone()))
        .collect();
    let mut return_ids = visible_ids.clone();
    return_ids.extend(selected_ids.iter().cloned());

    let mut node_ids = visible_order;
    for id in &selected_ids {
        if node_ids.contains(id) {
            continue;
        }
        node_ids.push(id.clone());
    }

    let mut nodes: Vec<GraphNode> = node_ids
        .iter()
        .filter_map(|id| full_node_by_id.get(id).cloned())
        .collect();
    let mut links: Vec<GraphLink> = full_graph
        .links
        .iter()
        .filter(|link| return_ids.contains(&link.source) && return_ids.contains(&link.target))
        .cloned()
        .collect();

    let next_offset = offset + selected_ids.len();
    let remaining = neighbor_ids.len().saturating_sub(next_offset);
    if remaining > 0 {
        let expander = make_expander_node(node_id, remaining, next_offset);
        links.push(GraphLink {
            source: node_id.to_string(),
            target: expander.id.clone(),
            label: "more".to_string(),
        });
        nodes.push(expander);
    }

    graph_data(nodes, links, llm_config, "expand_node_from_full")
}

#[tauri::command]
fn get_databases(state: State<AppState>) -> Vec<DatabaseInfo> {
    get_all_databases(&state)
}

#[tauri::command]
fn get_initial_database_id(state: State<AppState>) -> Option<usize> {
    let initial_path = state.initial_database_path.as_ref()?;
    get_all_databases(&state)
        .iter()
        .find(|db| db.path == *initial_path)
        .map(|db| db.id)
}

#[tauri::command]
fn name_visible_clusters(
    llm_config: LlmClusterNamingConfig,
    clusters: Vec<LlmClusterNameRequest>,
) -> Vec<LlmClusterNameResult> {
    if !llm_config.enabled() {
        eprintln!("Visible cluster naming skipped: LLM config is disabled.");
        return Vec::new();
    }

    let request_count = clusters.len().min(LLM_CLUSTER_NAME_LIMIT);
    eprintln!(
        "Visible cluster naming: naming {} visible cluster(s), capped from {} requested cluster(s); model={}, endpoint={}.",
        request_count,
        clusters.len(),
        llm_config.model(),
        llm_config.endpoint(),
    );

    clusters
        .into_iter()
        .take(LLM_CLUSTER_NAME_LIMIT)
        .map(|cluster| {
            let mut sample = cluster.labels;
            sample.sort();
            sample.dedup();
            fastrand::shuffle(&mut sample);
            sample.truncate(llm_config.sample_size());
            eprintln!(
                "Visible cluster naming: requesting name for {} with {} sampled label(s).",
                cluster.key,
                sample.len(),
            );

            match llm_cluster_name(&llm_config, cluster.cluster_id, &sample) {
                Ok(name) => {
                    if let Some(name) = &name {
                        eprintln!(
                            "Visible cluster naming: cluster {} named {name:?}.",
                            cluster.key
                        );
                    } else {
                        eprintln!(
                            "Visible cluster naming: cluster {} returned no usable name.",
                            cluster.key
                        );
                    }
                    LlmClusterNameResult {
                        key: cluster.key,
                        name,
                        error: None,
                    }
                }
                Err(err) => {
                    eprintln!(
                        "Visible cluster naming: cluster {} failed: {err}",
                        cluster.key
                    );
                    LlmClusterNameResult {
                        key: cluster.key,
                        name: None,
                        error: Some(err),
                    }
                }
            }
        })
        .collect()
}

fn add_database_info(state: &AppState, db_info: DatabaseInfo) -> Result<DatabaseInfo, String> {
    let mut custom = state.custom_databases.lock().unwrap();
    if custom.iter().any(|d| d.path == db_info.path) {
        return Err("Database already added".to_string());
    }
    custom.push(db_info.clone());

    // Return with correct id
    drop(custom);
    let all = get_all_databases(&state);
    Ok(all
        .into_iter()
        .find(|db| db.path == db_info.path)
        .unwrap_or(db_info))
}

#[tauri::command]
fn add_database(state: State<AppState>, file_path: String) -> Result<DatabaseInfo, String> {
    let db_info = database_info_from_path(&file_path)?;
    add_database_info(&state, db_info)
}

fn default_file_picker_dir(state: &AppState) -> PathBuf {
    dirs::home_dir()
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(|| state.data_dir.clone())
}

#[tauri::command]
fn get_directories(
    state: State<AppState>,
    path: Option<String>,
) -> Result<DirectoryListing, String> {
    let dir = match &path {
        Some(p) if !p.is_empty() => {
            let resolved = PathBuf::from(p);
            if resolved.is_absolute() {
                resolved
            } else {
                std::env::current_dir()
                    .unwrap_or_else(|_| state.data_dir.clone())
                    .join(p)
            }
        }
        _ => default_file_picker_dir(&state),
    };

    let entries = fs::read_dir(&dir).map_err(|e| e.to_string())?;

    let mut directories = Vec::new();
    let mut files = Vec::new();

    for entry in entries.flatten() {
        let entry_path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();

        if name.starts_with('.') {
            continue;
        }

        if entry_path.is_dir() {
            directories.push(DirEntry {
                name,
                path: entry_path.to_string_lossy().to_string(),
                entry_type: "directory".to_string(),
            });
        } else if is_lbug_file_fast(&entry_path.to_string_lossy()) {
            // Strip any extension for display so .lbug, .lbdb, .ldb etc.
            // all show a clean name.
            let trimmed = match entry_path.file_stem() {
                Some(stem) => stem.to_string_lossy().to_string(),
                None => name.clone(),
            };
            files.push(DirEntry {
                name: trimmed,
                path: entry_path.to_string_lossy().to_string(),
                entry_type: "file".to_string(),
            });
        }
    }

    directories.sort_by(|a, b| a.name.cmp(&b.name));
    files.sort_by(|a, b| a.name.cmp(&b.name));

    let parent = dir
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();

    Ok(DirectoryListing {
        current: dir.to_string_lossy().to_string(),
        parent,
        directories,
        files,
    })
}

/// Locate a precomputed PageRank sidecar database for `db_path`.
///
/// Searched next to the graph DB, then in a subdirectory named after it
/// (`wikidata.lbdb` → `wikidata/page_rank.lbdb`).
fn find_pagerank_db(db_path: &Path) -> Option<PathBuf> {
    let dir = db_path.parent()?;
    let stem = db_path.file_stem()?.to_string_lossy().into_owned();
    for candidate in [
        dir.join("page_rank.lbdb"),
        dir.join(&stem).join("page_rank.lbdb"),
    ] {
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Locate a precomputed communities sidecar database for `db_path`, using the
/// same layout rules as [`find_pagerank_db`]: next to the graph DB, then in a
/// subdirectory named after it (`wikidata.lbdb` → `wikidata/communities.lbdb`).
fn find_communities_db(db_path: &Path) -> Option<PathBuf> {
    let dir = db_path.parent()?;
    let stem = db_path.file_stem()?.to_string_lossy().into_owned();
    for candidate in [
        dir.join("communities.lbdb"),
        dir.join(&stem).join("communities.lbdb"),
    ] {
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// csr_index → community id rows from the communities sidecar's `communities`
/// table (`id INT64`, `community INT64`), read only for the requested
/// csr_index values in chunked IN-lists — never a full scan of the sidecar, so
/// memory stays proportional to the visible graph, not the 90M-row corpus.
fn read_communities(conn: &Connection, ids: &[u64]) -> Result<HashMap<u64, u64>, String> {
    const CHUNK: usize = 500;
    let mut result = HashMap::with_capacity(ids.len());
    for chunk in ids.chunks(CHUNK) {
        let id_list = chunk
            .iter()
            .map(|id| id.to_string())
            .collect::<Vec<_>>()
            .join(",");
        let mut query = conn
            .query(&format!(
                "MATCH (c:communities) WHERE c.id IN [{id_list}] RETURN c.id, c.community"
            ))
            .map_err(|e| format!("Communities query failed: {e}"))?;
        for row in &mut query {
            if let (Some(Value::Int64(id)), Some(Value::Int64(community))) =
                (row.first(), row.get(1))
            {
                result.insert(*id as u64, *community as u64);
            }
        }
    }
    Ok(result)
}

/// Top-K rows of the sidecar pagerank table. Rank 1 is the most important
/// node; the ORDER BY ... LIMIT is served from column statistics, so this is
/// fast even at 90M+ rows.
fn read_top_pagerank(conn: &Connection, k: usize) -> Result<Vec<(u64, u64)>, String> {
    let mut result = conn
        .query(&format!(
            "MATCH (p:page_rank) RETURN p.node_id, p.rank ORDER BY p.rank ASC LIMIT {k}"
        ))
        .map_err(|e| format!("PageRank query failed: {e}"))?;
    let mut rows = Vec::new();
    for row in &mut result {
        if let (Some(Value::Int64(node_id)), Some(Value::Int64(rank))) =
            (row.first(), row.get(1))
        {
            rows.push((*node_id as u64, *rank as u64));
        }
    }
    Ok(rows)
}

/// PageRank ranks (rank 1 = most important) for the given csr_index values,
/// read from the sidecar in chunked IN-lists. Missing rows are simply absent
/// from the map.
fn read_pagerank_ranks(pr_conn: &Connection, ids: &[u64]) -> Result<HashMap<u64, u64>, String> {
    let mut ranks: HashMap<u64, u64> = HashMap::with_capacity(ids.len());
    for chunk in ids.chunks(500) {
        let chunk_list = chunk.iter().map(|id| id.to_string()).collect::<Vec<_>>().join(",");
        let mut result = pr_conn
            .query(&format!(
                "MATCH (p:page_rank) WHERE p.node_id IN [{chunk_list}] RETURN p.node_id, p.rank"
            ))
            .map_err(|e| format!("PageRank rank fetch failed: {e}"))?;
        for row in &mut result {
            if let (Some(Value::Int64(node_id)), Some(Value::Int64(rank))) =
                (row.first(), row.get(1))
            {
                ranks.insert(*node_id as u64, *rank as u64);
            }
        }
    }
    Ok(ranks)
}

/// Fetch summary-view nodes (qid/name/rank) for an explicit csr_index list,
/// all edges whose source AND target both are in that list, and each node's
/// FULL out-neighbor set (including targets outside the list — that is what
/// expander "+N" counts are computed from). Shared by the initial top-K build
/// ([`build_summary_graph`]) and by summary-space expansion (`expand_node`),
/// which passes visible ∪ new ids so the response can replace the client's
/// whole picture in one payload.
#[allow(clippy::type_complexity)]
fn summary_nodes_and_edges(
    main_conn: &Connection,
    pr_conn: Option<&Connection>,
    ids: &[u64],
) -> Result<(
    Vec<GraphNode>,
    Vec<GraphLink>,
    HashMap<u64, HashSet<u64>>,
), String> {
    let started = std::time::Instant::now();
    let id_list = ids.iter().map(|id| id.to_string()).collect::<Vec<_>>().join(",");
    let selected: HashSet<u64> = ids.iter().copied().collect();

    // Batched lookups. Per-node prepared statements cost ~20ms each on this
    // database (and STRING property reads ~380ms each!), while IN-list scans
    // over the same ids take seconds total.
    let mut info: HashMap<u64, (Option<i64>, String)> = HashMap::with_capacity(ids.len());
    let mut main_table_id = None;
    {
        let mut result = main_conn
            .query(&format!(
                "MATCH (a:wikidata_node) WHERE a.csr_index IN [{id_list}] \
                 RETURN id(a), a.qid, a.name"
            ))
            .map_err(|e| format!("Summary node fetch failed: {e}"))?;
        for row in &mut result {
            let Some(Value::InternalID(internal_id)) = row.first() else {
                continue;
            };
            main_table_id = Some(internal_id.table_id);
            let qid = match row.get(1) {
                Some(Value::Int64(value)) => Some(*value),
                _ => None,
            };
            let name = match row.get(2) {
                Some(Value::String(name)) => name.clone(),
                _ => String::new(),
            };
            info.insert(internal_id.offset, (qid, name));
        }
    }
    let Some(main_table_id) = main_table_id else {
        return Err("Graph database has no wikidata_node rows".to_string());
    };

    // PageRank ranks for exactly these ids (rank 1 = most important). Nodes
    // absent from the sidecar simply have no rank.
    let ranks: HashMap<u64, u64> = match pr_conn {
        Some(pr_conn) => read_pagerank_ranks(pr_conn, ids)?,
        None => HashMap::new(),
    };

    // Out-edges of every listed node. Targets are NOT filtered to the list:
    // edges staying inside the visible set become links; the rest feed the
    // per-node out-neighbor sets from which expander "+N" counts come.
    let mut out_neighbors: HashMap<u64, HashSet<u64>> = HashMap::with_capacity(ids.len());
    let mut links = Vec::new();
    let mut seen_links = HashSet::new();
    {
        let mut result = main_conn
            .query(&format!(
                "MATCH (a:wikidata_node)-[r]->(b) WHERE a.csr_index IN [{id_list}] \
                 RETURN a.csr_index, offset(id(b))"
            ))
            .map_err(|e| format!("Summary edge fetch failed: {e}"))?;
        for row in &mut result {
            if let (Some(Value::Int64(source)), Some(Value::Int64(target))) =
                (row.first(), row.get(1))
            {
                let (source, target) = (*source as u64, *target as u64);
                if source == target || !selected.contains(&source) {
                    continue;
                }
                out_neighbors.entry(source).or_default().insert(target);
                if !selected.contains(&target) {
                    continue;
                }
                merge_link(
                    &mut links,
                    &mut seen_links,
                    GraphLink {
                        source: format!("{main_table_id}:{source}"),
                        target: format!("{main_table_id}:{target}"),
                        label: SUMMARY_LINK_LABEL.to_string(),
                    },
                );
            }
        }
    }

    let mut nodes = Vec::with_capacity(ids.len());
    for node_id in ids {
        let (qid, name) = info.get(node_id).cloned().unwrap_or((None, String::new()));
        nodes.push(GraphNode {
            id: format!("{main_table_id}:{node_id}"),
            name: if name.is_empty() {
                format!("Node {node_id}")
            } else {
                name
            },
            label: SUMMARY_NODE_LABEL.to_string(),
            properties: HashMap::from([(
                "qid".to_string(),
                qid.map(|value| value.to_string()).unwrap_or_default(),
            )]),
            table_id: Some(main_table_id),
            rowid: Some(*node_id),
            community: None,
            page_rank: ranks.get(node_id).map(|rank| *rank as f32),
            expansion_kind: None,
            expand_node_id: None,
            offset: None,
            hidden_count: None,
            color_key: None,
        });
    }
    eprintln!(
        "Summary graph [summary_nodes_and_edges]: {} node(s), {} edge(s) in {:?}",
        nodes.len(),
        links.len(),
        started.elapsed()
    );
    Ok((nodes, links, out_neighbors))
}

/// Attach "more" expander nodes to every visible node that has out-neighbors
/// outside the visible set, using the out-neighbor sets from
/// [`summary_nodes_and_edges`]. This is the summary-space analogue of the
/// legacy `add_expanders`: without it the top-K view would be a sealed
/// induced subgraph with no way to reach lower-PageRank nodes.
fn attach_summary_expanders(
    nodes: &mut Vec<GraphNode>,
    links: &mut Vec<GraphLink>,
    out_neighbors: &HashMap<u64, HashSet<u64>>,
    visible: &HashSet<u64>,
) {
    let mut expanders = Vec::new();
    for node in nodes.iter() {
        if node.id.starts_with(EXPANDER_PREFIX) {
            continue;
        }
        let Some(rowid) = node.rowid else {
            continue;
        };
        let Some(neighbors) = out_neighbors.get(&rowid) else {
            continue;
        };
        let hidden = neighbors.iter().filter(|neighbor| !visible.contains(neighbor)).count();
        if hidden == 0 {
            continue;
        }
        expanders.push((make_expander_node(&node.id, hidden, 0), node.id.clone()));
    }
    for (expander, parent_id) in expanders {
        links.push(GraphLink {
            source: parent_id,
            target: expander.id.clone(),
            label: "more".to_string(),
        });
        nodes.push(expander);
    }
}

/// Build the initial summary GraphData: top-K PageRank nodes plus the edges
/// induced on that set. Cluster levels come from the communities.lbdb sidecar
/// when present (no Leiden at load time); otherwise Leiden runs over the
/// summary, giving the high-level "top clusters" view without ever touching
/// the full edge list.
fn build_summary_graph(
    main_conn: &Connection,
    pr_conn: &Connection,
    com_conn: Option<&Connection>,
    k: usize,
    llm_config: Option<&LlmClusterNamingConfig>,
) -> Result<GraphData, String> {
    let started = std::time::Instant::now();
    let top = read_top_pagerank(pr_conn, k)?;
    let top_ids: Vec<u64> = top.iter().map(|(id, _)| *id).collect();
    if top.is_empty() {
        return Err("PageRank sidecar has no rows".to_string());
    }

    let com_map = match com_conn {
        Some(conn) => match read_communities(conn, &top_ids) {
            Ok(map) => Some(map),
            Err(error) => {
                eprintln!("Communities sidecar read failed ({error}); clustering with Leiden");
                None
            }
        },
        None => None,
    };
    let (mut nodes, mut links, out_neighbors) =
        summary_nodes_and_edges(main_conn, Some(pr_conn), &top_ids)?;
    // Stamp each node with its community for direct rendering even before any
    // cluster level exists.
    if let Some(com_map) = com_map.as_ref() {
        for node in &mut nodes {
            if let Some(rowid) = node.rowid {
                node.community = com_map.get(&rowid).copied();
            }
        }
    }
    // Expander discs make the top-K summary an OPEN window: every node with
    // out-neighbors beyond the top-K gets a "+N" that expands into the full
    // graph (see expand_node's summary path).
    let visible: HashSet<u64> = top_ids.iter().copied().collect();
    attach_summary_expanders(&mut nodes, &mut links, &out_neighbors, &visible);
    eprintln!(
        "Summary graph [get_graph_summary]: {} node(s), {} edge(s) in {:?}",
        nodes.len(),
        links.len(),
        started.elapsed()
    );
    Ok(graph_data_with_sidecar_communities(
        nodes,
        links,
        llm_config,
        "get_graph_summary",
        com_map.as_ref(),
    ))
}

/// Build (or fetch from cache) the session graph for a database: PageRank
/// summary when a sidecar exists, full-scan seed otherwise.
fn load_graph(
    state: &State<AppState>,
    id: usize,
    llm_config: Option<&LlmClusterNamingConfig>,
) -> Result<Arc<GraphData>, String> {
    {
        let cache = state.graph_cache.lock().unwrap();
        if let Some(graph) = cache.get(&id) {
            return Ok(graph.clone());
        }
    }
    let databases = get_all_databases(state);
    let db_info = databases.get(id).ok_or("Database not found")?;
    let db_path = PathBuf::from(&db_info.path);
    let built = match find_pagerank_db(&db_path) {
        Some(pr_path) => {
            let com_path = find_communities_db(&db_path);
            let attempted = (|| -> Result<GraphData, String> {
                let main_db = Database::new(&db_info.path, SystemConfig::default())
                    .map_err(|e| format!("Failed to open database: {e}"))?;
                let main_conn =
                    Connection::new(&main_db).map_err(|e| format!("Failed to create connection: {e}"))?;
                let pr_db = Database::new(pr_path.to_string_lossy().as_ref(), SystemConfig::default())
                    .map_err(|e| format!("Failed to open PageRank sidecar: {e}"))?;
                let pr_conn = Connection::new(&pr_db)
                    .map_err(|e| format!("Failed to open PageRank connection: {e}"))?;
                // Optional third sidecar: precomputed Leiden communities, so
                // loading never has to cluster anything itself. The Database
                // is declared before (and outlives) its borrowed Connection.
                let com_db = match com_path {
                    Some(ref com_path) => Some(
                        Database::new(com_path.to_string_lossy().as_ref(), SystemConfig::default())
                            .map_err(|e| format!("Failed to open communities sidecar: {e}"))?,
                    ),
                    None => None,
                };
                let com_conn = match com_db.as_ref() {
                    Some(com_db) => Some(
                        Connection::new(com_db)
                            .map_err(|e| format!("Failed to open communities connection: {e}"))?,
                    ),
                    None => None,
                };
                if com_path.is_some() {
                    eprintln!("Communities sidecar found; clustering will skip Leiden");
                }
                build_summary_graph(
                    &main_conn,
                    &pr_conn,
                    com_conn.as_ref(),
                    SUMMARY_TOP_K,
                    llm_config,
                )
            })();
            match attempted {
                Ok(graph) => graph,
                Err(error) => {
                    eprintln!("Summary load failed ({error}); falling back to scan");
                    let main_db = Database::new(&db_info.path, SystemConfig::default())
                        .map_err(|e| format!("Failed to open database: {e}"))?;
                    let main_conn = Connection::new(&main_db)
                        .map_err(|e| format!("Failed to create connection: {e}"))?;
                    collect_edge_graph(&main_conn, EDGE_SCAN_LIMIT)
                        .map(|full_graph| seed_graph_from_full(full_graph, llm_config))?
                }
            }
        }
        None => {
            let main_db = Database::new(&db_info.path, SystemConfig::default())
                .map_err(|e| format!("Failed to open database: {e}"))?;
            let main_conn =
                Connection::new(&main_db).map_err(|e| format!("Failed to create connection: {e}"))?;
            collect_edge_graph(&main_conn, EDGE_SCAN_LIMIT)
                .map(|full_graph| seed_graph_from_full(full_graph, llm_config))?
        }
    };
    let graph = Arc::new(built);
    state.graph_cache.lock().unwrap().insert(id, graph.clone());
    Ok(graph)
}

#[tauri::command]
fn get_graph(
    state: State<AppState>,
    id: usize,
    llm_config: Option<LlmClusterNamingConfig>,
) -> Result<GraphData, String> {
    Ok((*load_graph(&state, id, llm_config.as_ref())?).clone())
}

/// Raw-binary companion to `get_graph`: the link endpoint columns as one Arrow
/// IPC stream (u32 indices into the JSON payload's `nodes` array). Returned via
/// `tauri::ipc::Response` so the bytes cross IPC as-is instead of being
/// serialized as a JSON number array. Uses the same cached graph as
/// `get_graph`, so node order always matches.
#[tauri::command]
fn get_graph_link_indices(state: State<AppState>, id: usize) -> Result<Response, String> {
    let graph = load_graph(&state, id, None)?;
    let bytes = link_indices_to_arrow_ipc(&graph.nodes, &graph.links)?;
    Ok(Response::new(bytes))
}

#[tauri::command]
fn get_schema_graph(state: State<AppState>, id: usize) -> Result<GraphData, String> {
    let databases = get_all_databases(&state);
    let db_info = databases.get(id).ok_or("Database not found")?;

    let db = Database::new(&db_info.path, SystemConfig::default())
        .map_err(|e| format!("Failed to open database: {}", e))?;
    let conn = Connection::new(&db).map_err(|e| format!("Failed to create connection: {}", e))?;

    collect_schema_graph(&conn)
}

/// One ranked search candidate: the node itself plus everything the ordering
/// needs. `exact` means the name equals the query (case-insensitive); `rank`
/// is the PageRank sidecar rank (1 = most important), absent when unknown.
struct SearchMatch {
    node: GraphNode,
    exact: bool,
    rank: Option<u64>,
}

/// Ordering for search results: exact matches first, then by PageRank
/// (best rank first, unranked last), then name/id as a stable tiebreak.
fn compare_search_matches(a: &SearchMatch, b: &SearchMatch) -> std::cmp::Ordering {
    use std::cmp::Ordering::*;
    b.exact
        .cmp(&a.exact)
        .then_with(|| match (a.rank, b.rank) {
            (Some(x), Some(y)) => x.cmp(&y),
            (Some(_), None) => Less,
            (None, Some(_)) => Greater,
            (None, None) => Equal,
        })
        .then_with(|| a.node.name.to_lowercase().cmp(&b.node.name.to_lowercase()))
        .then_with(|| a.node.id.cmp(&b.node.id))
}

/// Node tables that expose a STRING `name` property — the only ones name
/// search can target with the ART index.
fn node_tables_with_name(conn: &Connection) -> Vec<String> {
    let Ok(mut tables) = conn.query("CALL show_tables() RETURN *") else {
        return Vec::new();
    };
    let mut names = Vec::new();
    for row in &mut tables {
        if row.len() < 3 {
            continue;
        }
        let table_name = value_to_string(&row[1]);
        if !value_to_string(&row[2]).eq_ignore_ascii_case("NODE") {
            continue;
        }
        if table_properties(conn, &table_name)
            .iter()
            .any(|(name, property_type, _)| {
                name == "name" && property_type.eq_ignore_ascii_case("STRING")
            })
        {
            names.push(table_name);
        }
    }
    names.sort();
    names
}

/// Search over node tables' `name` columns using the ART index for exact
/// matches and an early-terminating CONTAINS scan for substrings. When a
/// PageRank sidecar is available every candidate's csr_index (read alongside
/// the row) maps to a rank, so results come out exact-first, best-ranked
/// next. Returns None when no table has a searchable name column, so the
/// caller can fall back to the legacy generic scan.
fn search_nodes_by_name(
    conn: &Connection,
    pr_conn: Option<&Connection>,
    query_text: &str,
) -> Option<Vec<GraphNode>> {
    let tables = node_tables_with_name(conn);
    if tables.is_empty() {
        return None;
    }

    // Case variants: CONTAINS/equality are case-sensitive, so a typed query
    // is also tried lowercased to catch differently-cased names.
    let mut variants = vec![query_text.to_string()];
    let lower = query_text.to_lowercase();
    if lower != query_text {
        variants.push(lower);
    }

    // (node, exact, csr_index) rows; deduped by id with exact winning.
    let mut candidates: Vec<(GraphNode, bool, Option<u64>)> = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    for table in &tables {
        let has_csr_index = table_properties(conn, table)
            .iter()
            .any(|(name, _, _)| name == "csr_index");
        let return_clause = if has_csr_index { "n, n.csr_index" } else { "n" };
        for variant in &variants {
            let literal = cypher_string(variant);
            for (predicate, exact) in [
                (format!("n.name = {literal}"), true),
                (format!("n.name CONTAINS {literal}"), false),
            ] {
                let limit_clause = if exact {
                    String::new()
                } else {
                    format!(" LIMIT {SEARCH_SUBSTRING_SCAN_LIMIT}")
                };
                let cypher = format!(
                    "MATCH (n:`{table}`) WHERE {predicate} RETURN {return_clause}{limit_clause}"
                );
                let Ok(mut result) = conn.query(&cypher) else {
                    continue;
                };
                for row in &mut result {
                    let Some(node) = row.first().and_then(graph_node_from_value) else {
                        continue;
                    };
                    let csr_index = if has_csr_index {
                        row.get(1).and_then(|value| match value {
                            Value::Int64(index) => Some(*index as u64),
                            _ => None,
                        })
                    } else {
                        None
                    };
                    match seen.get(&node.id) {
                        Some(&index) => {
                            if exact && !candidates[index].1 {
                                candidates[index].1 = true;
                            }
                        }
                        None => {
                            seen.insert(node.id.clone(), candidates.len());
                            candidates.push((node, exact, csr_index));
                        }
                    }
                }
            }
        }
    }
    if candidates.is_empty() {
        return Some(Vec::new());
    }

    // Attach sidecar ranks where both the csr_index and the sidecar exist.
    let mut matches: Vec<SearchMatch> = Vec::with_capacity(candidates.len());
    if let Some(pr_conn) = pr_conn {
        let indexed: Vec<(usize, u64)> = candidates
            .iter()
            .enumerate()
            .filter_map(|(index, (_, _, csr))| csr.map(|csr| (index, csr)))
            .collect();
        let csrs: Vec<u64> = indexed.iter().map(|(_, csr)| *csr).collect();
        let ranks = read_pagerank_ranks(pr_conn, &csrs).unwrap_or_default();
        let rank_by_index: HashMap<usize, u64> = indexed
            .into_iter()
            .filter_map(|(index, csr)| ranks.get(&csr).map(|rank| (index, *rank)))
            .collect();
        for (index, (mut node, exact, _)) in candidates.into_iter().enumerate() {
            let rank = rank_by_index.get(&index).copied();
            // Carry the rank on the node itself so clients can render/sort
            // by PageRank without knowing about the sidecar.
            node.page_rank = rank.map(|rank| rank as f32);
            matches.push(SearchMatch { node, exact, rank });
        }
    } else {
        for (node, exact, _) in candidates {
            matches.push(SearchMatch { node, exact, rank: None });
        }
    }

    matches.sort_by(compare_search_matches);
    matches.truncate(SEARCH_RESULT_LIMIT);
    Some(matches.into_iter().map(|match_| match_.node).collect())
}

#[tauri::command]
fn search_nodes(
    state: State<AppState>,
    id: usize,
    query: String,
) -> Result<Vec<GraphNode>, String> {
    let query_text = query.trim();
    if query_text.is_empty() {
        return Ok(Vec::new());
    }
    let query = query_text.to_lowercase();

    let databases = get_all_databases(&state);
    let db_info = databases.get(id).ok_or("Database not found")?;

    let db = Database::new(&db_info.path, SystemConfig::default())
        .map_err(|e| format!("Failed to open database: {}", e))?;
    let conn = Connection::new(&db).map_err(|e| format!("Failed to create connection: {}", e))?;

    if let Some(fts_matches) = search_nodes_with_fts(&conn, query_text) {
        return Ok(fts_matches);
    }

    // Name-indexed path: ART-indexed exact lookups + early-terminating
    // substring scans + PageRank ranking. Preferred whenever any table has a
    // searchable name column.
    let pr_db = match find_pagerank_db(Path::new(&db_info.path)) {
        Some(pr_path) => Some(
            Database::new(pr_path.to_string_lossy().as_ref(), SystemConfig::default())
                .map_err(|e| format!("Failed to open PageRank sidecar: {e}"))?,
        ),
        None => None,
    };
    let pr_conn = match pr_db.as_ref() {
        Some(pr_db) => Some(
            Connection::new(pr_db)
                .map_err(|e| format!("Failed to open PageRank connection: {e}"))?,
        ),
        None => None,
    };
    if let Some(matches) = search_nodes_by_name(&conn, pr_conn.as_ref(), query_text) {
        return Ok(matches);
    }

    let mut result = conn
        .query(&format!(
            "MATCH (n) RETURN n LIMIT {NODE_SEARCH_SCAN_LIMIT}"
        ))
        .map_err(|e| format!("Node search query failed: {}", e))?;

    let mut matches = Vec::new();
    for row in &mut result {
        for val in row.iter() {
            if node_value_matches_query(val, &query) {
                if let Some(node) = graph_node_from_value(val) {
                    matches.push(node);
                }
            }
        }
    }

    matches.sort_by(|a, b| {
        let a_exact =
            a.name.eq_ignore_ascii_case(query_text) || a.id.eq_ignore_ascii_case(query_text);
        let b_exact =
            b.name.eq_ignore_ascii_case(query_text) || b.id.eq_ignore_ascii_case(query_text);
        b_exact
            .cmp(&a_exact)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.id.cmp(&b.id))
    });
    matches.truncate(SEARCH_RESULT_LIMIT);
    Ok(matches)
}

#[tauri::command]
fn get_node_neighborhood(
    state: State<AppState>,
    id: usize,
    node_id: String,
    llm_config: Option<LlmClusterNamingConfig>,
) -> Result<GraphData, String> {
    let focus_node_id = node_id;
    let databases = get_all_databases(&state);
    let db_info = databases.get(id).ok_or("Database not found")?;

    let db = Database::new(&db_info.path, SystemConfig::default())
        .map_err(|e| format!("Failed to open database: {}", e))?;
    let conn = Connection::new(&db).map_err(|e| format!("Failed to create connection: {}", e))?;
    let full_graph = collect_edge_graph(&conn, EDGE_SCAN_LIMIT)?;

    let mut degrees: HashMap<String, usize> = HashMap::new();
    for link in &full_graph.links {
        *degrees.entry(link.source.clone()).or_insert(0) += 1;
        *degrees.entry(link.target.clone()).or_insert(0) += 1;
    }

    let mut neighbor_ids: Vec<String> = full_graph
        .links
        .iter()
        .filter_map(|link| {
            if link.source == focus_node_id {
                Some(link.target.clone())
            } else if link.target == focus_node_id {
                Some(link.source.clone())
            } else {
                None
            }
        })
        .collect();
    neighbor_ids.sort();
    neighbor_ids.dedup();
    neighbor_ids.sort_by_key(|id| std::cmp::Reverse(*degrees.get(id).unwrap_or(&0)));

    let mut visible_ids: HashSet<String> = neighbor_ids
        .into_iter()
        .take(SEARCH_NEIGHBOR_LIMIT)
        .collect();
    visible_ids.insert(focus_node_id.clone());

    let full_node_by_id: HashMap<String, GraphNode> = full_graph
        .nodes
        .iter()
        .map(|node| (node.id.clone(), node.clone()))
        .collect();
    let mut nodes: Vec<GraphNode> = visible_ids
        .iter()
        .filter_map(|id| full_node_by_id.get(id).cloned())
        .collect();
    nodes.sort_by_key(|node| {
        (
            node.id != focus_node_id,
            std::cmp::Reverse(*degrees.get(&node.id).unwrap_or(&0)),
            node.name.clone(),
        )
    });

    let mut links: Vec<GraphLink> = full_graph
        .links
        .iter()
        .filter(|link| visible_ids.contains(&link.source) && visible_ids.contains(&link.target))
        .cloned()
        .collect();

    add_expanders(&full_graph, &visible_ids, &mut nodes, &mut links);
    Ok(graph_data(
        nodes,
        links,
        llm_config.as_ref(),
        "get_node_neighborhood",
    ))
}

/// Parse a summary-view node id (`"{table_id}:{csr_index}"`) into its
/// csr_index. Returns None for expander/cluster ids or anything else that is
/// not in summary id space.
fn parse_summary_node_id(node_id: &str) -> Option<u64> {
    let (_, index) = node_id.rsplit_once(':')?;
    if node_id.starts_with(EXPANDER_PREFIX) || node_id.starts_with("__cluster__:") {
        return None;
    }
    index.parse::<u64>().ok()
}

/// Cap on how many neighbor csr_indexes one expansion may collect from the
/// full graph before paging. Purely a memory guard for hub nodes; real
/// batches are EXPAND_BATCH_SIZE.
const SUMMARY_EXPAND_NEIGHBOR_CAP: usize = 100_000;

/// Expansion in summary (PageRank sidecar) space: neighbors come straight
/// from the database by csr_index — both directions — so navigation can leave
/// the induced top-K subgraph and keep walking into the lower-PageRank bulk
/// of the graph. The response is the FULL replacement picture (all visible
/// nodes plus the new batch, all edges among them), same contract as the
/// legacy path; communities and PageRank ride along from their sidecars.
fn expand_node_from_summary(
    db_path: &str,
    node_id: &str,
    visible_node_ids: &[String],
    offset: usize,
    llm_config: Option<&LlmClusterNamingConfig>,
) -> Result<GraphData, String> {
    let started = std::time::Instant::now();
    let focus = parse_summary_node_id(node_id)
        .ok_or_else(|| format!("Not a summary-space node id: {node_id}"))?;

    let main_db = Database::new(db_path, SystemConfig::default())
        .map_err(|e| format!("Failed to open database: {e}"))?;
    let main_conn =
        Connection::new(&main_db).map_err(|e| format!("Failed to create connection: {e}"))?;

    // Neighbors of the focus node in BOTH directions, from the full graph.
    let mut neighbor_set: HashSet<u64> = HashSet::new();
    for query in [
        format!(
            "MATCH (a:wikidata_node)-[r]->(b) WHERE a.csr_index = {focus} \
             RETURN offset(id(b)) LIMIT {SUMMARY_EXPAND_NEIGHBOR_CAP}"
        ),
        format!(
            "MATCH (a)-[r]->(b:wikidata_node) WHERE b.csr_index = {focus} \
             RETURN offset(id(a)) LIMIT {SUMMARY_EXPAND_NEIGHBOR_CAP}"
        ),
    ] {
        let mut result = main_conn
            .query(&query)
            .map_err(|e| format!("Expansion neighbor fetch failed: {e}"))?;
        for row in &mut result {
            if let Some(Value::Int64(neighbor)) = row.first() {
                let neighbor = *neighbor as u64;
                if neighbor != focus {
                    neighbor_set.insert(neighbor);
                }
            }
        }
    }

    let visible: HashSet<u64> = visible_node_ids.iter().filter_map(|id| parse_summary_node_id(id)).collect();
    let mut candidates: Vec<u64> = neighbor_set
        .iter()
        .copied()
        .filter(|id| !visible.contains(id))
        .collect();
    candidates.sort_unstable();

    let selected: Vec<u64> = candidates
        .iter()
        .skip(offset)
        .take(EXPAND_BATCH_SIZE)
        .copied()
        .collect();
    if selected.is_empty() {
        return Err(format!("No more neighbors of {node_id} left to reveal"));
    }
    let next_offset = offset + selected.len();
    let remaining = candidates.len().saturating_sub(next_offset);

    // Rebuild the WHOLE picture: everything visible plus the new batch.
    let mut all_ids: Vec<u64> = visible.clone().into_iter().collect::<HashSet<u64>>().into_iter().collect();
    all_ids.extend(selected.iter().copied());
    all_ids.sort_unstable();

    // Sidecars: PageRank ranks for display, precomputed communities so no
    // Leiden runs over the enlarged picture either. Each Database is declared
    // before (and outlives) its borrowed Connection.
    let pr_db = match find_pagerank_db(Path::new(db_path)) {
        Some(pr_path) => Some(
            Database::new(pr_path.to_string_lossy().as_ref(), SystemConfig::default())
                .map_err(|e| format!("Failed to open PageRank sidecar: {e}"))?,
        ),
        None => None,
    };
    let pr_conn = match pr_db.as_ref() {
        Some(pr_db) => Some(
            Connection::new(pr_db)
                .map_err(|e| format!("Failed to open PageRank connection: {e}"))?,
        ),
        None => None,
    };
    let com_db = match find_communities_db(Path::new(db_path)) {
        Some(ref com_path) => Some(
            Database::new(com_path.to_string_lossy().as_ref(), SystemConfig::default())
                .map_err(|e| format!("Failed to open communities sidecar: {e}"))?,
        ),
        None => None,
    };
    let com_conn = match com_db.as_ref() {
        Some(com_db) => Some(
            Connection::new(com_db)
                .map_err(|e| format!("Failed to open communities connection: {e}"))?,
        ),
        None => None,
    };

    let (mut nodes, mut links, out_neighbors) =
        summary_nodes_and_edges(&main_conn, pr_conn.as_ref(), &all_ids)?;

    let com_map = match com_conn.as_ref() {
        Some(conn) => match read_communities(conn, &all_ids) {
            Ok(map) => Some(map),
            Err(error) => {
                eprintln!("Communities sidecar read failed ({error}); clustering with Leiden");
                None
            }
        },
        None => None,
    };
    if let Some(com_map) = com_map.as_ref() {
        for node in &mut nodes {
            if let Some(rowid) = node.rowid {
                node.community = com_map.get(&rowid).copied();
            }
        }
    }

    // Expander discs on every visible node that still has unseen
    // out-neighbors — including nodes revealed by THIS expansion, so
    // exploration can chain.
    let visible_set: HashSet<u64> = all_ids.iter().copied().collect();
    attach_summary_expanders(&mut nodes, &mut links, &out_neighbors, &visible_set);

    // The focus node's own expander must page through the merged candidate
    // list (both directions), not restart from offset 0: drop the fresh one
    // and hang the correctly-paged remainder in its place (stale "more" link
    // dropped with it; the paged one below re-adds it).
    nodes.retain(|node| {
        !(node.id.starts_with(EXPANDER_PREFIX)
            && node.expand_node_id.as_deref() == Some(node_id))
    });
    links.retain(|link| {
        !(link.label == "more"
            && link.source == node_id
            && link.target.starts_with(EXPANDER_PREFIX))
    });
    if remaining > 0 {
        let expander = make_expander_node(node_id, remaining, next_offset);
        links.push(GraphLink {
            source: node_id.to_string(),
            target: expander.id.clone(),
            label: "more".to_string(),
        });
        nodes.push(expander);
    }

    eprintln!(
        "Summary expansion [expand_node]: {} candidate(s), revealed {} in {:?}",
        candidates.len(),
        selected.len(),
        started.elapsed()
    );
    Ok(graph_data_with_sidecar_communities(
        nodes,
        links,
        llm_config,
        "expand_node_from_summary",
        com_map.as_ref(),
    ))
}

#[tauri::command]
fn expand_node(
    state: State<AppState>,
    id: usize,
    node_id: String,
    visible_node_ids: Vec<String>,
    offset: Option<usize>,
    llm_config: Option<LlmClusterNamingConfig>,
) -> Result<GraphData, String> {
    let databases = get_all_databases(&state);
    let db_info = databases.get(id).ok_or("Database not found")?;

    // Summary space: when this session loaded as a PageRank summary, expand
    // against the REAL graph by csr_index so navigation can reach beyond the
    // top-K induced subgraph. Otherwise use the truncated-scan legacy path.
    if find_pagerank_db(Path::new(&db_info.path)).is_some() {
        return expand_node_from_summary(
            &db_info.path,
            &node_id,
            &visible_node_ids,
            offset.unwrap_or(0),
            llm_config.as_ref(),
        );
    }

    let db = Database::new(&db_info.path, SystemConfig::default())
        .map_err(|e| format!("Failed to open database: {}", e))?;
    let conn = Connection::new(&db).map_err(|e| format!("Failed to create connection: {}", e))?;
    let full_graph = collect_edge_graph(&conn, EDGE_SCAN_LIMIT)?;

    Ok(expand_node_from_full(
        full_graph,
        &node_id,
        &visible_node_ids,
        offset.unwrap_or(0),
        llm_config.as_ref(),
    ))
}

#[tauri::command]
fn execute_query(
    state: State<AppState>,
    id: usize,
    query: String,
    llm_config: Option<LlmClusterNamingConfig>,
) -> Result<GraphData, String> {
    let databases = get_all_databases(&state);
    let db_info = databases.get(id).ok_or("Database not found")?;

    let db = Database::new(&db_info.path, SystemConfig::default())
        .map_err(|e| format!("Failed to open database: {}", e))?;
    let conn = Connection::new(&db).map_err(|e| format!("Failed to create connection: {}", e))?;

    // Execute user query
    let mut result = conn
        .query(&query)
        .map_err(|e| format!("Query failed: {}", e))?;

    let mut nodes = Vec::new();
    let mut links = Vec::new();
    let mut node_id_set: HashSet<String> = HashSet::new();

    for row in &mut result {
        for val in row.iter() {
            match val {
                Value::Node(node_val) => {
                    let node_id = id_to_string(node_val.get_node_id());

                    if !node_id_set.contains(&node_id) {
                        node_id_set.insert(node_id.clone());
                        let props = node_val.get_properties();
                        let name = node_display_name(props);
                        let properties = node_display_properties(props);

                        let label = node_val.get_label_name().clone();

                        nodes.push(GraphNode {
                            id: node_id,
                            name,
                            label,
                            properties,
                            table_id: Some(node_val.get_node_id().table_id),
                            rowid: Some(node_val.get_node_id().offset),
                            community: None,
                            page_rank: None,
                            expansion_kind: None,
                            expand_node_id: None,
                            offset: None,
                            hidden_count: None,
                            color_key: None,
                        });
                    }
                }
                Value::Rel(rel_val) => {
                    let source = id_to_string(rel_val.get_src_node());
                    let target = id_to_string(rel_val.get_dst_node());
                    let label = rel_val.get_label_name().clone();

                    links.push(GraphLink {
                        source,
                        target,
                        label,
                    });
                }
                _ => {}
            }
        }
    }

    // Filter links to only include those where both endpoints exist
    let links = links
        .into_iter()
        .filter(|link| node_id_set.contains(&link.source) && node_id_set.contains(&link.target))
        .collect();

    Ok(graph_data(
        nodes,
        links,
        llm_config.as_ref(),
        "execute_query",
    ))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("Failed to get app data dir");
            std::fs::create_dir_all(&data_dir).ok();
            let initial_database = std::env::args()
                .skip(1)
                .find(|arg| !arg.starts_with('-'))
                .and_then(|arg| match database_info_from_path(&arg) {
                    Ok(db_info) => Some(db_info),
                    Err(err) => {
                        eprintln!("Ignoring database path {arg:?}: {err}");
                        None
                    }
                });
            let initial_database_path = initial_database.as_ref().map(|db| db.path.clone());
            app.manage(AppState {
                custom_databases: Mutex::new(initial_database.into_iter().collect()),
                initial_database_path,
                data_dir,
                graph_cache: Mutex::new(HashMap::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_databases,
            get_initial_database_id,
            name_visible_clusters,
            add_database,
            get_directories,
            get_graph,
            get_graph_link_indices,
            get_schema_graph,
            search_nodes,
            get_node_neighborhood,
            expand_node,
            execute_query,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_node(id: &str) -> GraphNode {
        GraphNode {
            id: id.to_string(),
            name: id.to_string(),
            label: "Test".to_string(),
            properties: HashMap::new(),
            table_id: None,
            rowid: None,
            community: None,
            page_rank: None,
            expansion_kind: None,
            expand_node_id: None,
            offset: None,
            hidden_count: None,
            color_key: None,
        }
    }

    #[test]
    fn link_indices_ipc_roundtrips_to_typed_arrays() {
        let nodes = vec![test_node("a"), test_node("b"), test_node("c")];
        let links = vec![
            GraphLink {
                source: "c".to_string(),
                target: "a".to_string(),
                label: "REL".to_string(),
            },
            GraphLink {
                source: "b".to_string(),
                target: "b".to_string(),
                label: "SELF".to_string(),
            },
        ];
        let bytes = link_indices_to_arrow_ipc(&nodes, &links).expect("serialize");
        let cursor = Cursor::new(bytes);
        let reader = arrow_ipc::reader::StreamReader::try_new(cursor, None).expect("reader");
        let batches: Vec<RecordBatch> = reader.map(|batch| batch.expect("batch")).collect();
        assert_eq!(batches.len(), 1);
        assert_eq!(batches[0].num_rows(), 2);
        let source = batches[0]
            .column(0)
            .as_any()
            .downcast_ref::<UInt32Array>()
            .unwrap();
        let target = batches[0]
            .column(1)
            .as_any()
            .downcast_ref::<UInt32Array>()
            .unwrap();
        assert_eq!((source.value(0), target.value(0)), (2, 0));
        assert_eq!((source.value(1), target.value(1)), (1, 1));
    }

    #[test]
    fn sort_nodes_by_id_gives_deterministic_index_space() {
        let mut nodes = vec![test_node("c"), test_node("a"), test_node("b")];
        sort_nodes_by_id(&mut nodes);
        let ids: Vec<&str> = nodes.iter().map(|node| node.id.as_str()).collect();
        assert_eq!(ids, ["a", "b", "c"]);
    }

    /// End-to-end search ranking against the local wikidata fixtures:
    /// querying "United States" must surface nodes actually NAMED that
    /// (exact, case-insensitive) ahead of the thousands of substring hits,
    /// ordered by PageRank. Ignored by default; run with:
    ///   LD_LIBRARY_PATH=liblbug cargo test --release -- \
    ///     --ignored search_ranks_exact_matches_first
    #[test]
    #[ignore]
    fn search_ranks_exact_matches_first() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let db_path = root.join("../wikidata/wikidata.lbdb");
        let state_db = Database::new(db_path.to_str().unwrap(), SystemConfig::default())
            .expect("open main");
        let conn = Connection::new(&state_db).expect("main conn");
        let pr_db = Database::new(
            root.join("../wikidata/page_rank.lbdb").to_str().unwrap(),
            SystemConfig::default(),
        )
        .expect("open sidecar");
        let pr_conn = Connection::new(&pr_db).expect("pr conn");

        let matches =
            search_nodes_by_name(&conn, Some(&pr_conn), "United States").expect("name search");
        assert!(!matches.is_empty());
        // Every exact-name node must come before every substring-only hit.
        let first_substring = matches
            .iter()
            .position(|node| !node.name.eq_ignore_ascii_case("United States"))
            .unwrap_or(matches.len());
        let last_exact = matches
            .iter()
            .rposition(|node| node.name.eq_ignore_ascii_case("United States"))
            .expect("no exact match at all");
        assert!(last_exact < first_substring);
        // Exact block is ordered by PageRank (rank 1 = most important).
        let exact_ranks: Vec<f32> = matches[..first_substring]
            .iter()
            .map(|node| node.page_rank.unwrap_or(f32::MAX))
            .collect();
        let mut sorted = exact_ranks.clone();
        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        assert_eq!(exact_ranks, sorted, "exact block not sorted by rank");
        // Substring results also carry ranks where the sidecar knows them.
        assert!(matches[first_substring.min(matches.len() - 1)].page_rank.is_some());
    }

    #[test]
    fn search_comparison_orders_exact_rank_name() {
        let node = |id: &str, name: &str| GraphNode {
            id: id.to_string(),
            name: name.to_string(),
            label: String::new(),
            properties: HashMap::new(),
            table_id: None,
            rowid: None,
            community: None,
            page_rank: None,
            expansion_kind: None,
            expand_node_id: None,
            offset: None,
            hidden_count: None,
            color_key: None,
        };
        let make = |id: &str, name: &str, exact: bool, rank: Option<u64>| SearchMatch {
            node: node(id, name),
            exact,
            rank,
        };
        let exact_low_rank = make("a", "United States", true, Some(500));
        let substring_high_rank = make("b", "United States of America", false, Some(1));
        let unranked_exact = make("c", "united states", true, None);
        let ranked_exact = make("d", "United States", true, Some(3));

        let mut matches = vec![substring_high_rank, exact_low_rank, unranked_exact, ranked_exact];
        matches.sort_by(compare_search_matches);
        let ids: Vec<&str> = matches.iter().map(|m| m.node.id.as_str()).collect();
        // Exact block first (rank 3 before rank 500 before unranked), then substring.
        assert_eq!(ids, ["d", "a", "c", "b"]);
    }
    #[test]
    fn parse_summary_node_id_accepts_only_table_index_ids() {
        assert_eq!(parse_summary_node_id("3:917504"), Some(917504));
        assert_eq!(parse_summary_node_id("12:0"), Some(0));
        // Expander / cluster / garbage ids are not summary-space.
        assert_eq!(parse_summary_node_id("__expand__:node:3:917504:8"), None);
        assert_eq!(parse_summary_node_id("__cluster__:0:5"), None);
        assert_eq!(parse_summary_node_id("3:notanumber"), None);
        assert_eq!(parse_summary_node_id("nocolon"), None);
    }

    /// End-to-end summary build against the local wikidata fixtures:
    /// `wikidata/wikidata.lbdb` + `wikidata/page_rank.lbdb`. Ignored by default
    /// (22GB fixture); run with:
    ///   LD_LIBRARY_PATH=liblbug cargo test --no-default-features \
    ///     -- --ignored summary_graph_builds_from_wikidata
    #[test]
    #[ignore]
    fn summary_graph_builds_from_wikidata() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let main_db = Database::new(
            root.join("../wikidata/wikidata.lbdb").to_str().unwrap(),
            SystemConfig::default(),
        )
        .expect("open main");
        let main_conn = Connection::new(&main_db).expect("main conn");
        let pr_db = Database::new(
            root.join("../wikidata/page_rank.lbdb").to_str().unwrap(),
            SystemConfig::default(),
        )
        .expect("open sidecar");
        let pr_conn = Connection::new(&pr_db).expect("pr conn");

        // Sibling sidecars found next to the DB; bare path without one → None.
        assert_eq!(
            find_pagerank_db(Path::new("../wikidata/wikidata.lbdb")),
            Some(PathBuf::from("../wikidata/page_rank.lbdb"))
        );
        assert_eq!(find_pagerank_db(Path::new("../ai_investments.lbdb")), None);
        assert_eq!(
            find_communities_db(Path::new("../wikidata/wikidata.lbdb")),
            Some(PathBuf::from("../wikidata/communities.lbdb"))
        );
        assert_eq!(find_communities_db(Path::new("../ai_investments.lbdb")), None);

        // Communities sidecar: every top-K node has a precomputed community.
        let top = read_top_pagerank(&pr_conn, SUMMARY_TOP_K).expect("top pagerank");
        let top_ids: Vec<u64> = top.iter().map(|(id, _)| *id).collect();
        let com_db = Database::new(
            root.join("../wikidata/communities.lbdb").to_str().unwrap(),
            SystemConfig::default(),
        )
        .expect("open communities sidecar");
        let com_conn = Connection::new(&com_db).expect("com conn");
        let com_map = read_communities(&com_conn, &top_ids).expect("read communities");
        assert_eq!(com_map.len(), SUMMARY_TOP_K, "sidecar must cover every top node");

        let graph = build_summary_graph(&main_conn, &pr_conn, Some(&com_conn), SUMMARY_TOP_K, None)
            .expect("summary build");
        // Real nodes plus "more" expanders for nodes with out-neighbors
        // beyond the top-K.
        let real_nodes: Vec<&GraphNode> = graph
            .nodes
            .iter()
            .filter(|node| !node.id.starts_with(EXPANDER_PREFIX))
            .collect();
        assert_eq!(real_nodes.len(), SUMMARY_TOP_K);
        let expander_count = graph.nodes.len() - real_nodes.len();
        assert!(expander_count > 0, "summary has no way out of the top-K");
        assert!(!graph.links.is_empty(), "induced edges missing");
        assert!(real_nodes.iter().all(|node| node.page_rank.is_some()));
        assert!(real_nodes.iter().all(|node| node.community.is_some()));
        // Sidecar communities present ⇒ level 0 came from the sidecar, not Leiden.
        let debug_message = graph.cluster_debug.message;
        assert!(
            debug_message.contains("precomputed communities sidecar"),
            "unexpected debug message: {debug_message}"
        );
        // graph_data sorts nodes by id; verify and check link resolvability.
        let ids: Vec<&str> = graph.nodes.iter().map(|n| n.id.as_str()).collect();
        let mut sorted = ids.clone();
        sorted.sort_unstable();
        assert_eq!(ids, sorted);
        let index_of: HashMap<&str, u32> = graph
            .nodes
            .iter()
            .enumerate()
            .map(|(i, n)| (n.id.as_str(), i as u32))
            .collect();
        for link in &graph.links {
            assert!(index_of.contains_key(link.source.as_str()));
            assert!(index_of.contains_key(link.target.as_str()));
        }
        let bytes = link_indices_to_arrow_ipc(&graph.nodes, &graph.links).expect("ipc");
        assert!(!bytes.is_empty());
    }

    /// Read the table id off the first row (`id(a)`) of a result set.
    fn row_table_id(result: &mut lbug::QueryResult<'_>) -> Option<u64> {
        for row in result {
            if let Some(Value::InternalID(internal_id)) = row.first() {
                return Some(internal_id.table_id);
            }
        }
        None
    }

    /// End-to-end summary-space expansion against the local wikidata
    /// fixtures: expanding a top-K node must reveal neighbors from OUTSIDE
    /// the induced top-K subgraph (the full graph is reachable). Ignored by
    /// default; run with:
    ///   LD_LIBRARY_PATH=liblbug cargo test --release -- \
    ///     --ignored summary_expansion_reaches_beyond_top_k
    #[test]
    #[ignore]
    fn summary_expansion_reaches_beyond_top_k() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let db_path = root.join("../wikidata/wikidata.lbdb");
        let main_db = Database::new(db_path.to_str().unwrap(), SystemConfig::default())
            .expect("open main");
        let main_conn = Connection::new(&main_db).expect("main conn");
        let pr_db = Database::new(
            root.join("../wikidata/page_rank.lbdb").to_str().unwrap(),
            SystemConfig::default(),
        )
        .expect("open sidecar");
        let pr_conn = Connection::new(&pr_db).expect("pr conn");
        let com_db = Database::new(
            root.join("../wikidata/communities.lbdb").to_str().unwrap(),
            SystemConfig::default(),
        )
        .expect("open communities sidecar");
        let com_conn = Connection::new(&com_db).expect("com conn");

        // Pick the highest-rank node that has at least EXPAND_BATCH_SIZE + 1
        // neighbors outside the top-K set, so there is something to reveal.
        let top = read_top_pagerank(&pr_conn, SUMMARY_TOP_K).expect("top pagerank");
        let selected: HashSet<u64> = top.iter().map(|(id, _)| *id).collect();
        let mut focus = None;
        for (node_id, _) in &top {
            let mut outside = 0usize;
            for query in [
                format!("MATCH (a:wikidata_node)-[r]->(b) WHERE a.csr_index = {node_id} RETURN offset(id(b)) LIMIT 64"),
                format!("MATCH (a)-[r]->(b:wikidata_node) WHERE b.csr_index = {node_id} RETURN offset(id(a)) LIMIT 64"),
            ] {
                let mut result = main_conn.query(&query).expect("neighbor scan");
                for row in &mut result {
                    if let Some(Value::Int64(neighbor)) = row.first() {
                        if !selected.contains(&(*neighbor as u64)) {
                            outside += 1;
                        }
                    }
                }
            }
            if outside > EXPAND_BATCH_SIZE {
                focus = Some(*node_id);
                break;
            }
        }
        let focus = focus.expect("no hub node with outside neighbors in top-K");
        // Derive the summary id prefix ("{table_id}:{csr_index}") from the DB
        // instead of assuming a table id.
        let table_id = {
            let mut result = main_conn
                .query(&format!(
                    "MATCH (a:wikidata_node) WHERE a.csr_index = {focus} RETURN id(a)"
                ))
                .expect("table id lookup");
            match row_table_id(&mut result) {
                Some(table_id) => table_id,
                None => panic!("focus row vanished"),
            }
        };
        let focus_id = format!("{table_id}:{focus}");
        // Visible set: a handful of OTHER top-K nodes plus the focus itself.
        let visible_ids: Vec<String> = top
            .iter()
            .skip(6)
            .take(4)
            .map(|(id, _)| format!("{table_id}:{id}"))
            .chain([focus_id.clone()])
            .collect();
        let visible_distinct: HashSet<u64> = visible_ids
            .iter()
            .filter_map(|id| parse_summary_node_id(id))
            .collect();

        let graph = expand_node_from_summary(
            db_path.to_str().unwrap(),
            &focus_id,
            &visible_ids,
            0,
            None,
        )
        .expect("summary expansion");

        // The picture is visible ∪ batch, plus expander discs for every
        // visible node with unseen out-neighbors.
        let node_ids: HashSet<&str> = graph.nodes.iter().map(|n| n.id.as_str()).collect();
        let real_count = graph
            .nodes
            .iter()
            .filter(|n| !n.id.starts_with(EXPANDER_PREFIX))
            .count();
        assert!(real_count >= visible_distinct.len() + EXPAND_BATCH_SIZE);
        assert!(node_ids.contains(focus_id.as_str()), "focus missing");
        // New nodes come from OUTSIDE the visible picture; at least some must
        // also be outside the whole top-K selection — otherwise navigation
        // could never leave the induced subgraph.
        let new_nodes: Vec<&GraphNode> = graph
            .nodes
            .iter()
            .filter(|n| {
                !visible_ids.contains(&n.id)
                    && !n.id.starts_with(EXPANDER_PREFIX)
            })
            .collect();
        assert_eq!(new_nodes.len(), EXPAND_BATCH_SIZE, "batch size mismatch");
        let outside_top_k = new_nodes
            .iter()
            .filter(|n| !selected.contains(&parse_summary_node_id(&n.id).unwrap_or(u64::MAX)))
            .count();
        assert!(
            outside_top_k > 0,
            "expansion never left the top-K induced subgraph"
        );
        // Every link endpoint resolves; every new node carries rank + community.
        for link in &graph.links {
            assert!(node_ids.contains(link.source.as_str()));
            assert!(node_ids.contains(link.target.as_str()));
        }
        let expanded_ids: Vec<u64> = graph
            .nodes
            .iter()
            .filter(|n| !visible_ids.contains(&n.id) && !n.id.starts_with(EXPANDER_PREFIX))
            .filter_map(|n| parse_summary_node_id(&n.id))
            .collect();
        let com_map = read_communities(&com_conn, &expanded_ids).expect("com lookup");
        for node in graph.nodes.iter().filter(|n| expanded_ids.contains(&parse_summary_node_id(&n.id).unwrap_or(u64::MAX))) {
            assert!(node.page_rank.is_some(), "new node without rank: {}", node.id);
            assert_eq!(
                node.community,
                com_map.get(&parse_summary_node_id(&node.id).unwrap()).copied(),
                "community mismatch for {}",
                node.id
            );
        }
        // Clustering ran over the enlarged picture using the sidecar.
        assert!(graph.cluster_debug.message.contains("precomputed communities sidecar"));

        // The focus node's own expander pages the merged candidate list: it
        // carries offset = batch size and the remaining candidate count.
        let focus_expander = graph
            .nodes
            .iter()
            .find(|node| {
                node.id.starts_with(EXPANDER_PREFIX)
                    && node.expand_node_id.as_deref() == Some(focus_id.as_str())
            })
            .expect("focus node lost its pager expander");
        assert_eq!(focus_expander.offset, Some(EXPAND_BATCH_SIZE));
        assert!(focus_expander.hidden_count.unwrap_or(0) > 0);
    }

    #[test]
    fn node_display_name_prefers_non_id_string_over_integer_id() {
        let props = vec![
            ("id".to_string(), Value::Int64(42)),
            ("bug_key".to_string(), Value::String("BUG-42".to_string())),
        ];

        assert_eq!(node_display_name(&props), "BUG-42");
    }

    #[test]
    fn node_display_name_prefers_named_columns_before_id() {
        let props = vec![
            ("id".to_string(), Value::String("42".to_string())),
            (
                "title".to_string(),
                Value::String("Crash on launch".to_string()),
            ),
        ];

        assert_eq!(node_display_name(&props), "Crash on launch");
    }

    #[test]
    fn node_display_name_uses_string_id_when_it_is_best_available_name() {
        let props = vec![("id".to_string(), Value::String("BUG-42".to_string()))];

        assert_eq!(node_display_name(&props), "BUG-42");
    }
}
