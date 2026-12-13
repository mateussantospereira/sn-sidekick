import { extractServiceNowContext, buildRecordUrl, buildListUrl } from './context.js';

const DEFAULT_COMMANDS = [
  { id: 'cmd-inc-list', name: 'Incidents (lista)', path: '/incident_list.do' },
  { id: 'cmd-table-list', name: 'Lista da tabela atual', path: '/{table}_list.do' },
  { id: 'cmd-table-form', name: 'Form da tabela atual', path: '/{table}.do?sys_id={sys_id}' },
  { id: 'cmd-update-sets', name: 'Update Sets', path: '/sys_update_set_list.do' },
  { id: 'cmd-syslog', name: 'System Log', path: '/syslog_list.do' },
  { id: 'cmd-rp-list', name: 'Record Producers (lista)', path: '/sc_cat_item_producer_list.do' }
];

const STORAGE_KEYS = {
  commands: 'snSidekick.commands',
  portal: 'snSidekick.portal'
};

const state = {
  windowId: null,
  activeTab: null,
  context: { table: '', sysId: '', sourceUrl: '', host: '', portalPath: '', portalPageId: '' },
  commands: [],
  portal: { path: '/sp', pageId: 'sc_cat_item' },
  rpLookup: { status: 'idle', table: '', result: null }
};

const els = {};

// ---------- Utilities ----------
function $(id) {
  return document.getElementById(id);
}

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function uid() {
  return `cmd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function showToast(message, type = '') {
  const toast = els.toast;
  toast.textContent = message;
  toast.className = `toast show ${type}`.trim();
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    toast.classList.remove('show');
  }, 2200);
}

async function copyText(value, label = 'Valor') {
  const text = clean(value);
  if (!text) {
    showToast(`${label} vazio.`, 'error');
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast(`${label} copiado.`, 'success');
    return true;
  } catch (_err) {
    // Fallback
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (!ok) throw new Error('copy failed');
      showToast(`${label} copiado.`, 'success');
      return true;
    } catch (_err2) {
      showToast(`Não foi possível copiar ${label.toLowerCase()}.`, 'error');
      return false;
    }
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isServiceNowHost(host) {
  return /\.service-now\.com$/i.test(clean(host));
}

function isCatalogItemTable(table) {
  const t = clean(table).toLowerCase();
  if (!t) return false;
  const known = new Set([
    'sc_cat_item',
    'sc_cat_item_producer',
    'sc_cat_item_content',
    'sc_cat_item_guide',
    'sc_cat_item_producer_service',
    'std_change_record_producer',
    'pc_hardware_cat_item',
    'pc_software_cat_item'
  ]);
  return known.has(t) || t.endsWith('_cat_item') || t.endsWith('_record_producer');
}

function buildCatalogLinks(host, table, sysId, name = '', portal = null) {
  const safeHost = clean(host);
  const safeTable = clean(table).toLowerCase();
  const safeSysId = clean(sysId).toLowerCase();
  if (!isServiceNowHost(safeHost) || !safeTable || !safeSysId) return [];

  const links = [];

  // Classic catalog item view (works for many catalog item types, including record producers).
  links.push({
    label: 'Visualizar no catálogo (clássico)',
    url: `https://${safeHost}/com.glideapp.servicecatalog_cat_item_view.do?sysparm_id=${encodeURIComponent(safeSysId)}&sysparm_preview=true`
  });

  // Portal link (uses last detected portal path/pageId when available).
  const portalPath = clean(portal?.path || state.portal?.path || '/sp');
  const portalPageId = clean(portal?.pageId || state.portal?.pageId || 'sc_cat_item');
  const normalizedPortalPath = portalPath.startsWith('/') ? portalPath : `/${portalPath}`;
  const portalUrl = new URL(`https://${safeHost}${normalizedPortalPath}`);
  portalUrl.searchParams.set('id', portalPageId || 'sc_cat_item');
  portalUrl.searchParams.set('sys_id', safeSysId);

  links.push({
    label: `Abrir no portal (${normalizedPortalPath}?id=${portalPageId || 'sc_cat_item'})`,
    url: portalUrl.toString()
  });

  return links;
}

function isPolarisContext() {
  const candidates = [state.context.sourceUrl, state.activeTab?.url || ''];
  return candidates.some((u) => {
    try {
      const url = new URL(u);
      return /\.service-now\.com$/i.test(url.hostname) && url.pathname.toLowerCase().startsWith('/now/');
    } catch (_err) {
      return false;
    }
  });
}

function isClassicServiceNowUiPath(pathname, search = '') {
  const p = clean(pathname).toLowerCase();
  const q = clean(search).toLowerCase();
  if (!p) return false;
  // Classic UI pages we want to keep inside Polaris frame.
  if (p.endsWith('.do')) return true;
  if (p.includes('/$')) return true; // $pa_dashboard.do etc.
  if (p === '/' && q) return false;
  // Common UI entry points.
  if (p.endsWith('.jsp')) return true;
  return false;
}

