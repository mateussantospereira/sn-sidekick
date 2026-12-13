const SYS_ID_RE = /^[0-9a-f]{32}$/i;

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeSysId(value) {
  const raw = clean(value);
  if (!raw || raw === '-1') return '';
  return SYS_ID_RE.test(raw) ? raw.toLowerCase() : '';
}

function normalizeTable(value) {
  const raw = clean(value);
  if (!raw) return '';
  // ServiceNow table names: letters, numbers, underscores.
  if (!/^[a-zA-Z0-9_]+$/.test(raw)) return '';
  return raw.toLowerCase();
}

function parseSysIdFromText(text) {
  const raw = clean(text);
  if (!raw) return '';

  const direct = normalizeSysId(raw);
  if (direct) return direct;

  const match = raw.match(/(?:^|[?&\s])sys_id=([0-9a-f]{32}|-1)/i);
  if (match) return normalizeSysId(match[1]);

  const qMatch = raw.match(/sysparm_query=([^&]+)/i);
  if (qMatch) {
    try {
      const decoded = decodeURIComponent(qMatch[1]);
      const m = decoded.match(/(?:^|^)sys_id=([0-9a-f]{32})/i);
      if (m) return normalizeSysId(m[1]);
    } catch (_err) {
      const m = qMatch[1].match(/sys_id=([0-9a-f]{32})/i);
      if (m) return normalizeSysId(m[1]);
    }
  }

  return '';
}

function parseTableFromPathname(pathname) {
  const path = clean(pathname);
  if (!path) return '';

  // /now/record/form/<table>/<sys_id> or /now/record/<table>/<sys_id>
  const polarisRecord = path.match(
    /\/now\/(?:record|nav\/ui\/classic\/record)\/(?:form\/)?([a-zA-Z0-9_]+)\/([0-9a-f]{32}|-1)(?:\/|$)/i
  );
  if (polarisRecord) return normalizeTable(polarisRecord[1]);

  // Classic: /incident.do, /incident_list.do
  const doMatch = path.match(/\/([a-zA-Z0-9_]+)\.do(?:\/|$)/i);
  if (doMatch) {
    const name = doMatch[1];
    const ignore = new Set(['ui_page', 'nav_to', 'navpage', 'home', 'login', 'logout', 'welcome', 'login_locate_sso']);
    if (ignore.has(name.toLowerCase())) return '';
    const listMatch = name.match(/^([a-zA-Z0-9_]+)_list$/i);
    if (listMatch) return normalizeTable(listMatch[1]);
    return normalizeTable(name);
  }

  return '';
}

function parseSysIdFromPathname(pathname) {
  const path = clean(pathname);
  const polarisRecord = path.match(
    /\/now\/(?:record|nav\/ui\/classic\/record)\/(?:form\/)?([a-zA-Z0-9_]+)\/([0-9a-f]{32}|-1)(?:\/|$)/i
  );
  if (polarisRecord) return normalizeSysId(polarisRecord[2]);
  return '';
}

function extractTargetFromPolarisPath(pathname) {
  const path = clean(pathname);
  const marker = '/now/nav/ui/classic/params/target/';
  const idx = path.toLowerCase().indexOf(marker);
  if (idx === -1) return '';
  const rest = path.slice(idx + marker.length);
  if (!rest) return '';
  try {
    return decodeURIComponent(rest);
  } catch (_err) {
    return rest;
  }
}

function safeParseUrl(str) {
  try {
    return new URL(str);
  } catch (_err) {
    return null;
  }
}

function parseFromLocationLike(urlObj) {
  const pathname = urlObj.pathname || '';
  const search = urlObj.search || '';
  const hash = urlObj.hash || '';
  const searchParams = urlObj.searchParams || new URLSearchParams(search);

  let table = parseTableFromPathname(pathname);
  let sysId = parseSysIdFromPathname(pathname);

  if (!sysId) {
    sysId = normalizeSysId(searchParams.get('sys_id') || searchParams.get('sysparm_sys_id') || '');
  }

  if (!sysId) {
    const sysparmQuery = searchParams.get('sysparm_query') || '';
    if (sysparmQuery) {
      const m = sysparmQuery.match(/(?:^|^)sys_id=([0-9a-f]{32})/i);
      if (m) sysId = normalizeSysId(m[1]);
    }
  }

  if (!sysId && hash) {
    const hashMatch = hash.match(/sys_id=([0-9a-f]{32})/i);
    if (hashMatch) sysId = normalizeSysId(hashMatch[1]);
  }

  if (!table) {
    table = normalizeTable(searchParams.get('table') || searchParams.get('sysparm_table') || '');
  }

  return {
    table: normalizeTable(table),
    sysId: normalizeSysId(sysId),
    sourceUrl: urlObj.href || ''
  };
}

function scoreContext(ctx) {
  if (!ctx) return 0;
  let score = 0;
  if (ctx.table) score += 2;
  if (ctx.sysId) score += 3;
  if (ctx.host) score += 1;
  return score;
}

