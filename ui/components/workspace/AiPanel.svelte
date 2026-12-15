<script lang="ts">
  // The AI panel, docked like History: saved conversations, asking in plain words, and explain / optimize / fix
  // for the current query. Queries in replies go to the editor for you to review; nothing here runs them.
  import { ai, chats, deleteChat, openChat, saveSettings, selectChat, send, type Action } from '../../lib/ai.svelte';
  import { newest } from '../../lib/ai-chats';
  import { format, parts } from '../../lib/ai';
  import { api, errMsg } from '../../lib/api';
  import { dayLabel } from '../../lib/kinds';
  import { highlight } from '../../lib/sql';
  import { ws } from '../../lib/workspace.svelte';
  import Icon from '../icons/Icon.svelte';

  const SUGGESTIONS = ['Summarize what this database stores', 'How are the tables related?', 'Write a query for the 10 newest records'];

  const chat = $derived(openChat());
  const all = $derived(newest(chats()));
  const local = $derived(/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/.test(ai.url));
  const sql = $derived(ws.cur?.sql.trim());

  let draft = $state('');
  let listing = $state(false); // the conversation list instead of the messages
  let setup = $state(!ai.model);
  let url = $state(ai.url);
  let model = $state(ai.model);
  let key = $state('');
  let note = $state('');
  let copied = $state('');
  let list = $state<HTMLDivElement>();
  let box = $state<HTMLTextAreaElement>();

  $effect(() => {
    chat?.msgs.length;
    ai.busy;
    ai.err;
    if (!listing) list?.scrollTo(0, list.scrollHeight);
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

<aside id="ai-panel" class="panel" aria-label="AI assistant">
  <div class="head">
    <button class="icon" class:on={listing && !setup} aria-pressed={listing && !setup} onclick={() => { listing = setup || !listing; setup = false; }} aria-label="Conversations" data-tip="Conversations" data-tip-pos="start"><Icon name="history" /></button>
    <b class="ellipsis">{setup ? 'AI settings' : listing ? 'Conversations' : (chat?.title ?? 'New conversation')}</b>
    <button class="icon" disabled={ai.busy} onclick={() => open('')} aria-label="New conversation" data-tip="New conversation" data-tip-pos="end"><Icon name="plus" /></button>
    <button class="icon" class:on={setup} aria-expanded={setup} onclick={() => (setup = !setup)} aria-label="AI settings" data-tip="Settings" data-tip-pos="end"><Icon name="settings" /></button>
    <button class="icon" onclick={() => (ai.open = false)} aria-label="Close AI panel" data-tip="Close" data-tip-pos="end"><Icon name="close" stroke={2.2} /></button>
  </div>

  {#if setup}
    <form class="setup" onsubmit={save}>
      <label>Server URL (OpenAI-compatible)
        <input bind:value={url} list="ai-servers" required spellcheck="false" />
      </label>
      <datalist id="ai-servers">
        <option value="http://localhost:11434/v1">Ollama</option>
        <option value="http://localhost:1234/v1">LM Studio</option>
        <option value="https://api.openai.com/v1">OpenAI</option>
        <option value="https://api.anthropic.com/v1">Anthropic</option>
      </datalist>
      <label>Model<input bind:value={model} required spellcheck="false" placeholder="The model's name on that server" /></label>
      <label>API key<input bind:value={key} type="password" autocomplete="off" placeholder="Empty keeps the saved one" /></label>
      <p>Sent to the server: table, column and index names, your question, the current query and, for Fix, its error. Never table rows. Conversations are saved on this computer.</p>
      {#if note}<p class="bad" role="alert">{note}</p>{/if}
      <div class="actions">
        <button type="button" class="text" onclick={forget}>Remove key</button>
        <button type="submit" class="pill">Save</button>
      </div>
    </form>
  {:else if listing}
    <div class="list">
      {#each all as c (c.id)}
        <div class="row" class:on={c.id === chat?.id}>
          <button class="item" disabled={ai.busy} onclick={() => open(c.id)}>
            <span class="ellipsis">{c.title}</span>
            <small>{dayLabel(c.at)}{c.db ? ` · ${c.db}` : ''}</small>
          </button>
          <button class="icon del" disabled={ai.busy} onclick={() => deleteChat(c.id)} aria-label="Delete conversation: {c.title}" data-tip="Delete" data-tip-pos="end"><Icon name="trash" /></button>
        </div>
      {:else}
        <p class="empty">No saved conversations for this connection yet.</p>
      {/each}
    </div>
  {:else}
    <div class="list" bind:this={list} aria-live="polite">
      {#each chat?.msgs ?? [] as m, i (i)}
        {#if m.role === 'user'}
          <p class="you sel-text">{m.show}</p>
        {:else}
          {#each parts(m.show) as p, j (j)}
            {#if p.code}
              <div class="code">
                <pre class="mono sel-text">{@html highlight(p.text)}</pre>
                <div>
                  <button class="text" onclick={() => copy(p.text)}><Icon name={copied === p.text ? 'check' : 'copy'} size={12} />{copied === p.text ? 'Copied' : 'Copy'}</button>
                  <button class="text" onclick={() => ws.reopen(p.text)}><Icon name="query" size={12} />Use in editor</button>
                </div>
              </div>
            {:else}
              <p class="sel-text">{@html format(p.text)}</p>
            {/if}
          {/each}
        {/if}
      {:else}
        <div class="start">
          <Icon name="sparkles" size={26} stroke={1.6} />
          <p>Ask about your data in plain words.</p>
          {#each SUGGESTIONS as s (s)}<button class="pill" disabled={ai.busy} onclick={() => submit(s)}>{s}</button>{/each}
        </div>
      {/each}
      {#if ai.busy}<p class="wait" role="status"><Icon name="loader" size={13} class="spin" /> Thinking…</p>{/if}
      {#if ai.err}<p class="bad sel-text" role="alert">{ai.err}</p>{/if}
    </div>
  {/if}

  {#if !setup}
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
</aside>

<style>
  .panel {
    flex: 0 0 380px; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden;
    border: 1px solid var(--border); border-radius: 18px; background: var(--surface); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
  }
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
  .setup label { display: flex; flex-direction: column; gap: 4px; color: var(--text-2); }
  .setup input { height: 30px; min-width: 0; padding: 0 10px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; font-size: 13px; outline: none; }
  .setup input:focus, .ask:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px var(--focus); }
  .setup p { margin: 0; color: var(--text-3); font-size: 11px; }
  .actions { display: flex; justify-content: space-between; }

  .list { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 6px 12px 12px; font-size: 13px; line-height: 1.55; }
  .list p { margin: 8px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .list p :global(code) { padding: 1px 4px; border-radius: 4px; background: var(--sunken); font: 12px "SF Mono", ui-monospace, Menlo, monospace; }
  .list p.you { width: fit-content; max-width: 88%; margin: 14px 0 10px auto; padding: 7px 12px; border-radius: 16px 16px 4px 16px; background: var(--accent); color: var(--on-accent); }
  .wait { color: var(--text-3); }
  .list p.bad, .setup p.bad { color: var(--danger); }
  .empty { color: var(--text-3); text-align: center; padding: 40px 12px; }
  .start { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 44px 12px; color: var(--text-3); text-align: center; }

  .code { margin: 8px 0; border: 1px solid var(--border-soft); border-radius: 12px; background: var(--sunken); overflow: hidden; }
  .code pre { margin: 0; padding: 10px 12px; overflow-x: auto; font-size: 12px; line-height: 1.6; }
  .code pre :global(.kw) { color: var(--kw); }
  .code pre :global(.fn) { color: var(--fn); }
  .code pre :global(.str) { color: var(--str); }
  .code pre :global(.num) { color: var(--accent); }
  .code pre :global(.com) { color: var(--text-3); font-style: italic; }
  .code div { display: flex; justify-content: flex-end; gap: 2px; padding: 3px 4px; border-top: 1px solid var(--border-soft); }

  .row { display: flex; align-items: center; gap: 2px; border-radius: 10px; }
  .row:hover, .row.on { background: var(--row-hover); }
  .item { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; padding: 7px 10px; border: 0; background: none; color: var(--text); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
  .item small { color: var(--text-3); font-size: 11px; }
  .del { opacity: 0; }
  .row:hover .del, .del:focus-visible { opacity: 1; }

  .foot { flex: none; padding: 8px 10px 6px; border-top: 1px solid var(--border-soft); }
  .quick { display: flex; flex-wrap: wrap; gap: 6px; padding-bottom: 8px; }
  .ask { display: flex; align-items: flex-end; gap: 6px; padding: 4px 4px 4px 12px; border: 1px solid var(--border); border-radius: 18px; }
  .ask textarea { flex: 1; min-width: 0; padding: 5px 0; border: 0; outline: none; resize: none; background: none; color: var(--text); font: inherit; font-size: 13px; line-height: 18px; }
  .go { flex: none; display: grid; place-items: center; width: 28px; height: 28px; border: 0; border-radius: 999px; background: var(--accent); color: var(--on-accent); cursor: pointer; }
  .go:disabled { opacity: 0.35; cursor: default; }
  .cloud { margin: 5px 4px 0; color: var(--text-3); font-size: 11px; }
</style>