function toServiceNowNavUrl(rawUrl) {
  const target = clean(rawUrl);
  if (!target) return '';
  let url;
  try {
    url = new URL(target);
  } catch (_err) {
    return target;
  }
  if (!isServiceNowHost(url.hostname)) return target;

  // Already a Next Experience URL.
  if (url.pathname.toLowerCase().startsWith('/now/')) return target;

  // Only wrap classic UI pages when in Polaris context.
  if (!isPolarisContext()) return target;
  if (!isClassicServiceNowUiPath(url.pathname, url.search)) return target;

  const path = `${url.pathname.replace(/^\//, '')}${url.search || ''}${url.hash || ''}`;
  if (!path) return target;
  return `${url.protocol}//${url.hostname}/now/nav/ui/classic/params/target/${encodeURIComponent(path)}`;
}

function getContext() {
  return state.context;
}

function hasContext() {
  return Boolean(state.context.host && (state.context.table || state.context.sysId));
}

function storageGet(area, keys) {
  return new Promise((resolve) => {
    area.get(keys, (result) => {
      if (chrome.runtime.lastError) {
        resolve({});
        return;
      }
      resolve(result || {});
    });
  });
}

function storageSet(area, values) {
  return new Promise((resolve, reject) => {
    area.set(values, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve();
    });
  });
}

// ---------- Storage ----------
async function loadPortalSettings() {
  const result = await storageGet(chrome.storage.local, [STORAGE_KEYS.portal]);
  const saved = result[STORAGE_KEYS.portal];
  if (saved && typeof saved === 'object') {
    const path = clean(saved.path);
    const pageId = clean(saved.pageId);
    if (path) state.portal.path = path.startsWith('/') ? path : `/${path}`;
    if (pageId) state.portal.pageId = pageId;
  }
}

async function savePortalSettings(portal) {
  const next = {
    path: clean(portal?.path) || '/sp',
    pageId: clean(portal?.pageId) || 'sc_cat_item'
  };
  next.path = next.path.startsWith('/') ? next.path : `/${next.path}`;
  state.portal = next;
  await storageSet(chrome.storage.local, { [STORAGE_KEYS.portal]: next });
}

async function loadCommands() {
  const result = await storageGet(chrome.storage.local, [STORAGE_KEYS.commands, 'snPromptbar.commands']);
  const saved = result[STORAGE_KEYS.commands] ?? result['snPromptbar.commands'];
  if (Array.isArray(saved) && saved.length > 0) {
    state.commands = saved
      .filter((c) => c && typeof c === 'object')
      .map((c) => ({
        id: clean(c.id) || uid(),
        name: clean(c.name) || 'Comando',
        path: clean(c.path)
      }))
      .filter((c) => c.path);
  } else if (Array.isArray(saved) && saved.length === 0) {
    state.commands = [];
  } else {
    state.commands = DEFAULT_COMMANDS.map((c) => ({ ...c }));
    await storageSet(chrome.storage.local, { [STORAGE_KEYS.commands]: state.commands });
  }
}

async function persistCommands() {
  await storageSet(chrome.storage.local, { [STORAGE_KEYS.commands]: state.commands });
}

// ---------- Context ----------
function setStatus(text, kind = 'idle') {
  els.contextStatus.textContent = text;
  els.contextStatus.className = `status-pill status-${kind}`;
}

function renderContext() {
  const ctx = getContext();
  els.ctxHost.textContent = ctx.host || '—';
  els.ctxTable.textContent = ctx.table || '—';
  els.ctxSysId.textContent = ctx.sysId || '—';
  els.ctxUrl.textContent = ctx.sourceUrl || state.activeTab?.url || '—';
  els.footerHost.textContent = ctx.host || 'sem contexto';

  // Compact summary for collapsed view.
  const summaryParts = [];
  if (ctx.table) summaryParts.push(ctx.table);
  if (ctx.sysId) summaryParts.push(ctx.sysId.slice(0, 8) + '…');
  if (!summaryParts.length && ctx.host) summaryParts.push(ctx.host);
  if (!summaryParts.length && state.activeTab?.url) summaryParts.push('fora do ServiceNow');
  els.contextSummary.textContent = summaryParts.length ? summaryParts.join(' · ') : 'Clique para ver detalhes do contexto';

  const hasHost = isServiceNowHost(ctx.host);
  const hasTable = Boolean(ctx.table);
  const hasRecord = Boolean(ctx.table && ctx.sysId);
  const hasPortalCatalogContext = Boolean(ctx.portalPath && ctx.sysId);

  els.openRecordBtn.disabled = !hasRecord;
  els.openListBtn.disabled = !(hasHost && hasTable);
  els.findRpBtn.disabled = !(hasHost && (hasTable || hasPortalCatalogContext));

  if (!state.activeTab?.url) {
    setStatus('aguardando', 'idle');
    els.contextNote.textContent = 'Abra uma aba do ServiceNow para detectar o contexto.';
    return;
  }

  if (!hasHost) {
    setStatus('fora do SN', 'warn');
    els.contextNote.textContent = 'A aba ativa não parece ser uma instância *.service-now.com.';
    return;
  }

  if (hasRecord) {
    setStatus('registro detectado', 'ok');
    els.contextNote.textContent = 'Contexto detectado. Você pode copiar os dados, abrir o registro ou buscar o formulário/producer.';
  } else if (hasPortalCatalogContext) {
    setStatus('item de portal detectado', 'ok');
    els.contextNote.textContent = `Item detectado via portal (${ctx.portalPath}?id=${ctx.portalPageId || '...'}). Você pode abrir/editar pelo sys_id.`;
  } else if (hasTable) {
    setStatus('tabela detectada', 'ok');
    els.contextNote.textContent = 'Tabela detectada, mas nenhum sys_id foi encontrado na URL/iframe.';
  } else {
    setStatus('sem registro', 'warn');
    els.contextNote.textContent = 'Instância ServiceNow detectada, mas não encontrei tabela/sys_id nesta página.';
  }
}

