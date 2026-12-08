import type { CDPSession } from "playwright";

interface HeapSnapshot {
  snapshot: {
    meta: {
      node_fields: string[];
      node_types: [string[], ...unknown[]];
      edge_fields: string[];
      edge_types: [string[], ...unknown[]];
    };
  };
  nodes: number[];
  edges: number[];
  strings: string[];
}

/**
 * What still holds the targets of the WeakRefs a test left in an array at globalThis[marker], from a heap snapshot of
 * the test's browser taken and read here in Node, not in the heap it measures. For each target the snapshot's own
 * collection didn't take: its strong retainers, and the shortest strong path to it from a GC root, internal edges included.
 */
export async function heapRetainers(session: CDPSession, marker: string): Promise<string> {
  const chunks: string[] = [];
  session.on("HeapProfiler.addHeapSnapshotChunk", ({ chunk }) => chunks.push(chunk));
  try {
    await session.send("HeapProfiler.enable");
    await session.send("HeapProfiler.takeHeapSnapshot", { exposeInternals: true });
  } finally {
    await session.detach();
  }
  return retainerReport(JSON.parse(chunks.join("")) as HeapSnapshot, marker);
}

function retainerReport(heap: HeapSnapshot, marker: string): string {
  const { meta } = heap.snapshot;
  const nodeWidth = meta.node_fields.length;
  const edgeWidth = meta.edge_fields.length;
  const [nType, nName, nId, nSize, nEdges] = ["type", "name", "id", "self_size", "edge_count"].map(
    (field) => meta.node_fields.indexOf(field),
  ) as [number, number, number, number, number];
  const [eType, eName, eTo] = ["type", "name_or_index", "to_node"].map((field) =>
    meta.edge_fields.indexOf(field),
  ) as [number, number, number];
  const nodeTypes = meta.node_types[0];
  const edgeTypes = meta.edge_types[0];
  const nodeCount = heap.nodes.length / nodeWidth;
  const edgeCount = heap.edges.length / edgeWidth;
  // Each node's edges are the next edge_count edges after the previous node's.
  const firstEdge = new Uint32Array(nodeCount + 1);
  for (let node = 0; node < nodeCount; node++)
    firstEdge[node + 1] = firstEdge[node]! + heap.nodes[node * nodeWidth + nEdges]!;
  const to = (edge: number) => heap.edges[edge * edgeWidth + eTo]! / nodeWidth;
  const edgeType = (edge: number) => edgeTypes[heap.edges[edge * edgeWidth + eType]!]!;
  const edgeName = (edge: number) => {
    const value = heap.edges[edge * edgeWidth + eName]!;
    return ["element", "hidden"].includes(edgeType(edge)) ? `[${value}]` : heap.strings[value]!;
  };
  const field = (node: number, at: number) => heap.nodes[node * nodeWidth + at]!;
  const nodeType = (node: number) => nodeTypes[field(node, nType)]!;
  const describe = (node: number) =>
    `${nodeType(node)} ${JSON.stringify(heap.strings[field(node, nName)]!.slice(0, 80))} @${field(node, nId)}`;
  const edgesOf = (node: number, type: string, name?: string) => {
    const found: number[] = [];
    for (let edge = firstEdge[node]!; edge < firstEdge[node + 1]!; edge++)
      if (edgeType(edge) === type && (name === undefined || edgeName(edge) === name))
        found.push(edge);
    return found;
  };

  // The marker's array: the root reaches it through the page's global.
  let array = -1;
  for (let edge = 0; edge < edgeCount && array < 0; edge++)
    if (
      edgeType(edge) === "property" &&
      heap.strings[heap.edges[edge * edgeWidth + eName]!] === marker
    )
      array = to(edge);
  if (array < 0) return `heap snapshot: nothing named ${marker} on the page's global`;

  // Every edge into each node but the weak ones, by counting sort: who holds what, strongly.
  const firstIn = new Uint32Array(nodeCount + 1);
  for (let edge = 0; edge < edgeCount; edge++)
    if (edgeType(edge) !== "weak") firstIn[to(edge) + 1]!++;
  for (let node = 0; node < nodeCount; node++) firstIn[node + 1]! += firstIn[node]!;
  const inEdge = new Uint32Array(firstIn[nodeCount]!);
  const inFrom = new Uint32Array(firstIn[nodeCount]!);
  const filled = firstIn.slice(0, nodeCount);
  for (let node = 0; node < nodeCount; node++)
    for (let edge = firstEdge[node]!; edge < firstEdge[node + 1]!; edge++) {
      if (edgeType(edge) === "weak") continue;
      const slot = filled[to(edge)]!++;
      inEdge[slot] = edge;
      inFrom[slot] = node;
    }

  const lines: string[] = [];
  for (const element of edgesOf(array, "element")) {
    const [held] = edgesOf(to(element), "weak", "target").map(to);
    if (held === undefined || !["object", "closure", "array"].includes(nodeType(held))) continue;
    lines.push(
      `${edgeName(element)}: ${describe(held)}, ${field(held, nSize)} bytes, still held by:`,
    );
    for (let slot = firstIn[held]!; slot < firstIn[held + 1]! && slot < firstIn[held]! + 12; slot++)
      lines.push(
        `  ${edgeType(inEdge[slot]!)} ${edgeName(inEdge[slot]!)} of ${describe(inFrom[slot]!)}`,
      );
    // The shortest strong path from the snapshot's root (node 0), walked back from the held node.
    const via = new Int32Array(nodeCount).fill(-1);
    via[held] = held;
    const queue = [held];
    for (let next = 0; next < queue.length && via[0] === -1; next++) {
      const node = queue[next]!;
      for (let slot = firstIn[node]!; slot < firstIn[node + 1]!; slot++) {
        const from = inFrom[slot]!;
        if (via[from] !== -1) continue;
        via[from] = slot;
        queue.push(from);
      }
    }
    if (via[0] === -1) {
      lines.push("  no strong path from a GC root");
      continue;
    }
    lines.push("  from a GC root:");
    for (let node = 0; node !== held;) {
      const slot = via[node]!;
      lines.push(
        `    ${describe(node)} --${edgeType(inEdge[slot]!)} ${edgeName(inEdge[slot]!)}-->`,
      );
      node = to(inEdge[slot]!);
    }
    lines.push(`    ${describe(held)}`);
  }
  return lines.length > 0
    ? lines.join("\n")
    : "heap snapshot: the snapshot's own collection took every one of them";
}
