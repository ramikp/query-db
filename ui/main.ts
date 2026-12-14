import './app.css';
import './lib/theme.svelte'; // sets data-theme before the first paint
import { mount } from 'svelte';
import App from './App.svelte';

// No browser menu (Reload, Inspect…): the app draws its own where it has actions. Text fields keep theirs, for copy / paste.
document.addEventListener('contextmenu', (ev) => {
  if (!(ev.target instanceof Element && ev.target.closest('input, textarea, [contenteditable="true"]'))) ev.preventDefault();
});

mount(App, { target: document.getElementById('app')! });
