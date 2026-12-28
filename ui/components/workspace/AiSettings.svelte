<script lang="ts">
  // The AI Agent's settings form, used by the Settings page and by the panel's first-time connect screen.
  import { untrack } from 'svelte';
  import { ai, resetAll, saveSettings, setRows } from '../../lib/ai.svelte';
  import { api, errMsg } from '../../lib/api';
  import { isLocal, SERVERS } from '../../lib/ai-servers';
  import Icon from '../icons/Icon.svelte';
  import Modal from '../shared/Modal.svelte';
  import ProviderLogo from '../shared/ProviderLogo.svelte';

  // `url`, `custom`: start on a provider chosen elsewhere. `ondone`: after Save or Reset.
  // `header`: the Saved note (or Connect) goes to `host` (the page's header bar) instead of a footer under the form.
  let { url: start, custom: startCustom, ondone, header = false, host }: { url?: string; custom?: boolean; ondone?: () => void; header?: boolean; host?: HTMLElement } = $props();
  const fid = $props.id();

  function portal(node: HTMLElement, to?: HTMLElement) {
    to?.appendChild(node);
    return { update: (t?: HTMLElement) => void t?.appendChild(node), destroy: () => node.remove() };
  }

  const saved = (u: string) => ai.servers.find((s) => s.url === u.trim());
  const isPreset = (u: string) => SERVERS.some((v) => v.url === u);
  const first = untrack(() => start ?? ai.url); // the form is its own copy: later prop changes don't move it
  let url = $state(first);
  let model = $state(saved(first)?.model ?? '');
  const presetName = (u: string) => SERVERS.find((v) => v.url === u)?.name ?? '';
  let name = $state(saved(first)?.name ?? presetName(first));
  let key = $state('');
  let rows = $state(ai.rows);
  let note = $state('');
  let custom = $state(untrack(() => startCustom) ?? !isPreset(first)); // "Custom server" stays custom whatever is typed, so no field vanishes
  const provider = $derived(custom ? undefined : SERVERS.find((v) => v.url === url));
  // Known local servers need no key; a custom one, on this computer or not, may.
  const keyed = $derived(!provider || !isLocal(url));
  let resetting = $state(false);
  // Save is for changes: a different server or model, a new key, or the rows switch moved.
  const dirty = $derived(!ai.model || url.trim() !== ai.url || model.trim() !== ai.model || !!key.trim() || rows !== ai.rows || name.trim() !== (saved(url)?.name ?? presetName(url)));
  let models = $state<string[]>([]); // what the server offers; empty: type the name
  const shown = $derived(model && !models.includes(model) ? [model, ...models] : models); // the saved model stays pickable if the server no longer lists it
  let checking = $state(false);
  let checked = 0; // only the latest request's answer is kept
  let verified = $state(''); // the address and key the server last answered for

  async function loadModels() {
    const n = ++checked;
    models = [];
    verified = '';
    note = '';
    // a cloud server can't be asked without a key, typed now or saved for this address
    if (!url.trim() || (!isLocal(url) && !key.trim() && !saved(url))) return void (checking = false);
    checking = true;
    try {
      const found = await api.aiModels(url.trim(), key.trim());
      if (n === checked) {
        models = found;
        verified = `${url.trim()}\n${key.trim()}`;
      }
    } catch (e) {
      if (n === checked) note = errMsg(e);
    } finally {
      if (n === checked) checking = false;
    }
  }
  // Ask when the form opens or the provider changes; typing a key or address asks on leaving the field.
  $effect(() => {
    provider;
    untrack(loadModels);
  });

  /** Puts a server in the form: a saved one with its model, or a blank one. */
  function edit(u: string) {
    url = u;
    custom = !isPreset(u);
    model = saved(u)?.model ?? '';
    name = saved(u)?.name ?? presetName(u);
    key = note = '';
    void loadModels(); // two custom servers don't change `provider`, so the effect wouldn't ask
  }

  let flash = $state(false); // "Saved" shows briefly
  let flashTimer: ReturnType<typeof setTimeout>;

  async function commit(): Promise<boolean> {
    try {
      await saveSettings(url.trim(), model.trim(), key.trim(), rows, name);
      key = note = '';
      verified = `${url.trim()}\n`; // the saved key now stands in for the typed one
      flash = true;
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => (flash = false), 1800);
      return true;
    } catch (e) {
      note = errMsg(e);
      return false;
    }
  }

  async function save(ev: SubmitEvent) {
    ev.preventDefault();
    if (await commit()) ondone?.();
  }

  // Once a server is set up, changes save themselves, but only a complete one the server answered for: picking a
  // provider you haven't set up yet never replaces the working one. The first setup has a Connect button.
  const auto = $derived(!!ai.model);
  const complete = $derived(!!model.trim() && !!url.trim() && models.includes(model) && verified === `${url.trim()}\n${key.trim()}`); // typing a key or address waits until the server has answered for it
  let timer: ReturnType<typeof setTimeout>;
  $effect(() => {
    void [url, model, key, rows, name]; // what to watch
    clearTimeout(timer);
    if (auto && dirty && complete && !checking) timer = setTimeout(() => void commit(), 500);
    return () => clearTimeout(timer);
  });

  async function forget() {
    try {
      await api.aiSetKey(url.trim(), '');
      void loadModels();
    } catch (e) {
      note = errMsg(e);
    }
  }

  async function reset() {
    await resetAll(SERVERS.map((v) => v.url));
    url = ai.url;
    custom = !isPreset(url);
    model = key = note = '';
    rows = true;
    ondone?.();
  }
