<script lang="ts">
  // The AI panel, docked like History: saved conversations, asking in plain words, and explain / optimize / fix
  // for the current query. Queries in replies go to the editor, or run here when you press Run.
  import { ai, chats, deleteChat, files, openChat, prepare, removeServer, resetAll, saveSettings, selectChat, send, stopRun, target, togglePin, useServer, type Action, type Server } from '../../lib/ai.svelte';
  import { untrack } from 'svelte';
  import { newest, type Chat, type Step } from '../../lib/ai-chats';
  import { canRun, format, parts } from '../../lib/ai';
  import { save as saveDialog } from '@tauri-apps/plugin-dialog';
  import { api, errMsg, toCsv, type Page } from '../../lib/api';
  import { fileName, isFile } from '../../lib/kinds';
  import { exportName, highlight } from '../../lib/sql';
  import { ws } from '../../lib/workspace.svelte';
  import { storeError } from '../../lib/store';
  import Icon from '../icons/Icon.svelte';
  import Modal from '../shared/Modal.svelte';

  // Any OpenAI-compatible server works (Custom); these are just the addresses nobody should have to look up.
  const isLocal = (u: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/.test(u);
  const SERVERS = [
    { name: 'Ollama', url: 'http://localhost:11434/v1' },
    { name: 'LM Studio', url: 'http://localhost:1234/v1' },
    { name: 'OpenAI', url: 'https://api.openai.com/v1' },
    { name: 'Anthropic', url: 'https://api.anthropic.com/v1' },
    { name: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai' },
    { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1' },
    { name: 'Groq', url: 'https://api.groq.com/openai/v1' },
    { name: 'Mistral', url: 'https://api.mistral.ai/v1' },
    { name: 'DeepSeek', url: 'https://api.deepseek.com/v1' },
    { name: 'xAI', url: 'https://api.x.ai/v1' },
    { name: 'Together', url: 'https://api.together.xyz/v1' },
  ];
  const GROUPS = [
    { title: 'On this computer', note: 'No key needed', servers: SERVERS.filter((v) => isLocal(v.url)) },
    { title: 'Cloud', note: 'With your API key', servers: SERVERS.filter((v) => !isLocal(v.url)) },
  ];
  const SUGGESTIONS = ['Summarize what this database stores', 'How are the tables related?', 'Write a query for the 10 newest records'];

  const chat = $derived(openChat());
  // Saved conversations: the pinned ones, then the rest, newest first.
  const groups = $derived.by(() => {
    const all = newest(chats());
    return [
      { name: 'Pinned', items: all.filter((c) => c.pinned) },
      { name: 'Recents', items: all.filter((c) => !c.pinned) },
    ].filter((g) => g.items.length);
  });
  const count = $derived(ws.objs.filter((o) => o.kind !== 'function').length);
  const local = $derived(isLocal(ai.url));
  const sql = $derived(target());
  const saved = (u: string) => ai.servers.find((s) => s.url === u.trim());
  const serverName = (u: string) => SERVERS.find((v) => v.url === u)?.name ?? u.replace(/^\w+:\/\/([^/]+).*/, '$1');

  let draft = $state('');
  let listing = $state(false); // the conversation list instead of the messages
  let setup = $state(false);
  let url = $state(ai.url);
  let model = $state(ai.model);
  let key = $state('');
  let rows = $state(ai.rows);
  let note = $state('');
  const isPreset = (u: string) => SERVERS.some((v) => v.url === u);
  let custom = $state(!isPreset(ai.url)); // "Custom server" stays custom whatever is typed, so no field vanishes
  const provider = $derived(custom ? undefined : SERVERS.find((v) => v.url === url)); // of the form being filled
  // Known local servers need no key; a custom one, on this computer or not, may.
  const keyed = $derived(!provider || !isLocal(url));
  let copied = $state('');
  // Results of queries run from a reply, by query text. `sure`: a write is waiting for a second click.
  let runs = $state<Record<string, { busy?: boolean; sure?: boolean; err?: string; note?: string; page?: Page }>>({});
  const READS = /^\s*(select|with|show|explain|describe|desc|pragma|values)\b/i; // ponytail: a guess; the core's read-only lock is the real guard
  // Replies from before tool calling have no list of files, so an "export / download" question is how we tell. The CSV
  // itself waits in memory (ai.svelte.ts) until you press Download.
  const WANTS_FILE = /\b(export|download|csv)\b/i;
  async function download(text: string) {
    const f = files[text];
    if (!f?.csv) return;
    try {
      const path = await saveDialog({ title: 'Save CSV', defaultPath: `${exportName(text, ws.dbName ?? ws.conn.name)}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }] });
      if (!path) return;
      await api.saveText(path, f.csv);
      f.saved = fileName(path);
      f.err = '';
    } catch (e) {
      f.err = `Save failed: ${errMsg(e)}`;
    }
  }
  // Saves every row of the query, not just the 100 shown, so it runs again without a limit.
  async function exportCsv(text: string) {
    const r = runs[text];
    if (!r || r.busy) return;
    try {
      const path = await saveDialog({ title: 'Export to CSV', defaultPath: `${exportName(text, ws.dbName ?? ws.conn.name)}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }] });
      if (!path) return;
      r.busy = true;
      const { grid } = await api.runQuery(text, 0);
      await api.saveText(path, toCsv(grid));
      r.note = `Exported ${grid.rows.length.toLocaleString()} rows to ${fileName(path)}`;
    } catch (e) {
      r.err = `Export failed: ${errMsg(e)}`;
    }
    r.busy = false;
  }
  async function exec(text: string) {
    runs[text] ??= {};
    const r = runs[text]; // the reactive proxy; `??=` itself yields the raw object
    if (r.busy) return;
    if (!READS.test(text) && !r.sure) { r.sure = true; return; }
    r.busy = true; r.sure = false; r.err = r.note = ''; // the old table stays up while it reloads
    const hist = ws.hist; // the connection it ran on
    try {
      r.page = await api.runQuery(text, 100);
      const n = r.page.grid.affected;
      hist.remember(text, true, n ? `${n} row${n === 1 ? '' : 's'} affected` : 'Done', r.page.ms, 'Assistant');
    } catch (e) {
      r.err = errMsg(e);
      hist.remember(text, false, r.err.split('\n')[0], undefined, 'Assistant');
    }
    r.busy = false;
  }
  let deleting = $state<Chat | null>(null); // waiting for the confirmation
  let resetting = $state(false); // same, for Reset all
  let removing = $state<Server | null>(null); // same, for one saved server
  let list = $state<HTMLDivElement>();
  let models = $state<string[]>([]); // what the server in the form offers; empty: type the name
  let checking = $state(false);
  let checked = 0; // only the latest request's answer is kept

  async function loadModels() {
    const n = ++checked;
    models = [];
    note = '';
    // a cloud server can't be asked without a key, typed now or saved for this address
    if (!setup || !url.trim() || (!isLocal(url) && !key.trim() && !saved(url))) return void (checking = false);
    checking = true;
    try {
      const found = await api.aiModels(url.trim(), key.trim());
      if (n === checked) models = found;
    } catch (e) {
      if (n === checked) note = errMsg(e);
    } finally {
      if (n === checked) checking = false;
    }
  }
  // Ask when the form opens or the provider changes; typing a key or address asks on leaving the field.
  $effect(() => {
    setup;
    provider;
    untrack(loadModels);
  });
  let box = $state<HTMLTextAreaElement>();

  $effect(() => {
    chat?.msgs.length;
    ai.busy;
    ai.err;
    if (!listing) list?.scrollTo(0, list.scrollHeight);
  });

  // One request answers, so what the model is doing can't be seen: after the real steps, these move on by time
  // and stay on the last.
  const WAITING = ['Thinking', 'Matching your question to the tables', 'Selecting columns', 'Writing the answer'];
  let phase = $state(0);
  $effect(() => {
    phase = 0;
    if (!ai.busy) return;
    const timer = setInterval(() => (phase = Math.min(phase + 1, WAITING.length - 1)), 2500);
    return () => clearInterval(timer);
  });

  // A question sent from outside the panel (Fix with AI) must not land behind settings or the list.
  $effect(() => { if (ai.busy) setup = listing = false; });

  // The question box grows with its text.
  $effect(() => {
    draft;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, 160)}px`;
  });

  function open(id: string) {
    selectChat(id);
    listing = setup = false;
    box?.focus();
  }

  /** Puts a server in the form: a saved one with its model, or a blank one. */
  function edit(u: string) {
    url = u;
    custom = !isPreset(u);
    model = saved(u)?.model ?? '';
    key = note = '';
    void loadModels(); // two custom servers don't change `provider`, so the effect wouldn't ask
  }

  function choose(u: string) {
    useServer(u);
    edit(u);
  }

  async function remove(u: string) {
    await removeServer(u);
    edit(ai.url);
    if (!ai.model) setup = false; // none left: back to the connect screen
  }

  async function reset() {
    await resetAll(SERVERS.map((v) => v.url));
    url = ai.url;
    custom = !isPreset(url);
    model = key = note = draft = '';
    rows = true;
    setup = listing = ai.full = false;
  }

  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    copied = text;
    setTimeout(() => (copied = ''), 1500);
  }

  async function save(ev: SubmitEvent) {
    ev.preventDefault();
    try {
      await saveSettings(url.trim(), model.trim(), key.trim(), rows);
      key = note = '';
      setup = false;
    } catch (e) {
      note = errMsg(e);
    }
  }

  async function forget() {
    try {
      await api.aiSetKey(url.trim(), '');
      note = 'Key removed.';
    } catch (e) {
      note = errMsg(e);
    }
  }

  // The agent takes what's typed as its goal; with an empty box it uses its own.
  async function check() {
    const goal = draft;
    listing = false;
    draft = '';
    if (!(await send(goal, undefined, 'data-quality'))) draft = goal;
  }

  async function submit(text = draft) {
    if (ai.busy || !text.trim()) return;
    listing = false;
    draft = '';
    if (!(await send(text))) draft = text;
  }

  function onkey(ev: KeyboardEvent) {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); submit(); }
  }
</script>

<!-- How a reply was made. `ms` unset: still working, so it's open and its last step is running. -->
{#snippet activity(steps: Step[], ms?: number)}
  <details class="work" open={ms === undefined}>
    <summary><span class="turn"><Icon name="chevron" size={12} stroke={2.2} /></span>{ms === undefined ? 'Working…' : `Worked for ${(ms / 1000).toFixed(1)}s`}</summary>
    <ul role={ms === undefined ? 'status' : undefined}>
      {#each steps as step, i (i)}
        {@const running = ms === undefined && i === steps.length - 1}
        <li class:running>
          {#if step.detail}
            <details>
              <summary><Icon name="check" size={12} stroke={2.2} /><span>{step.label}</span><span class="turn"><Icon name="chevron" size={11} stroke={2.2} /></span></summary>
              <p class="sel-text">{step.detail}</p>
            </details>
          {:else}
            <div>
              <Icon name={running ? 'loader' : 'check'} size={12} stroke={2.2} class={running ? 'spin' : ''} />
              <span>{step.label === 'Thinking' ? WAITING[phase] : step.label}{running ? '…' : ''}</span>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  </details>
{/snippet}

<!-- A CSV the assistant made: the file waits in memory, Download saves it. -->
{#snippet fileCard(text: string)}
  {@const f = files[text]}
  <div class="file" {@attach () => void prepare(text)}>
    <Icon name="download" size={16} />
    <span class="mono ellipsis">{exportName(text, ws.dbName ?? ws.conn.name)}.csv<small>{f?.err ? f.err : f?.busy || !f ? 'Preparing…' : `${f.rows?.toLocaleString()} row${f.rows === 1 ? '' : 's'}${f.saved ? ` · saved as ${f.saved}` : ''}`}</small></span>
    <button class="text" disabled={!f?.csv} onclick={() => download(text)}><Icon name={f?.busy || !f ? 'loader' : 'download'} size={12} class={f?.busy || !f ? 'spin' : ''} />Download</button>
  </div>
  <details class="sqlview"><summary>Query</summary><pre class="mono sel-text">{@html highlight(text)}</pre></details>
{/snippet}

{#snippet conversations()}
  {#each groups as g (g.name)}
    <details class="group" open>
      <summary>{g.name}<span class="turn"><Icon name="chevron" size={12} stroke={2.2} /></span></summary>
      {#each g.items as c (c.id)}
        <div class="row" class:on={c.id === chat?.id}>
          <button class="item ellipsis" disabled={ai.busy} aria-current={c.id === chat?.id} title={c.title} onclick={() => open(c.id)}>{c.title}</button>
          <button class="act" disabled={ai.busy} aria-pressed={!!c.pinned} onclick={() => togglePin(c.id)} aria-label="{c.pinned ? 'Unpin' : 'Pin'} conversation: {c.title}"><Icon name={c.pinned ? 'pinned' : 'pin'} size={14} /></button>
          <button class="act" disabled={ai.busy} onclick={() => (deleting = c)} aria-label="Delete conversation: {c.title}"><Icon name="trash" size={14} /></button>
        </div>
      {/each}
    </details>
  {:else}
    <p class="empty">No saved conversations for this connection yet.</p>
  {/each}
{/snippet}

<aside id="ai-panel" class="panel" class:full={ai.full} aria-label="AI assistant">
  {#if ai.full && ai.model}
    <nav class="side" aria-label="Conversations">
      <button class="new" disabled={ai.busy} onclick={() => open('')}><Icon name="plus" />New conversation</button>
      <div>{@render conversations()}</div>
    </nav>
  {/if}
  <div class="main">
  <div class="head">
    {#if setup}
      <!-- back to where you came from: the connect screen, the list or the chat -->
      <button class="icon" onclick={() => { setup = false; url = ai.url; custom = !isPreset(url); model = ai.model; rows = ai.rows; key = note = ''; }} aria-label="Back" data-tip="Back" data-tip-pos="start"><Icon name="back" /></button>
    {:else if !ai.full && ai.model}<button class="icon" class:on={listing && !setup} aria-pressed={listing && !setup} onclick={() => { listing = setup || !listing; setup = false; }} aria-label="Conversations" data-tip="Conversations" data-tip-pos="start"><Icon name="history" /></button>{/if}
    <b class="ellipsis">{setup ? 'AI settings' : !ai.model ? 'AI assistant' : listing && !ai.full ? 'Conversations' : (chat?.title ?? 'New conversation')}</b>
    {#if !ai.full && ai.model}<button class="icon" disabled={ai.busy} onclick={() => open('')} aria-label="New conversation" data-tip="New conversation" data-tip-pos="end"><Icon name="plus" /></button>{/if}
    <button class="icon" class:on={setup} aria-expanded={setup} onclick={() => (setup = !setup)} aria-label="AI settings" data-tip="Settings" data-tip-pos="end"><Icon name="settings" /></button>
    <button class="icon" aria-pressed={ai.full} onclick={() => (ai.full = !ai.full)} aria-label="Full screen" data-tip={ai.full ? 'Exit full screen' : 'Full screen'} data-tip-pos="end"><Icon name={ai.full ? 'shrink' : 'expand'} /></button>
    <button class="icon" onclick={() => (ai.open = false)} aria-label="Close AI panel" data-tip="Close" data-tip-pos="end"><Icon name="close" stroke={2.2} /></button>
  </div>

  {#if setup}
    <form class="setup" onsubmit={save}>
      {#if ai.model}
        <section>
          <h4>Servers</h4>
          <div class="group-box" role="group" aria-label="Saved servers">
            {#each ai.servers as v (v.url)}
              <div class="srv" class:on={v.url === ai.url}>
                <button type="button" class="pick" disabled={ai.busy} aria-pressed={v.url === ai.url} title={v.url} onclick={() => choose(v.url)}>
                  <span class="logo" aria-hidden="true">{serverName(v.url)[0].toUpperCase()}</span>
                  <span class="who"><b class="ellipsis">{serverName(v.url)}</b><small class="ellipsis">{v.model}</small></span>
                  {#if v.url === ai.url}<span class="used"><Icon name="check" size={14} stroke={2.4} /></span>{/if}
                </button>
                <button type="button" class="bin" disabled={ai.busy} aria-label="Remove {serverName(v.url)}" data-tip="Remove" data-tip-pos="end" onclick={() => (removing = v)}><Icon name="trash" size={14} /></button>
              </div>
            {/each}
            <button type="button" class="add" onclick={() => edit('')}><span class="logo" aria-hidden="true"><Icon name="plus" size={14} /></span>Add server</button>
          </div>
        </section>
      {:else}
        <!-- the first time, the connect screen is where you picked -->
        <div class="provider">
          <span class="logo" aria-hidden="true">{(provider?.name ?? 'Custom')[0]}</span>
          <span><b>{provider?.name ?? 'Custom server'}</b><small>{isLocal(url) ? 'Runs on this computer' : 'Cloud, with your API key'}</small></span>
        </div>
      {/if}
      <section>
        {#if ai.model}<h4>{saved(url) ? 'Connection' : 'New server'}</h4>{/if}
        <div class="fields">
          {#if ai.model}
            <label>Provider
              <select value={provider?.url ?? ''} onchange={(ev) => edit(ev.currentTarget.value)}>
                {#each SERVERS as v (v.url)}<option value={v.url}>{v.name}</option>{/each}
                <option value="">Custom server</option>
              </select>
            </label>
          {/if}
          {#if !provider}
            <label>Server URL<input bind:value={url} onchange={loadModels} required spellcheck="false" placeholder="https://example.com/v1" /><small>Any OpenAI-compatible server</small></label>
          {/if}
          {#if keyed}
            <label>API key<input bind:value={key} onchange={loadModels} type="password" autocomplete="off" placeholder={saved(url) ? 'Saved key is kept if left empty' : isLocal(url) ? 'Only if the server asks for one' : 'Paste your key'} /><small>Kept in your system's password store</small></label>
            {#if saved(url)}<button type="button" class="text unkey" onclick={forget}>Remove saved key</button>{/if}
          {/if}
          <label>Model
            {#if models.length}
              <select bind:value={model} required>
                <option value="" disabled>Choose a model</option>
                {#if model && !models.includes(model)}<option value={model}>{model}</option>{/if}
                {#each models as m (m)}<option value={m}>{m}</option>{/each}
              </select>
              <small class="ok">Connected · {models.length} {models.length === 1 ? 'model' : 'models'}</small>
            {:else}
              <input bind:value={model} required spellcheck="false" placeholder="Model name" />
              <small>{checking ? 'Asking the server for its models…' : isLocal(url) ? 'Start the server to choose from a list' : 'Add your key to choose from a list'}</small>
            {/if}
          </label>
        </div>
      </section>
      <section>
        <h4>Privacy</h4>
        <div class="group-box">
          <label class="share"><span>Share result rows<small>The assistant reads the first 30 rows of its own read queries to answer. Off: only column names and row counts.</small></span><input type="checkbox" role="switch" bind:checked={rows} /></label>
          <p class="private"><Icon name="lock" size={14} /><span>Sends names, column types, indexes, your question and query, and for Fix its error. {rows ? 'Also the first rows of the read queries the assistant runs.' : 'Never table rows.'}</span></p>
        </div>
      </section>
      {#if note}<p class="bad" role="alert">{note}</p>{/if}
      <button type="submit" class="save">{ai.model ? 'Save' : 'Connect'}</button>
      {#if ai.model}
        <div class="reset">
          <span><b>Reset all</b><small>Servers, API keys and every conversation</small></span>
          <button type="button" class="pill" disabled={ai.busy} onclick={() => (resetting = true)}>Reset</button>
        </div>
      {/if}
    </form>
  {:else if !ai.model}
    <div class="setup">
      <div class="hello">
        <span class="mark" aria-hidden="true"><Icon name="sparkles" size={20} stroke={1.7} /></span>
        <h3>Connect an AI model</h3>
        <p>Pick where your model runs.</p>
      </div>
      {#each GROUPS as g (g.title)}
        <section>
          <h4>{g.title}<span>{g.note}</span></h4>
          <div class="tiles">
            {#each g.servers as v (v.url)}<button onclick={() => { url = v.url; custom = false; model = key = note = ''; setup = true; }}><span class="logo" aria-hidden="true">{v.name[0]}</span>{v.name}</button>{/each}
          </div>
        </section>
      {/each}
      <button class="custom" onclick={() => { url = model = key = note = ''; custom = true; setup = true; }}><Icon name="plus" />Custom server</button>
    </div>
  {:else if listing && !ai.full}
    <div class="list">{@render conversations()}</div>
  {:else}
    <div class="list" bind:this={list} aria-live="polite">
      {#each chat?.msgs ?? [] as m, i (i)}
        {#if m.role === 'user'}
          <p class="you sel-text">{m.show}</p>
        {:else}
          {@const want = m.exports === undefined && WANTS_FILE.test(chat?.msgs[i - 1]?.show ?? '')}
          <div class="reply">
            {#if m.work}{@render activity(m.work.steps, m.work.ms)}{/if}
            <div>
              {#each parts(m.show) as p, j (j)}
                {@const r = runs[p.text]}
                {#if p.code && want && READS.test(p.text)}
                  {@render fileCard(p.text)}
                {:else if p.code}
                  <div class="code">
                    <div>
                      <span>Query</span>
                      <button class="text" onclick={() => copy(p.text)}><Icon name={copied === p.text ? 'check' : 'copy'} size={12} />{copied === p.text ? 'Copied' : 'Copy'}</button>
                      <button class="text" onclick={() => { ai.full = false; ws.reopen(p.text); }}><Icon name="query" size={12} />Use in editor</button>
                      <button class="text" disabled={runs[p.text]?.busy} onclick={() => exec(p.text)}><Icon name={runs[p.text]?.busy ? 'loader' : 'play'} size={12} />{runs[p.text]?.sure ? 'Run? Click to confirm' : 'Run'}</button>
                    </div>
                    <pre class="mono sel-text">{@html highlight(p.text)}</pre>
                    {#if r?.err}<p class="out err sel-text">{r.err}</p>
                    {:else if r?.page}
                      {@const g = r.page.grid}
                      {#if g.columns.length}
                        <div class="tbl"><div class="out"><table class="mono sel-text">
                          <thead><tr>{#each g.columns as c, k (k)}<th>{c}</th>{/each}</tr></thead>
                          <tbody>{#each g.rows as row, k (k)}<tr>{#each row as v, m (m)}<td class:nul={v === null} title={v ?? undefined}>{v ?? 'NULL'}</td>{/each}</tr>{/each}</tbody>
                        </table></div>
                        {#if r.busy}<div class="veil" aria-label="Loading"><Icon name="loader" size={18} stroke={2.2} class="spin" /></div>{/if}</div>
                        <p class="meta"><span>{r.note ?? `${g.rows.length} row${g.rows.length === 1 ? '' : 's'}${r.page.total ? ` of ${r.page.total}` : ''} · ${r.page.ms} ms`}</span>
                          {#if READS.test(p.text)}<button class="text" title="Export all rows as CSV" aria-label="Export CSV" disabled={r.busy} onclick={() => exportCsv(p.text)}><Icon name="download" size={12} /></button>{/if}
                          {#if READS.test(p.text)}<button class="text" title="Run again" aria-label="Run again" disabled={r.busy} onclick={() => exec(p.text)}><Icon name={r.busy ? 'loader' : 'refresh'} size={12} class={r.busy ? 'spin' : ''} /></button>{/if}
                        </p>
                      {:else}<p class="meta">{g.affected ? `${g.affected} row${g.affected === 1 ? '' : 's'} affected` : 'Done'} · {r.page.ms} ms</p>{/if}
                    {/if}
                  </div>
                {:else}
                  <div class="md sel-text">{@html format(p.text)}</div>
                {/if}
              {/each}
              {#each m.exports ?? [] as text (text)}{@render fileCard(text)}{/each}
            </div>
          </div>
        {/if}
      {:else}
        <div class="start">
          <span class="mark" aria-hidden="true"><Icon name="sparkles" size={20} stroke={1.7} /></span>
          <h3>Ask your database</h3>
          <p>Describe what you need in plain words and get a query back. It can also explain, speed up or fix the query in your editor.</p>
          <span class="about">{ws.conn.kind || ws.conn.driver}{ws.dbName && !isFile(ws.conn.driver) ? ` · ${ws.dbName}` : ''} · {count} {ws.noun}{count === 1 ? '' : 's'}</span>
          <div class="ideas">
            {#each SUGGESTIONS as s (s)}<button disabled={ai.busy} onclick={() => submit(s)}>{s}<Icon name="send" size={13} /></button>{/each}
          </div>
          <p class="note">{ai.rows ? 'It sees names and column types, and the first rows of the read queries it runs.' : 'It sees names and column types, never your rows.'} It never changes data: statements that write are left for you to run.</p>
        </div>
      {/each}
      {#if ai.busy}
        {@render activity(ai.steps)}
      {/if}
      {#if ai.err}<p class="bad sel-text" role="alert">{ai.err}</p>{/if}
      {#if storeError()}<p class="bad" role="alert">{storeError()}</p>{/if}
    </div>
  {/if}

  {#if ai.model && !setup && (ai.full || !listing)}
  <div class="foot">
    {#if sql || canRun(ws.conn.driver)}
      <div class="quick">
        {#if canRun(ws.conn.driver)}<button class="pill agent" disabled={ai.busy} title="An agent that checks for empty values, duplicates, broken links and odd values. Type a goal first, or run it as is." onclick={check}><Icon name="wand" size={12} />Data quality checker</button>{/if}
        {#if sql}
          {#each [['explain', 'Explain query'], ['optimize', 'Optimize'], ['fix', 'Fix error']] as [a, label] (a)}
            {#if a !== 'fix' || ws.cur?.err}<button class="pill" disabled={ai.busy} onclick={() => { listing = false; send('', a as Action); }}>{label}</button>{/if}
          {/each}
        {/if}
      </div>
    {/if}
    <div class="ask">
      <textarea bind:this={box} bind:value={draft} onkeydown={onkey} rows="1" aria-label="Question" placeholder="Ask about this database…"></textarea>
      <!-- While it works, the send button is Stop: it ends the run after the call in progress. -->
      {#if ai.busy}
        <button class="go" disabled={ai.stopping} onclick={stopRun} aria-label={ai.stopping ? 'Stopping' : 'Stop'} data-tip={ai.stopping ? 'Stopping…' : 'Stop'} data-tip-pos="end"><Icon name="stop" size={12} /></button>
      {:else}
        <button class="go" disabled={!draft.trim()} onclick={() => submit()} aria-label="Send"><Icon name="send" stroke={2.4} /></button>
      {/if}
    </div>
    <p class="cloud ellipsis">{#if ai.servers.length > 1}<select aria-label="AI server" disabled={ai.busy} value={ai.url} onchange={(ev) => useServer(ev.currentTarget.value)}>{#each ai.servers as s (s.url)}<option value={s.url}>{serverName(s.url)} · {s.model}</option>{/each}</select>{:else}{ai.model || 'No model set'}{/if} · {local ? 'runs on this computer' : `sends schema${ai.rows ? ', query and result rows' : ' and query'} to ${ai.url.replace(/^\w+:\/\/([^/]+).*/, '$1')}`}</p>
  </div>
  {/if}
  </div>
</aside>

{#if resetting}
  <Modal quiet danger width={380} submit="Reset all" run={reset} onclose={() => (resetting = false)}>
    {#snippet title()}Reset the AI assistant?{/snippet}
    <p>Every saved server, its API key and the conversations of every connection will be permanently removed from this computer. Your databases and saved queries aren't affected.</p>
  </Modal>
{/if}

{#if removing}
  {@const s = removing}
  <Modal quiet danger width={380} submit="Remove server" run={() => remove(s.url)} onclose={() => (removing = null)}>
    {#snippet title()}Remove {serverName(s.url)}?{/snippet}
    <p>This server and its saved API key will be removed from this computer. Conversations are kept.</p>
  </Modal>
{/if}

{#if deleting}
  {@const c = deleting}
  <Modal quiet danger width={380} submit="Delete chat" run={async () => deleteChat(c.id)} onclose={() => (deleting = null)}>
    {#snippet title()}Delete chat?{/snippet}
    <p>“{c.title}” and all its messages will be permanently removed from this computer. Your database and saved queries aren't affected.</p>
  </Modal>
{/if}

<style>
  .panel {
    flex: 0 0 380px; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden;
    border: 1px solid var(--border); border-radius: 18px; background: var(--surface); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
  }
  /* Full screen: the whole workspace, with the conversation kept to a readable column. */
  .panel.full { flex: 1 1 0 !important; flex-direction: row; }
  .main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
  .side { flex: 0 0 260px; min-width: 260px; min-height: 0; display: flex; flex-direction: column; border-right: 1px solid var(--border-soft); background: var(--sunken); }
  .side > div { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 8px 12px; }
  .new { display: flex; align-items: center; justify-content: center; gap: 7px; height: 32px; margin: 8px 8px 4px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; font-size: 12.5px; cursor: pointer; }
  .new:hover:not(:disabled) { border-color: var(--text-3); }
  .new:disabled { opacity: 0.5; cursor: default; }
  .full .list, .full .foot { padding-inline: max(24px, calc((100% - 1040px) / 2)); }
  .head { flex: none; display: flex; align-items: center; gap: 4px; height: 44px; padding: 0 8px; border-bottom: 1px solid var(--border-soft); font-size: 13px; }
  .head b { flex: 1; min-width: 0; padding: 0 4px; }
  .text { display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 8px; border: 0; border-radius: 999px; background: none; color: var(--text-3); font: inherit; cursor: pointer; }
  .text:hover:not(:disabled) { background: var(--hover); color: var(--text); }
  .icon { flex: none; display: grid; place-items: center; width: 28px; height: 28px; border: 0; border-radius: 999px; background: none; color: var(--text-2); cursor: pointer; }
  .icon:hover:not(:disabled), .icon.on { background: var(--hover); color: var(--text); }
  .icon:disabled { opacity: 0.4; cursor: default; }
  .pill { min-height: 28px; padding: 4px 12px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; cursor: pointer; }
  .pill:hover:not(:disabled) { border-color: var(--text-3); }
  .pill:disabled { opacity: 0.5; cursor: default; }
  .pill.agent { display: inline-flex; align-items: center; gap: 5px; }

  .setup { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 14px; padding: 16px 14px; }
  .full .setup { padding-inline: max(24px, calc((100% - 440px) / 2)); }
  .setup label { display: flex; flex-direction: column; gap: 6px; color: var(--text); font-size: 12.5px; font-weight: 500; }
  .setup label small { color: var(--text-3); font-size: 11px; font-weight: 400; }
  .setup label small.ok { color: var(--ok); }
  .setup input:not([type='checkbox']), .setup select { height: 36px; min-width: 0; padding: 0 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); color: var(--text); font: inherit; font-size: 13px; font-weight: 400; outline: none; }
  .setup input:focus, .setup select:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--focus); }
  .setup p { margin: 0; font-size: 12px; }
  .save { flex: none; height: 36px; border: 0; border-radius: 10px; background: var(--accent); color: var(--on-accent); font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; }
  .save:hover { background: var(--accent-hover); }
  .setup > section { flex: none; }
  .setup h4 { justify-content: flex-start; }
  .fields { display: flex; flex-direction: column; gap: 14px; }
  .unkey { align-self: flex-start; margin: -10px 0 -4px -8px; }
  .group-box { border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
  .group-box > * + * { border-top: 1px solid var(--border-soft); }
  .srv { display: flex; align-items: center; }
  .srv.on { background: var(--sunken); }
  .srv:hover { background: var(--row-hover); }
  .pick, .add { display: flex; align-items: center; gap: 10px; min-width: 0; padding: 8px 10px; border: 0; background: none; color: var(--text); font: inherit; font-size: 12.5px; text-align: left; cursor: pointer; }
  .pick { flex: 1; }
  .who { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .who small { color: var(--text-3); font-size: 11.5px; }
  .used { flex: none; display: flex; color: var(--accent); }
  .bin { flex: none; display: grid; place-items: center; width: 28px; height: 28px; margin-right: 6px; border: 0; border-radius: 999px; background: none; color: var(--text-3); cursor: pointer; }
  .bin:hover:not(:disabled) { background: var(--hover); color: var(--danger); }
  .add { width: 100%; color: var(--text-2); }
  .add:hover { background: var(--row-hover); color: var(--text); }
  .pick:focus-visible, .add:focus-visible, .bin:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .setup label.share { flex-direction: row; align-items: center; gap: 12px; padding: 10px 12px; }
  .share > span { flex: 1; display: flex; flex-direction: column; gap: 3px; }
  .share input { appearance: none; flex: none; position: relative; width: 34px; height: 20px; margin: 0; border-radius: 999px; background: var(--border); cursor: pointer; transition: background 0.15s; }
  .share input::after { content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25); transition: transform 0.15s; }
  .share input:checked { background: var(--accent); }
  .share input:checked::after { transform: translateX(14px); background: var(--on-accent); }
  .share input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .private { display: flex; gap: 8px; padding: 10px 12px; background: var(--sunken); color: var(--text-3); line-height: 1.5; }
  .private :global(svg) { flex: none; margin-top: 2px; }
  .reset { display: flex; align-items: center; gap: 12px; padding-top: 14px; border-top: 1px solid var(--border-soft); font-size: 12.5px; }
  .reset > span { flex: 1; display: flex; flex-direction: column; gap: 3px; }
  .reset small { color: var(--text-3); font-size: 11px; }
  .reset .pill { color: var(--danger); }
  .provider { display: flex; align-items: center; gap: 10px; }
  .provider b { display: block; font-size: 14px; }
  .provider small { color: var(--text-3); font-size: 11.5px; }
  .logo { flex: none; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; background: var(--hover); color: var(--text); font-size: 12px; font-weight: 600; }
  .provider .logo { width: 36px; height: 36px; border-radius: 10px; font-size: 14px; }
  .hello { display: flex; flex-direction: column; align-items: center; margin: 8px 0 2px; text-align: center; }
  .hello h3 { margin: 12px 0 0; font-size: 15px; letter-spacing: -0.01em; }
  .hello p { margin-top: 4px; color: var(--text-3); }
  .setup h4 { display: flex; justify-content: space-between; align-items: baseline; margin: 0 2px 8px; font-size: 12px; font-weight: 600; }
  .setup h4 span { color: var(--text-3); font-size: 11px; font-weight: 400; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 8px; }
  .tiles button, .custom { display: flex; align-items: center; gap: 9px; min-width: 0; padding: 8px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); color: var(--text); font: inherit; font-size: 12.5px; text-align: left; cursor: pointer; }
  .tiles button:hover, .custom:hover { border-color: var(--text-3); background: var(--row-hover); }
  .custom { flex: none; justify-content: center; border-style: dashed; color: var(--text-2); }
  .list { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 6px 12px 12px; font-size: 14px; line-height: 1.55; }
  .list p { margin: 8px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .md { line-height: 1.65; overflow-wrap: anywhere; }
  .md :global(:is(p, ul, ol, table)) { margin: 0 0 12px; }
  .md :global(:last-child) { margin-bottom: 0; }
  .md :global(h4) { margin: 18px 0 8px; font-size: 14.5px; font-weight: 650; letter-spacing: -0.01em; }
  .md :global(h4:first-child) { margin-top: 0; }
  .md :global(:is(ul, ol)) { padding-left: 18px; }
  .md :global(li) { margin-bottom: 10px; padding-left: 2px; }
  .md :global(li.sub) { margin: -4px 0 6px 16px; }
  .md :global(li::marker) { color: var(--text-3); }
  .md :global(b) { font-weight: 650; }
  .md :global(b.label) { display: block; }
  /* A titled item is its own small section: the title does the bullet's job. */
  .md :global(li:has(> b.label)) { margin-left: -18px; padding-left: 0; list-style: none; }
  /* Names read as code without a box each: a list of twenty stays calm. */
  .md :global(code) { font: 13px "SF Mono", ui-monospace, Menlo, monospace; color: var(--kw); }
  .md :global(table) { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; font-size: 13.5px; }
  .md :global(:is(th, td)) { padding: 5px 10px; border: 1px solid var(--border); text-align: left; vertical-align: top; }
  .md :global(th) { background: var(--sunken); font-weight: 600; }
  .list p.you { width: fit-content; max-width: 85%; margin: 16px 0 14px auto; padding: 8px 13px; border-radius: 16px 16px 4px 16px; background: var(--hover); }
  .reply { min-width: 0; margin: 12px 0; }
  .work { margin-bottom: 10px; color: var(--text-3); font-size: 12.5px; }
  .work summary, .work li > div { display: flex; align-items: center; gap: 8px; min-height: 24px; list-style: none; }
  .work summary { cursor: pointer; }
  .work summary::-webkit-details-marker { display: none; }
  .work summary:hover { color: var(--text-2); }
  .work ul { margin: 2px 0 0 5px; padding: 0 0 0 14px; list-style: none; border-left: 1px solid var(--border); }
  .work li :global(svg) { flex: none; }
  .turn { display: flex; transform: rotate(-90deg); transition: transform 0.15s; }
  details[open] > summary > .turn { transform: none; }
  .list .work p { margin: 0 0 4px 20px; font-size: 11.5px; }
  /* The running step shimmers. */
  .work .running span {
    background: linear-gradient(90deg, var(--text-3) 35%, var(--text) 50%, var(--text-3) 65%) 0 0 / 250% 100%;
    -webkit-background-clip: text; background-clip: text; color: transparent; animation: shimmer 1.6s linear infinite;
  }
  @keyframes shimmer { from { background-position: 100% 0; } to { background-position: -50% 0; } }
  @media (prefers-reduced-motion: reduce) { .work .running span { animation: none; color: var(--text-2); } .turn { transition: none; } }
  .reply > div > :last-child { margin-bottom: 0; }
  .reply > div > .md { margin-bottom: 8px; }
  .list p.bad, .setup p.bad { color: var(--danger); }
  .empty { color: var(--text-3); text-align: center; padding: 40px 12px; }
  .start { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 100%; padding: 12px 8px; text-align: center; }
  .mark { display: grid; place-items: center; width: 42px; height: 42px; border: 1px solid var(--border); border-radius: 13px; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05); }
  .start h3 { margin: 14px 0 0; color: var(--text); font-size: 15px; letter-spacing: -0.01em; text-transform: none; }
  .list .start p { max-width: 340px; margin: 4px 0 18px; color: var(--text-3); font-size: 12.5px; }
  .about { margin: -6px 0 16px; padding: 3px 10px; border-radius: 999px; background: var(--sunken); color: var(--text-2); font-size: 11.5px; }
  .list .start p.note { max-width: 300px; margin: 14px 0 0; font-size: 11.5px; }
  .ideas { width: 100%; max-width: 320px; border: 1px solid var(--border); border-radius: 14px; overflow: hidden; }
  .ideas button { display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; padding: 10px 12px; border: 0; background: none; color: var(--text-2); font: inherit; font-size: 12.5px; text-align: left; cursor: pointer; }
  .ideas button + button { border-top: 1px solid var(--border-soft); }
  .ideas button:hover:not(:disabled) { background: var(--row-hover); color: var(--text); }
  .ideas :global(svg) { flex: none; color: var(--text-3); transform: rotate(45deg); }

  .code { margin: 12px 0; border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
  .code pre { margin: 0; padding: 11px 12px; overflow-x: auto; font-size: 13px; line-height: 1.7; }
  .code pre :global(.kw) { color: var(--kw); }
  .code pre :global(.fn) { color: var(--fn); }
  .code pre :global(.str) { color: var(--str); }
  .code pre :global(.num) { color: var(--accent); }
  .code pre :global(.com) { color: var(--text-3); font-style: italic; }
  .code > div:first-child { display: flex; align-items: center; gap: 2px; padding: 2px 4px 2px 12px; border-bottom: 1px solid var(--border-soft); background: var(--sunken); }
  .tbl { position: relative; }
  .veil { position: absolute; inset: 0; z-index: 2; display: grid; place-items: center; color: var(--text-2); background: color-mix(in srgb, var(--surface) 70%, transparent); backdrop-filter: blur(1px); }
  .out { max-height: 240px; overflow: auto; border-top: 1px solid var(--border-soft); background: var(--surface); }
  .out table { border-collapse: separate; border-spacing: 0; min-width: 100%; font-size: 13px; }
  .out th, .out td { padding: 0 12px; height: 26px; line-height: 16px; text-align: left; white-space: nowrap; border-bottom: 1px solid var(--border-soft); border-right: 1px solid var(--border-soft); }
  .out th:last-child, .out td:last-child { border-right: 0; }
  .out th { position: sticky; top: 0; z-index: 1; font-weight: 600; color: var(--text-2); background: color-mix(in srgb, var(--sunken) 55%, var(--surface)); border-bottom-color: var(--border); }
  .out td { max-width: 260px; overflow: hidden; text-overflow: ellipsis; }
  .out tbody tr:nth-child(even) td { background: var(--row-alt); }
  .out tbody tr:hover td { background: color-mix(in srgb, var(--accent) 8%, var(--surface)); }
  .out td.nul { color: var(--text-3); font-style: italic; }
  p.out.err { margin: 0; padding: 8px 12px; color: var(--danger, #d33); font-size: 12px; white-space: pre-wrap; }
  .file { display: flex; align-items: center; gap: 10px; margin: 12px 0 4px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 12px; background: var(--sunken); }
  .file > span { flex: 1; min-width: 0; font-size: 12px; }
  .file small { display: block; color: var(--text-3); font-size: 11px; }
  .sqlview { margin-bottom: 12px; font-size: 11px; color: var(--text-3); }
  .sqlview summary { cursor: pointer; }
  .sqlview pre { margin: 6px 0 0; padding: 8px 10px; overflow-x: auto; font-size: 13px; line-height: 1.6; border: 1px solid var(--border-soft); border-radius: 10px; color: var(--text); }
  .code .meta { display: flex; align-items: center; justify-content: space-between; }
  .code .meta span { flex: 1; }
  .code .meta { margin: 0; padding: 4px 12px; color: var(--text-3); font-size: 11px; }
  .code > div:first-child span { flex: 1; color: var(--text-3); font-size: 11px; font-weight: 600; }

  .group { margin-top: 12px; }
  .group summary { display: flex; align-items: center; gap: 4px; height: 28px; padding: 0 10px; color: var(--text-3); font-size: 12.5px; list-style: none; cursor: pointer; }
  .group summary::-webkit-details-marker { display: none; }
  .group summary .turn { opacity: 0; }
  .group summary:hover .turn, .group summary:focus-visible .turn, .group:not([open]) .turn { opacity: 1; }
  .row { display: flex; align-items: center; margin-bottom: 1px; padding-right: 4px; border-radius: 10px; }
  .row:hover { background: var(--row-hover); }
  .row.on { background: var(--hover); }
  .item { flex: 1; min-width: 0; height: 36px; padding: 0 10px; border: 0; background: none; color: var(--text); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
  .act { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border: 0; border-radius: 999px; background: none; color: var(--text-2); cursor: pointer; }
  .act:hover:not(:disabled) { color: var(--text); background: var(--surface); }
  /* No room taken until wanted, so titles get the whole row. focus-within: still reachable by keyboard. */
  .row:not(:hover, :focus-within) .act, .act:disabled { display: none; }
  .foot { flex: none; padding: 6px 12px 8px; }
  .quick { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding-bottom: 8px; }
  .ask { display: flex; align-items: flex-end; gap: 6px; padding: 7px 7px 7px 14px; border: 1px solid var(--border); border-radius: 22px; box-shadow: 0 2px 8px -4px rgba(0, 0, 0, 0.12); transition: border-color 0.15s, box-shadow 0.15s; }
  .ask:focus-within { border-color: var(--text-3); }
  .ask textarea:focus-visible { outline: none; }
  .ask textarea { flex: 1; min-width: 0; padding: 5px 0; border: 0; outline: none; resize: none; background: none; color: var(--text); font: inherit; font-size: 13px; line-height: 18px; }
  .go { flex: none; display: grid; place-items: center; width: 28px; height: 28px; border: 0; border-radius: 999px; background: var(--accent); color: var(--on-accent); cursor: pointer; }
  .go:disabled { opacity: 0.35; cursor: default; }
  .cloud select { max-width: 60%; border: 0; background: var(--surface); color: var(--text-2); font: inherit; cursor: pointer; }
  .cloud { margin: 6px 4px 0; color: var(--text-3); font-size: 11px; text-align: center; }
</style>