async function getActiveTab() {
  // Prefer the window this side panel belongs to.
  if (state.windowId !== null) {
    const [tab] = await chrome.tabs.query({ active: true, windowId: state.windowId });
    if (tab) return tab;
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

function sendMessageToTab(tabId, message) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(response || null);
      });
    } catch (_err) {
      resolve(null);
    }
  });
}

async function collectFrameUrls(tabId) {
  const response = await sendMessageToTab(tabId, { type: 'SN_GET_CONTEXTS' });
  if (!response || !response.ok || !Array.isArray(response.contexts)) return [];
  return response.contexts
    .map((ctx) => clean(ctx?.href))
    .filter(Boolean);
}

function sameContext(a, b) {
  return (
    clean(a?.host) === clean(b?.host) &&
    clean(a?.table) === clean(b?.table) &&
    clean(a?.sysId) === clean(b?.sysId) &&
    clean(a?.sourceUrl) === clean(b?.sourceUrl)
  );
}

async function refreshContext({ silent = false } = {}) {
  if (!silent) {
    setStatus('atualizando...', 'idle');
  }

  const tab = await getActiveTab();
  const prevTabUrl = state.activeTab?.url || '';
  const prevTabId = state.activeTab?.id ?? null;
  state.activeTab = tab;

  const candidates = [];
  if (tab?.url) candidates.push(tab.url);

  if (tab?.id != null) {
    const frameUrls = await collectFrameUrls(tab.id);
    for (const url of frameUrls) {
      if (!candidates.includes(url)) candidates.push(url);
    }
  }

  const detected = extractServiceNowContext(candidates);

  // If URL parsing didn't yield a host but tab is on service-now, keep host.
  if (!detected.host && tab?.url) {
    try {
      const tabUrl = new URL(tab.url);
      if (/\.service-now\.com$/i.test(tabUrl.hostname)) {
        detected.host = tabUrl.hostname;
        detected.sourceUrl = detected.sourceUrl || tab.url;
      }
    } catch (_err) {
      // ignore
    }
  }
  if (!detected.sourceUrl && tab?.url) detected.sourceUrl = tab.url;

  const nextContext = {
    table: detected.table || '',
    sysId: detected.sysId || '',
    sourceUrl: detected.sourceUrl || '',
    host: detected.host || '',
    portalPath: detected.portalPath || '',
    portalPageId: detected.portalPageId || ''
  };

  const tabChanged = prevTabId !== (tab?.id ?? null) || prevTabUrl !== (tab?.url || '');
  const contextChanged = !sameContext(state.context, nextContext);

  // Skip redraw when nothing changed (prevents flicker on periodic refresh).
  if (silent && !tabChanged && !contextChanged) {
    return;
  }

  state.context = nextContext;

  // Remember last detected portal (used to build portal links for catalog items).
  if (nextContext.portalPath) {
    const nextPortal = {
      path: nextContext.portalPath,
      pageId: nextContext.portalPageId || state.portal.pageId || 'sc_cat_item'
    };
    if (nextPortal.path !== state.portal.path || nextPortal.pageId !== state.portal.pageId) {
      savePortalSettings(nextPortal).catch(() => {});
    }
  }

  // Reset RP result when context table changes.
  if (state.rpLookup.table && state.rpLookup.table !== state.context.table) {
    state.rpLookup = { status: 'idle', table: '', result: null };
    renderRpResult();
  }

  renderContext();
}