</script>

<form class="as" id={fid} onsubmit={save}>
<div class="body">
  <h4>Provider</h4>
  <div class="cards" role="listbox" aria-label="Provider">
    {#each [...SERVERS, { name: 'Custom server', url: '' }] as v (v.url)}
      {@const on = v.url === (provider?.url ?? '')}
      <button type="button" role="option" aria-selected={on} class="pcard" class:on class:custom={!v.url} onclick={() => edit(v.url)}>
        <span class="mk" aria-hidden="true">{#if v.url}<ProviderLogo url={v.url} />{:else}<Icon name="plus" size={16} />{/if}</span>
        <span class="nm"><b>{v.name}</b><small>{!v.url ? 'Any OpenAI-compatible' : isLocal(v.url) ? 'On this computer' : 'Cloud'}</small></span>
        {#if v.url && v.url === ai.url}<span class="use" title="In use"><Icon name="check" size={14} stroke={2.4} /></span>{/if}
      </button>
    {/each}
  </div>

  <h4>{provider?.name ?? 'Custom server'}</h4>
  <div class="card">
    <label class="row"><span>Name</span><input bind:value={name} spellcheck="false" placeholder={provider?.name ?? 'Custom server'} aria-label="Name" /></label>
    {#if keyed}
      <label class="row"><span>API key<small>Kept in your system's password store</small></span>
        <span class="inp">
          <input bind:value={key} onchange={loadModels} type="password" autocomplete="off" placeholder={saved(url) ? '••••••••••••' : isLocal(url) ? 'Optional' : 'Paste your key'} />
          {#if saved(url)}<button type="button" class="act" onclick={forget} aria-label="Remove saved key" data-tip="Remove key" data-tip-pos="end"><Icon name="trash" size={14} /></button>{/if}
        </span>
      </label>
    {/if}
    <label class="row"><span>Server URL{#if !provider}<small>OpenAI-compatible</small>{/if}</span><input value={provider ? '' : url} oninput={(ev) => (url = ev.currentTarget.value)} onchange={loadModels} spellcheck="false" placeholder={provider?.url ?? 'https://example.com/v1'} aria-label="Server URL" /></label>
    <label class="row"><span>Default model</span>
      {#if shown.length}
        <select bind:value={model} aria-label="Model"><option value="" disabled>Choose a model</option>{#each shown as m (m)}<option value={m}>{m}</option>{/each}</select>
      {:else}
        <input bind:value={model} onchange={() => { if (auto && dirty && model.trim() && !models.length) void commit(); }} spellcheck="false" placeholder="Model name" aria-label="Model" />
      {/if}
    </label>
    <div class="row"><span>Status</span>
      <span class="state" class:ok={models.length > 0} class:bad={!!note}><i></i>{checking ? 'Checking…' : models.length ? `Connected, ${models.length} ${models.length === 1 ? 'model' : 'models'}` : note ? 'Can’t reach the server' : isLocal(url) ? 'Server not running' : 'Add your key'}</span>
    </div>
  </div>
  {#if note}<p class="bad" role="alert">{note}</p>{/if}

  <h4>Privacy</h4>
  <div class="card feature">
    <label class="hero">
      <span class="ico"><Icon name="lock" size={16} /></span>
      <span class="tx"><b>Share result rows</b><small>Let the agent read up to 30 rows of its own read queries</small></span>
      <input type="checkbox" role="switch" class="switch" bind:checked={rows} onchange={() => auto && setRows(rows)} />
    </label>
    <p class="strip">Sent to the model: table and column names, types, indexes, your question and query. {rows ? 'Also the first rows of the read queries the agent runs.' : 'Never table rows.'}</p>
  </div>


  {#if ai.model}<button type="button" class="resetlink" onclick={() => (resetting = true)}>Reset AI Agent…</button>{/if}
</div>
</form>

{#snippet buttons()}
  {#if auto}
    <span class="saved" class:on={flash} role="status"><Icon name="check" size={13} stroke={2.4} />Saved</span>
  {:else}
    <button type="submit" form={fid} class="btn primary" disabled={!model.trim()}>Connect</button>
  {/if}
{/snippet}
{#if header}
  <div class="tools" use:portal={host}>{@render buttons()}</div>
{:else if !auto}
  <footer>{@render buttons()}</footer>
{/if}

{#if resetting}
  <Modal quiet danger width={380} submit="Reset all" run={reset} onclose={() => (resetting = false)}>
    {#snippet title()}Reset the AI Agent?{/snippet}
    <p>Every saved server, its API key and the conversations of every connection will be permanently removed from this computer. Your databases and saved queries aren't affected.</p>
  </Modal>
{/if}

<style>
  /* Only .body scrolls; the footer is a bar of its own. The host sets --pad (its side padding) and gives this a height. */
  .as { container-type: inline-size; flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .body { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; padding: 6px var(--pad, 24px) 20px; }
  h4 { margin: 14px 0 0 4px; font-size: 13px; font-weight: 600; }
  h4:first-child { margin-top: 0; }
  .card { border: 1px solid var(--border-soft); border-radius: 12px; background: var(--sunken); }
  .cards { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
  @container (max-width: 560px) { .cards { grid-template-columns: repeat(2, minmax(0, 1fr)); } } /* the narrow AI panel */
  .pcard { position: relative; display: flex; align-items: center; gap: 10px; min-width: 0; padding: 12px; border: 1px solid var(--border-soft); border-radius: 12px; background: var(--sunken); color: var(--text); font: inherit; text-align: left; cursor: pointer; transition: border-color 0.12s, background 0.12s; }
  .pcard:hover { background: var(--hover); }
  .pcard.custom { border-style: dashed; border-color: var(--border); background: color-mix(in srgb, var(--text) 5%, transparent); color: var(--text-2); }
  .pcard.custom:hover { background: var(--hover); color: var(--text); }
  .pcard.custom.on { border-style: solid; }
  .pcard.on { border-color: color-mix(in srgb, var(--accent) 45%, transparent); background: var(--hover); }
  .pcard:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .mk { flex: none; display: grid; place-items: center; width: 32px; height: 32px; border-radius: 9px; background: var(--hover); color: var(--text); font-size: 14px; font-weight: 600; }
  .pcard.on .mk { background: var(--accent); color: var(--on-accent); }
  .nm { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .nm b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13.5px; font-weight: 500; }
  .nm small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .use { position: absolute; top: 8px; right: 8px; display: flex; color: var(--ok); }
  .hero { display: flex; align-items: center; gap: 12px; padding: 14px 16px; }
  .ico { flex: none; display: grid; place-items: center; width: 36px; height: 36px; border-radius: 10px; background: var(--hover); color: var(--text-2); }
  .tx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .tx b { font-size: 13.5px; font-weight: 500; }
  .strip { margin: 0; padding: 10px 16px; border-top: 1px solid var(--border-soft); border-radius: 0 0 12px 12px; background: color-mix(in srgb, var(--text) 4%, transparent); color: var(--text-3); font-size: 12px; line-height: 1.5; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 44px; margin: 0 16px; font-size: 13.5px; color: var(--text); }
  .row + .row { border-top: 1px solid var(--border-soft); }
  .row > span:first-child { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; padding: 8px 0; }
  small { color: var(--text-3); font-size: 12px; font-weight: 400; line-height: 1.4; }
  input:not([type='checkbox']), select { box-sizing: border-box; width: min(58%, 250px); height: 32px; padding: 0 14px; border: 1px solid transparent; border-radius: 999px; background: var(--hover); color: var(--text); font: inherit; font-size: 13px; transition: border-color 0.15s, background 0.15s; }
  input:not([type='checkbox']):hover, select:hover { border-color: var(--border); }
  input:not([type='checkbox']):focus, select:focus { outline: none; border-color: var(--accent); background-color: var(--surface); }
  select { appearance: none; padding-right: 32px; cursor: pointer; background: var(--hover) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' fill='none' stroke='%238a8a8a' stroke-width='1.5'%3E%3Cpath d='m1 1 4 4 4-4'/%3E%3C/svg%3E") right 14px center no-repeat; }
  .inp { position: relative; display: flex; align-items: center; flex: none; width: min(58%, 250px); padding: 0; }
  .inp input:not([type='checkbox']) { width: 100%; padding-right: 36px; }
  .act { position: absolute; right: 3px; display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 999px; background: none; color: var(--text-3); cursor: pointer; }
  .act:hover { background: var(--border-soft); color: var(--danger); }
  .act:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .state { display: inline-flex; align-items: center; gap: 7px; color: var(--text-3); font-size: 13px; }
  .state i { width: 8px; height: 8px; border-radius: 50%; background: var(--text-3); }
  .state.ok { color: var(--ok); }
  .state.ok i { background: var(--ok); }
  .state.bad { color: var(--danger); }
  .state.bad i { background: var(--danger); }
  .switch { appearance: none; flex: none; position: relative; width: 38px; height: 22px; margin: 0; border-radius: 999px; background: var(--border); cursor: pointer; transition: background 0.15s; }
  .switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 18px; height: 18px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25); transition: transform 0.15s; }
  .switch:checked { background: var(--accent); }
  .switch:checked::after { transform: translateX(16px); background: var(--on-accent); }
  .switch:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  footer { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px var(--pad, 24px); border-top: 1px solid var(--border-soft); background: var(--surface); }
  footer { justify-content: flex-end; }
  .resetlink { align-self: center; margin-top: 14px; padding: 6px 10px; border: 0; border-radius: 8px; background: none; color: var(--danger); font: inherit; font-size: 12.5px; cursor: pointer; }
  .resetlink:hover { background: color-mix(in srgb, var(--danger) 10%, transparent); }
  .resetlink:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .saved { display: inline-flex; align-items: center; gap: 5px; color: var(--ok); font-size: 12.5px; opacity: 0; transition: opacity 0.25s; }
  .saved.on { opacity: 1; }
  .tools { display: flex; align-items: center; gap: 8px; }
  .tools:empty { display: none; }
  .btn { flex: none; height: 30px; padding: 0 16px; border: 0; border-radius: 8px; background: var(--hover); color: var(--text); font: inherit; font-size: 13px; cursor: pointer; }
  .btn:hover:not(:disabled) { filter: brightness(1.1); }
  .btn.primary { background: var(--accent); color: var(--on-accent); font-weight: 500; }
  .btn:disabled { opacity: 0.45; cursor: default; }
  .btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  p.bad { margin: 0 4px; color: var(--danger); font-size: 12.5px; }
</style>
