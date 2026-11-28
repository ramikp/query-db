import './app.css';
import './lib/theme.svelte'; // sets data-theme before the first paint
import { mount } from 'svelte';
import App from './App.svelte';

mount(App, { target: document.getElementById('app')! });
