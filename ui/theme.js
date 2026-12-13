// Runs before the first paint, so the page never flashes the other theme: the stored choice, else dark.
try {
  document.documentElement.dataset.theme = localStorage.getItem('brain-theme') === 'light' ? 'light' : 'dark';
} catch {
  document.documentElement.dataset.theme = 'dark';
}
