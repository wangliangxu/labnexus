import {
  fileTooltip,
  listExpandedDirectories,
  mergeDirectoryItems,
  normalizeContentItems,
  type TreeNode,
} from '../fileExplorerTree';
import type { ContentItem } from '../../../types/jupyter';

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

const rawItems = [
  {
    name: 'script.py',
    path: 'script.py',
    type: 'file',
    writable: true,
  },
  {
    name: 'notebooks',
    path: 'notebooks',
    type: 'directory',
    writable: true,
  },
  {
    name: 'analysis.ipynb',
    path: 'analysis.ipynb',
    content_type: 'notebook',
    writable: true,
  },
] as unknown as ContentItem[];

const items = normalizeContentItems(rawItems);

const dates = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'medium' });
const labels = { size: 'Size', created: 'Created', modified: 'Modified' };
const tooltipFile: TreeNode = {
  name: 'script.py', path: 'src/script.py', content_type: 'file', writable: true,
  size: 0, created: '2026-01-01T00:00:00Z', last_modified: '2026-01-02T12:34:56Z',
};
assert(
  fileTooltip(tooltipFile, dates, labels) === [
    tooltipFile.path, 'Size: 0 B', `Created: ${dates.format(Date.UTC(2026, 0, 1))}`,
    `Modified: ${dates.format(Date.UTC(2026, 0, 2, 12, 34, 56))}`,
  ].join('\n'),
  'tooltip preserves the path and shows zero size and both timestamps'
);
assert(
  fileTooltip({ ...items[0], size: 100, created: 'invalid' }, dates, labels) === items[0].path,
  'tooltip omits directory size and unavailable timestamps'
);

assert(items[0].name === 'notebooks', 'directories sort before files');
assert(
  items[0].content_type === 'directory',
  'Jupyter type is normalized to frontend content_type'
);
assert(items[1].name === 'analysis.ipynb', 'notebooks sort with files by name');
assert(items[1].content_type === 'notebook', 'existing content_type is preserved');
assert(items[2].name === 'script.py', 'files sort by name after directories');

function directory(path: string, children?: TreeNode[]): TreeNode {
  return {
    name: path.slice(path.lastIndexOf('/') + 1),
    path,
    content_type: 'directory',
    writable: true,
    isExpanded: children !== undefined,
    children,
  };
}

function file(path: string): TreeNode {
  return { name: path.slice(path.lastIndexOf('/') + 1), path, content_type: 'file', writable: true };
}

const open = directory('open', [directory('open/nested', [file('open/nested/old.py')])]);
const previous = [open, directory('closed'), directory('deleted', []), directory('replaced', [])];
const serverListings = new Map([
  ['', [directory('open'), directory('closed'), directory('new'), file('replaced')]],
  ['open', [directory('open/nested'), file('open/added.py')]],
  ['open/nested', [file('open/nested/new.py')]],
]);
const requested: string[] = [];
const listings = await listExpandedDirectories(previous, async (path) => {
  requested.push(path);
  const listing = serverListings.get(path);
  if (!listing) throw new Error(`Unexpected listing request: ${path}`);
  return listing;
});
assert(requested.join(',') === ',open,open/nested', 'refresh visits surviving expanded directories');

const refreshed = mergeDirectoryItems(previous, listings.get('')!, listings);
assert(refreshed[0].isExpanded, 'refresh keeps the top-level directory expanded');
assert(refreshed[0].children?.[0].isExpanded, 'refresh keeps the nested directory expanded');
assert(
  refreshed[0].children?.[0].children?.map((node) => node.name).join() === 'new.py',
  'refresh updates the contents of the nested directory'
);
assert(refreshed[0].children?.[1].name === 'added.py', 'refresh includes newly added files');
assert(!refreshed[1].isExpanded && !refreshed[2].isExpanded, 'closed and new directories stay collapsed');
assert(!refreshed.some((node) => node.path === 'deleted'), 'refresh removes deleted directories');
assert(!refreshed[3].children && !refreshed[3].isExpanded, 'files do not inherit directory state');

const collapsedDuringRefresh = [{ ...open, isExpanded: false }, ...previous.slice(1)];
const merged = mergeDirectoryItems(collapsedDuringRefresh, listings.get('')!, listings);
assert(!merged[0].isExpanded, 'refresh respects directory collapse while requests are pending');
