<script lang="ts">
  import { vault } from '../../lib/platform';
  import Icon from '../icons/Icon.svelte';
  import { api, errMsg, type Conn } from '../../lib/api';
  import { kindOf, parseUrl, tagColor, type Prefill } from '../../lib/kinds';
  import { allTags } from '../../lib/tags.svelte';
  import NewTag from '../shared/NewTag.svelte';
  import Badge from '../shared/Badge.svelte';

  // Connection details as a modal dialog. Opened over the database picker (new), the connection list (edit)
  // or the Welcome page (a URL pasted into its search). New connections can also be filled from a pasted URL here. The native <dialog> gives Esc-to-close, a focus trap and a backdrop.
  let { conn, kind: preKind, prefill, onclose, onsaved, ondeleted }: {
    conn: Conn | null;
    kind?: string;
    prefill?: Prefill; // from a pasted connection URL (new connections only)
    onclose: () => void;
    /** `connect`: open the workspace after saving (Connect) or go to the connection list (Save). */
    onsaved: (c: Conn, connect: boolean) => Promise<void>;
    ondeleted: () => void;
  } = $props();

  // Props seed the dialog once (App remounts it each time); the dialog then owns its fields.
  const init = (() => ({ conn, preKind, prefill, seed: conn ?? prefill }))();
  let kind = $state(init.seed?.kind || init.preKind || 'PostgreSQL');
  let tags = $state<string[]>(init.conn?.tags ?? ['LOCAL']);
  let name = $state(init.seed?.name ?? '');
  let host = $state(init.seed?.host ?? '');
  let port = $state(init.seed?.port ?? '');
  let user = $state(init.seed?.user ?? '');
  let database = $state(init.seed?.database ?? '');
  let password = $state(init.prefill?.password ?? '');
  let srv = $state(!!init.seed?.srv);
  let status = $state({ text: '', cls: '' });
  let deleteArmed = $state(false);
  let busy = $state<'' | 'save' | 'connect' | 'test'>('');
  let dialog = $state<HTMLDialogElement>();
  // Set by the first save, so retrying after a failed Connect updates that connection instead of adding a copy.
  let savedId = init.conn?.id ?? '';

  const toggle = (t: string) => (tags = tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t]);

  const k = $derived(kindOf(kind));
  const lite = $derived(k.driver === 'sqlite');
  const mongo = $derived(k.driver === 'mongodb');

  // Paste a URL (postgres://user:pass@host:5432/db, a SQLite path…) and the fields below fill in from it.
  let url = $state('');
  let urlNote = $state<{ text: string; ok: boolean } | null>(null);
  function fromUrl() {
    if (!url.trim()) return void (urlNote = null);
    const p = parseUrl(url);
    if (!p) return void (urlNote = { text: 'Not a URL QueryDB can read. Start it with postgres://, mysql://, mariadb:// or mongodb://, or paste a SQLite file path.', ok: false });
    // keep a more specific kind (Supabase, Neon…) when the URL is for the same driver
    if (kindOf(p.kind).driver !== k.driver) kind = p.kind;
    if (!name.trim()) name = p.name;
    host = p.host; port = p.port; user = p.user; database = p.database; srv = !!p.srv;
    if (p.password) password = p.password;
    urlNote = { text: `Filled in from the URL${p.password ? ', password included' : ''}.`, ok: true };
  }

  $effect(() => {
    dialog?.showModal();
  });

  const current = (): Conn => ({
    id: savedId, name: name.trim(), driver: k.driver ?? 'postgres', kind, tags: [...tags], // only kinds with a driver get here
    host: host.trim(), port: port.trim() || String(k.port ?? ''), user: user.trim() || k.user || '', database: database.trim(),
    srv: mongo && srv,
  });
  // null = keep the stored password (edit mode, field left empty)
  const pw = () => (conn && !password ? null : password);

  async function test() {
    busy = 'test';
    status = { text: 'Testing…', cls: '' };
    try {
      status = { text: `Connection succeeded · responded in ${await api.testConnection(current(), pw())} ms`, cls: 'ok' };
    } catch (e) {
      status = { text: errMsg(e), cls: 'err' };
    } finally {
      busy = '';
    }
  }

  async function save(connect: boolean) {
    const c = current();
    if (!c.name) return (status = { text: 'Give the connection a name.', cls: 'err' });
    if (lite && !c.database) return (status = { text: 'Enter the database file path.', cls: 'err' });
    busy = connect ? 'connect' : 'save';
    status = { text: connect ? 'Connecting…' : 'Saving…', cls: '' };
    try {
      const saved = await api.saveConnection(c, pw());
      savedId = saved.id;
      await onsaved(saved, connect);
    } catch (e) {
      status = { text: errMsg(e), cls: 'err' };
    } finally {
      busy = '';
    }
  }

  async function remove() {
    if (!conn) return;
    if (!deleteArmed) return (deleteArmed = true);
    try {
      await api.deleteConnection(conn.id);
      ondeleted();
    } catch (e) {
      status = { text: errMsg(e), cls: 'err' };
    }
  }
