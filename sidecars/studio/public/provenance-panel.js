(function (global) {
  'use strict';
  const doc = global.document;
  const bridge = () => global.WSStudioBridge;
  const state = () => bridge()?.getState();
  const text = (name, fallback, params) => {
    const key = `provenance.${name}`;
    const value = global.WSI18n?.t(key, params);
    return value && value !== key ? value : fallback;
  };
  let wrapper, trigger, panel, view, back;

  function element(tag, content, className) {
    const el = doc.createElement(tag);
    if (content != null) el.textContent = content;
    if (className) el.className = className;
    return el;
  }

  function button(content, action, className = 'ws-btn-ghost') {
    const el = element('button', content, className);
    el.type = 'button';
    el.addEventListener('click', action);
    return el;
  }

  function scope() {
    const current = state();
    return [current?.activeRoot, current?.conversationId].join('\n');
  }

  function close(restoreFocus = false) {
    view?.request.abort();
    view = null;
    if (panel) panel.hidden = true;
    trigger?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger?.focus({ preventScroll: true });
  }

  function valid(current) {
    const live = state();
    return view === current && current.scope === scope() && current.seq === live?.previewOpenSeq &&
      current.generation === live?.workspaceGen && current.file.path === live?.activeFile?.path;
  }

  function timestamp(value) {
    if (value == null || value === '') return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    const time = element('time', date.toLocaleString(global.WSI18n?.getLocale?.()));
    time.dateTime = date.toISOString();
    return time;
  }

  function focusStep(current, index) {
    if (!valid(current)) return;
    const api = bridge(), previous = api.getActiveController();
    const stage = doc.getElementById('previewStage');
    const pending = state().pendingQuote;
    const file = { ...current.file };
    const anchor = (pending?.file?.path === file.path && pending.anchor) || previous?.getAnchorInfo?.();
    const returnCtx = { file, anchor, scrollTop: stage?.scrollTop, scrollLeft: stage?.scrollLeft };
    close();
    back?.remove();
    api.focusTrajectoryStep(index, returnCtx);
    doc.getElementById('trajList')?.onwsstep?.(index);

    const toolbar = doc.querySelector('.ws-traj-toolbar');
    if (!toolbar) return;
    const name = file.name || file.relPath || file.path;
    const pill = button(text('backToDoc', `Back to ${name} / 返回文档`, { name }), async () => {
      if (current.scope !== scope()) { pill.remove(); return; }
      pill.disabled = true;
      try {
        api.switchMode('workbench');
        if (state().activeFile?.path !== file.path || !api.getActiveController()) {
          await api.openFile(file);
        }
        const controller = api.getActiveController();
        if (current.scope !== scope() || state().activeFile?.path !== file.path || !controller) return;
        if (stage) {
          stage.scrollTop = returnCtx.scrollTop;
          stage.scrollLeft = returnCtx.scrollLeft;
        }
        if (controller !== previous && anchor) controller.jumpToAnchor?.(anchor);
        if (state().trajectoryReturnCtx === returnCtx) state().trajectoryReturnCtx = null;
        pill.remove();
      } finally {
        pill.disabled = false;
      }
    }, 'ws-chip-btn ws-provenance-back');
    back = pill;
    toolbar.append(pill);
  }

  function render(current, entries = [], status) {
    if (!valid(current)) return;
    const heading = text('title', 'Document history / 文档溯源');
    panel.setAttribute('aria-label', heading);
    panel.replaceChildren(element('h3', heading));
    const history = element('ul', null, 'ws-provenance-steps');
    for (const entry of entries) {
      const index = entry?.stepIndex;
      if (!Number.isInteger(index) || index < 0) continue;
      const relation = ['write', 'read', 'mention'].includes(entry.relation) ? entry.relation : 'mention';
      const row = element('li');
      const link = button(text('openStep', `Open step ${index}`, { index }), () => focusStep(current, index));
      row.append(element('span', text(relation, relation), `ws-provenance-relation is-${relation}`), link);
      if (entry.toolName) row.append(element('span', entry.toolName));
      const time = timestamp(entry.timestamp);
      if (time) row.append(time);
      history.append(row);
    }
    if (history.childElementCount) panel.append(history);
    else if (status) panel.append(element('p', status, 'ws-provenance-status'));

    const snapshots = global.WSRevisionStore?.list(current.file.path) || [];
    if (!snapshots.length) {
      if (!status && !history.childElementCount) panel.append(element('p', text('empty', 'No recorded history.')));
      return;
    }
    panel.append(element('h4', text('snapshots', 'Session snapshots')));
    const list = element('ul', null, 'ws-provenance-snapshots');
    for (const snapshot of [...snapshots].reverse()) {
      const row = element('li');
      row.append(element('span', `#${snapshot.id}${snapshot.source ? ` · ${snapshot.source}` : ''}`));
      const time = timestamp(snapshot.mtimeMs);
      if (time) row.append(time);
      const diff = global.WSDiffReview;
      const compare = button(text('compareSnapshot', 'Compare / 对比'), () => {
        if (valid(current) && diff?.open({ snapshotId: snapshot.id })) close();
      });
      compare.disabled = !diff?.open || diff.handles?.(current.file) === false;
      row.append(compare);
      list.append(row);
    }
    panel.append(list);
  }

  async function open() {
    const live = state(), file = live?.activeFile;
    if (!panel || !file?.path || file.awaitingExternalAuth) return;
    close();
    const request = new AbortController();
    const current = view = { file, scope: scope(), seq: live.previewOpenSeq, generation: live.workspaceGen, request };
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    render(current, [], text('loading', 'Loading history…'));
    const query = new URLSearchParams({ file: file.path, conversationId: live.conversationId || '', workspaceGen: live.workspaceGen ?? 0 });
    try {
      const response = await global.WSShared.apiFetch(`/api/transcript/file-history?${query}`, { method: 'GET', signal: request.signal });
      if (!response.ok) throw new Error('History unavailable');
      const data = await response.json();
      if (!data.success) throw new Error('History unavailable');
      render(current, Array.isArray(data.entries) ? data.entries : []);
    } catch {
      if (!request.signal.aborted) render(current, [], text('unavailable', 'Trajectory history is unavailable.'));
    } finally {
      if (view === current && !valid(current)) close();
    }
  }

  function sync() {
    const file = state()?.activeFile;
    wrapper.hidden = !file?.path;
    trigger.disabled = Boolean(file?.awaitingExternalAuth);
    if (view && (!valid(view) || !file || file.awaitingExternalAuth)) close();
  }

  function mount() {
    const header = doc.querySelector('#previewHeader');
    const actions = header?.querySelector('.ws-preview-actions');
    if (!actions || wrapper?.isConnected) return;
    wrapper = element('div', null, 'ws-provenance');
    trigger = button(text('button', 'History / 溯源'), () => view ? close() : open(), 'ws-btn-ghost ws-provenance-trigger');
    panel = element('section', null, 'ws-v2-popover ws-provenance-popover');
    panel.id = 'ws-provenance-popover';
    trigger.setAttribute('aria-controls', panel.id);
    wrapper.append(trigger, panel);
    actions.append(wrapper);
    close();
    sync();
    new MutationObserver(sync).observe(header, { attributes: true, childList: true, subtree: true, attributeFilter: ['class', 'title'] });
    doc.addEventListener('pointerdown', event => {
      if (view && !wrapper.contains(event.target)) close();
    });
    doc.addEventListener('keydown', event => {
      if (view && event.key === 'Escape') close(true);
    });
    global.addEventListener('pagehide', () => close());
  }

  global.WSProvenancePanel = { mount, open, close };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();
})(window);