// ---------- Record Producer ----------
function renderRpResult() {
  const { status, result } = state.rpLookup;
  const container = els.rpResult;

  if (status === 'loading') {
    container.innerHTML = `
      <div class="result-card">
        <div class="result-title">Buscando Record Producer...</div>
        <div class="result-meta">Consultando Table API em <code>sc_cat_item_producer</code>.</div>
      </div>
    `;
    return;
  }

  if (status === 'error') {
    container.innerHTML = `
      <div class="result-card error">
        <div class="result-title">${escapeHtml(result?.title || 'Erro na consulta')}</div>
        <div class="result-meta">${escapeHtml(result?.message || 'Não foi possível consultar a Table API.')}</div>
      </div>
    `;
    return;
  }

  if (status === 'empty') {
    container.innerHTML = `
      <div class="result-card warn">
        <div class="result-title">Nenhum Record Producer vinculado</div>
        <div class="result-meta">Não encontrei <code>sc_cat_item_producer</code> com <code>table_name=${escapeHtml(result?.table || '')}</code>.</div>
      </div>
    `;
    return;
  }

  if (status === 'success') {
    const items = Array.isArray(result?.items) ? result.items : [];
    if (items.length === 0) {
      container.innerHTML = '';
      return;
    }

    container.innerHTML = items.map((item) => {
      const name = escapeHtml(item.name || '(sem nome)');
      const sysId = escapeHtml(item.sysId || '');
      const tableName = escapeHtml(item.tableName || '');
      const rawUrl = clean(item.url || '');
      const displayUrl = toServiceNowNavUrl(rawUrl);
      const safeDisplayUrl = escapeHtml(displayUrl);
      const safeRawUrl = escapeHtml(rawUrl);
      const note = item.note ? `<div class="result-meta">${escapeHtml(item.note)}</div>` : '';

      const extraLinks = Array.isArray(item.links) ? item.links : [];
      const extraLinksHtml = extraLinks.length
        ? `
          <div class="result-links">
            ${extraLinks.map((link) => {
              const label = escapeHtml(link.label || 'Abrir');
              const href = clean(link.url || '');
              if (!href) return '';
              const safeHref = escapeHtml(href);
              return `
                <div class="result-link-row">
                  <a class="result-link" href="${safeHref}" target="_blank" rel="noopener noreferrer">${label}</a>
                  <button class="btn btn-ghost btn-copy-link" data-url="${safeHref}" title="Copiar link">Copiar</button>
                </div>
              `;
            }).join('')}
          </div>
        `
        : '';

      return `
        <div class="result-card success" style="margin-bottom:8px;">
          <div class="result-title">${name}</div>
          <div class="result-meta">Tabela: <code>${tableName || '—'}</code> &nbsp;|&nbsp; sys_id: <code>${sysId || '—'}</code></div>
          ${note}
          ${displayUrl ? `<a class="result-link" href="${safeDisplayUrl}" target="_blank" rel="noopener noreferrer">${safeDisplayUrl}</a>` : ''}
          <div class="result-actions">
            ${rawUrl ? `<button class="btn btn-secondary btn-copy-rp" data-url="${safeDisplayUrl}">Copiar link</button>` : ''}
            ${rawUrl ? `<button class="btn btn-secondary btn-open-rp" data-url="${safeRawUrl}">Abrir</button>` : ''}
          </div>
          ${extraLinksHtml}
        </div>
      `;
    }).join('');

    container.querySelectorAll('.btn-copy-rp').forEach((btn) => {
      btn.addEventListener('click', () => copyText(btn.getAttribute('data-url'), 'Link'));
    });
    container.querySelectorAll('.btn-open-rp').forEach((btn) => {
      btn.addEventListener('click', () => openUrl(btn.getAttribute('data-url')));
    });
    container.querySelectorAll('.btn-copy-link').forEach((btn) => {
      btn.addEventListener('click', () => copyText(btn.getAttribute('data-url'), 'Link'));
    });
    return;
  }

  container.innerHTML = '';
}

