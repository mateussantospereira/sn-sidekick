const panelPorts = new Map(); // windowId -> Port

chrome.runtime.onInstalled.addListener(() => {
  // Ensure the side panel has a default path and is available.
  if (chrome.sidePanel?.setOptions) {
    chrome.sidePanel.setOptions({
      path: 'sidepanel/sidepanel.html',
      enabled: true
    }).catch(() => {});
  }
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'sn-sidekick-panel') return;

  const windowId = Number(port.sender?.tab?.windowId);
  // Side panel sender may not have tab; use sender?.documentId is not helpful.
  // We'll get windowId from the first message or from a query.
  // Simpler: track by port and resolve on disconnect.
  let resolvedWindowId = null;

  port.onMessage.addListener((msg) => {
    if (msg?.type === 'PANEL_HELLO' && typeof msg.windowId === 'number') {
      resolvedWindowId = msg.windowId;
      panelPorts.set(resolvedWindowId, port);
    }
  });

  // Fallback: associate after a short async lookup.
  (async () => {
    if (resolvedWindowId !== null) return;
    try {
      const win = await chrome.windows.getLastFocused();
      if (win?.id != null && !panelPorts.has(win.id)) {
        resolvedWindowId = win.id;
        panelPorts.set(resolvedWindowId, port);
      }
    } catch (_err) {
      // ignore
    }
  })();

  port.onDisconnect.addListener(() => {
    if (resolvedWindowId !== null && panelPorts.get(resolvedWindowId) === port) {
      panelPorts.delete(resolvedWindowId);
    } else {
      // Clean up any stale mapping.
      for (const [wid, p] of panelPorts.entries()) {
        if (p === port) panelPorts.delete(wid);
      }
    }
  });
});

async function togglePanelForActiveWindow() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  const windowId = tab.windowId;

  const existingPort = panelPorts.get(windowId);
  if (existingPort) {
    try {
      existingPort.postMessage({ type: 'CLOSE_PANEL' });
    } catch (_err) {
      panelPorts.delete(windowId);
    }
    return;
  }

  try {
    await chrome.sidePanel.open({ windowId });
  } catch (err) {
    console.error('[SN Sidekick] Failed to open side panel:', err);
  }
}

chrome.action.onClicked.addListener((tab) => {
  const windowId = tab?.windowId;
  if (typeof windowId !== 'number') {
    togglePanelForActiveWindow().catch(() => {});
    return;
  }

  const existingPort = panelPorts.get(windowId);
  if (existingPort) {
    try {
      existingPort.postMessage({ type: 'CLOSE_PANEL' });
    } catch (_err) {
      panelPorts.delete(windowId);
    }
    return;
  }

  chrome.sidePanel.open({ windowId }).catch((err) => {
    console.error('[SN Sidekick] Failed to open side panel:', err);
  });
});

chrome.commands.onCommand.addListener((command) => {
  if (command === 'toggle-side-panel') {
    togglePanelForActiveWindow().catch((err) => {
      console.error('[SN Sidekick] Command failed:', err);
    });
  }
});

// Notify side panel when active tab changes or URL updates.
async function notifyContextUpdate(tabId, reason) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab) return;
    const windowId = tab.windowId;
    const port = panelPorts.get(windowId);
    if (!port) return;
    port.postMessage({
      type: 'ACTIVE_TAB_CHANGED',
      reason,
      tab: {
        id: tab.id,
        windowId: tab.windowId,
        url: tab.url || '',
        title: tab.title || '',
        active: tab.active
      }
    });
  } catch (_err) {
    // Tab may be gone or not accessible.
  }
}

chrome.tabs.onActivated.addListener((activeInfo) => {
  notifyContextUpdate(activeInfo.tabId, 'activated');
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' || changeInfo.url) {
    if (tab?.active) notifyContextUpdate(tabId, 'updated');
  }
});
