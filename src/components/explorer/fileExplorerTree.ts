import type { ContentItem, ContentType } from '../../types/jupyter';

type JupyterContentItem = ContentItem & {
  type?: ContentType;
};

export interface TreeNode extends ContentItem {
  children?: TreeNode[];
  isExpanded?: boolean;
  isLoading?: boolean;
}

export function insertExplorerFile(tree: TreeNode[], item: ContentItem): TreeNode[] {
  const parent = item.path.slice(0, Math.max(0, item.path.lastIndexOf('/')));
  const insert = (nodes: TreeNode[], directory: string): TreeNode[] => {
    if (directory === parent) {
      return [...nodes.filter((node) => node.path !== item.path), item];
    }
    const index = nodes.findIndex((node) => parent === node.path || parent.startsWith(node.path + '/'));
    if (index === -1) return nodes;
    const node = nodes[index];
    if (!node.children) return nodes;
    const children = insert(node.children, node.path);
    if (children === node.children) return nodes;
    return nodes.map((entry, position) => position === index ? { ...entry, children } : entry);
  };
  return insert(tree, '');
}

export async function listExpandedDirectories(
  tree: TreeNode[],
  listDirectory: (path: string) => Promise<TreeNode[]>
): Promise<ReadonlyMap<string, TreeNode[]>> {
  const listings = new Map<string, TreeNode[]>();

  async function visit(path: string, previous: TreeNode[]) {
    const items = await listDirectory(path);
    listings.set(path, items);
    const directories = new Set(
      items
        .filter((item) => item.content_type === 'directory')
        .map((item) => item.path)
    );

    await Promise.all(
      previous
        .filter((node) => node.isExpanded && directories.has(node.path))
        .map((node) => visit(node.path, node.children ?? []))
    );
  }

  await visit('', tree);
  return listings;
}

export function mergeDirectoryItems(
  previous: TreeNode[],
  items: TreeNode[],
  listings?: ReadonlyMap<string, TreeNode[]>
): TreeNode[] {
  const previousDirectories = new Map(
    previous
      .filter((node) => node.content_type === 'directory')
      .map((node) => [node.path, node])
  );

  return items.map((item) => {
    if (item.content_type !== 'directory') return item;
    const existing = previousDirectories.get(item.path);
    if (!existing) return item;

    const children = listings?.get(item.path);
    return {
      ...item,
      isExpanded: existing.isExpanded,
      isLoading: existing.isLoading,
      children: children
        ? mergeDirectoryItems(existing.children ?? [], children, listings)
        : existing.children,
    };
  });
}

export type ExplorerSortKey = 'name' | 'modified' | 'size';
export type ExplorerGrouping = 'folders' | 'files' | 'mixed';

const nameOrder = new Intl.Collator(undefined, { numeric: true });

export function fileSize(node: TreeNode) {
  return node.content_type !== 'directory' && typeof node.size === 'number'
    && Number.isFinite(node.size) && node.size >= 0 ? node.size : undefined;
}

export function modifiedTime(node: TreeNode) {
  const time = Date.parse(node.last_modified ?? '');
  return Number.isFinite(time) ? time : undefined;
}

export function formatFileSize(bytes: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const index = bytes < 1 ? 0 : Math.min(Math.floor(Math.log2(bytes) / 10), units.length - 1);
  return `${Number((bytes / 1024 ** index).toFixed(1))} ${units[index]}`;
}

export function fileTooltip(
  node: TreeNode,
  dateFormat: Intl.DateTimeFormat,
  labels: { size: string; created: string; modified: string }
): string {
  const lines = [node.path || node.name];
  const bytes = fileSize(node);
  const created = Date.parse(node.created ?? '');
  const modified = modifiedTime(node);
  if (bytes !== undefined) lines.push(`${labels.size}: ${formatFileSize(bytes)}`);
  if (Number.isFinite(created)) lines.push(`${labels.created}: ${dateFormat.format(created)}`);
  if (modified !== undefined) lines.push(`${labels.modified}: ${dateFormat.format(modified)}`);
  return lines.join('\n');
}

export function sortDirectoryItems(
  items: TreeNode[], key: ExplorerSortKey = 'name', descending = false,
  grouping: ExplorerGrouping = 'folders'
): TreeNode[] {
  const direction = descending ? -1 : 1;
  return [...items].sort((a, b) => {
    const group = Number(b.content_type === 'directory') - Number(a.content_type === 'directory');
    if (group && grouping !== 'mixed') return grouping === 'folders' ? group : -group;
    if (key !== 'name') {
      const value = key === 'size' ? fileSize : modifiedTime;
      const left = value(a);
      const right = value(b);
      if (left === undefined && right !== undefined) return 1;
      if (right === undefined && left !== undefined) return -1;
      if (left !== undefined && right !== undefined && left !== right) return direction * (left - right);
    }
    return direction * nameOrder.compare(a.name, b.name);
  });
}

export function normalizeContentItems(items: ContentItem[]): TreeNode[] {
  return sortDirectoryItems(items.map((item) => ({
    ...item,
    content_type: item.content_type ?? (item as JupyterContentItem).type,
    isExpanded: false,
    isLoading: false,
  })));
}