async function lookupRecordProducer() {
  const ctx = getContext();
  if (!isServiceNowHost(ctx.host) || (!ctx.table && !(ctx.sysId && ctx.portalPath))) {
    showToast('Contexto do ServiceNow não detectado.', 'error');
    return;
  }

  // Portal catalog context (e.g. /sp?id=sc_cat_item&sys_id=... or /ces?id=copy_of_sc_cat_item&sys_id=...)
  if (!ctx.table && ctx.sysId && ctx.portalPath) {
    const inferredTable = (ctx.portalPageId && /cat_item|producer/i.test(ctx.portalPageId)) ? 'sc_cat_item' : 'sc_cat_item';
    const links = buildCatalogLinks(ctx.host, inferredTable, ctx.sysId, '', { path: ctx.portalPath, pageId: ctx.portalPageId || state.portal.pageId });
    state.rpLookup = {
      status: 'success',
      table: inferredTable,
      result: {
        items: [{
          name: `Item de catálogo (portal ${ctx.portalPath})`,
          sysId: ctx.sysId,
          tableName: inferredTable,
          url: buildRecordUrl(ctx.host, inferredTable, ctx.sysId),
          links,
          note: `Detectado via URL do portal (id=${ctx.portalPageId || 'sc_cat_item'}). O sys_id é usado como identificador universal.`
        }]
      }
    };
    renderRpResult();
    return;
  }

  // If already on a catalog item / record producer record, show direct links.
  if (isCatalogItemTable(ctx.table) && ctx.sysId) {
    const links = buildCatalogLinks(ctx.host, ctx.table, ctx.sysId, '', { path: ctx.portalPath || state.portal.path, pageId: ctx.portalPageId || state.portal.pageId });
    const label = ctx.table === 'sc_cat_item_producer' ? 'Record Producer atual' : 'Item de catálogo atual';
    state.rpLookup = {
      status: 'success',
      table: ctx.table,
      result: {
        items: [{
          name: `${label} (${ctx.table})`,
          sysId: ctx.sysId,
          tableName: ctx.table,
          url: buildRecordUrl(ctx.host, ctx.table, ctx.sysId),
          links,
          note: 'Registro atual identificado como item de catálogo/producer.'
        }]
      }
    };
    renderRpResult();
    return;
  }

  state.rpLookup = { status: 'loading', table: ctx.table, result: null };
  renderRpResult();

  const endpoint = new URL(`https://${ctx.host}/api/now/table/sc_cat_item_producer`);
  endpoint.searchParams.set('sysparm_query', `table_name=${ctx.table}^ORDERBYDESCactive`);
  endpoint.searchParams.set('sysparm_fields', 'sys_id,name,table_name,active');
  endpoint.searchParams.set('sysparm_limit', '5');
  endpoint.searchParams.set('sysparm_display_value', 'true');

  try {
    const response = await fetch(endpoint.toString(), {
      method: 'GET',
      credentials: 'include',
      headers: {
        'Accept': 'application/json',
        'X-Requested-With': 'XMLHttpRequest'
      }
    });

    if (response.status === 401 || response.status === 403) {
      state.rpLookup = {
        status: 'error',
        table: ctx.table,
        result: {
          title: 'Sem permissão (ACL/sessão)',
          message: `A Table API retornou ${response.status}. Verifique se você está autenticado na instância e se tem acesso de leitura a sc_cat_item_producer.`
        }
      };
      renderRpResult();
      return;
    }

    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      try {
        const errBody = await response.json();
        const msg = errBody?.error?.message || errBody?.error?.detail;
        if (msg) detail += ` — ${msg}`;
      } catch (_err) {
        // ignore
      }
      state.rpLookup = {
        status: 'error',
        table: ctx.table,
        result: {
          title: 'Falha ao consultar Table API',
          message: detail
        }
      };
      renderRpResult();
      return;
    }

    const data = await response.json();
    const rows = Array.isArray(data?.result) ? data.result : [];

    if (rows.length === 0) {
      state.rpLookup = {
        status: 'empty',
        table: ctx.table,
        result: { table: ctx.table }
      };
      renderRpResult();
      return;
    }

    const items = rows.map((row) => {
      const sysId = clean(row.sys_id?.value || row.sys_id);
      const name = clean(row.name?.display_value || row.name?.value || row.name);
      const tableName = clean(row.table_name?.display_value || row.table_name?.value || row.table_name || ctx.table);
      const active = clean(row.active?.display_value || row.active?.value || row.active);
      return {
        name: name || 'Record Producer',
        sysId,
        tableName,
        url: sysId ? buildRecordUrl(ctx.host, 'sc_cat_item_producer', sysId) : '',
        links: sysId ? buildCatalogLinks(ctx.host, 'sc_cat_item_producer', sysId, name, { path: ctx.portalPath || state.portal.path, pageId: ctx.portalPageId || state.portal.pageId }) : [],
        note: active && String(active).toLowerCase() !== 'true' && String(active).toLowerCase() !== 'ativo' ? `Status: ${active}` : ''
      };
    });

    state.rpLookup = { status: 'success', table: ctx.table, result: { items } };
    renderRpResult();
  } catch (err) {
    state.rpLookup = {
      status: 'error',
      table: ctx.table,
      result: {
        title: 'Erro de rede',
        message: err?.message || 'Não foi possível conectar à instância.'
      }
    };
    renderRpResult();
  }
}

// ---------- Commands ----------
function renderCommands() {
  els.commandsCount.textContent = String(state.commands.length);
  const list = els.commandsList;
  list.innerHTML = '';

  state.commands.forEach((cmd) => {
    const item = document.createElement('div');
    item.className = 'command-item';
    item.innerHTML = `
      <div class="command-main">
        <div class="command-name" title="${escapeHtml(cmd.name)}">${escapeHtml(cmd.name)}</div>
        <div class="command-path" title="${escapeHtml(cmd.path)}">${escapeHtml(cmd.path)}</div>
      </div>
      <div class="command-actions">
        <button class="cmd-icon-btn run" data-action="run" data-id="${escapeHtml(cmd.id)}" title="Executar" aria-label="Executar ${escapeHtml(cmd.name)}">▶</button>
        <button class="cmd-icon-btn copy" data-action="copy" data-id="${escapeHtml(cmd.id)}" title="Copiar" aria-label="Copiar ${escapeHtml(cmd.name)}">⧉</button>
        <button class="cmd-icon-btn delete" data-action="delete" data-id="${escapeHtml(cmd.id)}" title="Remover" aria-label="Remover ${escapeHtml(cmd.name)}">✕</button>
      </div>
    `;
    list.appendChild(item);
  });
}

function getUnresolvedPlaceholders(value) {
  const matches = clean(value).match(/\{(table|sys_id|host)\}/gi) || [];
  return [...new Set(matches.map((m) => m.toLowerCase()))];
}

