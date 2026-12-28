<script lang="ts">
  import { openModal } from '../../lib/dialog';
  // Application settings: one dialog from the gear in any header (or ⌘,), with a section list on the left.
  import { getVersion } from '@tauri-apps/api/app';
  import { check, type Update } from '@tauri-apps/plugin-updater';
  import { relaunch } from '@tauri-apps/plugin-process';
  import { errMsg, isDesktop } from '../../lib/api';
  import { PARAM_FORMATS } from '../../lib/sql';
  import { ACCENTS, isHex, DENSITY, assistant, general, limits, NULL_TEXTS, resetGeneral, setGeneral, PAGE_SIZES, prefs, setAssistant, setKeepAlive, setPageSize, setQuerySecs, toggleRowNumbers } from '../../lib/prefs.svelte';
  import { settings, type SettingsTab } from '../../lib/settings.svelte';
  import AiSettings from '../workspace/AiSettings.svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/icons';
  import { setTheme, theme, type ThemeChoice } from '../../lib/theme.svelte';
  import { isMac } from '../../lib/platform';

  const TABS: { id: SettingsTab; label: string; icon: IconName; tint: string }[] = [
    { id: 'general', label: 'General', icon: 'settings', tint: '#8e8e93' },
    { id: 'data', label: 'Data Grid', icon: 'table', tint: '#0a84ff' },
    { id: 'editor', label: 'SQL Editor', icon: 'code', tint: '#ff9f0a' },
    { id: 'assistant', label: 'AI Agent', icon: 'sparkles', tint: '#bf5af2' },
    { id: 'about', label: 'About', icon: 'info', tint: '#32ade6' },
  ];
  const THEMES: [ThemeChoice, string][] = [['system', isMac ? 'Match macOS' : 'Match system'], ['light', 'Light'], ['dark', 'Dark']];
  const changed = $derived(theme.choice !== 'system' || general.accent !== 'default' || !general.confirmDanger || !general.checkUpdates || general.reopenLast);
  const tableChanged = $derived(prefs.rowNumbers || prefs.pageSize !== 50 || general.nullText !== 'NULL' || general.density !== 'comfortable' || general.wrap || !general.striped || general.mono || general.defaultView !== 'data' || general.copyAs !== 'tsv' || general.autoHideScroll || !general.exportPopup || general.estimateOn || !general.geomWkt);
  function resetTable() {
    if (prefs.rowNumbers) toggleRowNumbers();
    setPageSize(50);
    for (const [k, v] of [['nullText', 'NULL'], ['density', 'comfortable'], ['wrap', false], ['striped', true], ['mono', false], ['defaultView', 'data'], ['copyAs', 'tsv'], ['autoHideScroll', false], ['exportPopup', true], ['estimateOn', false], ['estimateRows', 1_000_000], ['geomWkt', true]] as const) setGeneral(k, v as never);
  }
  const EDITOR_DEFAULTS = { editorSize: 13.5, autoSave: true, upperKeywords: true, autoClose: true, suggest: true, completeKey: 'both', indentTabs: false, indentSize: 2, paramsOn: false, paramsInStrings: false, paramFormat: 'colon' } as const;
  const editorChanged = $derived(Object.entries(EDITOR_DEFAULTS).some(([k, v]) => general[k as keyof typeof EDITOR_DEFAULTS] !== v));
  function resetEditor() {
    for (const [k, v] of Object.entries(EDITOR_DEFAULTS)) setGeneral(k as keyof typeof EDITOR_DEFAULTS, v as never);
  }
  const title = $derived(TABS.find((t) => t.id === settings.tab)!.label);

  let dialog = $state<HTMLDialogElement>();
  let tools = $state<HTMLElement>(); // the header's right side: the AI Agent page puts Save and Reset here
  $effect(() => {
    openModal(dialog);
  });

  let version = $state('');
  if (isDesktop) getVersion().then((v) => (version = v), () => {});

  // Looked for when asked, not at start-up (the start screen already does that).
  let update = $state.raw<Update | null>(null); // raw: a proxy would break the plugin object's private fields
  let phase = $state<'idle' | 'checking' | 'latest' | 'installing'>('idle');
  let note = $state('');

  async function look() {
    phase = 'checking';
    note = '';
    try {
      update = await check();
      phase = update ? 'idle' : 'latest';
    } catch (e) {
      note = `Couldn't check: ${errMsg(e)}`;
      phase = 'idle';
    }
  }

  // About checks once when first shown, so it opens with an answer
  let asked = false;
  $effect(() => {
    if (settings.tab === 'about' && !asked && isDesktop) {
      asked = true;
      void look();
    }
  });

  async function install() {
    if (!update) return;
    phase = 'installing';
    note = '';
    try {
      await update.downloadAndInstall();
      await relaunch();
    } catch (e) {
      note = `Update failed: ${errMsg(e)}`;
      phase = 'idle';
    }
  }
