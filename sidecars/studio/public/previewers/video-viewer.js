(function (global) {
  'use strict';

  const t = (key, params, fallback = key) => global.WSI18n?.t(key, params) ?? fallback;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function formatTime(value) {
    if (!Number.isFinite(value) || value < 0) return '--:--';
    const seconds = Math.floor(value);
    const pad = (part) => String(part).padStart(2, '0');
    const minutes = Math.floor(seconds / 60);
    return minutes >= 60
      ? `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}:${pad(seconds % 60)}`
      : `${pad(minutes)}:${pad(seconds % 60)}`;
  }

  function formatBytes(value) {
    if (!Number.isFinite(value) || value < 0) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const unit = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, value)) / 10));
    const size = value / (1024 ** unit);
    return `${unit === 0 ? size : size.toFixed(1)} ${units[unit]}`;
  }

  async function renderVideoPreview(ctx) {
    const {
      file, stageEl, toolbarEl, conversationId, getWorkspaceGen, prevState,
      onStatusBadge, onQuoteRequest, isStale, showToast, registerCleanup,
    } = ctx;
    if (isStale?.()) return null;
    onStatusBadge?.(t('video.badge', undefined, 'MP4 Video'));

    const query = new URLSearchParams({ path: file.path, conversationId: conversationId || '' });
    if (getWorkspaceGen) query.set('workspaceGen', String(getWorkspaceGen()));
    query.set('v', String(Math.floor(file.mtimeMs || Date.now())));
    const streamUrl = '/api/file/stream?' + query;
    const lifetime = new AbortController();
    const { signal } = lifetime;
    const live = () => !signal.aborted && !isStale?.();

    const shell = element('div', 'ws-video-shell');
    shell.tabIndex = 0;
    shell.setAttribute('role', 'region');
    shell.setAttribute('aria-label', t('video.previewLabel', undefined, 'Video preview (Space to play or pause, arrow keys to seek, M to mute)'));
    const viewport = element('div', 'ws-video-viewport');
    const frame = element('div', 'ws-video-frame');
    const video = element('video', 'ws-video-el');
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.setAttribute('aria-label', file.name || t('video.badge', undefined, 'MP4 Video'));
    frame.append(video);
    viewport.append(frame);
    shell.append(viewport);

    const leftToolbar = element('div', 'ws-toolbar-group');
    const rightToolbar = element('div', 'ws-toolbar-group');
    function button(text, action) {
      const node = element('button', 'ws-video-btn', text);
      node.type = 'button';
      node.addEventListener('click', () => { if (live()) action(); }, { signal });
      return node;
    }
    async function togglePlayback() {
      if (!live() || video.error) return;
      try {
        if (video.paused || video.ended) await video.play();
        else video.pause();
      } catch {
        if (live()) showToast?.(t('video.playFailed', undefined, 'Could not play this video. Try again or select Open Locally.'));
      }
    }
    const playButton = button(t('video.play', undefined, 'Play'), togglePlayback);
    const speedSelect = element('select', 'ws-video-select');
    speedSelect.setAttribute('aria-label', t('video.speed', undefined, 'Playback speed'));
    for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 2]) {
      const option = element('option', '', `${rate}x`);
      option.value = String(rate);
      speedSelect.append(option);
    }
    speedSelect.addEventListener('change', () => {
      if (live()) video.playbackRate = Number(speedSelect.value);
    }, { signal });
    const loopButton = button(t('video.loop', undefined, 'Loop'), () => {
      video.loop = !video.loop;
      syncControls();
    });
    const muteButton = button(t('video.mute', undefined, 'Mute'), () => { video.muted = !video.muted; });
    const meta = element('span', 'ws-video-meta');
    leftToolbar.append(playButton, speedSelect, loopButton, muteButton);
    rightToolbar.append(meta);
    if (typeof onQuoteRequest === 'function') {
      rightToolbar.append(button(t('video.quoteTime', undefined, 'Quote Timestamp'), () => {
        const time = formatTime(video.currentTime || 0);
        onQuoteRequest({
          text: `${file.name || file.path.split(/[\\/]/).pop()} @ ${time}`,
          locationLabel: t('video.timestamp', { time }, `Video ${time}`),
        });
      }));
    }

    function setPressed(node, value) {
      node.classList.toggle('is-active', value);
      node.setAttribute('aria-pressed', String(value));
    }
    function syncControls() {
      if (!live()) return;
      playButton.textContent = video.paused || video.ended ? t('video.play', undefined, 'Play') : t('video.pause', undefined, 'Pause');
      setPressed(loopButton, video.loop);
      setPressed(muteButton, video.muted);
      const rate = String(video.playbackRate);
      // Native video controls may offer rates beyond the toolbar's defaults.
      if (![...speedSelect.options].some((option) => option.value === rate)) {
        const option = element('option', '', `${rate}x`);
        option.value = rate;
        speedSelect.append(option);
      }
      speedSelect.value = rate;
    }
    function updateMetadata() {
      if (!live()) return;
      const resolution = video.videoWidth && video.videoHeight ? `${video.videoWidth}×${video.videoHeight}` : '';
      meta.textContent = [resolution, formatTime(video.duration), formatBytes(file.size)].filter(Boolean).join(' · ');
      meta.title = meta.textContent;
    }
    for (const event of ['play', 'pause', 'ended', 'ratechange', 'volumechange']) {
      video.addEventListener(event, syncControls, { signal });
    }
    video.addEventListener('durationchange', updateMetadata, { signal });
    video.addEventListener('loadedmetadata', () => {
      if (!live()) return;
      if (Number.isFinite(prevState?.currentTime) && Number.isFinite(video.duration)) {
        video.currentTime = Math.min(video.duration, Math.max(0, prevState.currentTime));
      }
      updateMetadata();
    }, { once: true, signal });

    video.addEventListener('error', () => {
      if (!live()) return;
      video.hidden = true;
      playButton.disabled = true;
      speedSelect.disabled = true;
      const card = element('div', 'ws-video-error');
      card.setAttribute('role', 'status');
      card.append(
        element('strong', '', t('video.error', undefined, 'Could Not Load or Decode Video')),
        element('p', '', t('video.errorHelp', undefined, 'The file may be inaccessible or use an unsupported codec such as HEVC/H.265. Select Open Locally to try playing it in your default app.'))
      );
      frame.querySelector('.ws-video-error')?.remove();
      frame.append(card);
    }, { signal });

    shell.addEventListener('keydown', (event) => {
      const target = event.target;
      if (!live() || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey ||
          /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName) || target?.isContentEditable) return;
      if (event.code === 'Space' || event.key === ' ') {
        event.preventDefault();
        if (!event.repeat) togglePlayback();
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        if (Number.isFinite(video.duration) && video.duration > 0) {
          const delta = event.key === 'ArrowLeft' ? -5 : 5;
          video.currentTime = Math.min(video.duration, Math.max(0, video.currentTime + delta));
        }
      } else if (event.key === 'm' || event.key === 'M') {
        event.preventDefault();
        video.muted = !video.muted;
      }
    }, { signal });

    video.muted = Boolean(prevState?.muted);
    video.loop = Boolean(prevState?.loop);
    if (Number.isFinite(prevState?.playbackRate) && prevState.playbackRate > 0) {
      try {
        // Loading a new source resets playbackRate to defaultPlaybackRate.
        video.defaultPlaybackRate = prevState.playbackRate;
        video.playbackRate = prevState.playbackRate;
      } catch {}
    }

    function destroy() {
      if (signal.aborted) return;
      lifetime.abort();
      try { video.pause(); } catch {}
      video.removeAttribute('src');
      try { video.load(); } catch {}
      shell.remove();
      // Remove only this controller's toolbar, including during a stale open.
      leftToolbar.remove();
      rightToolbar.remove();
    }
    registerCleanup?.(destroy);
    if (!live()) {
      destroy();
      return null;
    }
    stageEl.replaceChildren(shell);
    toolbarEl.replaceChildren(leftToolbar, rightToolbar);
    toolbarEl.classList.remove('is-hidden');
    syncControls();
    updateMetadata();
    video.src = streamUrl;
    shell.focus({ preventScroll: true });

    return {
      jumpToAnchor({ timeSec }) {
        if (!Number.isFinite(timeSec)) return;
        const seek = () => { video.currentTime = Math.max(0, Math.min(video.duration || Infinity, timeSec)); };
        if (video.readyState) seek();
        else video.addEventListener('loadedmetadata', seek, { once: true });
      },
      getAnchorInfo: () => ({ kind: 'video', timeSec: video.currentTime }),
      getState: () => ({
        currentTime: video.currentTime || 0,
        playbackRate: video.playbackRate || 1,
        muted: video.muted,
        loop: video.loop,
      }),
      destroy,
    };
  }

  global.WSModules = global.WSModules || {};
  global.WSModules.renderVideoPreview = renderVideoPreview;
})(window);