function replaceCommandPlaceholders(rawPath) {
  const ctx = getContext();
  let path = clean(rawPath);
  path = path
    .replace(/\{table\}/gi, ctx.table || '')
    .replace(/\{sys_id\}/gi, ctx.sysId || '')
    .replace(/\{host\}/gi, ctx.host || '');
  return path;
}

function hasUnresolvedCommandPlaceholders(rawPath) {
  const before = getUnresolvedPlaceholders(rawPath);
  if (before.length === 0) return false;
  const replaced = replaceCommandPlaceholders(rawPath);
  return getUnresolvedPlaceholders(replaced).length > 0;
}

function normalizeRelativeCommandPath(value) {
  let path = clean(value);
  if (!path) return '';
  // Strip accidental leading slashes duplication
  path = path.replace(/^\/+/, '/');
  // If it looks like "incident_list.do" or "incident.do?..." without slash, keep as-is for now.
  return path;
}

function resolveRelativeOrAbsoluteUrl(rawPath) {
  const ctx = getContext();
  const original = clean(rawPath);
  if (!original) return { url: '', error: 'Comando vazio.' };

  if (hasUnresolvedCommandPlaceholders(original)) {
    return { url: '', error: 'O comando precisa de contexto (table/sys_id/host) que não foi detectado.' };
  }

  const replaced = replaceCommandPlaceholders(original);
  if (!replaced) return { url: '', error: 'Não foi possível resolver o comando.' };

  // Absolute URL
  if (/^https?:\/\//i.test(replaced)) {
    return { url: replaced, error: '' };
  }

  // Protocol-relative or host-like value without protocol is ambiguous; require SN host context.
  if (!isServiceNowHost(ctx.host)) {
    return { url: '', error: 'Abra uma aba do ServiceNow para executar comandos relativos.' };
  }

  let path = normalizeRelativeCommandPath(replaced);

  // If someone typed "instance.service-now.com/incident_list.do", treat as https URL.
  if (/^[a-z0-9.-]+\.service-now\.com\//i.test(path)) {
    return { url: `https://${path}`, error: '' };
  }

  if (!path.startsWith('/')) path = `/${path}`;
  return { url: `https://${ctx.host}${path}`, error: '' };
}

function resolveCommandTarget(rawInput) {
  const raw = clean(rawInput);
  if (!raw) return { url: '', error: 'Digite um comando.' };

  const ctx = getContext();

  // Full URL (allow placeholders inside)
  if (/^https?:\/\//i.test(raw) || /\{host\}/i.test(raw) && /^https?:\/\//i.test(replaceCommandPlaceholders(raw))) {
    return resolveRelativeOrAbsoluteUrl(raw);
  }

  // sys_id only -> open in current table
  if (/^[0-9a-f]{32}$/i.test(raw)) {
    if (!isServiceNowHost(ctx.host)) return { url: '', error: 'Abra uma aba do ServiceNow para usar comandos relativos.' };
    if (!ctx.table) return { url: '', error: 'Tabela não detectada. Use: tabela <sys_id>.' };
    return { url: `https://${ctx.host}/${encodeURIComponent(ctx.table)}.do?sys_id=${encodeURIComponent(raw.toLowerCase())}`, error: '' };
  }

  // table + sys_id (e.g. "incident abcdef..." or "incident/abcdef...")
  const recordMatch = raw.match(/^([a-zA-Z0-9_]+)[\s/]+([0-9a-f]{32})$/i);
  if (recordMatch) {
    if (!isServiceNowHost(ctx.host)) return { url: '', error: 'Abra uma aba do ServiceNow para usar comandos relativos.' };
    const table = recordMatch[1].toLowerCase();
    const sysId = recordMatch[2].toLowerCase();
    return { url: `https://${ctx.host}/${encodeURIComponent(table)}.do?sys_id=${encodeURIComponent(sysId)}`, error: '' };
  }

  // SN Utils-style shortcuts: table.list / table.form / table.new / table.LIST / .list etc.
  const dotMatch = raw.match(/^([a-zA-Z0-9_]*)\.(list|form|new|dict|configs?)$/i);
  if (dotMatch) {
    if (!isServiceNowHost(ctx.host)) return { url: '', error: 'Abra uma aba do ServiceNow para usar comandos relativos.' };
    const table = (dotMatch[1] || ctx.table || '').toLowerCase();
    const action = dotMatch[2].toLowerCase();
    if (!table) return { url: '', error: 'Tabela não detectada para o atalho.' };

    if (action === 'list') {
      return { url: `https://${ctx.host}/${encodeURIComponent(table)}_list.do`, error: '' };
    }
    if (action === 'form') {
      return { url: `https://${ctx.host}/${encodeURIComponent(table)}.do`, error: '' };
    }
    if (action === 'new') {
      return { url: `https://${ctx.host}/${encodeURIComponent(table)}.do?sys_id=-1`, error: '' };
    }
    if (action === 'dict') {
      return { url: `https://${ctx.host}/sys_dictionary_list.do?sysparm_query=name=${encodeURIComponent(table)}`, error: '' };
    }
    if (action === 'config' || action === 'configs') {
      return { url: `https://${ctx.host}/sys_properties_list.do?sysparm_query=nameCONTAINS${encodeURIComponent(table)}`, error: '' };
    }
  }

  // Path-like command (starts with /, contains .do, has query, or uses placeholders)
  const looksLikePath = raw.startsWith('/') || /\.do\b/i.test(raw) || raw.includes('?') || raw.includes('{') || raw.startsWith('$');
  if (looksLikePath) {
    return resolveRelativeOrAbsoluteUrl(raw);
  }

  // Plain table name -> open list
  if (/^[a-zA-Z0-9_]+$/.test(raw)) {
    if (!isServiceNowHost(ctx.host)) return { url: '', error: 'Abra uma aba do ServiceNow para usar comandos relativos.' };
    const table = raw.toLowerCase();
    return { url: `https://${ctx.host}/${encodeURIComponent(table)}_list.do`, error: '' };
  }

  // Fallback: try resolving as a path (only when it looks path-like)
  if (raw.includes('/') || raw.includes('.')) {
    return resolveRelativeOrAbsoluteUrl(raw.startsWith('/') ? raw : `/${raw}`);
  }

  return { url: '', error: 'Comando não reconhecido. Use uma tabela, caminho .do, URL ou atalho (ex.: incident.list).' };
}

