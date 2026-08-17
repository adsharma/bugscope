"""Extract the top-cited citation core from the local CourtListener parquet corpus
into a bugscope browser-fixture JSON.

Deterministic end to end: fixed selection (citation_count DESC, id ASC tie-break),
fixed node order, and a Louvain implementation with fixed iteration order and
lowest-community-id tie-breaks. Same corpus snapshot -> same bytes.

Run from ~/Dev/courtlistener with its venv python. Writes the JSON path given as argv[1].
"""
import json
import sys
import time

import duckdb

PQ = "data/parquet"
N_CASES = 3000
OUT = sys.argv[1]

t0 = time.time()
con = duckdb.connect()

# ---- selection: top-N clusters by citation authority --------------------------------
rows = con.execute(f"""
WITH top AS (
  SELECT id, case_name, EXTRACT(year FROM date_filed) AS year, citation_count,
         precedential_status
  FROM '{PQ}/search_opinioncluster.parquet'
  ORDER BY citation_count DESC NULLS LAST, id ASC
  LIMIT {N_CASES}
),
op AS (
  SELECT o.id AS oid, o.cluster_id AS cid FROM '{PQ}/search_opinion.parquet' o
  WHERE o.cluster_id IN (SELECT id FROM top)
),
crt AS (
  SELECT op.cid, oc.court_id, count(*) AS n
  FROM op JOIN '{PQ}/opinion_court.parquet' oc ON oc.opinion_id = op.oid
  GROUP BY 1, 2
),
best AS (
  SELECT cid, court_id,
         ROW_NUMBER() OVER (PARTITION BY cid ORDER BY n DESC, court_id) rn
  FROM crt
)
SELECT t.id, t.case_name, t.year, t.citation_count, t.precedential_status, b.court_id
FROM top t LEFT JOIN best b ON b.cid = t.id AND b.rn = 1
ORDER BY t.citation_count DESC NULLS LAST, t.id ASC
""").fetchall()
assert len(rows) == N_CASES, len(rows)

# ---- court -> display label bucketing ----------------------------------------------
CIRCUIT = {f"ca{n}": f"{n}th Cir." for n in range(1, 12)}
CIRCUIT.update({"ca1": "1st Cir.", "ca2": "2nd Cir.", "ca3": "3rd Cir.",
                "cadc": "D.C. Cir.", "cafc": "Fed. Cir."})
STATE_NAMES = con.execute(f"""
SELECT id, short_name FROM '{PQ}/search_court.parquet'
""").fetchall()
short_of = {cid: name for cid, name in STATE_NAMES}

def court_label(cid):
    if cid is None:
        return "Other"
    if cid == "scotus":
        return "SCOTUS"
    if cid in CIRCUIT:
        return CIRCUIT[cid]
    if cid.startswith("ca"):
        return "Fed. App."
    # District courts and state courts get one bucket each so the palette stays legible.
    if cid.endswith("d") and cid[:-1].isalpha() and len(cid) <= 5:
        return "Fed. Dist."
    return "State"

labels = []
label_index = {}
node_ids = []          # source cluster ids, node order = fixture order
index_of = {}          # source cluster id -> node index
nodes = []             # [case_name, year, labelIdx, citeCount]
for cid, name, year, cites, status, court in rows:
    lab = court_label(court)
    if lab not in label_index:
        label_index[lab] = len(labels)
        labels.append(lab)
    index_of[cid] = len(node_ids)
    node_ids.append(int(cid))
    nodes.append([
        (name or f"Cluster {cid}")[:120],
        int(year) if year is not None else None,
        label_index[lab],
        int(cites or 0),
    ])