function parseFromUrlString(urlString) {
  const raw = clean(urlString);
  if (!raw) return null;

  const url = safeParseUrl(raw);
  if (!url) return null;
  if (!/\.service-now\.com$/i.test(url.hostname)) return null;

  const candidates = [];
  const direct = parseFromLocationLike(url);
  if (direct.table || direct.sysId) candidates.push({ ...direct, host: url.hostname });

  // Polaris target encoded in path.
  const target = extractTargetFromPolarisPath(url.pathname);
  if (target) {
    const targetUrl = target.startsWith('http')
      ? safeParseUrl(target)
      : safeParseUrl(`https://dummy.service-now.com/${target.replace(/^\//, '')}`);
    if (targetUrl) {
      const parsedTarget = parseFromLocationLike(targetUrl);
      if (parsedTarget.table || parsedTarget.sysId) {
        candidates.push({ ...parsedTarget, host: url.hostname });
      }
    } else {
      const tableMatch = target.match(/([a-zA-Z0-9_]+)\.do/i);
      const sysMatch = target.match(/sys_id=([0-9a-f]{32})/i);
      if (tableMatch || sysMatch) {
        const table = tableMatch ? normalizeTable(tableMatch[1].replace(/_list$/i, '')) : '';
        candidates.push({ table, sysId: sysMatch ? normalizeSysId(sysMatch[1]) : '', sourceUrl: raw, host: url.hostname });
      }
    }
  }

  // target/uri param.
  const targetParam = url.searchParams.get('target') || url.searchParams.get('uri') || url.searchParams.get('url');
  if (targetParam) {
    try {
      const decoded = decodeURIComponent(targetParam);
      const inner = decoded.startsWith('http')
        ? safeParseUrl(decoded)
        : safeParseUrl(`https://dummy.service-now.com/${decoded.replace(/^\//, '')}`);
      if (inner) {
        const parsed = parseFromLocationLike(inner);
        if (parsed.table || parsed.sysId) candidates.push({ ...parsed, host: url.hostname });
      } else {
        const sysId = parseSysIdFromText(decoded);
        const tableMatch = decoded.match(/([a-zA-Z0-9_]+)\.do/i);
        if (sysId || tableMatch) {
          candidates.push({
            table: tableMatch ? normalizeTable(tableMatch[1].replace(/_list$/i, '')) : '',
            sysId,
            sourceUrl: raw,
            host: url.hostname
          });
        }
      }
    } catch (_err) {
      // ignore
    }
  }

  if (!candidates.some((c) => c.sysId)) {
    const sysId = parseSysIdFromText(raw);
    if (sysId) candidates.push({ table: direct.table || '', sysId, sourceUrl: raw, host: url.hostname });
  }

  candidates.sort((a, b) => scoreContext(b) - scoreContext(a));
  const best = candidates[0] || { table: '', sysId: '', sourceUrl: raw, host: url.hostname };

  // Portal context (Service Portal / Employee Center / custom portals)
  let portalPath = '';
  let portalPageId = '';
  const pathLower = (url.pathname || '').toLowerCase();
  if (/^\/[a-z0-9_]+$/i.test(pathLower)) {
    const idParam = clean(url.searchParams.get('id') || '');
    const portalSysId = normalizeSysId(url.searchParams.get('sys_id') || '');
    // Heuristic: portal pages usually have `id=` and sometimes `sys_id` / `sysparm_*`
    if (idParam && (portalSysId || url.searchParams.has('sysparm_category') || url.searchParams.has('catalog_id') || pathLower === '/sp' || pathLower === '/esc' || pathLower === '/ces')) {
      portalPath = pathLower;
      portalPageId = idParam;
    }
  }

  return {
    table: normalizeTable(best.table),
    sysId: normalizeSysId(best.sysId),
    sourceUrl: raw,
    host: url.hostname,
    portalPath,
    portalPageId
  };
}

export function extractServiceNowContext(urlCandidates = []) {
  let best = { table: '', sysId: '', sourceUrl: '', host: '', portalPath: '', portalPageId: '' };

  for (const candidate of urlCandidates) {
    if (!candidate) continue;
    const parsed = parseFromUrlString(candidate);
    if (!parsed) continue;
    if (scoreContext(parsed) > scoreContext(best)) {
      best = { ...best, ...parsed };
    }
    // Keep portal info if found.
    if (!best.portalPath && parsed.portalPath) {
      best.portalPath = parsed.portalPath;
      best.portalPageId = parsed.portalPageId || '';
    }
    if (best.table && best.sysId && best.portalPath) break;
  }

  // Fill missing pieces.
  if (!best.table || !best.sysId || !best.host || !best.portalPath) {
    for (const candidate of urlCandidates) {
      if (!candidate) continue;
      const parsed = parseFromUrlString(candidate);
      if (!parsed) continue;
      if (!best.table && parsed.table) best.table = parsed.table;
      if (!best.sysId && parsed.sysId) best.sysId = parsed.sysId;
      if (!best.host && parsed.host) best.host = parsed.host;
      if (!best.sourceUrl && parsed.sourceUrl) best.sourceUrl = parsed.sourceUrl;
      if (!best.portalPath && parsed.portalPath) {
        best.portalPath = parsed.portalPath;
        best.portalPageId = parsed.portalPageId || '';
      }
      if (best.table && best.sysId && best.host && best.portalPath) break;
    }
  }

  return best;
}

export function isServiceNowUrl(urlString) {
  try {
    const url = new URL(urlString);
    return /\.service-now\.com$/i.test(url.hostname);
  } catch (_err) {
    return false;
  }
}

export function buildRecordUrl(host, table, sysId) {
  if (!host || !table) return '';
  const safeHost = clean(host).replace(/\/+$/, '');
  const base = `https://${safeHost}`;
  if (sysId) {
    return `${base}/${encodeURIComponent(table)}.do?sys_id=${encodeURIComponent(sysId)}`;
  }
  return `${base}/${encodeURIComponent(table)}_list.do`;
}

export function buildListUrl(host, table) {
  if (!host || !table) return '';
  const safeHost = clean(host).replace(/\/+$/, '');
  return `https://${safeHost}/${encodeURIComponent(table)}_list.do`;
}