async function openUrl(url, { preserveFrame = true } = {}) {
  let target = clean(url);
  if (!target) {
    showToast('URL inválida.', 'error');
    return;
  }
  if (preserveFrame) {
    target = toServiceNowNavUrl(target);
  }
  try {
    await chrome.tabs.create({ url: target });
  } catch (err) {
    showToast(`Não foi possível abrir: ${err?.message || 'erro'}`, 'error');
  }
}

async function runCommand(commandId) {
  const cmd = state.commands.find((c) => c.id === commandId);
  if (!cmd) return;

  const raw = clean(cmd.path);
  if (!raw) {
    showToast('Comando sem caminho.', 'error');
    return;
  }

  const resolved = resolveCommandTarget(raw);
  if (!resolved.url) {
    showToast(resolved.error || 'Não foi possível resolver o comando.', 'error');
    return;
  }

  await openUrl(resolved.url);
}

async function addCommand() {
  const name = clean(els.cmdNameInput.value);
  const path = clean(els.cmdPathInput.value);

  if (!name) {
    showToast('Informe um nome para o comando.', 'error');
    els.cmdNameInput.focus();
    return;
  }
  if (!path) {
    showToast('Informe um caminho ou URL.', 'error');
    els.cmdPathInput.focus();
    return;
  }

  state.commands.push({ id: uid(), name, path });
  await persistCommands();
  renderCommands();
  els.cmdNameInput.value = '';
  els.cmdPathInput.value = '';
  showToast('Comando salvo.', 'success');
}

async function removeCommand(commandId) {
  const before = state.commands.length;
  state.commands = state.commands.filter((c) => c.id !== commandId);
  if (state.commands.length === before) return;
  await persistCommands();
  renderCommands();
  showToast('Comando removido.');
}

async function resetCommands() {
  state.commands = DEFAULT_COMMANDS.map((c) => ({ ...c }));
  await persistCommands();
  renderCommands();
  showToast('Comandos padrão restaurados.', 'success');
}

async function runCommandPrompt() {
  const raw = clean(els.commandPromptInput.value);
  if (!raw) {
    showToast('Digite um comando.', 'error');
    els.commandPromptInput.focus();
    return;
  }

  const resolved = resolveCommandTarget(raw);
  if (!resolved.url) {
    showToast(resolved.error || 'Não foi possível resolver o comando.', 'error');
    return;
  }

  await openUrl(resolved.url);
}

// ---------- Events / Init ----------
function bindElements() {
  els.refreshContextBtn = $('refreshContextBtn');
  els.contextStatus = $('contextStatus');
  els.contextToggleBtn = $('contextToggleBtn');
  els.contextBody = $('contextBody');
  els.contextSummary = $('contextSummary');
  els.ctxHost = $('ctxHost');
  els.ctxTable = $('ctxTable');
  els.ctxSysId = $('ctxSysId');
  els.ctxUrl = $('ctxUrl');
  els.openRecordBtn = $('openRecordBtn');
  els.openListBtn = $('openListBtn');
  els.contextNote = $('contextNote');
  els.findRpBtn = $('findRpBtn');
  els.rpResult = $('rpResult');
  els.commandsCount = $('commandsCount');
  els.commandsList = $('commandsList');
  els.commandPromptInput = $('commandPromptInput');
  els.runCommandPromptBtn = $('runCommandPromptBtn');
  els.cmdNameInput = $('cmdNameInput');
  els.cmdPathInput = $('cmdPathInput');
  els.addCmdBtn = $('addCmdBtn');
  els.resetCmdBtn = $('resetCmdBtn');
  els.footerHost = $('footerHost');
  els.toast = $('toast');
}

function setContextExpanded(expanded) {
  const isExpanded = Boolean(expanded);
  els.contextToggleBtn.setAttribute('aria-expanded', String(isExpanded));
  els.contextBody.hidden = !isExpanded;
  els.contextToggleBtn.closest('.context-panel')?.classList.toggle('expanded', isExpanded);
}