# ---- edges: opinion-level CITES lifted to cluster level -----------------------------
ids_sql = ",".join(str(i) for i in node_ids)
pairs = con.execute(f"""
WITH op AS (
  SELECT o.id AS oid, o.cluster_id AS cid FROM '{PQ}/search_opinion.parquet' o
  WHERE o.cluster_id IN ({ids_sql})
)
SELECT DISTINCT a.cid, b.cid
FROM '{PQ}/search_opinionscited.parquet' s
JOIN op a ON s.citing_opinion_id = a.oid
JOIN op b ON s.cited_opinion_id = b.oid
WHERE a.cid <> b.cid
ORDER BY 1, 2
""").fetchall()
links = [[index_of[a], index_of[b]] for a, b in pairs]
print(f"{len(nodes)} nodes, {len(links)} edges ({time.time()-t0:.1f}s)")

# ---- deterministic Louvain, two levels ---------------------------------------------
def louvain_pass(n, edges):
    """One Louvain level: returns community id per node (0..K-1, relabeled by size desc)."""
    adj = [dict() for _ in range(n)]
    self_w = [0.0] * n
    m2 = 0.0  # 2m
    for a, b, w in edges:
        if a == b:
            self_w[a] += w        # a self-loop travels with its node; never a move target
        else:
            adj[a][b] = adj[a].get(b, 0.0) + w
            adj[b][a] = adj[b].get(a, 0.0) + w
        m2 += 2.0 * w
    degree = [sum(nbrs.values()) + 2.0 * self_w[v] for v, nbrs in enumerate(adj)]
    comm = list(range(n))
    comm_degree = degree[:]
    improved = True
    while improved:
        improved = False
        for v in range(n):                       # fixed order: determinism
            cv = comm[v]
            # weight from v to each neighboring community
            wto = {}
            for u, w in adj[v].items():
                wto[comm[u]] = wto.get(comm[u], 0.0) + w
            comm_degree[cv] -= degree[v]
            best, best_gain = cv, 0.0
            for c in sorted(wto):                # sorted: deterministic tie-break
                gain = wto[c] - comm_degree[c] * degree[v] / m2
                base = wto.get(cv, 0.0) - comm_degree[cv] * degree[v] / m2
                if gain - base > best_gain + 1e-12:
                    best, best_gain = c, gain - base
            comm[v] = best
            comm_degree[best] += degree[v]
            if best != cv:
                improved = True
    # relabel by member count desc, then first-seen order
    sizes = {}
    for c in comm:
        sizes[c] = sizes.get(c, 0) + 1
    order = sorted(sizes, key=lambda c: (-sizes[c], c))
    relabel = {c: i for i, c in enumerate(order)}
    return [relabel[c] for c in comm]

def aggregate(n, edges, part):
    """Community graph of a partition: self-loops carry intra-community weight."""
    k = max(part) + 1
    agg = {}
    for a, b, w in edges:
        key = (min(part[a], part[b]), max(part[a], part[b]))
        agg[key] = agg.get(key, 0.0) + w
    return k, [(a, b, w) for (a, b), w in sorted(agg.items())]

# Full Louvain: local moves + aggregate, repeated to convergence. `phases[i]` is the
# partition of the ORIGINAL nodes after i+1 phases — a natural fine->coarse hierarchy.
edges_w = [(a, b, 1.0) for a, b in links]
phases = []
part = louvain_pass(len(nodes), edges_w)
phases.append(part)
cur_n, cur_edges = len(nodes), edges_w
while True:
    cur_n, cur_edges = aggregate(cur_n, cur_edges, part)
    nxt = louvain_pass(cur_n, cur_edges)
    if max(nxt) + 1 == cur_n:  # no merge happened: converged
        break
    part = nxt
    composed = [part[phases[-1][i]] for i in range(len(nodes))]
    if composed == phases[-1]:
        break
    phases.append(composed)
print("phase community counts:", [max(p) + 1 for p in phases])

# The ladder wants a fine and a coarse rung: coarse = the converged partition, fine =
# the earliest phase, unless convergence happened in one phase (then split is moot).
level1 = phases[-1]
level0 = phases[0] if len(phases) > 1 else phases[-1]

