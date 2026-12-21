<script lang="ts">
  // Connection details window (the ⓘ in the workspace header): server, status, size, uptime, address.
  import { ws } from '../../lib/workspace.svelte';
  import { address, bytes, isFile, kindColor, kindOf, tagColor, uptime } from '../../lib/kinds';
  import Badge from '../shared/Badge.svelte';
  import Modal from '../shared/Modal.svelte';
  import Icon from '../icons/Icon.svelte';

  const conn = $derived(ws.conn);
  const info = $derived(ws.info);
  const tables = $derived(ws.objs.filter((o) => o.kind === 'table' || o.kind === 'collection').length);

  let copied = $state(false);
  async function copyAddress() {
    await navigator.clipboard.writeText(address(conn)).catch(() => {});
    copied = true;
    setTimeout(() => (copied = false), 1200);
  }
</script>

<Modal width={460} label="Connection details" onclose={() => (ws.showInfo = false)}>
  <div class="hero" style:--k={kindColor(kindOf(conn.kind))}>
    <Badge kind={conn.kind} />
    <div class="hero-text">
      <b class="ellipsis">{conn.name}</b>
      <span>{conn.kind || conn.driver}{#if info?.version}<em>{info.version.split(' ')[0]}</em>{/if}</span>
      <!-- One pill style for every status and tag: a coloured dot (--d) on a neutral pill. -->
      <div class="chips">
        {#if info?.tls}
          <span class="chip" style:--d={info.tls === 'off' ? 'var(--danger)' : 'var(--ok)'}><i></i>{info.tls === 'off' ? 'Not encrypted' : `Encrypted · ${info.tls}`}</span>
        {/if}
        <span class="chip" style:--d={ws.readOnly ? '#d97706' : 'var(--text-3)'}><i></i>{ws.readOnly ? 'Read-only' : 'Writable'}</span>
        {#each conn.tags as t (t)}<span class="chip" style:--d={tagColor(t)}><i></i>{t}</span>{/each}
      </div>
    </div>
  </div>
  <div class="stats">
    <div><small>Size</small><b>{info?.size ? bytes(+info.size) : '—'}</b></div>
    <div><small>Uptime</small><b>{info?.uptime ? uptime(+info.uptime) : '—'}</b></div>
    <div><small>{ws.mongo ? 'Collections' : ws.graph ? 'Labels & types' : ws.search ? 'Indexes' : ws.kv ? 'Keys' : 'Tables'}</small><b>{tables.toLocaleString()}</b></div>
  </div>

  <dl class="facts">
    <div class="fact">
      <dt><Icon name={isFile(conn.driver) ? 'folder' : 'link'} size={14} />{isFile(conn.driver) ? 'File' : 'Address'}</dt>
      <dd class="mono sel-text">{address(conn)}</dd>
      <button type="button" class="copy" onclick={copyAddress} aria-label="Copy address" data-tip={copied ? 'Copied' : 'Copy'} data-tip-pos="end">
        <Icon name={copied ? 'check' : 'copy'} stroke={copied ? 2.4 : 2} />
      </button>
    </div>
    {#if !isFile(conn.driver)}
      <div class="fact"><dt><Icon name="database" size={14} />Database</dt><dd class="mono">{ws.dbName || '—'}</dd></div>
      {#if ws.schemas.current}<div class="fact"><dt><Icon name="table" size={14} />Schema</dt><dd class="mono">{ws.schemas.current}</dd></div>{/if}
      <div class="fact"><dt><Icon name="plug" size={14} />User</dt><dd class="mono">{conn.user || '—'}</dd></div>
    {/if}
  </dl>
</Modal>

<style>
  /* Hero: bleeds to the dialog's edges, washed with the database's brand colour (--k). */
  .hero {
    position: relative; display: flex; align-items: center; gap: 14px; margin: -22px -20px -2px; padding: 22px 56px 16px 20px;
    background:
      radial-gradient(60% 120% at 0% 0%, color-mix(in srgb, var(--k) 22%, transparent), transparent 70%),
      linear-gradient(180deg, color-mix(in srgb, var(--k) 7%, transparent), transparent);
  }
  .hero :global(.badge) {
    flex: none; width: 48px; height: 48px; border-radius: 14px; font-size: 15px;
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--surface) 80%, transparent), 0 10px 24px -10px color-mix(in srgb, var(--k) 70%, transparent);
  }
  .hero-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .hero { align-items: flex-start; }
  .hero-text b { font-size: 19px; font-weight: 700; letter-spacing: -0.03em; line-height: 1.15; }
  .hero-text span { display: flex; align-items: center; gap: 7px; font-size: 13px; color: var(--text-2); }
  .hero-text em {
    font: 500 11px "SF Mono", ui-monospace, Menlo, monospace; font-style: normal; padding: 2px 7px; border-radius: 6px;
    color: color-mix(in srgb, var(--k) 70%, var(--text)); background: color-mix(in srgb, var(--k) 13%, transparent);
  }
  .chips { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin-top: 6px; }
  .chip {
    display: inline-flex; align-items: center; gap: 6px; height: 22px; padding: 0 9px 0 8px;
    border-radius: 999px; background: var(--hover); font-size: 11.5px; font-weight: 550; color: var(--text-2);
  }
  .chip i { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--d); box-shadow: 0 0 0 3px color-mix(in srgb, var(--d) 18%, transparent); }
  .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .stats div { display: flex; flex-direction: column; gap: 2px; padding: 9px 12px; border: 1px solid var(--border-soft); border-radius: 16px; background: var(--sunken); }
  .stats small { font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-3); }
  .stats b { font-size: 15px; font-weight: 650; letter-spacing: -0.015em; font-variant-numeric: tabular-nums; }
  .facts { margin: 0 0 14px; border: 1px solid var(--border-soft); border-radius: 16px; overflow: hidden; }
  .fact { display: flex; align-items: center; gap: 12px; min-height: 36px; padding: 5px 6px 5px 12px; }
  .fact + .fact { border-top: 1px solid var(--border-soft); }
  .fact:hover { background: var(--row-hover); }
  .fact dt { flex: none; display: flex; align-items: center; gap: 8px; width: 88px; font-size: 12.5px; color: var(--text-3); }
  .fact dd { flex: 1; min-width: 0; margin: 0; font-size: 12.5px; overflow-wrap: anywhere; }
  .copy { flex: none; display: grid; place-items: center; width: 28px; height: 28px; border: 0; border-radius: 999px; background: none; color: var(--text-3); cursor: pointer; }
  .copy:hover { background: var(--hover); color: var(--accent); }
</style>
