// Runs in <head> before the first paint, so reloading in dark mode never flashes white.
// Same rule as ui/lib/theme.svelte.ts, which takes over once the app loads.
(function () {
  var choice = localStorage.getItem('querydb.theme');
  var dark = choice === 'dark' || (choice !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
})();
