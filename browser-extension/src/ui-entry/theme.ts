import '../ui-styles/tokens.css';
import '../ui-styles/page-shell.css';

const preference = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const root = document.documentElement;
  root.dataset.theme = preference.matches ? 'dark' : 'light';
  root.style.colorScheme = root.dataset.theme;
}
applyTheme();
preference.addEventListener('change', applyTheme);
