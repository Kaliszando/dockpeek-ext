import { state } from './state.js';
import { updateFirstAndLastVisibleColumns } from './column-visibility.js';

export function updateFromDOM() {
  const items = document.querySelectorAll('#column-list .draggable');
  state.columnOrder.splice(0, state.columnOrder.length,
    ...Array.from(items).map(item => item.dataset.column));
}

export function reorderMenuItems() {
  const columnList = document.getElementById('column-list');
  const items = Array.from(columnList.children);

  items.sort((a, b) => {
    const aIndex = state.columnOrder.indexOf(a.dataset.column);
    const bIndex = state.columnOrder.indexOf(b.dataset.column);
    return aIndex - bIndex;
  });

  items.forEach(item => columnList.appendChild(item));
}

export function save() {
  localStorage.setItem('columnOrder', JSON.stringify(state.columnOrder));
}

export function load() {
  const saved = localStorage.getItem('columnOrder');
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) {
        state.columnOrder.splice(0, state.columnOrder.length, ...parsed);
      }
    } catch (error) {
      console.warn('Failed to load saved column order:', error);
    }
  }

  // Merge in columns added in newer versions, keeping any saved order.
  const defaults = ['name', 'stack', 'server', 'ports', 'ram', 'actions', 'traefik', 'image', 'tags', 'logs', 'status'];
  defaults.forEach((column, index) => {
    if (!state.columnOrder.includes(column)) {
      const nextColumn = defaults.slice(index + 1).find(item => state.columnOrder.includes(item));
      const insertAt = nextColumn ? state.columnOrder.indexOf(nextColumn) : state.columnOrder.length;
      state.columnOrder.splice(insertAt, 0, column);
    }
  });

  for (let i = state.columnOrder.length - 1; i >= 0; i--) {
    if (!defaults.includes(state.columnOrder[i])) {
      state.columnOrder.splice(i, 1);
    }
  }
}

export function updateTableOrder() {
  const thead = document.querySelector('#main-table thead tr');
  const headers = Array.from(thead.children);

  state.columnOrder.forEach(columnName => {
    const header = headers.find(h =>
      h.dataset.sortColumn === columnName ||
      h.classList.contains(`${columnName}-column`) ||
      h.classList.contains(`table-cell-${columnName}`)
    );
    if (header) thead.appendChild(header);
  });

  document.querySelectorAll('#container-rows tr').forEach(row => {
    const cells = Array.from(row.children);
    state.columnOrder.forEach(columnName => {
      const cell = cells.find(c =>
        c.classList.contains(`table-cell-${columnName}`) ||
        c.dataset.content === columnName ||
        (columnName === 'server' && c.classList.contains('server-column')) ||
        (columnName === 'traefik' && c.classList.contains('traefik-column'))
      );
      if (cell) row.appendChild(cell);
    });
  });

  updateFirstAndLastVisibleColumns();
}