</script>

<!-- Clicking the backdrop (the dialog element itself, outside the panel) closes it, like Esc. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog bind:this={dialog} onclose={onclose} onclick={(ev) => ev.target === dialog && dialog?.close()} aria-labelledby="dlg-title">
  <form class="panel" autocomplete="off" onsubmit={(ev) => { ev.preventDefault(); save(true); }}>
    <div class="progress" class:on={!!busy} role="progressbar" aria-label="Working" aria-hidden={!busy}></div>
    <header>
      <Badge kind={kind} />
      <h2 id="dlg-title">{conn ? `Edit ${conn.name}` : `${kind} connection`}</h2>
      <button type="button" class="x" aria-label="Close" onclick={() => dialog?.close()}>
        <Icon name="close" size={16} />
      </button>
    </header>

    <div class="body">
      {#if !conn}
        <label class="field url">
          <span>Connection URL <em>optional</em></span>
          <input class="mono" bind:value={url} oninput={fromUrl} placeholder={lite ? '~/data/app.sqlite' : mongo ? 'mongodb+srv://user:pass@cluster0.mongodb.net/db' : 'postgres://user:pass@host:5432/db'} spellcheck="false" />
          {#if urlNote}<small class:ok={urlNote.ok} class:err={!urlNote.ok}>{urlNote.text}</small>{:else}<small>Paste one to fill in the fields below, or type them yourself.</small>{/if}
        </label>
        <hr />
      {/if}
      <label class="field">
        <span>Name</span>
        <!-- svelte-ignore a11y_autofocus -->
        <input bind:value={name} placeholder="shop-dev" autofocus />
      </label>
      <div class="field">
        <span id="env-label">Tags</span>
        <div class="envs" role="group" aria-labelledby="env-label">
          {#each allTags(tags) as e (e)}
            <button type="button" aria-pressed={tags.includes(e)} class="tag" style:--t={tagColor(e)} class:on={tags.includes(e)} onclick={() => toggle(e)}>{e}</button>
          {/each}
          <NewTag oncreate={(t) => !tags.includes(t) && tags.push(t)} />
        </div>
      </div>

      <hr />

      {#if lite}
        <label class="field">
          <span>File</span>
          <input class="mono" bind:value={database} placeholder="~/Documents/app.sqlite" />
          <small>An absolute path, or one starting with ~/</small>
        </label>
      {:else}
        <div class="pair" class:solo={mongo && srv}>
          <label class="field">
            <span>Host</span>
            <input bind:value={host} placeholder={mongo && srv ? 'cluster0.ab1cd.mongodb.net' : 'localhost'} />
          </label>
          {#if !(mongo && srv)}
            <label class="field">
              <span>Port</span>
              <input bind:value={port} inputmode="numeric" placeholder={String(k.port ?? '')} />
            </label>
          {/if}
        </div>
        {#if mongo}
          <label class="check"><input type="checkbox" bind:checked={srv} /> Use DNS seed list (mongodb+srv://), for MongoDB Atlas</label>
        {/if}
        <div class="pair even">
          <label class="field">
            <span>User</span>
            <input bind:value={user} placeholder={k.user || 'user name'} />
          </label>
          <label class="field">
            <span>Password</span>
            <input type="password" bind:value={password} placeholder={conn ? 'Unchanged' : 'password'} />
            <small>Stored in your {vault}.</small>
          </label>
        </div>
        <label class="field">
          <span>Database</span>
          <input class="mono" bind:value={database} placeholder={mongo ? 'database to browse (default: test)' : 'database name (optional)'} />
        </label>
      {/if}

      {#if status.text}<p class="status {status.cls} sel-text" role="status">{status.text}</p>{/if}
    </div>

    <footer>
      {#if conn}
        <button type="button" class="ghost danger" onclick={remove}>{deleteArmed ? 'Click again to delete' : 'Delete'}</button>
      {/if}
      <span class="spacer"></span>
      <button type="button" class="ghost" disabled={!!busy} onclick={test}>{#if busy === 'test'}<Icon name="loader" size={14} stroke={2.4} class="spin" />{/if}Test</button>
      <button type="button" class="ghost" disabled={!!busy} onclick={() => save(false)}>{#if busy === 'save'}<Icon name="loader" size={14} stroke={2.4} class="spin" />{/if}Save</button>
      <button type="submit" class="primary" disabled={!!busy}>{#if busy === 'connect'}<Icon name="loader" size={14} stroke={2.4} class="spin" />{/if}Connect</button>
    </footer>
  </form>
</dialog>

<style>
  dialog {
    width: min(520px, calc(100vw - 48px));
    max-height: calc(100vh - 48px);
    padding: 0;
    overflow: hidden; /* clips the progress line to the corners */
    border: 1px solid var(--border);
    border-radius: 22px;
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 30px 80px -20px rgba(0, 0, 0, 0.45);
    animation: pop 0.16s ease-out;
  }
  dialog::backdrop { background: rgba(10, 12, 20, 0.35); backdrop-filter: blur(2px); animation: fade 0.16s ease-out; }
  .panel { display: flex; flex-direction: column; max-height: calc(100vh - 50px); }

  header { display: flex; align-items: center; gap: 12px; padding: 18px 18px 10px 20px; }
  header :global(.badge) { width: 36px; height: 36px; border-radius: 10px; font-size: 12px; }
  h2 { flex: 1; min-width: 0; margin: 0; font-size: 18px; font-weight: 650; letter-spacing: -0.02em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .x { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; border: 0; border-radius: 999px; background: none; color: var(--text-3); cursor: pointer; }
  .x:hover { background: var(--hover); color: var(--text); }

  .body { display: flex; flex-direction: column; gap: 14px; overflow-y: auto; padding: 6px 20px 4px; }
  .field { display: flex; flex-direction: column; gap: 6px; min-width: 0; font-size: 12.5px; color: var(--text-2); }
  .field small { font-size: 11.5px; color: var(--text-3); }
  .field small.ok { color: var(--ok); }
  .field small.err { color: var(--danger); }
  .field em { font-style: normal; color: var(--text-3); font-weight: 400; margin-left: 4px; }
  hr { width: 100%; margin: 2px 0; border: 0; border-top: 1px solid var(--border-soft); }
  .pair { display: grid; grid-template-columns: minmax(0, 1fr) 96px; gap: 12px; align-items: start; }
  .pair.even { grid-template-columns: 1fr 1fr; }
  .pair.solo { grid-template-columns: minmax(0, 1fr); }
  .check { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--text-2); cursor: pointer; }
  .check input { width: 15px; height: 15px; margin: 0; accent-color: var(--accent); }

  input:not([type='checkbox']) {
    height: 36px; width: 100%; padding: 0 11px;
    border: 1px solid var(--border); border-radius: 999px;
    background: var(--surface); color: var(--text); font: inherit; font-size: 13px;
  }
  input.mono { font-size: 12.5px; }
  input::placeholder { color: var(--text-3); }
  input:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--focus); }

  .envs { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .envs .tag { height: 20px; border: 0; font-family: inherit; cursor: pointer; opacity: 0.6; }
  .envs .tag:hover { opacity: 1; }
  .envs .tag.on { opacity: 1; box-shadow: 0 0 0 1.5px var(--t); }

  .status { margin: 0; padding: 9px 11px; border-radius: 12px; font-size: 12.5px; color: var(--text-2); background: var(--sunken); white-space: pre-wrap; }
  .status.ok { color: var(--ok); background: color-mix(in srgb, var(--ok) 10%, transparent); }
  .status.err { color: var(--danger); background: color-mix(in srgb, var(--danger) 10%, transparent); }

  footer { display: flex; align-items: center; gap: 8px; padding: 16px 20px 18px; }
  .spacer { flex: 1; }
  .ghost, .primary { display: inline-flex; align-items: center; justify-content: center; gap: 7px; height: 34px; padding: 0 14px; border-radius: 999px; font: inherit; font-size: 13px; cursor: pointer; white-space: nowrap; }
  .ghost { border: 1px solid var(--border); background: var(--surface); color: var(--text); }
  .ghost:hover:not(:disabled) { border-color: var(--text-3); }
  .ghost.danger { border-color: transparent; background: none; color: var(--danger); padding-left: 8px; }
  .ghost.danger:hover { background: color-mix(in srgb, var(--danger) 10%, transparent); }
  .primary { border: 1px solid var(--accent); background: var(--accent); color: #fff; font-weight: 500; min-width: 90px; }
  .primary:hover:not(:disabled) { background: var(--accent-hover); }
  .ghost:disabled, .primary:disabled { opacity: 0.55; cursor: default; }

  @keyframes pop { from { opacity: 0; transform: translateY(6px) scale(0.98); } }
  @keyframes fade { from { opacity: 0; } }
  @media (prefers-reduced-motion: reduce) { dialog, dialog::backdrop { animation: none; } }
  @media (max-width: 560px) { .pair.even { grid-template-columns: 1fr; } }
</style>