function bindEvents() {
  els.contextToggleBtn.addEventListener('click', () => {
    const expanded = els.contextToggleBtn.getAttribute('aria-expanded') === 'true';
    setContextExpanded(!expanded);
  });

  els.refreshContextBtn.addEventListener('click', () => {
    refreshContext({ silent: false }).catch((err) => {
      console.error(err);
      showToast('Falha ao atualizar contexto.', 'error');
    });
  });

  // Copy buttons
  document.querySelectorAll('.copy-btn[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const key = btn.getAttribute('data-copy');
      const ctx = getContext();
      const map = {
        host: ctx.host,
        table: ctx.table,
        sys_id: ctx.sysId,
        url: ctx.sourceUrl || state.activeTab?.url || ''
      };
      await copyText(map[key] || '', key);
    });
  });

  els.openRecordBtn.addEventListener('click', () => {
    const ctx = getContext();
    const url = buildRecordUrl(ctx.host, ctx.table, ctx.sysId);
    if (!url) {
      showToast('Contexto insuficiente para abrir o registro.', 'error');
      return;
    }
    openUrl(url);
  });

  els.openListBtn.addEventListener('click', () => {
    const ctx = getContext();
    const url = buildListUrl(ctx.host, ctx.table);
    if (!url) {
      showToast('Contexto insuficiente para abrir a lista.', 'error');
      return;
    }
    openUrl(url);
  });

  els.findRpBtn.addEventListener('click', () => {
    lookupRecordProducer().catch((err) => {
      console.error(err);
      state.rpLookup = {
        status: 'error',
        table: getContext().table,
        result: { title: 'Erro inesperado', message: err?.message || 'Falha ao buscar Record Producer.' }
      };
      renderRpResult();
    });
  });

  // Commands list delegation
  els.commandsList.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-action');
    const id = btn.getAttribute('data-id');
    if (!id) return;

    if (action === 'run') {
      runCommand(id);
      return;
    }
    if (action === 'copy') {
      const cmd = state.commands.find((c) => c.id === id);
      if (!cmd) return;
      const resolved = resolveCommandTarget(cmd.path);
      const value = resolved.url || clean(cmd.path);
      copyText(value, 'Comando');
      return;
    }
    if (action === 'delete') {
      removeCommand(id);
    }
  });

  els.addCmdBtn.addEventListener('click', () => {
    addCommand().catch((err) => {
      console.error(err);
      showToast('Erro ao salvar comando.', 'error');
    });
  });

  els.resetCmdBtn.addEventListener('click', () => {
    resetCommands().catch((err) => {
      console.error(err);
      showToast('Erro ao restaurar comandos.', 'error');
    });
  });

  els.cmdPathInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      els.addCmdBtn.click();
    }
  });

  // Command prompt
  els.runCommandPromptBtn.addEventListener('click', () => {
    runCommandPrompt().catch((err) => {
      console.error(err);
      showToast('Erro ao executar comando.', 'error');
    });
  });

  els.commandPromptInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      runCommandPrompt().catch((err) => {
        console.error(err);
        showToast('Erro ao executar comando.', 'error');
      });
    }
  });
}

function connectToBackground() {
  try {
    const port = chrome.runtime.connect({ name: 'sn-sidekick-panel' });

    port.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'CLOSE_PANEL') {
        window.close();
        return;
      }

      if (msg.type === 'ACTIVE_TAB_CHANGED') {
        // Refresh context when active tab changes.
        refreshContext({ silent: true }).catch((err) => console.error('Context refresh failed:', err));
      }
    });

    const sendHello = () => {
      port.postMessage({ type: 'PANEL_HELLO', windowId: state.windowId });
    };

    // Send hello now and after windowId resolves.
    sendHello();
    return port;
  } catch (err) {
    console.warn('Could not connect to background:', err);
    return null;
  }
}

async function init() {
  bindElements();
  bindEvents();

  // Resolve windowId for this side panel.
  try {
    const win = await chrome.windows.getCurrent();
    state.windowId = typeof win?.id === 'number' ? win.id : null;
  } catch (_err) {
    state.windowId = null;
  }

  const port = connectToBackground();
  if (port && state.windowId !== null) {
    try {
      port.postMessage({ type: 'PANEL_HELLO', windowId: state.windowId });
    } catch (_err) {
      // ignore
    }
  }

  await Promise.all([loadCommands(), loadPortalSettings()]);

  renderCommands();
  renderContext();
  renderRpResult();

  await refreshContext({ silent: true });

  // Periodic refresh as a safety net (covers cases where tab events are missed).
  setInterval(() => {
    refreshContext({ silent: true }).catch(() => {});
  }, 5000);
}

document.addEventListener('DOMContentLoaded', () => {
  init().catch((err) => {
    console.error('[SN Sidekick] init failed:', err);
    setStatus('erro', 'warn');
    els.contextNote.textContent = 'Falha ao inicializar o painel. Veja o console da extensão.';
  });
});
