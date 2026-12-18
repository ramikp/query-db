<script lang="ts">
  // The AI panel, docked like History: saved conversations, asking in plain words, and explain / optimize / fix
  // for the current query. Queries in replies go to the editor for you to review; nothing here runs them.
  import { ai, chats, deleteChat, openChat, resetAll, saveSettings, selectChat, send, target, togglePin, type Action } from '../../lib/ai.svelte';
  import { untrack } from 'svelte';
  import { newest, type Chat, type Step } from '../../lib/ai-chats';
  import { format, parts } from '../../lib/ai';
  import { api, errMsg } from '../../lib/api';
  import { isFile } from '../../lib/kinds';
  import { highlight } from '../../lib/sql';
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

  let draft = $state('');
  let listing = $state(false); // the conversation list instead of the messages
  let setup = $state(false);
  let url = $state(ai.url);
  let model = $state(ai.model);
  let key = $state('');
  let note = $state('');
  const provider = $derived(SERVERS.find((v) => v.url === url.trim())); // of the form being filled
  let copied = $state('');
  let deleting = $state<Chat | null>(null); // waiting for the confirmation
  let resetting = $state(false); // same, for Reset all
  let list = $state<HTMLDivElement>();
  let models = $state<string[]>([]); // what the server in the form offers; empty: type the name
  let checking = $state(false);
  let checked = 0; // only the latest request's answer is kept

  async function loadModels() {
    const n = ++checked;
    models = [];
    note = '';
    // a cloud server can't be asked without a key, typed now or saved for this address
    if (!setup || !url.trim() || (!isLocal(url) && !key.trim() && url.trim() !== ai.url)) return void (checking = false);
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

  async function reset() {
    await resetAll(SERVERS.map((v) => v.url));
    url = ai.url;
    model = key = note = draft = '';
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
      await saveSettings(url.trim(), model.trim(), key.trim());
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
      <button class="icon" onclick={() => { setup = false; url = ai.url; model = ai.model; key = note = ''; }} aria-label="Back" data-tip="Back" data-tip-pos="start"><Icon name="back" /></button>
    {:else if !ai.full && ai.model}<button class="icon" class:on={listing && !setup} aria-pressed={listing && !setup} onclick={() => { listing = setup || !listing; setup = false; }} aria-label="Conversations" data-tip="Conversations" data-tip-pos="start"><Icon name="history" /></button>{/if}
    <b class="ellipsis">{setup ? 'AI settings' : !ai.model ? 'AI assistant' : listing && !ai.full ? 'Conversations' : (chat?.title ?? 'New conversation')}</b>
    {#if !ai.full && ai.model}<button class="icon" disabled={ai.busy} onclick={() => open('')} aria-label="New conversation" data-tip="New conversation" data-tip-pos="end"><Icon name="plus" /></button>{/if}
    <button class="icon" class:on={setup} aria-expanded={setup} onclick={() => (setup = !setup)} aria-label="AI settings" data-tip="Settings" data-tip-pos="end"><Icon name="settings" /></button>
    <button class="icon" aria-pressed={ai.full} onclick={() => (ai.full = !ai.full)} aria-label="Full screen" data-tip={ai.full ? 'Exit full screen' : 'Full screen'} data-tip-pos="end"><Icon name={ai.full ? 'shrink' : 'expand'} /></button>
    <button class="icon" onclick={() => (ai.open = false)} aria-label="Close AI panel" data-tip="Close" data-tip-pos="end"><Icon name="close" stroke={2.2} /></button>
  </div>

  {#if setup}
    <form class="setup" onsubmit={save}>
      <div class="provider">
        <span class="logo" aria-hidden="true">{(provider?.name ?? 'Custom')[0]}</span>
        <span><b>{provider?.name ?? 'Custom server'}</b><small>{isLocal(url) ? 'Runs on this computer' : 'Cloud, with your API key'}</small></span>
      </div>
      {#if ai.model}
        <!-- the first time, the connect screen is where you pick; after that, here -->
        <label>Provider
          <select value={provider?.url ?? ''} onchange={(ev) => { url = ev.currentTarget.value; model = url === ai.url ? ai.model : ''; key = note = ''; }}>
            {#each SERVERS as v (v.url)}<option value={v.url}>{v.name}</option>{/each}
            <option value="">Custom server</option>
          </select>
        </label>
      {/if}
      {#if !provider}
        <label>Server URL<input bind:value={url} onchange={loadModels} required spellcheck="false" placeholder="https://example.com/v1" /><small>Any OpenAI-compatible server</small></label>
      {/if}
      {#if !isLocal(url)}
        <label>API key<input bind:value={key} onchange={loadModels} type="password" autocomplete="off" placeholder={ai.model && url === ai.url ? 'Saved key is kept if left empty' : 'Paste your key'} /><small>Kept in your system's password store</small></label>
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
      {#if note}<p class="bad" role="alert">{note}</p>{/if}
      <button type="submit" class="save">{ai.model ? 'Save' : 'Connect'}</button>
      {#if !isLocal(url) && ai.model && url === ai.url}<button type="button" class="text" onclick={forget}>Remove saved key</button>{/if}
      <p class="private"><Icon name="lock" size={14} /><span>Sends names, column types, indexes, your question and query, and for Fix its error. Never table rows.</span></p>
      {#if ai.model}
        <div class="reset">
          <span><b>Reset all</b><small>Server, model, API keys and every conversation</small></span>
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
            {#each g.servers as v (v.url)}<button onclick={() => { url = v.url; model = key = note = ''; setup = true; }}><span class="logo" aria-hidden="true">{v.name[0]}</span>{v.name}</button>{/each}
          </div>
        </section>
      {/each}
      <button class="custom" onclick={() => { url = model = key = note = ''; setup = true; }}><Icon name="plus" />Custom server</button>
    </div>
  {:else if listing && !ai.full}
    <div class="list">{@render conversations()}</div>
  {:else}
    <div class="list" bind:this={list} aria-live="polite">
      {#each chat?.msgs ?? [] as m, i (i)}
        {#if m.role === 'user'}
          <p class="you sel-text">{m.show}</p>
        {:else}
          <div class="reply">
            {#if m.work}{@render activity(m.work.steps, m.work.ms)}{/if}
            <div>
              {#each parts(m.show) as p, j (j)}
                {#if p.code}
                  <div class="code">
                    <div>
                      <span>Query</span>
                      <button class="text" onclick={() => copy(p.text)}><Icon name={copied === p.text ? 'check' : 'copy'} size={12} />{copied === p.text ? 'Copied' : 'Copy'}</button>
                      <button class="text" onclick={() => { ai.full = false; ws.reopen(p.text); }}><Icon name="query" size={12} />Use in editor</button>
                    </div>
                    <pre class="mono sel-text">{@html highlight(p.text)}</pre>
                  </div>
                {:else}
                  <div class="md sel-text">{@html format(p.text)}</div>
                {/if}
              {/each}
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
          <p class="note">It sees names and column types, never your rows. Nothing runs until you run it.</p>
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
    {#if sql}
      <div class="quick">
        {#each [['explain', 'Explain query'], ['optimize', 'Optimize'], ['fix', 'Fix error']] as [a, label] (a)}
          {#if a !== 'fix' || ws.cur?.err}<button class="pill" disabled={ai.busy} onclick={() => { listing = false; send('', a as Action); }}>{label}</button>{/if}
        {/each}
      </div>
    {/if}
    <div class="ask">
      <textarea bind:this={box} bind:value={draft} onkeydown={onkey} rows="1" aria-label="Question" placeholder="Ask about this database…"></textarea>
      <button class="go" disabled={ai.busy || !draft.trim()} onclick={() => submit()} aria-label="Send"><Icon name="send" stroke={2.4} /></button>
    </div>
    <p class="cloud ellipsis">{ai.model || 'No model set'} · {local ? 'runs on this computer' : `sends schema and query to ${ai.url.replace(/^\w+:\/\/([^/]+).*/, '$1')}`}</p>
  </div>
  {/if}
  </div>
</aside>

{#if resetting}
  <Modal quiet danger width={380} submit="Reset all" run={reset} onclose={() => (resetting = false)}>
    {#snippet title()}Reset the AI assistant?{/snippet}
    <p>The server, model, saved API keys and the conversations of every connection will be permanently removed from this computer. Your databases and saved queries aren't affected.</p>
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

  .setup { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 14px; padding: 16px 14px; }
  .full .setup { padding-inline: max(24px, calc((100% - 440px) / 2)); }
  .setup label { display: flex; flex-direction: column; gap: 6px; color: var(--text); font-size: 12.5px; font-weight: 500; }
  .setup label small { color: var(--text-3); font-size: 11px; font-weight: 400; }
  .setup label small.ok { color: var(--ok); }
  .setup input, .setup select { height: 36px; min-width: 0; padding: 0 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); color: var(--text); font: inherit; font-size: 13px; font-weight: 400; outline: none; }
  .setup input:focus, .setup select:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--focus); }
  .setup p { margin: 0; font-size: 12px; }
  .save { flex: none; height: 36px; border: 0; border-radius: 10px; background: var(--accent); color: var(--on-accent); font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; }
  .save:hover { background: var(--accent-hover); }
  .setup > .text { align-self: center; margin-top: -6px; }
  .private { display: flex; gap: 8px; padding: 10px 12px; border-radius: 10px; background: var(--sunken); color: var(--text-3); line-height: 1.5; }
  .private :global(svg) { flex: none; margin-top: 2px; }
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
  .list { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 6px 12px 12px; font-size: 13px; line-height: 1.55; }
  .list p { margin: 8px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .md { line-height: 1.65; overflow-wrap: anywhere; }
  .md :global(:is(p, ul, ol, table)) { margin: 0 0 12px; }
  .md :global(:last-child) { margin-bottom: 0; }
  .md :global(h4) { margin: 18px 0 8px; font-size: 13.5px; font-weight: 650; letter-spacing: -0.01em; }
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
  .md :global(code) { font: 12px "SF Mono", ui-monospace, Menlo, monospace; color: var(--kw); }
  .md :global(table) { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; font-size: 12.5px; }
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
  .code pre { margin: 0; padding: 11px 12px; overflow-x: auto; font-size: 12px; line-height: 1.7; }
  .code pre :global(.kw) { color: var(--kw); }
  .code pre :global(.fn) { color: var(--fn); }
  .code pre :global(.str) { color: var(--str); }
  .code pre :global(.num) { color: var(--accent); }
  .code pre :global(.com) { color: var(--text-3); font-style: italic; }
  .code div { display: flex; align-items: center; gap: 2px; padding: 2px 4px 2px 12px; border-bottom: 1px solid var(--border-soft); background: var(--sunken); }
  .code div span { flex: 1; color: var(--text-3); font-size: 11px; font-weight: 600; }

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
  .cloud { margin: 6px 4px 0; color: var(--text-3); font-size: 11px; text-align: center; }
</style>