# ---- floor-merge: the citation core has ~10 real coarse communities plus a long tail
# of tiny/isolated ones that Louvain can never merge (no edges, no gain). Communities
# below the floor fold into a Misc bucket so the ladder stays legible.
COARSE_FLOOR = 30
FINE_FLOOR = 8

def sizes_of(part):
    s = {}
    for c in part:
        s[c] = s.get(c, 0) + 1
    return s

s1 = sizes_of(level1)
kept1 = sorted((c for c in s1 if s1[c] >= COARSE_FLOOR), key=lambda c: (-s1[c], c))
misc1 = len(kept1)                       # one Misc coarse community, last id
remap1 = {c: i for i, c in enumerate(kept1)}
level1 = [remap1.get(c, misc1) for c in level1]
k1 = misc1 + 1 if any(c == misc1 for c in level1) else misc1

s0 = sizes_of(level0)
# fine cluster -> its (post-merge) coarse parent; all members share one parent by construction
parent_of_fine = {}
for i in range(len(nodes)):
    parent_of_fine[level0[i]] = level1[i]
kept0 = sorted((c for c in s0 if s0[c] >= FINE_FLOOR), key=lambda c: (-s0[c], c))
remap0 = {c: i for i, c in enumerate(kept0)}
# one misc fine cluster per coarse parent that has leftovers, ids after the kept ones
misc0_of_parent = {}
next0 = len(kept0)
for c in sorted(s0, key=lambda c: (-s0[c], c)):
    if c in remap0:
        continue
    p = parent_of_fine[c]
    if p not in misc0_of_parent:
        misc0_of_parent[p] = next0
        next0 += 1
    remap0[c] = misc0_of_parent[p]
level0 = [remap0[c] for c in level0]
k0 = next0
level1_of_c0 = [0] * k0
for i in range(len(nodes)):
    level1_of_c0[level0[i]] = level1[i]
misc_fine_ids = set(misc0_of_parent.values())
print(f"louvain: {k0} level-0 communities ({len(kept0)} real + {len(misc_fine_ids)} misc) "
      f"-> {k1} level-1 ({len(kept1)} real + misc) ({time.time()-t0:.1f}s)")

# ---- cluster labels: the most-cited member names its community ----------------------
def cluster_meta(membership, k, parent_of=None, misc_ids=frozenset()):
    out = []
    for c in range(k):
        members = [i for i in range(len(nodes)) if membership[i] == c]
        if c in misc_ids:
            short = "Misc"
        else:
            top = min(members, key=lambda i: (-nodes[i][3], i))
            name = nodes[top][0]
            short = name if len(name) <= 48 else name[:45] + "..."
        entry = {"clusterId": c, "label": short, "size": len(members)}
        if parent_of is not None:
            entry["parentClusterId"] = parent_of[c]
        out.append(entry)
    return out

meta = {
    "source": "CourtListener bulk snapshot 2026-06-30 (local parquet, ~/Dev/courtlistener)",
    "selection": f"top {N_CASES} opinion clusters by citation_count; CITES lifted opinion->cluster",
    "generated": "extract_citation_core.py",
}
out = {
    "meta": meta,
    "courtLabels": labels,
    "sourceClusterIds": node_ids,
    "nodes": nodes,
    "links": links,
    "levels": [
        {"level": 0, "membership": level0,
         "clusters": cluster_meta(level0, k0, level1_of_c0, misc_fine_ids)},
        {"level": 1, "membership": level1,
         "clusters": cluster_meta(level1, k1, None, {misc1} if k1 > misc1 else frozenset())},
    ],
}
with open(OUT, "w") as f:
    json.dump(out, f, separators=(",", ":"))
import os
print(f"wrote {OUT} ({os.path.getsize(OUT)/1e6:.2f} MB, {time.time()-t0:.1f}s total)")
