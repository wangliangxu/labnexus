import type { ContentItem, ContentType } from '../../types/jupyter';

type JupyterContentItem = ContentItem & {
  type?: ContentType;
};

export interface TreeNode extends ContentItem {
  children?: TreeNode[];
  isExpanded?: boolean;
  isLoading?: boolean;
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

export function normalizeContentItems(items: ContentItem[]): TreeNode[] {
  return items
    .map((item) => {
      const rawItem = item as JupyterContentItem;

      return {
        ...item,
        content_type: item.content_type ?? rawItem.type,
        isExpanded: false,
        isLoading: false,
      };
    })
    .sort((a, b) => {
      if (a.content_type === 'directory' && b.content_type !== 'directory') {
        return -1;
      }
      if (a.content_type !== 'directory' && b.content_type === 'directory') {
        return 1;
      }
      return a.name.localeCompare(b.name);
    });
}
