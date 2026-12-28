<script lang="ts">
  import { openModal } from '../../lib/dialog';
  import { storeChats } from '../../lib/ai-chats';
  import { vault } from '../../lib/platform';
  import Icon from '../icons/Icon.svelte';
  import { api, errMsg, type Conn } from '../../lib/api';
  import { HTTP_DRIVERS, TOKEN_HOSTS, isFile, kindColor, kindOf, parseUrl, tagColor, urlExample, type Prefill } from '../../lib/kinds';
  import { allTags } from '../../lib/tags.svelte';
  import NewTag from '../shared/NewTag.svelte';
  import Badge from '../shared/Badge.svelte';

  // Connection details as a modal dialog. Opened over the database picker (new), the connection list (edit)
  // or the Welcome page (a URL pasted into its search). New connections can also be filled from a pasted URL here. The native <dialog> gives Esc-to-close, a focus trap and a backdrop.
  let { conn, kind: preKind, prefill, folders = [], onclose, onchange, onsaved, ondeleted }: {
    conn: Conn | null;
    kind?: string;
    prefill?: Prefill; // from a pasted connection URL (new connections only)
    folders?: string[]; // folders already in use, offered as suggestions
    onclose: () => void;
    /** New connections only: back to the database picker. */
    onchange: () => void;
    /** `connect`: open the workspace after saving (Connect) or go to the connection list (Save). */
    onsaved: (c: Conn, connect: boolean, reconnect: boolean) => Promise<void>; // reconnect: an open session is out of date
    ondeleted: () => void;
  } = $props();

  // Props seed the dialog once (App remounts it each time); the dialog then owns its fields.
  const init = (() => ({ conn, preKind, prefill, seed: conn ?? prefill }))();
  let kind = $state(init.seed?.kind || init.preKind || 'PostgreSQL');
  let tags = $state<string[]>(init.conn?.tags ?? ['LOCAL']);
  let name = $state(init.seed?.name ?? '');
  let folder = $state(init.conn?.folder ?? '');
  let fopen = $state(false); // the folder suggestions
  let fi = $state(-1); // highlighted suggestion
  const typed = $derived(folder.trim());
  const filtering = $derived(!!typed && !folders.includes(typed)); // text that is not a folder yet: search, and offer to create it
  const showTw = $derived(!filtering && folders.some((f) => folders.some((o) => o.startsWith(f + '/')))); // the chevron column only exists when something has sub-folders
  let closed = $state<string[]>([]); // collapsed folders in the tree
  type Opt = { path: string; name: string; depth: number; kids: boolean; make?: boolean };
  /** The suggestions: the folder tree when nothing is typed, else matching paths with "Create …" first. */
  const fopts = $derived.by((): Opt[] => {
    if (filtering) {
      const q = typed.toLowerCase();
      return [{ path: typed, name: typed, depth: 0, kids: false, make: true }, ...folders.filter((f) => f.toLowerCase().includes(q)).map((f) => ({ path: f, name: f, depth: 0, kids: false }))];
    }
    return folders
      .filter((f) => !closed.some((c) => f.startsWith(c + '/')))
      .map((f) => ({ path: f, name: f.slice(f.lastIndexOf('/') + 1), depth: f.split('/').length - 1, kids: folders.some((o) => o.startsWith(f + '/')) }));
  });
  const foldDir = (f: string) => (closed = closed.includes(f) ? closed.filter((x) => x !== f) : [...closed, f]);
  const pick = (f: string) => { folder = f; fopen = false; };
  function folderKey(ev: KeyboardEvent) {
    if (ev.key === 'Escape' && fopen) { ev.preventDefault(); ev.stopPropagation(); fopen = false; return; } // closes the list, not the dialog
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      fopen = true;
      fi = Math.max(-1, Math.min(fopts.length - 1, fi + (ev.key === 'ArrowDown' ? 1 : -1)));
    } else if (ev.key === 'Enter' && fopen && fi >= 0) { ev.preventDefault(); pick(fopts[fi].path); }
  }
  let host = $state(init.seed?.host ?? '');
  let port = $state(init.seed?.port ?? '');
  let user = $state(init.seed?.user ?? '');
  let database = $state(init.seed?.database ?? '');
  let password = $state(init.prefill?.password ?? '');
  // https by default for the HTTP drivers (TLS mode "System CA"); everything else starts unencrypted
  let srv = $state(init.seed ? !!init.seed.srv : HTTP_DRIVERS.includes(kindOf(init.preKind || 'PostgreSQL').driver ?? ''));
  let tls = $state<'' | 'custom' | 'insecure'>(init.conn?.tls ?? '');
  let caCert = $state(init.conn?.ca_cert ?? '');
  let status = $state({ text: '', cls: '' });
  let deleteArmed = $state(false);
  let busy = $state<'' | 'save' | 'connect' | 'test'>('');
  let dialog = $state<HTMLDialogElement>();
  // Set by the first save, so retrying after a failed Connect updates that connection instead of adding a copy.
  let savedId = init.conn?.id ?? '';

  const toggle = (t: string) => (tags = tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t]);

  const k = $derived(kindOf(kind));
  const lite = $derived(isFile(k.driver ?? ''));
  const mongo = $derived(k.driver === 'mongodb');
  const neo = $derived(k.driver === 'neo4j');
  const kv = $derived(k.driver === 'redis');
  const ms = $derived(k.driver === 'mssql');
  const ora = $derived(k.driver === 'oracle');
  const db2 = $derived(k.driver === 'db2');
  const hana = $derived(k.driver === 'hana');
  const fb = $derived(k.driver === 'firebird');
  const example = $derived(urlExample(k));
  const rest = $derived(HTTP_DRIVERS.includes(k.driver ?? '')); // http(s): TLS checkbox
  const hosted = $derived(TOKEN_HOSTS[k.driver ?? '']); // API-token services: no port or TLS choice
  const os = $derived(['opensearch', 'druid', 'turso'].includes(k.driver ?? '')); // no database field

  // Paste a URL (postgres://user:pass@host:5432/db, a SQLite path…) and the fields below fill in from it.
  let url = $state('');
  let urlNote = $state<{ text: string; ok: boolean } | null>(null);
  function fromUrl() {
    if (!url.trim()) return void (urlNote = null);
    const p = parseUrl(url);
    if (!p) return void (urlNote = { text: 'Not a URL QueryDB can read. Start it with postgres://, mysql://, mariadb://, mongodb://, neo4j://, bolt://, redis://, sqlserver://, oracle://, db2://, firebird:// or hdbsql://, or paste a SQLite or DuckDB file path.', ok: false });
    // keep a more specific kind (Supabase, Neon…) when the URL is for the same driver
    if (kindOf(p.kind).driver !== k.driver) kind = p.kind;
    if (!name.trim()) name = p.name;
    host = p.host; port = p.port; user = p.user; database = p.database; srv = !!p.srv;
    if (p.password) password = p.password;
    urlNote = { text: `Filled in from the URL${p.password ? ', password included' : ''}.`, ok: true };
  }

  $effect(() => {
    openModal(dialog);
  });

  const current = (): Conn => ({
    id: savedId, name: name.trim(), driver: k.driver ?? 'postgres', kind, tags: [...tags], folder: folder.trim(), // only kinds with a driver get here
    host: host.trim(), port: port.trim() || String(k.port ?? ''), user: user.trim() || k.user || '', database: database.trim(),
    srv: (mongo || neo || rest || kv || ms || ora || db2 || hana) && srv,
    tls: rest && !hosted && srv ? tls : '',
    ca_cert: rest && !hosted && srv && tls === 'custom' ? caCert.trim() : '',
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

  // What a session is opened with. PROD is in it because it decides whether the connection opens read-only.
  const opened = (c: Conn) => JSON.stringify([c.driver, c.host, c.port, c.user, c.database, !!c.srv, c.tls ?? '', c.ca_cert ?? '', c.tags.includes('PROD')]);

  async function save(connect: boolean) {
    const c = current();
    if (!c.name) return (status = { text: 'Give the connection a name.', cls: 'err' });
    if (lite && !c.database) return (status = { text: 'Enter the database file path.', cls: 'err' });
    busy = connect ? 'connect' : 'save';
    status = { text: connect ? 'Connecting…' : 'Saving…', cls: '' };
    try {
      const saved = await api.saveConnection(c, pw());
      savedId = saved.id;
      await onsaved(saved, connect, !!conn && (!!password || opened(conn) !== opened(saved)));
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
      storeChats(conn.id, []); // its AI conversations go with it
      ondeleted();
    } catch (e) {
      status = { text: errMsg(e), cls: 'err' };
    }
  }
</script>

<!-- Clicking outside doesn't close it (Esc and the ✕ do), so a stray click can't lose what was typed. -->
<dialog bind:this={dialog} onclose={onclose} aria-labelledby="dlg-title">
  <form class="panel" autocomplete="off" onsubmit={(ev) => { ev.preventDefault(); save(true); }}>
    <div class="progress" class:on={!!busy} role="progressbar" aria-label="Working" aria-hidden={!busy}></div>
    <header style:--k={kindColor(k)}>
      <Badge kind={kind} />
      <div class="title">
        <h2 id="dlg-title">{conn ? `Edit ${conn.name}` : 'New connection'}</h2>
        <p>{kind}</p>
      </div>
      {#if !conn}
        <button type="button" class="change" onclick={onchange}><Icon name="back" size={14} stroke={2.2} />Change database</button>
      {/if}
      <button type="button" class="x" aria-label="Close" onclick={() => dialog?.close()}>
        <Icon name="close" size={16} />
      </button>
    </header>

    <div class="body">
      {#if !conn && example}
        <div class="url">
          <input class="mono" bind:value={url} oninput={fromUrl} aria-label="Connection string (optional)" spellcheck="false"
            placeholder="Paste connection string: {example}" />
          {#if urlNote}<small class:ok={urlNote.ok} class:err={!urlNote.ok}>{urlNote.text}</small>{/if}
        </div>
        <div class="or">or fill in manually</div>
      {/if}

      <div class="card">
        <label class="row">
          <span>Name</span>
          <!-- svelte-ignore a11y_autofocus -->
          <input bind:value={name} placeholder="shop-dev" autofocus />
        </label>
        <div class="row">
          <span id="folder-label">Folder</span>
          <!-- Combobox: pick a folder already in use, or type a new name (it shows as "Create …"). -->
          <div class="menu-wrap combo" onfocusout={(ev) => { if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) fopen = false; }} role="presentation">
            <input bind:value={folder} role="combobox" aria-labelledby="folder-label" aria-expanded={fopen} aria-controls="folder-menu" autocomplete="off"
              placeholder="None (pick one or type a new name)"
              onfocus={() => { fopen = true; fi = -1; }} oninput={() => { fopen = true; fi = -1; }} onclick={() => (fopen = true)} onkeydown={folderKey} />
            {#if fopen && fopts.length}
              <div class="menu" id="folder-menu" role="listbox">
                {#each fopts as f, i (f.make ? '+' : f.path)}
                  <div role="option" tabindex="-1" aria-selected={f.path === typed} class="opt" class:on={f.path === typed && !f.make} class:hot={i === fi}
                    onmousedown={(ev) => ev.preventDefault()} onclick={() => pick(f.path)} onkeydown={null}>
                    {#each { length: f.depth } as _, g}<i class="g"></i>{/each}
                    {#if f.kids}
                      <button type="button" class="tw" tabindex="-1" aria-label={closed.includes(f.path) ? 'Expand' : 'Collapse'} onmousedown={(ev) => ev.preventDefault()} onclick={(ev) => { ev.stopPropagation(); foldDir(f.path); }}><Icon name="chevron" size={13} class={closed.includes(f.path) ? 'shut' : ''} /></button>
                    {:else if showTw}<i class="tw"></i>{/if}
                    {#if f.make}<Icon name="plus" size={14} /><span>Create “{f.name}”</span>{:else}<Icon name="folder" size={14} /><span>{f.name}</span>{/if}
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        </div>
        <div class="row">
          <span id="env-label">Tags</span>
          <div class="envs" role="group" aria-labelledby="env-label">
            {#each allTags(tags) as e (e)}
              <button type="button" aria-pressed={tags.includes(e)} class="tag" style:--t={tagColor(e)} class:on={tags.includes(e)} onclick={() => toggle(e)}>{e}</button>
            {/each}
            <NewTag oncreate={(t) => !tags.includes(t) && tags.push(t)} />
          </div>
        </div>
      </div>

      {#if lite}
        <h3>{k.label === 'SQLite' || k.label === 'DuckDB' ? 'Database file' : 'Data folder or file'}</h3>
        <div class="card">
          <label class="row">
            <span>File</span>
            <input class="mono" bind:value={database} placeholder={k.label === 'SQLite' ? '~/Documents/app.sqlite' : k.label === 'DuckDB' ? '~/Documents/analytics.duckdb' : '~/Documents/exports (folder or single file)'} />
          </label>
        </div>
        <small>An absolute path, or one starting with ~/</small>
      {:else}
        <h3>Server</h3>
        <div class="card">
          <label class="row">
            <span>Host</span>
            <input bind:value={host} placeholder={hosted?.host ?? (mongo && srv ? 'cluster0.ab1cd.mongodb.net' : 'localhost')} />
          </label>
          {#if !(mongo && srv) && !hosted}
            <label class="row">
              <span>Port</span>
              <input bind:value={port} inputmode="numeric" placeholder={String(k.port ?? '')} />
            </label>
          {/if}
          {#if !os}<label class="row">
            <span>{ora ? 'Service' : 'Database'}</span>
            <input class="mono" bind:value={database} placeholder={mongo ? 'database to browse (default: test)' : neo ? 'default: neo4j' : kv ? 'database number (default 0)' : ms ? 'optional (default: master)' : ora ? 'service name, e.g. FREEPDB1' : db2 ? 'database name, e.g. SAMPLE' : hana ? 'tenant database (optional)' : fb ? 'database path or alias, e.g. employee' : hosted?.db || (k.driver === 'trino' ? 'catalog.schema' : k.driver === 'clickhouse' ? 'default' : 'optional')} />
          </label>
          {/if}
          {#if rest && !hosted}
            <div class="row">
              <span id="tls-label">TLS</span>
              <div class="seg" role="radiogroup" aria-labelledby="tls-label">
                {#each [['system', 'System CA'], ['custom', 'Custom CA'], ['insecure', 'Insecure'], ['off', 'Off']] as [v, label] (v)}
                  <button type="button" role="radio" class:warn={v === 'insecure' || v === 'off'} aria-checked={(srv ? tls || 'system' : 'off') === v}
                    onclick={() => { srv = v !== 'off'; tls = v === 'custom' || v === 'insecure' ? v : ''; }}>{label}</button>
                {/each}
              </div>
            </div>
            <small class="hint" class:err={!srv || tls === 'insecure'}>
              {#if !srv}Traffic and the password are sent unencrypted. Only for local clusters.
              {:else if tls === 'custom'}Trust certificates signed by your own CA (a .pem file).
              {:else if tls === 'insecure'}The certificate isn't checked, so the server can't be verified. Use for testing only.
              {:else}Verify the certificate against the operating system's trusted CAs.{/if}
            </small>
            {#if srv && tls === 'custom'}
              <label class="row">
                <span>CA Cert</span>
                <input class="mono" bind:value={caCert} placeholder="C:\certs\ca.pem" />
              </label>
            {/if}
          {/if}
          {#if (kv || ms || ora || db2 || hana) && !hosted}
            <label class="row check"><span>{ms ? "Cert" : "TLS"}</span><input type="checkbox" bind:checked={srv} /> {hana ? 'Use TLS (HANA Cloud: port 443)' : db2 ? 'Use SSL' : ora ? 'Encrypted listener (tcps://)' : ms ? 'Trust the server certificate (local or self-signed servers)' : kv ? 'Use TLS (rediss://)' : 'Use https://'}</label>
          {/if}
          {#if neo}
            <label class="row check"><span>TLS</span><input type="checkbox" bind:checked={srv} /> Encrypted (neo4j+s://), for Aura</label>
          {/if}
          {#if mongo}
            <label class="row check"><span>SRV</span><input type="checkbox" bind:checked={srv} /> DNS seed list (mongodb+srv://), for Atlas</label>
          {/if}
        </div>

        <h3>Sign in</h3>
        <div class="card">
          <label class="row">
            <span>User</span>
            <input bind:value={user} placeholder={hosted?.user || k.user || 'user name'} />
          </label>
          <label class="row">
            <span>Password</span>
            <input type="password" bind:value={password} placeholder={conn ? 'Unchanged' : hosted ? 'API token' : 'password'} />
          </label>
        </div>
        <small class="vault"><Icon name="lock" size={11} />Stored in your {vault}.</small>
      {/if}
    </div>

    <footer>
      {#if status.text}<p class="status {status.cls} sel-text" role="status">{status.text}</p>{/if}
      {#if conn}
        <button type="button" class="ghost danger" onclick={remove}><Icon name="trash" size={14} />{deleteArmed ? 'Click again to delete' : 'Delete'}</button>
      {/if}
      <span class="spacer"></span>
      <button type="button" class="ghost" disabled={!!busy} onclick={test}>{#if busy === 'test'}<Icon name="loader" size={14} stroke={2.4} class="spin" />{:else}<Icon name="plug" size={14} />{/if}Test</button>
      <button type="button" class="ghost" disabled={!!busy} onclick={() => save(false)}>{#if busy === 'save'}<Icon name="loader" size={14} stroke={2.4} class="spin" />{:else}<Icon name="check" size={14} stroke={2.2} />{/if}Save</button>
      <button type="submit" class="primary" disabled={!!busy}>{#if busy === 'connect'}<Icon name="loader" size={14} stroke={2.4} class="spin" />{:else}<Icon name="play" size={13} stroke={2.2} />{/if}Connect</button>
    </footer>
  </form>
</dialog>

<style>
  dialog {
    width: min(640px, calc(100vw - 48px));
    max-height: calc(100vh - 48px);
    padding: 0;
    overflow: hidden; /* clips the progress line to the corners */
    border: 1px solid var(--border);
    border-radius: 16px;
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 30px 80px -20px rgba(0, 0, 0, 0.45);
    animation: pop 0.16s ease-out;
  }
  dialog::backdrop { background: rgba(10, 12, 20, 0.35); backdrop-filter: blur(2px); animation: fade 0.16s ease-out; }
  .panel { display: flex; flex-direction: column; max-height: calc(100vh - 50px); }

  /* Header: washed with the database's brand colour (--k). */
  header { display: flex; align-items: center; gap: 14px; padding: 20px 18px 16px 20px; background: linear-gradient(color-mix(in srgb, var(--k) 12%, transparent), transparent); }
  header :global(.badge) { width: 46px; height: 46px; border-radius: 13px; font-size: 14px; }
  .title { flex: 1; min-width: 0; }
  h2 { margin: 0; font-size: 18px; font-weight: 650; letter-spacing: -0.02em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .title p { margin: 2px 0 0; font-size: 12.5px; color: var(--text-3); }
  .change { align-self: flex-start; display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 12px; border: 1px solid var(--border); border-radius: 999px; background: none; color: var(--text-2); font: inherit; font-size: 12.5px; cursor: pointer; }
  .change:hover { border-color: var(--text-3); color: var(--text); }
  .x { align-self: flex-start; display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; border: 0; border-radius: 999px; background: none; color: var(--text-3); cursor: pointer; }
  .x:hover { background: var(--hover); color: var(--text); }

  .body { display: flex; flex-direction: column; gap: 8px; overflow-y: auto; padding: 4px 20px 18px; }
  h3 { margin: 10px 0 0 4px; font-size: 12px; font-weight: 600; color: var(--text-2); }
  small { margin-left: 4px; font-size: 11.5px; color: var(--text-3); }
  small.ok { color: var(--ok); }
  small.err { color: var(--danger); }
  .vault { display: flex; align-items: center; gap: 5px; }

  .url { display: flex; flex-direction: column; gap: 6px; }
  .or { display: flex; align-items: center; gap: 10px; margin: 4px auto; font-size: 11.5px; color: var(--text-3); }
  .or::before, .or::after { content: ''; flex: 1; border-top: 1px solid var(--border); }
  .url input { height: 52px; width: 100%; padding: 0 14px; border: 1px dashed var(--border); border-radius: 12px; background: var(--sunken); color: var(--text); font-size: 12.5px; }
  .url input:focus { outline: none; border: 1px solid var(--accent); box-shadow: 0 0 0 3px var(--focus); }

  /* Grouped rows, as in macOS System Settings: label on the left, a borderless field filling the rest. */
  .card { flex: none; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); }
  .row { display: flex; align-items: center; gap: 12px; min-height: 42px; padding: 0 14px; font-size: 13px; }
  .row + .row { border-top: 1px solid var(--border-soft); }
  .row:focus-within { background: var(--row-hover); }
  .row:focus-within > span { color: var(--accent); }
  .combo { flex: 1; min-width: 0; }
  .combo input { width: 100%; }
  .combo .menu { left: 0; right: 0; max-height: 220px; overflow-y: auto; }
  .opt { display: flex; align-items: center; gap: 6px; height: 32px; padding: 0 8px; border-radius: 10px; font-size: 13px; color: var(--text); cursor: pointer; }
  .opt:hover, .opt.hot { background: var(--hover); }
  .opt.on { font-weight: 600; }
  .opt > :global(svg) { flex: none; color: var(--text-3); }
  .opt span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* tree guides: one 20px step per level with a thin vertical line under the parent's chevron */
  .g { flex: none; align-self: stretch; width: 20px; margin-right: -6px; background: linear-gradient(var(--border), var(--border)) 9px 0 / 1px 100% no-repeat; }
  .tw { flex: none; display: grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 6px; background: none; color: var(--text-3); cursor: pointer; }
  button.tw:hover { background: var(--surface); color: var(--text); }
  .tw :global(.shut) { transform: rotate(-90deg); }
  .row > span { flex: none; width: 76px; color: var(--text-2); }
  .row input:not([type='checkbox']) { flex: 1; min-width: 0; height: 40px; border: 0; outline: none; background: none; color: var(--text); font: inherit; font-size: 13px; }
  .row input.mono { font-family: "SF Mono", ui-monospace, Menlo, monospace; font-size: 12.5px; }
  input::placeholder { color: var(--text-3); }
  .check { color: var(--text-2); font-size: 12.5px; cursor: pointer; }
  .check input { flex: none; width: 15px; height: 15px; margin: 0 -4px 0 0; accent-color: var(--accent); }

  /* Segmented control: one pill track, the chosen segment raised; the risky ones turn red when chosen. */
  .seg { flex: 1; display: flex; gap: 2px; margin: 6px 0; padding: 2px; border-radius: 9px; background: var(--sunken); }
  .seg button { flex: 1; height: 28px; padding: 0 6px; border: 0; border-radius: 7px; background: none; color: var(--text-2); font: inherit; font-size: 12px; cursor: pointer; white-space: nowrap; }
  .seg button:hover:not([aria-checked='true']) { color: var(--text); }
  .seg button[aria-checked='true'] { background: var(--surface); color: var(--text); font-weight: 500; box-shadow: 0 0 0 1px var(--border), 0 1px 2px rgb(0 0 0 / 0.08); }
  .seg button.warn[aria-checked='true'] { color: var(--danger); }
  .seg button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .hint { display: block; padding: 0 14px 10px; border-top: 1px solid var(--border-soft); padding-top: 8px; }

  .envs { flex: 1; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 8px 0; }
  .envs .tag { height: 20px; border: 0; font-family: inherit; cursor: pointer; opacity: 0.6; }
  .envs .tag:hover { opacity: 1; }
  .envs .tag.on { opacity: 1; box-shadow: 0 0 0 1.5px var(--t); }

  footer { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 14px 20px; border-top: 1px solid var(--border-soft); }
  .spacer { flex: 1; }
  /* Test result on its own line above the buttons; long driver errors wrap and scroll. */
  .status { flex: 1 1 100%; min-width: 0; max-height: 72px; overflow-y: auto; margin: 0; font-size: 12px; color: var(--text-2); white-space: pre-wrap; overflow-wrap: anywhere; }
  .status.ok { color: var(--ok); }
  .status.err { color: var(--danger); }
  .ghost, .primary { display: inline-flex; align-items: center; justify-content: center; gap: 7px; height: 34px; padding: 0 14px; border-radius: 999px; font: inherit; font-size: 13px; cursor: pointer; white-space: nowrap; }
  .ghost { border: 1px solid var(--border); background: var(--surface); color: var(--text); }
  .ghost:hover:not(:disabled) { border-color: var(--text-3); }
  .ghost.danger { border-color: transparent; background: none; color: var(--danger); padding-left: 8px; }
  .ghost.danger:hover { background: color-mix(in srgb, var(--danger) 10%, transparent); }
  .primary { border: 1px solid var(--accent); background: var(--accent); color: var(--on-accent); font-weight: 500; min-width: 90px; }
  .primary:hover:not(:disabled) { background: var(--accent-hover); }
  .ghost:disabled, .primary:disabled { opacity: 0.55; cursor: default; }

  @keyframes pop { from { opacity: 0; transform: translateY(6px) scale(0.98); } }
  @keyframes fade { from { opacity: 0; } }
  @media (prefers-reduced-motion: reduce) { dialog, dialog::backdrop { animation: none; } }
</style>