</script>

<dialog bind:this={dialog} autofocus tabindex="-1" aria-label="Settings" onclose={() => (settings.open = false)} onclick={(ev) => { if (ev.target === dialog) dialog?.close(); }}>
  <nav aria-label="Settings sections">
    {#each TABS as t (t.id)}
      <button class:on={settings.tab === t.id} aria-current={settings.tab === t.id ? 'page' : undefined} onclick={() => (settings.tab = t.id)}>
        <span class="tile" style:--tint={t.tint}><Icon name={t.icon} size={13} stroke={2} /></span>{t.label}
      </button>
    {/each}
  </nav>

  <div class="pane">
    <header><h3>{settings.tab === 'about' ? '' : title}</h3><span class="tools" bind:this={tools}></span><button class="x" aria-label="Close settings" onclick={() => dialog?.close()}><Icon name="close" stroke={2.2} /></button></header>
    <div class="content" class:flush={settings.tab === 'assistant'} class:mid={settings.tab === 'about'}>
      {#if settings.tab === 'general'}
        <h4>Appearance</h4>
        <div class="themes" role="radiogroup" aria-label="Theme">
          {#each THEMES as [v, name] (v)}
            <button class="theme" role="radio" aria-checked={theme.choice === v} class:on={theme.choice === v} onclick={() => setTheme(v)}>
              <span class="prev {v}">
                <span class="win l"><u></u><u></u><u></u><i></i><b></b><b></b><b class="a"></b></span>
                <span class="win d"><u></u><u></u><u></u><i></i><b></b><b></b><b class="a"></b></span>
              </span>
              <span class="lbl">{name}{#if theme.choice === v}<span class="tick"><Icon name="check" size={11} stroke={3} /></span>{/if}</span>
            </button>
          {/each}
        </div>
        <div class="card">
          <div class="row"><span>Accent color</span>
            <span class="swatches" role="radiogroup" aria-label="Accent color">{#each ACCENTS as [n, c] (n)}
              <button class="sw" class:on={general.accent === n} role="radio" aria-checked={general.accent === n} aria-label={n} title={n} style:--c={c || 'var(--text)'} onclick={() => setGeneral('accent', n)}></button>{/each}
              <label class="sw custom" class:on={isHex(general.accent)} style:--c={isHex(general.accent) ? general.accent : 'transparent'} title="Custom color">
                <input type="color" aria-label="Custom accent color" value={isHex(general.accent) ? general.accent : '#0a84ff'} oninput={(ev) => setGeneral('accent', ev.currentTarget.value)} />
              </label></span>
          </div>
        </div>
        <h4>Startup</h4>
        <div class="card">
          <label class="row"><span>Check for updates at launch<small>Shows a banner on the start screen</small></span>
            <input type="checkbox" role="switch" class="switch" checked={general.checkUpdates} onchange={(ev) => setGeneral('checkUpdates', ev.currentTarget.checked)} /></label>
          <label class="row"><span>Reopen last connection<small>Skips the start screen</small></span>
            <input type="checkbox" role="switch" class="switch" checked={general.reopenLast} onchange={(ev) => setGeneral('reopenLast', ev.currentTarget.checked)} /></label>
        </div>
        <h4>Queries</h4>
        <div class="card">
          <label class="row"><span>Confirm risky statements<small>Asks before DROP, TRUNCATE, or DELETE / UPDATE without WHERE</small></span>
            <input type="checkbox" role="switch" class="switch" checked={general.confirmDanger} onchange={(ev) => setGeneral('confirmDanger', ev.currentTarget.checked)} /></label>
        </div>
        <h4>Connections</h4>
        <div class="card">
          <label class="row"><span>Query timeout<small>0 means no limit</small></span>
            <span class="unit"><input type="number" min="0" max="86400" step="1" value={limits.querySecs} onchange={(ev) => { setQuerySecs(ev.currentTarget.valueAsNumber); ev.currentTarget.value = String(limits.querySecs); }} />seconds</span>
          </label>
          <label class="row"><span>Keep connection alive<small>Pings open servers every 30 seconds</small></span>
            <input type="checkbox" role="switch" class="switch" checked={limits.keepAlive} onchange={(ev) => setKeepAlive(ev.currentTarget.checked)} /></label>
        </div>
        <button class="resetlink" disabled={!changed} onclick={() => { resetGeneral(); setTheme('system'); }}>Reset general settings</button>
      {:else if settings.tab === 'data'}
        <h4>Preview</h4>
        <div class="gprev" aria-hidden="true">
          <table>
            <thead><tr>{#if prefs.rowNumbers}<th class="n"></th>{/if}<th>id</th><th>name</th><th>email</th></tr></thead>
            <tbody>
              <tr>{#if prefs.rowNumbers}<td class="n">1</td>{/if}<td>1</td><td>Ada</td><td>ada@example.com</td></tr>
              <tr>{#if prefs.rowNumbers}<td class="n">2</td>{/if}<td>2</td><td>Linus</td><td class="nul">{general.nullText}</td></tr>
              <tr>{#if prefs.rowNumbers}<td class="n">3</td>{/if}<td>3</td><td>Grace</td><td>grace@example.com</td></tr>
            </tbody>
          </table>
        </div>
        <h4>Data grid</h4>
        <div class="card">
          <label class="row"><span>Row numbers<small>A numbered first column in the grid</small></span><input type="checkbox" role="switch" class="switch" checked={prefs.rowNumbers} onchange={toggleRowNumbers} /></label>
          <div class="row"><span>Rows per page<small>How many rows a table loads at a time</small></span>
            <span class="seg" role="radiogroup" aria-label="Rows per page">{#each PAGE_SIZES as n (n)}<button role="radio" aria-checked={prefs.pageSize === n} class:on={prefs.pageSize === n} onclick={() => setPageSize(n)}>{n}</button>{/each}</span>
          </div>
          <div class="row"><span>Row height</span>
            <span class="seg" role="radiogroup" aria-label="Row height">{#each Object.keys(DENSITY) as d (d)}<button role="radio" aria-checked={general.density === d} class:on={general.density === d} onclick={() => setGeneral('density', d)}>{d[0].toUpperCase() + d.slice(1)}</button>{/each}</span>
          </div>
          <label class="row"><span>Wrap long values<small>Otherwise they end in …</small></span><input type="checkbox" role="switch" class="switch" checked={general.wrap} onchange={(ev) => setGeneral('wrap', ev.currentTarget.checked)} /></label>
          <label class="row"><span>Striped rows</span><input type="checkbox" role="switch" class="switch" checked={general.striped} onchange={(ev) => setGeneral('striped', ev.currentTarget.checked)} /></label>
          <label class="row"><span>Monospace values<small>Code font in cells, for IDs and hashes</small></span><input type="checkbox" role="switch" class="switch" checked={general.mono} onchange={(ev) => setGeneral('mono', ev.currentTarget.checked)} /></label>
          <div class="row"><span>Show NULL as<small>How empty values appear in cells</small></span>
            <span class="seg" role="radiogroup" aria-label="Show NULL as">{#each NULL_TEXTS as t (t)}<button role="radio" aria-checked={general.nullText === t} class:on={general.nullText === t} onclick={() => setGeneral('nullText', t)}>{t || 'Blank'}</button>{/each}</span>
          </div>
        </div>
        <h4>Tables</h4>
        <div class="card">
          <div class="row"><span>Open tables on<small>The view a table starts in</small></span>
            <span class="seg" role="radiogroup" aria-label="Open tables on">{#each [['data', 'Data'], ['structure', 'Structure'], ['ddl', 'DDL']] as [v, n] (v)}<button role="radio" aria-checked={general.defaultView === v} class:on={general.defaultView === v} onclick={() => setGeneral('defaultView', v)}>{n}</button>{/each}</span>
          </div>
          <div class="row"><span>Estimate row count<small>Big tables show the database's estimate instead of counting (Postgres, MySQL)</small></span>
            <span class="unit">{#if general.estimateOn}above<input type="number" min="1" step="1000" value={general.estimateRows} onchange={(ev) => { const n = Math.floor(ev.currentTarget.valueAsNumber); setGeneral('estimateRows', n > 0 ? n : 1_000_000); ev.currentTarget.value = String(general.estimateRows); }} />rows{/if}
              <input type="checkbox" role="switch" class="switch" aria-label="Estimate row count" checked={general.estimateOn} onchange={(ev) => setGeneral('estimateOn', ev.currentTarget.checked)} /></span>
          </div>
          <label class="row"><span>PostGIS geometry as WKT<small>Shows geometry columns as readable text in a table's Data view</small></span><input type="checkbox" role="switch" class="switch" checked={general.geomWkt} onchange={(ev) => setGeneral('geomWkt', ev.currentTarget.checked)} /></label>
          <label class="row"><span>Auto hide scrollers<small>Scrollbars show only while pointing at them</small></span><input type="checkbox" role="switch" class="switch" checked={general.autoHideScroll} onchange={(ev) => setGeneral('autoHideScroll', ev.currentTarget.checked)} /></label>
          <label class="row"><span>Offer to show exported files<small>Asks to open the folder after an export</small></span><input type="checkbox" role="switch" class="switch" checked={general.exportPopup} onchange={(ev) => setGeneral('exportPopup', ev.currentTarget.checked)} /></label>
          <div class="row"><span>Copy row as<small>Right-click a cell, then Copy row</small></span>
            <span class="seg" role="radiogroup" aria-label="Copy row as">{#each [['tsv', 'Tabs'], ['csv', 'CSV'], ['md', 'Markdown']] as [v, n] (v)}<button role="radio" aria-checked={general.copyAs === v} class:on={general.copyAs === v} onclick={() => setGeneral('copyAs', v)}>{n}</button>{/each}</span>
          </div>
        </div>
        <button class="resetlink" disabled={!tableChanged} onclick={resetTable}>Reset data grid settings</button>
      {:else if settings.tab === 'editor'}
        <h4>SQL editor</h4>
        <div class="card">
          <label class="row"><span>Font size</span>
            <span class="unit"><input type="range" min="11" max="18" step="0.5" value={general.editorSize} oninput={(ev) => setGeneral('editorSize', +ev.currentTarget.value)} />{general.editorSize}px</span>
          </label>
          <label class="row"><span>Auto save queries<small>Keeps your query tabs and brings them back next time (turn off to leave nothing stored)</small></span><input type="checkbox" role="switch" class="switch" checked={general.autoSave} onchange={(ev) => setGeneral('autoSave', ev.currentTarget.checked)} /></label>
          <label class="row"><span>Uppercase keywords<small>select␣ becomes SELECT␣ as you type</small></span><input type="checkbox" role="switch" class="switch" checked={general.upperKeywords} onchange={(ev) => setGeneral('upperKeywords', ev.currentTarget.checked)} /></label>
          <label class="row"><span>Close brackets and quotes<small>Typing ( or &quot; adds the matching one</small></span><input type="checkbox" role="switch" class="switch" checked={general.autoClose} onchange={(ev) => setGeneral('autoClose', ev.currentTarget.checked)} /></label>
          <label class="row"><span>Suggest while typing<small>Tables, columns and keywords</small></span><input type="checkbox" role="switch" class="switch" checked={general.suggest} onchange={(ev) => setGeneral('suggest', ev.currentTarget.checked)} /></label>
          <div class="row"><span>Accept suggestion with</span>
            <span class="seg" role="radiogroup" aria-label="Accept suggestion with">{#each [['both', 'Enter or Tab'], ['tab', 'Tab'], ['enter', 'Enter']] as [v, n] (v)}<button role="radio" aria-checked={general.completeKey === v} class:on={general.completeKey === v} onclick={() => setGeneral('completeKey', v as never)}>{n}</button>{/each}</span>
          </div>
        </div>
        <h4>Indentation</h4>
        <div class="card">
          <div class="row"><span>Indent with<small>Tab key and Beautify</small></span>
            <span class="seg" role="radiogroup" aria-label="Indent with">{#each [[false, 'Spaces'], [true, 'Tabs']] as [v, n] (v)}<button role="radio" aria-checked={general.indentTabs === (v as unknown as boolean)} class:on={general.indentTabs === (v as unknown as boolean)} onclick={() => setGeneral('indentTabs', v as never)}>{n}</button>{/each}</span>
          </div>
          <div class="row"><span>Indent width</span>
            <span class="seg" role="radiogroup" aria-label="Indent width">{#each [[2, '2'], [4, '4'], [8, '8']] as [v, n] (v)}<button role="radio" aria-checked={general.indentSize === v} class:on={general.indentSize === v} onclick={() => setGeneral('indentSize', v as never)}>{n}</button>{/each}</span>
          </div>
        </div>
        <h4>Query params</h4>
        <div class="card">
          <label class="row"><span>Enable query params<small>Asks for values when a query has variables</small></span><input type="checkbox" role="switch" class="switch" checked={general.paramsOn} onchange={(ev) => setGeneral('paramsOn', ev.currentTarget.checked)} /></label>
          {#if general.paramsOn}
            <label class="row"><span>Look inside quoted strings<small>Fills variables in 'text like :this' too</small></span><input type="checkbox" role="switch" class="switch" checked={general.paramsInStrings} onchange={(ev) => setGeneral('paramsInStrings', ev.currentTarget.checked)} /></label>
            <div class="row"><span>Variable format</span>
              <span class="seg" role="radiogroup" aria-label="Variable format">{#each PARAM_FORMATS as [v, n] (v)}<button role="radio" aria-checked={general.paramFormat === v} class:on={general.paramFormat === v} onclick={() => setGeneral('paramFormat', v)}>{n}</button>{/each}</span>
            </div>
            <div class="row"><span>Example</span><code class="mono ex">SELECT * FROM users WHERE id = {PARAM_FORMATS.find((f) => f[0] === general.paramFormat)?.[2]}</code></div>
          {/if}
        </div>
        <button class="resetlink" disabled={!editorChanged} onclick={resetEditor}>Reset SQL editor settings</button>
      {:else if settings.tab === 'assistant'}
        <div class="lead"><div class="card"><label class="row"><span>Enable AI Agent<small>Adds the AI Agent panel to the workspace, and Fix with AI on query errors</small></span>
          <input type="checkbox" role="switch" class="switch" checked={assistant.on} onchange={(ev) => setAssistant(ev.currentTarget.checked)} /></label></div></div>
        {#if assistant.on}<AiSettings header host={tools} />{/if}
      {:else}
        <div class="about">
          <img src="/icon.png" width="84" height="84" alt="" />
          <h2>QueryDB</h2>
          <p class="ver">Browse, query and edit your data</p>
          <p class="stat" class:ok={phase === 'latest'} role="status">
            {#if update}Version {update.version} is available
            {:else if phase === 'latest'}<Icon name="check" size={14} stroke={2.4} />You're up to date
            {:else if phase === 'checking'}Checking for updates…
            {:else if note}<span class="err">{note}</span>
            {/if}
          </p>
          {#if update}
            <button class="btn primary" disabled={phase === 'installing'} onclick={install}>{phase === 'installing' ? 'Updating…' : 'Update now'}</button>
          {:else}
            <button class="btn" disabled={phase === 'checking' || !isDesktop} onclick={look}>Check for updates</button>
          {/if}
        </div>
        <ul class="info" aria-label="About">
          <li><span>Website</span><a href="https://github.com/ramikp/query-db" target="_blank" rel="noreferrer">github.com/ramikp/query-db</a></li>
          <li><span>Report an issue</span><a href="https://github.com/ramikp/query-db/issues" target="_blank" rel="noreferrer">GitHub</a></li>
          {#if version}<li><span>Version</span><a href="https://github.com/ramikp/query-db/releases/tag/v{version}" target="_blank" rel="noreferrer">{version}</a></li>{/if}
        </ul>
      {/if}
    </div>
  </div>
</dialog>

<style>
  dialog { width: min(1080px, calc(100vw - 64px)); height: min(780px, calc(100vh - 64px)); padding: 0; overflow: hidden; border: 1px solid var(--border); border-radius: 18px; background: var(--surface); color: var(--text); box-shadow: 0 30px 80px -20px rgba(0, 0, 0, 0.5); animation: pop 0.16s ease-out; }
  dialog[open] { display: flex; }
  dialog:focus { outline: none; }
  dialog::backdrop { background: rgba(10, 12, 20, 0.35); backdrop-filter: blur(2px); }
  nav { flex: none; width: 224px; display: flex; flex-direction: column; gap: 2px; padding: 18px 10px; border-right: 1px solid var(--border-soft); background: var(--sunken); }
  nav button { display: flex; align-items: center; gap: 10px; height: 34px; padding: 0 8px; border: 0; border-radius: 9px; background: none; color: var(--text); font: inherit; font-size: 13.5px; text-align: left; cursor: pointer; }
  nav button:hover, nav button.on { background: var(--hover); }
  nav button.on { font-weight: 500; }
  .tile { flex: none; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 6px; background: var(--tint); color: #fff; }
  .pane { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  header { flex: none; display: flex; align-items: center; justify-content: space-between; padding: 14px 18px 8px 24px; }
  h3 { flex: 1; margin: 0; font-size: 15px; font-weight: 600; }
  .tools { display: flex; align-items: center; gap: 8px; margin-right: 8px; }
  .x { display: grid; place-items: center; width: 30px; height: 30px; border: 0; border-radius: 999px; background: none; color: var(--text-3); cursor: pointer; }
  .x:hover { background: var(--hover); color: var(--text); }
  .content { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; padding: 6px 24px 24px; }
  .content.flush { gap: 0; padding: 0; overflow: hidden; }
  .lead { flex: none; padding: 6px 24px 12px; }
  h4 { margin: 18px 0 0 4px; color: var(--text-3); font-size: 11.5px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }
  .themes { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
  .theme { display: flex; flex-direction: column; gap: 8px; padding: 8px; border: 1px solid var(--border-soft); border-radius: 14px; background: var(--sunken); color: var(--text); font: inherit; font-size: 13px; cursor: pointer; transition: border-color 0.15s, box-shadow 0.15s; }
  .theme:hover { border-color: var(--border); }
  .theme.on { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); font-weight: 500; }
  .theme { align-items: stretch; text-align: left; }
  .theme:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .swatches { display: flex; gap: 8px; }
  .sw { width: 20px; height: 20px; padding: 0; border: 2px solid var(--sunken); border-radius: 50%; background: var(--c); box-shadow: 0 0 0 1px var(--border); cursor: pointer; }
  .sw.custom { position: relative; overflow: hidden; border: 0; background: conic-gradient(#ff3b30, #ff9f0a, #ffd60a, #30d158, #0a84ff, #bf5af2, #ff3b30); }
  .sw.custom.on { background: var(--c); }
  .sw.custom input { position: absolute; inset: -6px; width: 40px; height: 40px; padding: 0; border: 0; opacity: 0; cursor: pointer; }
  .sw.on { box-shadow: 0 0 0 2px var(--c); }
  .sw:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
  input[type='range'] { width: 130px; }
  .seg { display: inline-flex; gap: 2px; padding: 3px; border-radius: 999px; background: var(--hover); }
  .seg button { min-width: 38px; height: 26px; padding: 0 12px; border: 0; border-radius: 999px; background: none; color: var(--text-2); font: inherit; font-size: 12.5px; font-variant-numeric: tabular-nums; cursor: pointer; }
  .seg button.on { background: var(--surface); color: var(--text); font-weight: 500; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15); }
  .seg button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .gprev { flex: none; overflow: hidden; border: 1px solid var(--border-soft); border-radius: 12px; background: var(--surface); }
  .gprev table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  .gprev th, .gprev td { height: var(--grid-row, 33px); padding: 0 12px; border-bottom: 1px solid var(--border-soft); text-align: left; white-space: nowrap; }
  .gprev tbody tr:nth-child(even) td { background: var(--stripe, var(--row-alt)); }
  :global(html[data-mono='1']) .gprev td { font-family: "SF Mono", ui-monospace, Menlo, monospace; font-size: 12px; }
  .gprev th { background: var(--sunken); color: var(--text-2); font-weight: 500; }
  .gprev tr:last-child td { border-bottom: 0; }
  .gprev .n { width: 1%; color: var(--text-3); text-align: right; }
  .gprev .nul { color: var(--text-3); font-style: italic; }
  .ex { color: var(--text-3); font-size: 12px; }
  .resetlink { align-self: center; margin-top: 14px; padding: 6px 10px; border: 0; border-radius: 8px; background: none; color: var(--danger); font: inherit; font-size: 12.5px; cursor: pointer; }
  .resetlink:hover:not(:disabled) { background: color-mix(in srgb, var(--danger) 10%, transparent); }
  .resetlink:disabled { opacity: 0.4; cursor: default; }
  .resetlink:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .lbl { padding: 0 2px 2px; }
  .prev { position: relative; display: block; height: 84px; border-radius: 9px; overflow: hidden; background: #fff; }
  .win { position: absolute; inset: 0; display: grid; grid-template-columns: 24% 1fr; grid-template-rows: 14px 1fr 1fr 1fr; gap: 5px 6px; padding: 0 8px 8px; background: var(--w); --w: #f7f7f8; --s: #e8e9ed; --l: #d3d6dd; }
  .win.d { --w: #1b1c21; --s: #2a2c33; --l: #3b3e48; }
  .prev.light .d, .prev.dark .l { display: none; }
  .prev.system .d { clip-path: inset(0 0 0 50%); }
  .win u { grid-row: 1; grid-column: 1; align-self: center; width: 5px; height: 5px; border-radius: 50%; background: var(--l); }
  .win u:nth-child(2) { margin-left: 8px; } .win u:nth-child(3) { margin-left: 16px; }
  .win i { grid-row: 2 / 5; grid-column: 1; border-radius: 4px; background: var(--s); }
  .win b { grid-column: 2; border-radius: 4px; background: var(--l); }
  .win b.a { background: var(--accent); opacity: 0.85; }
  .tick { display: inline-grid; place-items: center; width: 16px; height: 16px; margin-left: 6px; border-radius: 50%; background: var(--accent); color: var(--on-accent); vertical-align: -3px; }
  h4:first-child { margin-top: 0; }
  .card { flex: none; border: 1px solid var(--border-soft); border-radius: 14px; background: var(--sunken); }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 44px; margin: 0 16px; font-size: 13.5px; }
  .row > span:first-child { display: flex; flex-direction: column; gap: 1px; padding: 8px 0; }
  .unit { display: flex; align-items: center; gap: 8px; color: var(--text-3); font-size: 13px; }
  input[type='number'] { box-sizing: border-box; width: 96px; height: 32px; padding: 0 14px; border: 1px solid transparent; border-radius: 999px; background: var(--hover); color: var(--text); font: inherit; font-size: 13px; text-align: right; appearance: textfield; transition: border-color 0.15s, background 0.15s; }
  input[type='number']:hover { border-color: var(--border); }
  input[type='number']:focus { outline: none; border-color: var(--accent); background: var(--surface); }
  input[type='number']::-webkit-inner-spin-button { display: none; }
  input[type='range'] { appearance: none; height: 6px; border-radius: 999px; background: var(--hover); }
  input[type='range']::-webkit-slider-thumb { appearance: none; width: 18px; height: 18px; border: 0; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 3px var(--sunken), 0 1px 3px rgba(0, 0, 0, 0.3); cursor: pointer; }
  .row + .row { border-top: 1px solid var(--border-soft); }
  small { color: var(--text-3); font-size: 12.5px; }
  .switch { appearance: none; flex: none; position: relative; width: 38px; height: 22px; margin: 0; border-radius: 999px; background: var(--border); cursor: pointer; transition: background 0.15s; }
  .switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 18px; height: 18px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25); transition: transform 0.15s; }
  .switch:checked { background: var(--accent); }
  .switch:checked::after { transform: translateX(16px); background: var(--on-accent); }
  .switch:focus-visible, nav button:focus-visible, .x:focus-visible, .btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .about { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 28px 0 22px; text-align: center; }
  .about img { margin-bottom: 10px; border-radius: 20px; }
  .about h2 { margin: 0; font-size: 22px; font-weight: 650; letter-spacing: -0.02em; }
  .ver { margin: 0; color: var(--text-3); font-size: 13px; }
  .stat { display: flex; align-items: center; justify-content: center; gap: 6px; min-height: 20px; margin: 14px 0 10px; color: var(--text-2); font-size: 13px; }
  .stat.ok { color: var(--ok); }
  .stat .err { color: var(--danger); }
  .content.mid { justify-content: center; padding-bottom: 60px; }
  .info { align-self: center; width: 100%; max-width: 420px; margin: 8px 0 0; padding: 0; list-style: none; }
  .info li { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 40px; border-top: 1px solid var(--border-soft); font-size: 13px; }
  .info li:last-child { border-bottom: 1px solid var(--border-soft); }
  .info span { color: var(--text-2); }
  .info a { color: #3b9cff; text-decoration: none; }
  .info a:hover { text-decoration: underline; }
  .info a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 3px; }
  .btn { flex: none; height: 30px; padding: 0 14px; border: 0; border-radius: 8px; background: var(--hover); color: var(--text); font: inherit; font-size: 13px; cursor: pointer; }
  .btn:hover:not(:disabled) { filter: brightness(1.1); }
  .btn.primary { background: var(--accent); color: var(--on-accent); font-weight: 500; }
  .btn:disabled { opacity: 0.55; cursor: default; }
  @keyframes pop { from { opacity: 0; transform: translateY(6px) scale(0.98); } }
  @media (prefers-reduced-motion: reduce) { dialog { animation: none; } }
  @media (max-width: 680px) { nav { width: 58px; } nav button { justify-content: center; font-size: 0; gap: 0; } }
</style>
